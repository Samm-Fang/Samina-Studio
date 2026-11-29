import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowsRightLeftIcon,
  CheckIcon,
  DocumentDuplicateIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  SparklesIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import Button from "../components/ui/Button";
import Slider from "../components/ui/Slider";
import Switch from "../components/ui/Switch";
import Checkbox from "../components/ui/Checkbox";
import {
  createEmptyVectorizerDraft,
  makeVectorizerDraftKey,
  useImageEditorVectorizerStore,
  type VectorizerStylePresetId,
} from "./imageEditorVectorizerStore";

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
  const setParam = useImageEditorVectorizerStore((s) => s.setParam);
  const applyStylePreset = useImageEditorVectorizerStore((s) => s.applyStylePreset);
  const resetParams = useImageEditorVectorizerStore((s) => s.resetParams);
  const submit = useImageEditorVectorizerStore((s) => s.submit);
  const cancel = useImageEditorVectorizerStore((s) => s.cancel);
  const clearDraft = useImageEditorVectorizerStore((s) => s.clearDraft);

  const [compareMode, setCompareMode] = useState<CompareViewMode>("split");
  const [splitPercent, setSplitPercent] = useState(50);
  const [sourcePreviewUrl, setSourcePreviewUrl] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [savingNew, setSavingNew] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [confirmPopoverOpen, setConfirmPopoverOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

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

  // Check live converter edits too so we never silently drop uncaptured local edits
  const regionReplacementCount = useConverterStore((s) => s.regionReplacementCount);
  const recipeOverridesCount = useConverterStore((s) => s.recipe_overrides.length);
  const selectedPixelCount = useConverterStore(
    (s) => s.selectionDocument?.selected_pixel_count ?? 0,
  );
  const effectiveHasLocalEdits =
    hasLocalEdits ||
    regionReplacementCount > 0 ||
    recipeOverridesCount > 0 ||
    selectedPixelCount > 0;

  useEffect(() => {
    if (!workingFile) {
      setSourcePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(workingFile);
    setSourcePreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [workingFile]);

  useEffect(() => {
    setConfirmPopoverOpen(false);
    setActionError(null);
    setActionSuccess(null);
    setZoomScale(1);
    setPanOffset({ x: 0, y: 0 });
  }, [draftKey]);

  const hasResult = Boolean(draft.svgText && draft.svgObjectUrl);
  const isResultStale =
    hasResult &&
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
    void submit(draftKey, workingFile, workingAssetId).then(() => {
      setCompareMode("split");
    });
  }, [cancel, draft.isProcessing, draftKey, isSvg, submit, workingAssetId, workingFile]);

  const buildSvgFile = useCallback((): File | null => {
    if (!draft.svgText) return null;
    const stem = (objectName || workingFile?.name || "vectorized").replace(/\.[^/.]+$/, "");
    return new File([draft.svgText], `${stem}.svg`, { type: "image/svg+xml" });
  }, [draft.svgText, objectName, workingFile?.name]);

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
    [buildSvgFile, clearDraft, draftKey, objectId, onReplacedWithSvg, t, workspace],
  );

  const handleReplaceButtonClick = useCallback(() => {
    if (!objectId || !hasResult || replacing) return;
    if (effectiveHasLocalEdits) {
      setConfirmPopoverOpen(true);
      return;
    }
    void executeReplace(false);
  }, [effectiveHasLocalEdits, executeReplace, hasResult, objectId, replacing]);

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
    URL.revokeObjectURL(url);
  }, [buildSvgFile]);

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

  if (isSvg) {
    return (
      <div
        data-testid="image-editor-vectorizer-view"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <div className="flex max-w-md flex-col items-center gap-2 rounded-2xl border border-[var(--studio-line)] bg-[var(--studio-panel)] p-5">
          <SparklesIcon className="size-6 text-[var(--md-primary)]" />
          <h3 className="text-sm font-semibold text-[var(--studio-text)]">
            {t("image_editor_vec_already_svg_title")}
          </h3>
          <p className="text-xs text-[var(--studio-muted)]">
            {t("image_editor_vec_already_svg_body")}
          </p>
          {actionSuccess && (
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              {actionSuccess}
            </p>
          )}
          <Button
            size="sm"
            variant="tonal"
            data-testid="vectorizer-import-new-bitmap-btn"
            label={t("image_editor_vec_import_new_bitmap")}
            onClick={onImportClick}
          />
        </div>
      </div>
    );
  }

  const isDetailEnabled = draft.params.detail_level >= 0;
  const activeDisplayMode: CompareViewMode = hasResult ? compareMode : "original";

  return (
    <div
      data-testid="image-editor-vectorizer-view"
      className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(296px,25vw,350px)] grid-rows-[minmax(0,1fr)] overflow-hidden"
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
                  disabled={item.id !== "original" && !hasResult}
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

            {hasResult && draft.svgObjectUrl && activeDisplayMode === "svg" && (
              <img
                src={draft.svgObjectUrl}
                alt={`${objectName} SVG`}
                draggable={false}
                className="block max-h-[calc(100dvh-230px)] max-w-full rounded-sm object-contain shadow-md"
              />
            )}

            {hasResult && draft.svgObjectUrl && sourcePreviewUrl && activeDisplayMode === "split" && (
              <div
                ref={splitBoxRef}
                className="relative inline-block max-h-[calc(100dvh-230px)] max-w-full rounded-sm shadow-md"
              >
                {/* Right side: Vectorized SVG */}
                <img
                  src={draft.svgObjectUrl}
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
                  data-testid="vectorizer-split-handle"
                  onPointerDown={handleSplitPointerDown}
                  onPointerMove={handleSplitPointerMove}
                  onPointerUp={handleSplitPointerUp}
                  onPointerCancel={handleSplitPointerUp}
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
          <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/60 px-2.5 py-0.5 text-[10px] text-white/90 backdrop-blur-xs">
            {t("image_editor_vec_drag_split_hint")}
          </div>
        </div>
      </section>

      {/* Single Unified Right Column: Presets + Basic + Stroke + Collapsible Advanced + Fixed Footer */}
      <aside className="studio-inspector">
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
                onClick={() => resetParams(draftKey)}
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
                  { id: "lineart", labelKey: "image_editor_vec_preset_lineart" },
                ] as const satisfies readonly { id: VectorizerStylePresetId; labelKey: string }[]
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`vectorizer-preset-${preset.id}`}
                  onClick={() => applyStylePreset(draftKey, preset.id)}
                  className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-panel)] px-2 py-1.5 text-center text-[11px] font-medium text-[var(--studio-text)] transition-colors hover:bg-[var(--studio-selected)]"
                >
                  {t(preset.labelKey)}
                </button>
              ))}
            </div>
          </div>

          {/* Basic Params */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5">
            <div className="font-semibold text-[var(--studio-text)]">
              {t("vec.basic_params")}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                {t("vec.num_colors")}
              </span>
              <Switch
                checked={draft.params.num_colors === 0}
                onChange={(v) => setParam(draftKey, "num_colors", v ? 0 : 16)}
                checkedLabel={t("vec.num_colors_auto")}
                uncheckedLabel={t("vec.num_colors_manual")}
              />
            </div>
            {draft.params.num_colors > 0 && (
              <Slider
                label={t("vec.num_colors")}
                value={draft.params.num_colors}
                min={2}
                max={256}
                step={1}
                onChange={(v) => setParam(draftKey, "num_colors", v)}
              />
            )}

            <Slider
              label={t("vec.smoothness")}
              value={draft.params.smoothness}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => setParam(draftKey, "smoothness", v)}
            />

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                {t("vec.detail_level")}
              </span>
              <Switch
                checked={isDetailEnabled}
                onChange={(v) => setParam(draftKey, "detail_level", v ? 0.5 : -1)}
                checkedLabel={t("vec.detail_level_on")}
                uncheckedLabel={t("vec.detail_level_off")}
              />
            </div>
            {isDetailEnabled && (
              <Slider
                label={t("vec.detail_level")}
                value={draft.params.detail_level}
                min={0}
                max={1}
                step={0.01}
                onChange={(v) => setParam(draftKey, "detail_level", v)}
              />
            )}
          </div>

          {/* Stroke & Coverage */}
          <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5">
            <Checkbox
              label={t("vec.svg_enable_stroke")}
              checked={draft.params.svg_enable_stroke}
              onChange={(v) => setParam(draftKey, "svg_enable_stroke", v)}
            />
            {draft.params.svg_enable_stroke && (
              <Slider
                label={t("vec.svg_stroke_width")}
                value={draft.params.svg_stroke_width}
                min={0.1}
                max={2.0}
                step={0.05}
                onChange={(v) => setParam(draftKey, "svg_stroke_width", v)}
              />
            )}
            <Checkbox
              label={t("vec.enable_coverage_fix")}
              checked={draft.params.enable_coverage_fix}
              onChange={(v) => setParam(draftKey, "enable_coverage_fix", v)}
            />
          </div>

          {/* Collapsible Advanced Params (merged in the same single column) */}
          <details
            open={advancedOpen}
            onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
            data-testid="vectorizer-advanced-details"
            className="rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5"
          >
            <summary className="cursor-pointer select-none text-[11px] font-semibold text-[var(--studio-text)]">
              {t("vec.advanced_params")}
            </summary>
            <div className="mt-2.5 flex flex-col gap-2">
              <Slider
                label={t("vec.curve_fit_error")}
                value={draft.params.curve_fit_error}
                min={0.1}
                max={3.0}
                step={0.05}
                onChange={(v) => setParam(draftKey, "curve_fit_error", v)}
              />
              <Slider
                label={t("vec.contour_simplify")}
                value={draft.params.contour_simplify}
                min={0.05}
                max={2.0}
                step={0.05}
                onChange={(v) => setParam(draftKey, "contour_simplify", v)}
              />
              <Slider
                label={t("vec.min_region_area")}
                value={draft.params.min_region_area}
                min={1}
                max={500}
                step={1}
                onChange={(v) => setParam(draftKey, "min_region_area", v)}
              />
              <Slider
                label={t("vec.min_hole_area")}
                value={draft.params.min_hole_area}
                min={1}
                max={100}
                step={1}
                onChange={(v) => setParam(draftKey, "min_hole_area", v)}
              />
              <Slider
                label={t("vec.edge_sensitivity")}
                value={draft.params.edge_sensitivity}
                min={0.1}
                max={1.0}
                step={0.05}
                onChange={(v) => setParam(draftKey, "edge_sensitivity", v)}
              />
              <Checkbox
                label={t("vec.enable_antialias_detect")}
                checked={draft.params.enable_antialias_detect}
                onChange={(v) => setParam(draftKey, "enable_antialias_detect", v)}
              />
            </div>
          </details>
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

          <Button
            size="sm"
            variant="primary"
            data-testid="vectorizer-replace-svg-btn"
            className="w-full"
            leadingIcon={<CheckIcon className="size-4" />}
            loading={replacing}
            disabled={!hasResult || !objectId || draft.isProcessing || replacing}
            label={t("image_editor_vec_replace_svg_btn")}
            onClick={handleReplaceButtonClick}
          />

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              size="sm"
              data-testid="vectorizer-save-new-object-btn"
              leadingIcon={<DocumentDuplicateIcon className="size-3.5" />}
              loading={savingNew}
              disabled={!hasResult || draft.isProcessing || savingNew}
              label={t("image_editor_vec_save_new_btn")}
              onClick={() => void handleSaveAsNewObject()}
            />
            <Button
              size="sm"
              data-testid="vectorizer-download-svg-btn"
              leadingIcon={<ArrowDownTrayIcon className="size-3.5" />}
              disabled={!hasResult || draft.isProcessing}
              label={t("vec.download_svg")}
              onClick={handleDownloadSvg}
            />
          </div>
        </div>
      </aside>
    </div>
  );
}
