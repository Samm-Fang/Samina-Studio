import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import Button from "../components/ui/Button";
import CloseButton from "../components/ui/CloseButton";
import { workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import { isSvgImageFile } from "../utils/imageRotation";

interface LargeFormatTilingDialogProps {
  open: boolean;
  onClose: () => void;
}

function resolveAxisCount(totalMm: number, tileMm: number): number {
  if (!Number.isFinite(totalMm) || totalMm <= 0 || !Number.isFinite(tileMm) || tileMm < 10) {
    return 0;
  }
  let count = Math.max(1, Math.ceil(totalMm / tileMm));
  if (count > 1 && (count - 1) * tileMm >= totalMm) {
    count -= 1;
  }
  return count;
}

export default function LargeFormatTilingDialog({
  open,
  onClose,
}: LargeFormatTilingDialogProps) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const documentSnapshot = useStore(workspace.project, (state) => state.document);
  const selectedObjectId = useStore(
    workspace.project,
    (state) => state.selectedObjectId,
  );
  const workspaceBusy = useStore(workspace.ui, (state) => state.busy);

  const objects = documentSnapshot.objects;
  const plate = documentSnapshot.plate;

  const [sourceObjectId, setSourceObjectId] = useState<string>("");
  const [tileWidthInput, setTileWidthInput] = useState<string>("");
  const [tileHeightInput, setTileHeightInput] = useState<string>("");
  const [totalWidthInput, setTotalWidthInput] = useState<string>("");
  const [totalHeightInput, setTotalHeightInput] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const wasOpenRef = useRef(false);

  const resolvedSource = useMemo(() => {
    if (objects.length === 0) return null;
    return (
      objects.find((obj) => obj.id === sourceObjectId) ??
      objects.find((obj) => obj.id === selectedObjectId) ??
      objects[0]
    );
  }, [objects, sourceObjectId, selectedObjectId]);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const initialObj =
      objects.find((obj) => obj.id === selectedObjectId) ?? objects[0] ?? null;
    setSourceObjectId(initialObj?.id ?? "");
    setTileWidthInput(String(Math.max(10, Math.min(plate.widthMm, 200))));
    setTileHeightInput(String(Math.max(10, Math.min(plate.heightMm, 200))));
    setTotalWidthInput(
      initialObj ? String(Number(initialObj.transform.widthMm.toFixed(3))) : "200",
    );
    setTotalHeightInput(
      initialObj ? String(Number(initialObj.transform.heightMm.toFixed(3))) : "200",
    );
    setSubmitting(false);
  }, [open, objects, selectedObjectId, plate.widthMm, plate.heightMm]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, submitting]);

  const domain = useMemo<"native-svg" | "raster-pixels">(() => {
    if (!resolvedSource) return "raster-pixels";
    if (workspace.assets.has(resolvedSource.workingImage.assetId)) {
      const workingFile = workspace.assets.get(resolvedSource.workingImage.assetId);
      if (isSvgImageFile(workingFile)) {
        return "native-svg";
      }
      return "raster-pixels";
    }
    const sourceMeta = documentSnapshot.sources.find(
      (s) => s.id === resolvedSource.sourceId,
    );
    return sourceMeta?.kind === "svg" ? "native-svg" : "raster-pixels";
  }, [resolvedSource, workspace.assets, documentSnapshot.sources]);

  if (!open) return null;

  const tileWidthMm = Number(tileWidthInput);
  const tileHeightMm = Number(tileHeightInput);
  const totalWidthMm = Number(totalWidthInput);
  const totalHeightMm = Number(totalHeightInput);

  const dimsValid =
    Boolean(resolvedSource) &&
    Number.isFinite(tileWidthMm) &&
    tileWidthMm >= 10 &&
    Number.isFinite(tileHeightMm) &&
    tileHeightMm >= 10 &&
    Number.isFinite(totalWidthMm) &&
    totalWidthMm > 0 &&
    Number.isFinite(totalHeightMm) &&
    totalHeightMm > 0;

  const cols = dimsValid ? resolveAxisCount(totalWidthMm, tileWidthMm) : 0;
  const rows = dimsValid ? resolveAxisCount(totalHeightMm, tileHeightMm) : 0;
  const totalTiles = cols * rows;

  const isDisabled = submitting || workspaceBusy;
  const confirmDisabled = isDisabled || !dimsValid;

  const handleSelectSourceObject = (nextId: string) => {
    setSourceObjectId(nextId);
    const nextObj = objects.find((obj) => obj.id === nextId);
    if (nextObj) {
      setTotalWidthInput(String(Number(nextObj.transform.widthMm.toFixed(3))));
      setTotalHeightInput(String(Number(nextObj.transform.heightMm.toFixed(3))));
    }
  };

  const handleConfirm = async () => {
    if (confirmDisabled || !resolvedSource) return;
    setSubmitting(true);
    try {
      const result = await workspace.splitObjectIntoLargeFormatTiles(
        resolvedSource.id,
        {
          tileWidthMm,
          tileHeightMm,
          totalWidthMm,
          totalHeightMm,
        },
      );
      if (result) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="samina-dialog-root fixed inset-0 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ background: "var(--surface-scrim)" }}
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("large_format_tiling_title")}
        data-testid="large-format-tiling-dialog"
        className="relative flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          borderColor: "var(--surface-outline)",
          background: "var(--surface-panel-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {t("large_format_tiling_title")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              {t("large_format_tiling_subtitle")}
            </p>
          </div>
          <CloseButton
            label={t("large_format_tiling_cancel")}
            onClick={onClose}
            disabled={submitting}
          />
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4">
          <div className="space-y-1.5">
            <label
              htmlFor="tiling-source-object-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              {t("large_format_tiling_source_object")}
            </label>
            <select
              id="tiling-source-object-select"
              data-testid="tiling-source-object-select"
              value={resolvedSource?.id ?? ""}
              onChange={(e) => handleSelectSourceObject(e.currentTarget.value)}
              disabled={isDisabled || objects.length === 0}
              className={workstationInputClass}
            >
              {objects.map((obj) => (
                <option key={obj.id} value={obj.id}>
                  {`${obj.name} (${Number(obj.transform.widthMm.toFixed(1))} × ${Number(obj.transform.heightMm.toFixed(1))} ${t("layout_mm")})`}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-slate-100/70 p-3 dark:border-slate-700/80 dark:bg-slate-800/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {t("large_format_tiling_domain_label")}
              </span>
              <span
                data-testid="tiling-domain-badge"
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  domain === "native-svg"
                    ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-200"
                    : "border border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                }`}
              >
                {domain === "native-svg"
                  ? t("large_format_tiling_domain_svg")
                  : t("large_format_tiling_domain_raster")}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
              {domain === "native-svg"
                ? t("large_format_tiling_domain_svg_desc")
                : t("large_format_tiling_domain_raster_desc")}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-200">
                {t("large_format_tiling_tile_width")}
              </span>
              <input
                type="number"
                min={10}
                step="any"
                data-testid="tiling-tile-width-input"
                value={tileWidthInput}
                onChange={(e) => setTileWidthInput(e.currentTarget.value)}
                disabled={isDisabled}
                className={workstationInputClass}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-200">
                {t("large_format_tiling_tile_height")}
              </span>
              <input
                type="number"
                min={10}
                step="any"
                data-testid="tiling-tile-height-input"
                value={tileHeightInput}
                onChange={(e) => setTileHeightInput(e.currentTarget.value)}
                disabled={isDisabled}
                className={workstationInputClass}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-200">
                {t("large_format_tiling_total_width")}
              </span>
              <input
                type="number"
                min={1}
                step="any"
                data-testid="tiling-total-width-input"
                value={totalWidthInput}
                onChange={(e) => setTotalWidthInput(e.currentTarget.value)}
                disabled={isDisabled}
                className={workstationInputClass}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-200">
                {t("large_format_tiling_total_height")}
              </span>
              <input
                type="number"
                min={1}
                step="any"
                data-testid="tiling-total-height-input"
                value={totalHeightInput}
                onChange={(e) => setTotalHeightInput(e.currentTarget.value)}
                disabled={isDisabled}
                className={workstationInputClass}
              />
            </label>
          </div>

          <div
            data-testid="tiling-grid-preview"
            className="rounded-xl border border-slate-200/80 bg-slate-100/70 p-3 dark:border-slate-700/80 dark:bg-slate-800/40"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">
                {t("large_format_tiling_preview_label")}
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {dimsValid
                  ? t("large_format_tiling_preview_summary")
                      .replace("{cols}", String(cols))
                      .replace("{rows}", String(rows))
                      .replace("{total}", String(totalTiles))
                  : t("large_format_tiling_invalid_dims")}
              </span>
            </div>
            {dimsValid && cols <= 12 && rows <= 12 && (
              <div
                className="mt-2 grid gap-1"
                style={{
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                }}
                aria-hidden="true"
              >
                {Array.from({ length: totalTiles }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-3 rounded border border-[color:var(--surface-card-outline)] bg-[var(--surface-card)]"
                  />
                ))}
              </div>
            )}
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {t("large_format_tiling_pending_notice")}
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-700">
          <Button
            data-testid="tiling-cancel-btn"
            label={t("large_format_tiling_cancel")}
            variant="secondary"
            onClick={onClose}
            disabled={submitting}
          />
          <Button
            data-testid="tiling-confirm-btn"
            label={t("large_format_tiling_confirm")}
            variant="primary"
            onClick={() => void handleConfirm()}
            disabled={confirmDisabled}
            loading={submitting}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
