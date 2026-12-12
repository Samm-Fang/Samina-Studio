import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Image as PhotoIcon,
  Palette as SwatchIcon,
  Plus as PlusIcon,
  RefreshCw as ArrowPathIcon,
} from "lucide-react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { listGradientCardMaterials } from "../api/extractor";
import type { SavedMaterialLibraryItem } from "../api/types";
import Button from "../components/ui/Button";
import MaterialPickerDialog from "../components/ui/MaterialPickerDialog";
import { cx, workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import type { ObjectDocument, SourceAsset } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import {
  hasImageEditAdjustments,
  imageEditorDraftStore,
  makeImageEditorDraftKey,
} from "./imageEditorProcessor";
import {
  makeVectorizerDraftKey,
  useImageEditorVectorizerStore,
} from "./imageEditorVectorizerStore";

export interface ImageEditorObjectSidebarProps {
  projectId: string;
  objects: readonly ObjectDocument[];
  sources: readonly SourceAsset[];
  activeObjectId: string | null;
  busy: boolean;
  onSelectObject: (objectId: string) => void;
  onImportClick: () => void;
}

interface ThumbnailItemProps {
  object: ObjectDocument;
  source: SourceAsset | null;
  file: File | null;
  active: boolean;
  busy: boolean;
  hasPixelDraft: boolean;
  hasVectorResult: boolean;
  onSelect: () => void;
}

function ObjectThumbnailCard({
  object,
  source,
  file,
  active,
  busy,
  hasPixelDraft,
  hasVectorResult,
  onSelect,
}: ThumbnailItemProps) {
  const { t } = useI18n();
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setThumbUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setThumbUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const kindLabel =
    source?.kind === "svg"
      ? "SVG"
      : source?.mimeType.split("/").at(-1)?.toUpperCase() ?? "IMG";
  const dimsLabel =
    source && source.width > 0 && source.height > 0
      ? `${source.width}×${source.height}`
      : null;

  return (
    <button
      type="button"
      disabled={busy}
      aria-pressed={active}
      data-testid={`image-editor-object-card-${object.id}`}
      onClick={onSelect}
      className={cx(
        "group flex w-full flex-col gap-1.5 rounded-xl border p-2 text-left transition-all",
        active
          ? "border-[color-mix(in_srgb,var(--md-pink-accent)_60%,transparent)] bg-[var(--studio-selected)] text-[var(--studio-selected-text)] shadow-xs"
          : "border-[var(--studio-line)] bg-[var(--studio-surface)] text-[var(--studio-text)] hover:border-[var(--md-outline)] hover:bg-[color-mix(in_srgb,var(--studio-selected)_36%,transparent)]",
        busy && "opacity-60",
      )}
    >
      {/* Checkerboard thumbnail */}
      <div
        className="relative flex h-24 w-full items-center justify-center overflow-hidden rounded-lg border border-[var(--studio-line)]"
        style={{
          backgroundImage:
            "repeating-conic-gradient(var(--studio-surface) 0% 25%, var(--studio-line) 0% 50%)",
          backgroundSize: "12px 12px",
        }}
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={object.name}
            draggable={false}
            loading="lazy"
            className="max-h-full max-w-full object-contain p-1 transition-transform duration-150 group-hover:scale-[1.03]"
          />
        ) : (
          <PhotoIcon className="size-6 text-[var(--studio-muted)]" />
        )}

        {/* Format badge */}
        <span
          className={cx(
            "absolute left-1.5 top-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-semibold leading-none backdrop-blur-xs",
            source?.kind === "svg"
              ? "bg-[color-mix(in_srgb,var(--md-primary)_88%,transparent)] text-white"
              : "bg-[color-mix(in_srgb,var(--studio-panel)_88%,transparent)] text-[var(--studio-text)]",
          )}
        >
          {kindLabel}
        </span>

        {/* Draft status dot */}
        {(hasPixelDraft || hasVectorResult) && (
          <span
            title={
              hasPixelDraft
                ? t("image_editor_sidebar_has_draft")
                : t("image_editor_sidebar_has_vector")
            }
            className="absolute right-1.5 top-1.5 size-2.5 rounded-full bg-[var(--md-primary)] ring-2 ring-[var(--studio-panel)]"
          />
        )}
      </div>

      {/* Caption row */}
      <div className="flex min-w-0 flex-col gap-0.5 px-0.5">
        <span className="truncate text-xs font-medium leading-tight" title={object.name}>
          {object.name}
        </span>
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--studio-muted)]">
          <span className="tabular-nums">{dimsLabel ?? "—"}</span>
          <span className="truncate">
            {t(object.placement === "plate" ? "project_on_plate" : "project_pending")}
          </span>
        </div>
      </div>
    </button>
  );
}

