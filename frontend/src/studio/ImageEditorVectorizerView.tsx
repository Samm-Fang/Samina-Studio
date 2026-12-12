import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import { useStore } from "zustand";
import {
  AlertTriangle as ExclamationTriangleIcon,
  ArrowLeftRight as ArrowsRightLeftIcon,
  Check as CheckIcon,
  Copy as DocumentDuplicateIcon,
  Download as ArrowDownTrayIcon,
  RefreshCw as ArrowPathIcon,
  X as XMarkIcon,
  ZoomIn as MagnifyingGlassPlusIcon,
  ZoomOut as MagnifyingGlassMinusIcon,
} from "lucide-react";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import { isSvgImageFile } from "../utils/imageRotation";
import Button from "../components/ui/Button";
import Slider from "../components/ui/Slider";
import Switch from "../components/ui/Switch";
import Checkbox from "../components/ui/Checkbox";
import Dropdown from "../components/ui/Dropdown";
import type { VectorizerDenoiseLevel, VectorizeParams } from "../api/types";
import {
  DEFAULT_VECTORIZER_PARAMS,
  VECTORIZER_STYLE_PRESETS,
  createEmptyVectorizerDraft,
  makeVectorizerDraftKey,
  useImageEditorVectorizerStore,
  type VectorizerStylePresetId,
} from "./imageEditorVectorizerStore";
import { imageEditorDraftStore, makeImageEditorDraftKey, rasterizeSvgToPngFile } from "./imageEditorProcessor";

const DENOISE_OPTIONS: readonly { value: VectorizerDenoiseLevel; labelKey: string }[] = [
  { value: "none", labelKey: "vec.denoise_none" },
  { value: "light", labelKey: "vec.denoise_light" },
  { value: "medium", labelKey: "vec.denoise_medium" },
  { value: "strong", labelKey: "vec.denoise_strong" },
];

const RESOLUTION_OPTIONS: readonly { value: string; labelKey: string }[] = [
  { value: "1000000", labelKey: "vec.res_1m" },
  { value: "2000000", labelKey: "vec.res_2m" },
  { value: "4000000", labelKey: "vec.res_4m" },
  { value: "8000000", labelKey: "vec.res_8m" },
];

function isPresetActive(
  params: VectorizeParams,
  presetId: VectorizerStylePresetId,
): boolean {
  const preset = VECTORIZER_STYLE_PRESETS[presetId];
  return (
    params.color_mode === preset.color_mode &&
    params.color_delta_e === preset.color_delta_e &&
    params.detail_level === preset.detail_level &&
    params.smoothness === preset.smoothness &&
    params.denoise === preset.denoise &&
    params.min_region_area === preset.min_region_area &&
    params.curve_fit_error === preset.curve_fit_error
  );
}

type CompareViewMode = "original" | "svg" | "split";

export interface ImageEditorVectorizerViewProps {
  projectId: string;
  objectId: string | null;
  objectName: string;
  workingAssetId: string | null;
  workingFile: File | null;
  isSvg: boolean;
  hasLocalEdits: boolean;
  hasUnappliedPixelDraft: boolean;
  onApplyPixelDraftFirst: () => Promise<void>;
  onImportClick: () => void;
  onReplacedWithSvg?: () => void;
}