export default function ImageEditorObjectSidebar({
  projectId,
  objects,
  sources,
  activeObjectId,
  busy,
  onSelectObject,
  onImportClick,
}: ImageEditorObjectSidebarProps) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const pixelDrafts = useStore(imageEditorDraftStore, (s) => s.drafts);
  const vectorDrafts = useImageEditorVectorizerStore((s) => s.drafts);

  const {
    sourceVersion,
    lutName,
    lutList,
    selectedLutInfo,
    selectedMaterialDirNames,
    converterLoading,
    sessionId,
    setSourceVersion,
    setLutName,
    setSelectedMaterialDirNames,
    fetchLutList,
    submitPreview,
  } = useConverterStore(
    useShallow((s) => ({
      sourceVersion: s.source_version,
      lutName: s.lut_name,
      lutList: s.lutList,
      selectedLutInfo: s.selectedLutInfo,
      selectedMaterialDirNames: s.selectedMaterialDirNames,
      converterLoading: s.isLoading,
      sessionId: s.sessionId,
      setSourceVersion: s.setSourceVersion,
      setLutName: s.setLutName,
      setSelectedMaterialDirNames: s.setSelectedMaterialDirNames,
      fetchLutList: s.fetchLutList,
      submitPreview: s.submitPreview,
    })),
  );

  const [materialPickerOpen, setMaterialPickerOpen] = useState(false);
  const [materials, setMaterials] = useState<SavedMaterialLibraryItem[]>([]);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [materialsError, setMaterialsError] = useState(false);

  // Ensure LUT list is populated when sidebar mounts
  useEffect(() => {
    if (lutList.length === 0) {
      void fetchLutList();
    }
  }, [fetchLutList, lutList.length]);

  const loadMaterials = useCallback(() => {
    setMaterialsLoading(true);
    setMaterialsError(false);
    void listGradientCardMaterials()
      .then((res) => {
        setMaterials(res.materials ?? []);
      })
      .catch(() => {
        setMaterialsError(true);
      })
      .finally(() => {
        setMaterialsLoading(false);
      });
  }, []);

  const handleOpenMaterialPicker = useCallback(() => {
    setMaterialPickerOpen(true);
    if (materials.length === 0 && !materialsLoading) {
      loadMaterials();
    }
  }, [loadMaterials, materials.length, materialsLoading]);

  const uniqueLutList = useMemo(() => Array.from(new Set(lutList)), [lutList]);

  const sourceMap = useMemo(() => {
    const map = new Map<string, SourceAsset>();
    for (const src of sources) map.set(src.id, src);
    return map;
  }, [sources]);

  const onPlate = useMemo(
    () => objects.filter((obj) => obj.placement === "plate"),
    [objects],
  );
  const pending = useMemo(
    () => objects.filter((obj) => obj.placement === "pending"),
    [objects],
  );

  const getObjectFile = (obj: ObjectDocument): File | null => {
    try {
      return workspace.assets.get(obj.workingImage.assetId);
    } catch {
      return null;
    }
  };

  const renderCard = (obj: ObjectDocument) => {
    const pKey = makeImageEditorDraftKey(projectId, obj.id);
    const vKey = makeVectorizerDraftKey(projectId, obj.id);
    const pDraft = pixelDrafts[pKey];
    const vDraft = vectorDrafts[vKey];
    return (
      <ObjectThumbnailCard
        key={obj.id}
        object={obj}
        source={sourceMap.get(obj.sourceId) ?? null}
        file={getObjectFile(obj)}
        active={obj.id === activeObjectId}
        busy={busy}
        hasPixelDraft={Boolean(pDraft && hasImageEditAdjustments(pDraft.current))}
        hasVectorResult={Boolean(vDraft?.svgText)}
        onSelect={() => onSelectObject(obj.id)}
      />
    );
  };

  const materialColorDots = useMemo(() => {
    if (sourceVersion === "material") {
      return selectedMaterialDirNames.map((dirName) => {
        const found = materials.find((m) => m.directory_name === dirName);
        const rgb = found?.display_rgb;
        const hex =
          Array.isArray(rgb) && rgb.length >= 3
            ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
            : null;
        return {
          key: dirName,
          label: found?.material_name || dirName,
          hex,
        };
      });
    }
    return (selectedLutInfo?.palette ?? []).map((entry, idx) => ({
      key: `${entry.color_name ?? entry.color}-${idx}`,
      label: entry.color_name ?? entry.color,
      hex: entry.hex_color ?? null,
    }));
  }, [materials, selectedLutInfo?.palette, selectedMaterialDirNames, sourceVersion]);

  return (
    <aside
      aria-label={t("image_editor_sidebar_heading")}
      data-testid="image-editor-object-sidebar"
      className="flex min-h-0 flex-col border-r border-[var(--studio-line)] bg-[var(--studio-panel)]"
    >
      {/* Header */}
      <div className="flex flex-none items-center justify-between gap-2 border-b border-[var(--studio-line)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <h2 className="truncate text-xs font-semibold text-[var(--studio-text)]">
            {t("image_editor_sidebar_heading")}
          </h2>
          <span className="rounded-full bg-[var(--md-surface-container)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--studio-muted)]">
            {objects.length}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          title={t("project_import_object")}
          aria-label={t("project_import_object")}
          data-testid="image-editor-sidebar-import-btn"
          onClick={onImportClick}
          className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--md-pink)] text-[var(--md-on-pink)] transition-transform hover:opacity-90 active:scale-95 disabled:opacity-45"
        >
          <PlusIcon className="size-3.5" />
        </button>
      </div>

      {/* Scrollable Thumbnail List */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-2.5">
        {objects.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--studio-line)] bg-[var(--studio-surface)] p-4 text-center">
            <PhotoIcon className="size-7 text-[var(--studio-muted)]" />
            <p className="text-[11px] leading-relaxed text-[var(--studio-muted)]">
              {t("image_editor_sidebar_empty")}
            </p>
            <Button
              size="sm"
              variant="tonal"
              leadingIcon={<PlusIcon className="size-3.5" />}
              disabled={busy}
              label={t("project_import_object")}
              onClick={onImportClick}
            />
          </div>
        ) : (
          <>
            {onPlate.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between px-0.5 text-[11px] font-medium text-[var(--studio-muted)]">
                  <span>{t("project_on_plate")}</span>
                  <span className="tabular-nums">{onPlate.length}</span>
                </div>
                <div className="flex flex-col gap-2">{onPlate.map(renderCard)}</div>
              </div>
            )}

            {pending.length > 0 && (
              <div className="space-y-2 border-t border-[var(--studio-line)] pt-2.5">
                <div className="flex items-center justify-between px-0.5 text-[11px] font-medium text-[var(--studio-muted)]">
                  <span>{t("project_pending")}</span>
                  <span className="tabular-nums">{pending.length}</span>
                </div>
                <div className="flex flex-col gap-2">{pending.map(renderCard)}</div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Material / LUT Switcher */}
      <details
        open
        data-testid="image-editor-material-section"
        className="flex-none border-t border-[var(--studio-line)] bg-[var(--studio-panel)] p-2.5 text-xs"
      >
        <summary className="flex cursor-pointer select-none items-center gap-1.5 text-[11px] font-semibold text-[var(--studio-text)]">
          <SwatchIcon className="size-3.5 shrink-0 text-[var(--md-primary)]" />
          <span className="truncate">{t("image_editor_sidebar_materials")}</span>
        </summary>

        <div className="mt-2 flex flex-col gap-2">
          {/* Source version pills */}
          <div className="grid grid-cols-2 gap-1 rounded-full bg-[var(--md-surface-container)] p-0.5 text-[10px]">
            <button
              type="button"
              disabled={busy || converterLoading}
              aria-pressed={sourceVersion !== "material"}
              data-testid="image-editor-source-legacy-btn"
              onClick={() => setSourceVersion("legacy")}
              className={cx(
                "rounded-full px-2 py-1 font-medium transition-colors",
                sourceVersion !== "material"
                  ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                  : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
              )}
            >
              {t("image_editor_sidebar_source_legacy")}
            </button>
            <button
              type="button"
              disabled={busy || converterLoading}
              aria-pressed={sourceVersion === "material"}
              data-testid="image-editor-source-material-btn"
              onClick={() => {
                setSourceVersion("material");
                if (materials.length === 0 && !materialsLoading) loadMaterials();
              }}
              className={cx(
                "rounded-full px-2 py-1 font-medium transition-colors",
                sourceVersion === "material"
                  ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                  : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
              )}
            >
              {t("image_editor_sidebar_source_material")}
            </button>
          </div>

          {sourceVersion === "material" ? (
            <div className="flex flex-col gap-1.5">
              {selectedMaterialDirNames.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {materialColorDots.map((dot) => (
                    <span
                      key={dot.key}
                      title={dot.label}
                      className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--studio-line)] bg-[var(--studio-surface)] px-1.5 py-0.5 text-[10px] text-[var(--studio-text)]"
                    >
                      <span
                        className="size-2 shrink-0 rounded-full ring-1 ring-black/15"
                        style={{ backgroundColor: dot.hex ?? "var(--studio-muted)" }}
                      />
                      <span className="max-w-[90px] truncate">{dot.label}</span>
                    </span>
                  ))}
                </div>
              )}
              <Button
                size="sm"
                variant="tonal"
                className="w-full"
                data-testid="image-editor-pick-materials-btn"
                disabled={busy || converterLoading}
                label={t("image_editor_sidebar_pick_materials")}
                onClick={handleOpenMaterialPicker}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <select
                aria-label={t("image_editor_sidebar_source_legacy")}
                data-testid="image-editor-lut-select"
                value={lutName}
                disabled={busy || converterLoading || uniqueLutList.length === 0}
                onChange={(e) => setLutName(e.target.value)}
                className={cx(
                  workstationInputClass,
                  "!min-h-7 !w-full !rounded-lg !px-2 !py-1 !text-[11px]",
                )}
              >
                {uniqueLutList.length === 0 ? (
                  <option value={lutName}>{lutName || "—"}</option>
                ) : (
                  uniqueLutList.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))
                )}
              </select>
              {materialColorDots.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 px-0.5">
                  {materialColorDots.map((dot) => (
                    <span
                      key={dot.key}
                      title={dot.label}
                      className="size-3 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                      style={{ backgroundColor: dot.hex ?? "var(--studio-muted)" }}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {sessionId && (
            <Button
              size="sm"
              variant="ghost"
              className="w-full"
              data-testid="image-editor-sidebar-rematch-btn"
              leadingIcon={<ArrowPathIcon className={cx("size-3.5", converterLoading && "animate-spin")} />}
              disabled={busy || converterLoading}
              label={t("image_editor_sidebar_rematch")}
              onClick={() => void submitPreview()}
            />
          )}
        </div>
      </details>

      <MaterialPickerDialog
        open={materialPickerOpen}
        materials={materials}
        loading={materialsLoading}
        loadError={materialsError}
        initialSelected={selectedMaterialDirNames}
        onRetry={loadMaterials}
        onCancel={() => setMaterialPickerOpen(false)}
        onConfirm={(selected) => {
          setSelectedMaterialDirNames(selected);
          setMaterialPickerOpen(false);
        }}
      />
    </aside>
  );
}