export default function ImageEditorVectorizerView({
  projectId,
  objectId,
  objectName,
  workingAssetId,
  workingFile,
  isSvg,
  hasLocalEdits,
  hasUnappliedPixelDraft,
  onApplyPixelDraftFirst,
  onImportClick,
  onReplacedWithSvg,
}: ImageEditorVectorizerViewProps) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const draftKey = useMemo(
    () => makeVectorizerDraftKey(projectId, objectId),
    [projectId, objectId],
  );
  const storedDraft = useImageEditorVectorizerStore((s) => s.drafts[draftKey]);
  const draft = storedDraft ?? createEmptyVectorizerDraft();
  const params = useImageEditorVectorizerStore((s) => s.projectParams[projectId] ?? DEFAULT_VECTORIZER_PARAMS);
  const setParam = useImageEditorVectorizerStore((s) => s.setParam);
  const applyStylePreset = useImageEditorVectorizerStore((s) => s.applyStylePreset);
  const resetParams = useImageEditorVectorizerStore((s) => s.resetParams);
  const submit = useImageEditorVectorizerStore((s) => s.submit);
  const cancel = useImageEditorVectorizerStore((s) => s.cancel);
  const clearDraft = useImageEditorVectorizerStore((s) => s.clearDraft);

  const [compareMode, setCompareMode] = useState<CompareViewMode>("split");
  const [splitPercent, setSplitPercent] = useState(50);
  const [previews, setPreviews] = useState<{ working: File; bitmap: string | null; nativeSvg: string | null } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [savingNew, setSavingNew] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [confirmPopoverOpen, setConfirmPopoverOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [bitmapLongEdge, setBitmapLongEdge] = useState(1024);
  const [bitmapColors, setBitmapColors] = useState(24);
  const [pendingBitmap, setPendingBitmap] = useState<"restore" | "quantize" | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ processed: number; total: number } | null>(null);
  const batch = useRef<{ runningKey: string | null } | null>(null);
  const objectCount = useStore(workspace.project, (s) => s.document.objects.length);
  const bitmapAssetId = useStore(workspace.project, (s) => (
    s.document.objects.find((object) => object.id === objectId)?.toolDrafts.vectorizerBitmapAssetId
  ));
  const originalBitmap = useMemo(() => {
    if (!isSvg || typeof bitmapAssetId !== "string") return null;
    try { return workspace.assets.get(bitmapAssetId); } catch { return null; }
  }, [bitmapAssetId, isSvg, workspace.assets]);

  // Full-bleed responsive pan/zoom state (replaces fixed-height ZoomViewport)
  const [zoomScale, setZoomScale] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panDragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  // Interactive on-canvas split curtain drag state
  const splitBoxRef = useRef<HTMLDivElement | null>(null);
  const splitDraggingRef = useRef(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!workingFile) {
      setPreviews(null);
      return;
    }
    const workingUrl = URL.createObjectURL(workingFile);
    const bitmapUrl = isSvg && originalBitmap ? URL.createObjectURL(originalBitmap) : null;
    setPreviews({
      working: workingFile,
      bitmap: isSvg ? bitmapUrl : workingUrl,
      nativeSvg: isSvg ? workingUrl : null,
    });
    return () => {
      URL.revokeObjectURL(workingUrl);
      if (bitmapUrl) URL.revokeObjectURL(bitmapUrl);
    };
  }, [isSvg, originalBitmap, workingFile]);

  useEffect(() => () => {
    const run = batch.current;
    if (run?.runningKey) cancel(run.runningKey);
    batch.current = null;
  }, [cancel, projectId]);

  useEffect(() => {
    setConfirmPopoverOpen(false);
    setPendingBitmap(null);
    setActionError(null);
    setActionSuccess(null);
    setZoomScale(1);
    setPanOffset({ x: 0, y: 0 });
  }, [draftKey]);

  const sourcePreviewUrl = previews?.working === workingFile ? previews.bitmap : null;
  const resultSvgUrl = isSvg
    ? (previews?.working === workingFile ? previews.nativeSvg : null)
    : draft.svgObjectUrl;
  const hasResult = Boolean(resultSvgUrl);
  const isResultStale =
    !isSvg && hasResult &&
    workingAssetId !== null &&
    draft.sourceWorkingAssetId !== null &&
    draft.sourceWorkingAssetId !== workingAssetId;

  const resetViewport = useCallback(() => {
    setZoomScale(1);
    setPanOffset({ x: 0, y: 0 });
  }, []);

  const adjustZoom = useCallback((factor: number) => {
    setZoomScale((prev) => Number(Math.min(8, Math.max(0.25, prev * factor)).toFixed(2)));
  }, []);

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoomScale((prev) => Number(Math.min(8, Math.max(0.25, prev * factor)).toFixed(2)));
  }, []);

  const handleStagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (splitDraggingRef.current) return;
      if (event.button !== 0) return;
      panDragRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        originX: panOffset.x,
        originY: panOffset.y,
      };
      setIsPanning(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [panOffset.x, panOffset.y],
  );

  const handleStagePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag) return;
    setPanOffset({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  }, []);

  const handleStagePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panDragRef.current) return;
    panDragRef.current = null;
    setIsPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const box = splitBoxRef.current?.getBoundingClientRect();
    if (!box || box.width < 4) return;
    const pct = ((clientX - box.left) / box.width) * 100;
    setSplitPercent(Math.round(Math.min(98, Math.max(2, pct))));
  }, []);

  const handleSplitPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      splitDraggingRef.current = true;
      setIsDraggingSplit(true);
      event.currentTarget.setPointerCapture(event.pointerId);
      updateSplitFromClientX(event.clientX);
    },
    [updateSplitFromClientX],
  );

  const handleSplitPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!splitDraggingRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      updateSplitFromClientX(event.clientX);
    },
    [updateSplitFromClientX],
  );

  const handleSplitPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDraggingRef.current) return;
    splitDraggingRef.current = false;
    setIsDraggingSplit(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const handleConvertClick = useCallback(() => {
    if (draft.isProcessing) {
      cancel(draftKey);
      return;
    }
    if (!workingFile || isSvg) return;
    setActionError(null);
    setActionSuccess(null);
    setCompareMode("split");
    void submit(draftKey, workingFile, workingAssetId, params);
  }, [cancel, draft.isProcessing, draftKey, isSvg, params, submit, workingAssetId, workingFile]);

  const buildSvgFile = useCallback((): File | null => {
    if (isSvg) return workingFile;
    if (!draft.svgText || isResultStale) return null;
    const stem = (objectName || workingFile?.name || "vectorized").replace(/\.[^/.]+$/, "");
    return new File([draft.svgText], `${stem}.svg`, { type: "image/svg+xml" });
  }, [draft.svgText, isResultStale, isSvg, objectName, workingFile]);

  const executeReplace = useCallback(
    async (clearLocalEdits: boolean) => {
      if (!objectId) return;
      const svgFile = buildSvgFile();
      if (!svgFile) return;
      setReplacing(true);
      setActionError(null);
      setActionSuccess(null);
      setConfirmPopoverOpen(false);
      try {
        const res = await workspace.replaceObjectAssetWithSvg(objectId, svgFile, {
          clearLocalEdits,
          svgFileName: svgFile.name,
          expectedWorkingAssetId: draft.sourceWorkingAssetId ?? undefined,
        });
        if (!res) {
          setActionError(workspace.ui.getState().error ?? t("vec.resource_action_failed"));
          return;
        }
        clearDraft(draftKey);
        setActionSuccess(t("image_editor_vec_replaced_success"));
        onReplacedWithSvg?.();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : t("vec.resource_action_failed"));
      } finally {
        setReplacing(false);
      }
    },
    [buildSvgFile, clearDraft, draft.sourceWorkingAssetId, draftKey, objectId, onReplacedWithSvg, t, workspace],
  );

  const handleReplaceButtonClick = useCallback(() => {
    if (!objectId || !hasResult || isResultStale || replacing) return;
    if (hasLocalEdits) {
      setConfirmPopoverOpen(true);
      return;
    }
    void executeReplace(false);
  }, [executeReplace, hasLocalEdits, hasResult, isResultStale, objectId, replacing]);

  const handleSaveAsNewObject = useCallback(async () => {
    const svgFile = buildSvgFile();
    if (!svgFile) return;
    setSavingNew(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const ok = await workspace.importFiles([svgFile]);
      if (!ok) {
        setActionError(workspace.ui.getState().error ?? t("vec.resource_action_failed"));
        return;
      }
      setActionSuccess(t("image_editor_vec_saved_new_success"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("vec.resource_action_failed"));
    } finally {
      setSavingNew(false);
    }
  }, [buildSvgFile, t, workspace]);

  const handleDownloadSvg = useCallback(() => {
    const svgFile = buildSvgFile();
    if (!svgFile) return;
    const url = URL.createObjectURL(svgFile);
    const a = document.createElement("a");
    a.href = url;
    a.download = svgFile.name;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [buildSvgFile]);

  const replaceWithBitmap = async (action: "restore" | "quantize", confirmed = false) => {
    if (!objectId || !workingFile || !workingAssetId || replacing) return;
    if (!confirmed && (hasLocalEdits || hasUnappliedPixelDraft)) {
      setPendingBitmap(action);
      return;
    }
    setPendingBitmap(null);
    setReplacing(true);
    setActionError(null);
    try {
      const file = (action === "restore" ? originalBitmap : null) ??
        await rasterizeSvgToPngFile(workingFile, bitmapLongEdge, action === "quantize" ? bitmapColors : undefined);
      const ok = await workspace.replaceObjectFile(objectId, file, {
        expectedWorkingAssetId: workingAssetId,
        preserveDimensions: true,
      });
      if (!ok) throw new Error(workspace.ui.getState().error ?? t("vec.resource_action_failed"));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t("vec.resource_action_failed"));
    } finally {
      setReplacing(false);
    }
  };

  const handleBatchConvert = async () => {
    if (batch.current || draft.isProcessing || replacing) return;
    const snapshot = workspace.project.getState();
    const run = { runningKey: null as string | null };
    batch.current = run;
    const objects = snapshot.document.objects;
    const sharedParams = { ...params };
    const stillOwnsProject = () => batch.current === run &&
      workspace.project.getState().projectEpoch === snapshot.projectEpoch;
    let converted = 0;
    let skipped = 0;
    const failed: string[] = [];
    setActionError(null);
    setActionSuccess(null);
    setBatchProgress({ processed: 0, total: objects.length });
    try {
      for (const [index, object] of objects.entries()) {
        if (!stillOwnsProject()) break;
        setBatchProgress({ processed: index, total: objects.length });
        const key = makeVectorizerDraftKey(projectId, object.id);
        const pixelDraft = imageEditorDraftStore.getState().drafts[makeImageEditorDraftKey(projectId, object.id)];
        let file: File;
        try {
          file = workspace.assets.get(object.workingImage.assetId);
        } catch {
          failed.push(object.name);
          continue;
        }
        if (isSvgImageFile(file) || object.editorCheckpointAssetId || object.colorEdits.length ||
            (pixelDraft?.baseAssetId === object.workingImage.assetId && pixelDraft.dirty) ||
            (object.id === objectId && hasLocalEdits)) {
          skipped++;
          continue;
        }
        run.runningKey = key;
        const ready = await submit(key, file, object.workingImage.assetId, sharedParams);
        run.runningKey = null;
        if (!stillOwnsProject()) break;
        const output = useImageEditorVectorizerStore.getState().drafts[key];
        if (!ready || !output?.svgText) {
          failed.push(object.name);
          continue;
        }
        const name = `${object.name.replace(/\.[^/.]+$/, "")}.svg`;
        const result = await workspace.replaceObjectAssetWithSvg(
          object.id, new File([output.svgText], name, { type: "image/svg+xml" }),
          { expectedWorkingAssetId: object.workingImage.assetId, keepSelection: true },
        );
        if (!stillOwnsProject()) break;
        if (result) {
          clearDraft(key);
          converted++;
        } else {
          failed.push(object.name);
        }
      }
      if (stillOwnsProject()) {
        setActionSuccess(t("image_editor_vec_batch_summary")
          .replace("{done}", String(converted)).replace("{skipped}", String(skipped))
          .replace("{failed}", String(failed.length)));
        setActionError(failed.length ? failed.join(", ") : null);
      }
    } finally {
      if (batch.current === run) {
        batch.current = null;
        setBatchProgress(null);
      }
    }
  };

  const batchButton = <Button
    size="sm"
    className="w-full"
    data-testid="vectorizer-convert-all-btn"
    disabled={!objectCount || Boolean(batchProgress) || draft.isProcessing || replacing}
    loading={Boolean(batchProgress)}
    label={batchProgress
      ? t("image_editor_vec_batch_progress").replace("{done}", String(batchProgress.processed))
          .replace("{total}", String(batchProgress.total))
      : t("image_editor_vec_convert_all")}
    onClick={() => void handleBatchConvert()}
  />;

  const resolutionDropdownOptions = useMemo(
    () =>
      RESOLUTION_OPTIONS.map((opt) => ({
        value: opt.value,
        label: t(opt.labelKey),
      })),
    [t],
  );

  if (!workingFile) {
    return (
      <div
        data-testid="image-editor-vectorizer-view"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-sm font-medium text-[var(--studio-text)]">
          {t("image_editor_vec_empty_title")}
        </p>
        <p className="max-w-md text-xs text-[var(--studio-muted)]">
          {t("image_editor_vec_empty_hint")}
        </p>
        <Button
          size="sm"
          variant="tonal"
          label={t("project_import_object")}
          onClick={onImportClick}
        />
      </div>
    );
  }

  const activeDisplayMode: CompareViewMode = isSvg && !sourcePreviewUrl
    ? "svg" : hasResult ? compareMode : "original";

  return (
    <div
      data-testid="image-editor-vectorizer-view"
      className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(296px,25vw,350px)] grid-rows-[minmax(0,1fr)] overflow-clip"
    >
      {/* Center Canvas: Full-Height Responsive Checkerboard Stage with Direct Interactive Split Curtain */}
      <section className="flex min-h-0 min-w-0 flex-col bg-[var(--studio-canvas)]">
        {/* Top Canvas Toolbar */}
        <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-[var(--studio-line)] bg-[var(--studio-panel)] px-3 py-1.5 text-xs">
          {/* Mode Switcher */}
          <div
            role="group"
            aria-label={t("image_editor_vec_compare_mode")}
            className="inline-flex rounded-full bg-[var(--md-surface-container)] p-0.5"
          >
            {(
              [
                { id: "original", labelKey: "image_editor_vec_mode_original" },
                { id: "svg", labelKey: "image_editor_vec_mode_svg" },
                { id: "split", labelKey: "image_editor_vec_mode_split" },
              ] as const
            ).map((item) => {
              const active = activeDisplayMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`vectorizer-compare-${item.id}`}
                  disabled={(item.id !== "original" && !hasResult) || (item.id !== "svg" && isSvg && !sourcePreviewUrl)}
                  onClick={() => setCompareMode(item.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                    active
                      ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                      : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
                  }`}
                >
                  {t(item.labelKey)}
                </button>
              );
            })}
          </div>

          {/* Zoom Controls */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => adjustZoom(0.8)}
              className="ghost-control rounded-md p-1"
            >
              <MagnifyingGlassMinusIcon className="size-3.5" />
            </button>
            <span className="min-w-11 text-center font-mono text-[11px] tabular-nums text-[var(--studio-muted)]">
              {`${Math.round(zoomScale * 100)}%`}
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => adjustZoom(1.25)}
              className="ghost-control rounded-md p-1"
            >
              <MagnifyingGlassPlusIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={resetViewport}
              className="ghost-control rounded-md px-2 py-0.5 text-[11px]"
            >
              1:1
            </button>
          </div>

          {/* Result Stats */}
          {draft.result && (
            <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--studio-muted)]">
              <span>{`${draft.result.width}×${draft.result.height}`}</span>
              <span>·</span>
              <span>{`${draft.result.num_colors} colors`}</span>
              <span>·</span>
              <span>{`${draft.result.num_shapes} shapes`}</span>
            </div>
          )}
        </div>

        {/* Progress / status banners */}
        {draft.isProcessing && (
          <div
            data-testid="vectorizer-progress-banner"
            className="flex flex-none items-center justify-between gap-2 border-b border-[var(--studio-line)] bg-[var(--studio-surface)] px-3 py-1.5 text-xs"
          >
            <span className="flex items-center gap-1.5 text-[var(--studio-text)]">
              <ArrowPathIcon className="size-3.5 animate-spin text-[var(--md-primary)]" />
              {t("vec.processing")}
            </span>
            <Button
              size="sm"
              variant="ghost"
              label={t("vec.cancel")}
              leadingIcon={<XMarkIcon className="size-3.5" />}
              onClick={() => cancel(draftKey)}
            />
          </div>
        )}
        {(draft.error || actionError) && (
          <div
            role="alert"
            className="flex-none border-b border-[var(--error-text)] bg-[var(--error-soft)] px-3 py-1.5 text-xs text-[var(--error-text)]"
          >
            {actionError ?? draft.error}
          </div>
        )}
        {isResultStale && (
          <div className="flex-none border-b border-[var(--warning-text)] bg-[var(--warning-soft)] px-3 py-1 text-[11px] text-[var(--warning-text)]">
            {t("image_editor_vec_result_stale")}
          </div>
        )}

        {/* Full-Height Interactive Checkerboard Viewport */}
        <div
          data-testid="vectorizer-preview-stage"
          onWheel={handleWheel}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          onLostPointerCapture={handleStagePointerUp}
          onDoubleClick={resetViewport}
          className={`relative m-3 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-[var(--studio-line)] select-none touch-none ${
            isPanning ? "cursor-grabbing" : "cursor-grab"
          }`}
          style={{
            backgroundImage:
              "repeating-conic-gradient(var(--studio-surface) 0% 25%, var(--studio-line) 0% 50%)",
            backgroundSize: "16px 16px",
          }}
        >
          <div
            className="flex max-h-full max-w-full items-center justify-center p-4"
            style={{
              transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomScale})`,
              transformOrigin: "center center",
            }}
          >
            {sourcePreviewUrl && activeDisplayMode === "original" && (
              <img
                src={sourcePreviewUrl}
                alt={objectName}
                draggable={false}
                className="block max-h-[calc(100dvh-230px)] max-w-full rounded-sm object-contain shadow-md"
              />
            )}

            {resultSvgUrl && activeDisplayMode === "svg" && (
              <img
                src={resultSvgUrl}
                alt={`${objectName} SVG`}
                draggable={false}
                className="block max-h-[calc(100dvh-230px)] max-w-full rounded-sm object-contain shadow-md"
              />
            )}

            {resultSvgUrl && sourcePreviewUrl && activeDisplayMode === "split" && (
              <div
                ref={splitBoxRef}
                className="relative inline-block max-h-[calc(100dvh-230px)] max-w-full rounded-sm shadow-md"
              >
                {/* Right side: Vectorized SVG */}
                <img
                  src={resultSvgUrl}
                  alt={`${objectName} SVG`}
                  draggable={false}
                  className="block max-h-[calc(100dvh-230px)] max-w-full object-contain"
                />
                {/* Left side: Original Bitmap clipped at splitPercent */}
                <img
                  src={sourcePreviewUrl}
                  alt={objectName}
                  draggable={false}
                  style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
                  className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                />

                {/* Corner labels */}
                <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                  {t("image_editor_vec_mode_original")}
                </span>
                <span className="pointer-events-none absolute right-2 top-2 rounded-full bg-[var(--md-primary)]/90 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                  {t("image_editor_vec_mode_svg")}
                </span>

                {/* Interactive draggable vertical split curtain */}
                <div
                  role="slider"
                  aria-label={t("image_editor_vec_mode_split")}
                  aria-valuemin={2}
                  aria-valuemax={98}
                  aria-valuenow={splitPercent}
                  tabIndex={0}
                  data-testid="vectorizer-split-handle"
                  onPointerDown={handleSplitPointerDown}
                  onPointerMove={handleSplitPointerMove}
                  onPointerUp={handleSplitPointerUp}
                  onPointerCancel={handleSplitPointerUp}
                  onLostPointerCapture={handleSplitPointerUp}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const step = event.shiftKey ? 10 : 2;
                    setSplitPercent((value) => Math.min(98, Math.max(2, value + (event.key === "ArrowLeft" ? -step : step))));
                  }}
                  style={{ left: `${splitPercent}%` }}
                  className="absolute inset-y-0 z-20 -ml-3 flex w-6 cursor-ew-resize items-center justify-center touch-none"
                >
                  <div className="h-full w-0.5 bg-white shadow-[0_0_4px_rgba(0,0,0,0.7)]" />
                  <div
                    className={`absolute flex size-7 items-center justify-center rounded-full border-2 border-white bg-[var(--md-primary)] text-white shadow-lg transition-transform ${
                      isDraggingSplit ? "scale-110" : "hover:scale-105"
                    }`}
                  >
                    <ArrowsRightLeftIcon className="size-3.5" />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Subtle bottom gesture hint */}
          {activeDisplayMode === "split" && <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/60 px-2.5 py-0.5 text-[10px] text-white/90 backdrop-blur-xs">
            {t("image_editor_vec_drag_split_hint")}
          </div>}
        </div>
      </section>

      {/* Single Unified Right Column: Presets + Basic + Stroke + Collapsible Advanced + Fixed Footer */}
      <aside className="studio-inspector">
        {isSvg ? <>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 text-xs">
            <Slider label={t("image_editor_vec_raster_size")} value={bitmapLongEdge} min={128} max={4096}
              step={128} onChange={setBitmapLongEdge} />
            <Slider label={t("image_editor_vec_raster_colors")} value={bitmapColors} min={2} max={64}
              step={1} onChange={setBitmapColors} />
            {pendingBitmap && <div role="alert" className="rounded-lg border border-[var(--warning-text)] p-2">
              <p>{t("image_editor_vec_confirm_bitmap")}</p>
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" variant="ghost" label={t("cancel")} onClick={() => setPendingBitmap(null)} />
                <Button size="sm" label={t(pendingBitmap === "restore" ? "image_editor_vec_restore_bitmap" : "image_editor_vec_quantize_bitmap")}
                  onClick={() => void replaceWithBitmap(pendingBitmap, true)} />
              </div>
            </div>}
            {actionError && <p role="alert" className="text-[var(--error-text)]">{actionError}</p>}
            {actionSuccess && <p role="status">{actionSuccess}</p>}
          </div>
          <div className="studio-inspector-footer flex flex-col gap-2 p-3">
            <Button size="sm" label={t("image_editor_vec_restore_bitmap")} data-testid="vectorizer-restore-bitmap-btn"
              disabled={!objectId || replacing || Boolean(batchProgress)} onClick={() => void replaceWithBitmap("restore")} />
            <Button size="sm" label={t("image_editor_vec_quantize_bitmap")} data-testid="vectorizer-quantize-bitmap-btn"
              disabled={!objectId || replacing || Boolean(batchProgress)} onClick={() => void replaceWithBitmap("quantize")} />
            <Button size="sm" label={t("vec.download_svg")} data-testid="vectorizer-download-svg-btn"
              leadingIcon={<ArrowDownTrayIcon className="size-3.5" />} onClick={handleDownloadSvg} />
            {batchButton}
          </div>
        </> : <>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3 text-xs">
          {hasUnappliedPixelDraft && (
            <div
              data-testid="vectorizer-pixel-draft-notice"
              className="flex flex-col gap-1.5 rounded-xl border border-[var(--warning-text)] bg-[var(--warning-soft)] p-2.5 text-[11px]"
            >
              <div className="flex items-start gap-1.5 font-medium text-[var(--warning-text)]">
                <ExclamationTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>{t("image_editor_vec_unapplied_pixel_draft")}</span>
              </div>
              <Button
                size="sm"
                variant="tonal"
                label={t("image_editor_draft_switch_apply")}
                onClick={() => void onApplyPixelDraftFirst()}
              />
            </div>
          )}

          {/* Style Presets */}
          <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--studio-text)]">
                {t("image_editor_vec_presets_heading")}
              </span>
              <button
                type="button"
                data-testid="vectorizer-reset-params-btn"
                onClick={() => resetParams(projectId)}
                className="text-[11px] text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
              >
                {t("image_editor_vec_reset_params")}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "flat", labelKey: "image_editor_vec_preset_flat" },
                  { id: "detail", labelKey: "image_editor_vec_preset_detail" },
                  { id: "gradient", labelKey: "image_editor_vec_preset_gradient" },
                ] as const satisfies readonly { id: VectorizerStylePresetId; labelKey: string }[]
              ).map((preset) => {
                const active = isPresetActive(params, preset.id);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`vectorizer-preset-${preset.id}`}
                    aria-pressed={active}
                    onClick={() => applyStylePreset(projectId, preset.id)}
                    className={`rounded-lg border px-2 py-1.5 text-center text-[11px] font-medium transition-colors ${
                      active
                        ? "border-[var(--md-primary)] bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                        : "border-[var(--studio-line)] bg-[var(--studio-panel)] text-[var(--studio-text)] hover:bg-[var(--studio-selected)]"
                    }`}
                  >
                    {t(preset.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Core 4 Controls */}
          <div className="flex flex-col gap-3 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5">
            <div className="font-semibold text-[var(--studio-text)]">
              {t("vec.basic_params")}
            </div>

            {/* 1. Color Mode Toggle + Slider */}
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                {t("vec.color_mode")}
              </span>
              <div
                role="group"
                aria-label={t("vec.color_mode")}
                className="grid grid-cols-2 rounded-lg bg-[var(--md-surface-container)] p-0.5"
              >
                {(
                  [
                    { id: "auto", labelKey: "vec.color_mode_auto" },
                    { id: "fixed", labelKey: "vec.color_mode_fixed" },
                  ] as const
                ).map((mode) => {
                  const active = params.color_mode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      data-testid={`vectorizer-color-mode-${mode.id}`}
                      aria-pressed={active}
                      onClick={() => setParam(projectId, "color_mode", mode.id)}
                      className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--studio-panel)] text-[var(--studio-text)] shadow-xs"
                          : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
                      }`}
                    >
                      {t(mode.labelKey)}
                    </button>
                  );
                })}
              </div>
              {params.color_mode === "auto" ? (
                <Slider
                  label={t("vec.color_delta_e")}
                  tooltip={t("vec.hint_color_delta_e")}
                  value={params.color_delta_e}
                  min={2}
                  max={35}
                  step={0.5}
                  displayDecimals={1}
                  unit="ΔE"
                  data-testid="vectorizer-color-delta-e-slider"
                  onChange={(v) => setParam(projectId, "color_delta_e", v)}
                />
              ) : (
                <Slider
                  label={t("vec.num_colors")}
                  tooltip={t("vec.hint_num_colors_fixed")}
                  value={params.num_colors}
                  min={2}
                  max={64}
                  step={1}
                  data-testid="vectorizer-num-colors-slider"
                  onChange={(v) => setParam(projectId, "num_colors", v)}
                />
              )}
            </div>

            {/* 2. Detail Fidelity (0% - 100%) */}
            <Slider
              label={t("vec.detail_fidelity")}
              tooltip={t("vec.hint_detail_fidelity")}
              value={Math.round(params.detail_level * 100)}
              min={0}
              max={100}
              step={1}
              unit="%"
              data-testid="vectorizer-detail-level-slider"
              onChange={(v) =>
                setParam(projectId, "detail_level", Number((v / 100).toFixed(2)))
              }
            />

            {/* 3. Edge Smoothness (0% - 100%) */}
            <Slider
              label={t("vec.edge_smoothness")}
              tooltip={t("vec.hint_edge_smoothness")}
              value={Math.round(params.smoothness * 100)}
              min={0}
              max={100}
              step={1}
              unit="%"
              data-testid="vectorizer-smoothness-slider"
              onChange={(v) =>
                setParam(projectId, "smoothness", Number((v / 100).toFixed(2)))
              }
            />

            {/* 4. Denoise + Remove Solid Background */}
            <div className="flex flex-col gap-2 border-t border-[var(--studio-line)] pt-2.5">
              <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                {t("vec.denoise")}
              </span>
              <div
                role="group"
                aria-label={t("vec.denoise")}
                className="grid grid-cols-4 rounded-lg bg-[var(--md-surface-container)] p-0.5"
              >
                {DENOISE_OPTIONS.map((opt) => {
                  const active = params.denoise === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`vectorizer-denoise-${opt.value}`}
                      aria-pressed={active}
                      onClick={() => setParam(projectId, "denoise", opt.value)}
                      className={`rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--studio-panel)] text-[var(--studio-text)] shadow-xs"
                          : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
                      }`}
                    >
                      {t(opt.labelKey)}
                    </button>
                  );
                })}
              </div>

              <Checkbox
                appearance="checkbox"
                label={t("vec.remove_background")}
                tooltip={t("vec.hint_remove_background")}
                checked={params.remove_background}
                onChange={(v) => setParam(projectId, "remove_background", v)}
              />
              {params.remove_background && (
                <Slider
                  label={t("vec.background_tolerance")}
                  tooltip={t("vec.hint_background_tolerance")}
                  value={params.background_tolerance}
                  min={2}
                  max={40}
                  step={0.5}
                  displayDecimals={1}
                  unit="ΔE"
                  data-testid="vectorizer-background-tolerance-slider"
                  onChange={(v) => setParam(projectId, "background_tolerance", v)}
                />
              )}
            </div>
          </div>

          {/* Collapsible Advanced Tweaks (ONLY 4 clear parameters) */}
          <details
            open={advancedOpen}
            onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
            data-testid="vectorizer-advanced-details"
            className="rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5"
          >
            <summary className="cursor-pointer select-none text-[11px] font-semibold text-[var(--studio-text)]">
              {t("vec.advanced_params")}
            </summary>
            <div className="mt-2.5 flex flex-col gap-3">
              {/* 1. min_region_area: Auto vs Custom */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                    {t("vec.min_region_area_px")}
                  </span>
                  <Switch
                    checked={params.min_region_area === null}
                    onChange={(isAuto) =>
                      setParam(projectId, "min_region_area", isAuto ? null : 40)
                    }
                    checkedLabel={t("vec.auto")}
                    uncheckedLabel={t("vec.custom")}
                    ariaLabel={t("vec.min_region_area_px")}
                  />
                </div>
                {params.min_region_area !== null && (
                  <Slider
                    label={t("vec.min_region_area_px")}
                    value={params.min_region_area}
                    min={2}
                    max={500}
                    step={1}
                    unit="px²"
                    onChange={(v) => setParam(projectId, "min_region_area", v)}
                  />
                )}
              </div>

              {/* 2. curve_fit_error: Auto vs Custom */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                    {t("vec.curve_fit_error_px")}
                  </span>
                  <Switch
                    checked={params.curve_fit_error === null}
                    onChange={(isAuto) =>
                      setParam(projectId, "curve_fit_error", isAuto ? null : 0.6)
                    }
                    checkedLabel={t("vec.auto")}
                    uncheckedLabel={t("vec.custom")}
                    ariaLabel={t("vec.curve_fit_error_px")}
                  />
                </div>
                {params.curve_fit_error !== null && (
                  <Slider
                    label={t("vec.curve_fit_error_px")}
                    value={params.curve_fit_error}
                    min={0.1}
                    max={3.0}
                    step={0.05}
                    displayDecimals={2}
                    unit="px"
                    onChange={(v) => setParam(projectId, "curve_fit_error", v)}
                  />
                )}
              </div>

              {/* 3. max_working_pixels */}
              <Dropdown
                label={t("vec.max_working_resolution")}
                value={String(params.max_working_pixels)}
                options={resolutionDropdownOptions}
                onChange={(v) => setParam(projectId, "max_working_pixels", Number(v))}
              />

              {/* 4. anti_seam_stroke */}
              <div className="flex flex-col gap-1">
                <Checkbox
                  appearance="checkbox"
                  label={t("vec.anti_seam_stroke")}
                  checked={params.anti_seam_stroke}
                  onChange={(v) => setParam(projectId, "anti_seam_stroke", v)}
                />
                <p className="px-1 text-[11px] leading-relaxed text-[var(--studio-muted)]">
                  {t("vec.anti_seam_stroke_note")}
                </p>
              </div>
            </div>
          </details>

          {/* Extracted Palette Swatches */}
          {draft.result && draft.result.palette.length > 0 && (
            <div
              data-testid="vectorizer-palette-card"
              className="flex flex-col gap-2 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5"
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[var(--studio-text)]">
                  {t("vec.palette_preview")}
                </span>
                <span className="font-mono text-[var(--studio-muted)]">
                  {draft.result.palette.length}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {draft.result.palette.slice(0, 24).map((hex, i) => (
                  <span
                    key={`${hex}-${i}`}
                    title={hex}
                    className="size-4 rounded-sm border border-[var(--studio-line)]"
                    style={{ backgroundColor: hex }}
                  />
                ))}
                {draft.result.palette.length > 24 && (
                  <span className="text-[11px] text-[var(--studio-muted)]">
                    +{draft.result.palette.length - 24}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Fixed Bottom Action Footer */}
        <div className="relative flex flex-none flex-col gap-2 border-t border-[var(--studio-line)] bg-[var(--studio-panel)] p-2.5">
          {confirmPopoverOpen && (
            <div
              ref={popoverRef}
              role="dialog"
              aria-label={t("image_editor_vec_replace_confirm_title")}
              data-testid="vectorizer-replace-confirm-popover"
              className="absolute bottom-full right-2.5 z-30 mb-2 w-72 rounded-2xl border border-[var(--warning-text)] bg-[var(--studio-panel)] p-3 shadow-xl"
            >
              <div className="flex items-start gap-2 text-xs">
                <ExclamationTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--warning-text)]" />
                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-[var(--studio-text)]">
                    {t("image_editor_vec_replace_confirm_title")}
                  </span>
                  <span className="text-[11px] leading-relaxed text-[var(--studio-muted)]">
                    {t("image_editor_vec_replace_confirm_body")}
                  </span>
                </div>
              </div>
              <div className="mt-2.5 flex justify-end gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="vectorizer-replace-confirm-cancel"
                  label={t("cancel")}
                  onClick={() => setConfirmPopoverOpen(false)}
                />
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="vectorizer-replace-confirm-ok"
                  loading={replacing}
                  label={t("image_editor_vec_replace_svg_btn")}
                  onClick={() => void executeReplace(true)}
                />
              </div>
            </div>
          )}

          <Button
            size="sm"
            variant={draft.isProcessing ? "ghost" : "tonal"}
            data-testid="vectorizer-convert-btn"
            disabled={Boolean(batchProgress)}
            className="w-full"
            label={
              draft.isProcessing
                ? t("vec.cancel")
                : hasResult
                  ? t("image_editor_vec_reconvert_btn")
                  : t("vec.convert")
            }
            onClick={handleConvertClick}
          />
          {batchButton}

          <Button
            size="sm"
            variant="primary"
            data-testid="vectorizer-replace-svg-btn"
            className="w-full"
            leadingIcon={<CheckIcon className="size-4" />}
            loading={replacing}
            disabled={!hasResult || isResultStale || !objectId || draft.isProcessing || replacing || Boolean(batchProgress)}
            label={t("image_editor_vec_replace_svg_btn")}
            onClick={handleReplaceButtonClick}
          />

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              size="sm"
              data-testid="vectorizer-save-new-object-btn"
              leadingIcon={<DocumentDuplicateIcon className="size-3.5" />}
              loading={savingNew}
              disabled={!hasResult || isResultStale || draft.isProcessing || savingNew || Boolean(batchProgress)}
              label={t("image_editor_vec_save_new_btn")}
              onClick={() => void handleSaveAsNewObject()}
            />
            <Button
              size="sm"
              data-testid="vectorizer-download-svg-btn"
              leadingIcon={<ArrowDownTrayIcon className="size-3.5" />}
              disabled={!hasResult || isResultStale || draft.isProcessing}
              label={t("vec.download_svg")}
              onClick={handleDownloadSvg}
            />
          </div>
        </div>
        </>}
      </aside>
    </div>
  );
}
