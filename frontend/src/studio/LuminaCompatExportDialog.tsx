import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import Button from "../components/ui/Button";
import CloseButton from "../components/ui/CloseButton";
import { useI18n } from "../i18n/context";
import type {
  LuminaCompatDiffItem,
  LuminaCompatExportTarget,
} from "../project/luminaCompatExport";
import { getProjectWorkspace } from "../project/workspace";
import { usePresetStore } from "../stores/presetStore";

interface LuminaCompatExportDialogProps {
  open: boolean;
  onClose: () => void;
}

function DiffCategorySection({
  testId,
  title,
  items,
  emptyText,
  toneClass,
  badgeClass,
}: {
  testId: string;
  title: string;
  items: LuminaCompatDiffItem[];
  emptyText: string;
  toneClass: string;
  badgeClass: string;
}) {
  return (
    <section
      data-testid={testId}
      className={`rounded-xl border p-3 ${toneClass}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide">
          {title}
        </h3>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}
        >
          {items.length}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="text-xs opacity-75">{emptyText}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.code} className="text-xs leading-relaxed">
              <div className="font-medium">{item.label}</div>
              <div className="opacity-80">{item.detail}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function LuminaCompatExportDialog({
  open,
  onClose,
}: LuminaCompatExportDialogProps) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const documentSnapshot = useStore(workspace.project, (state) => state.document);
  const selectedObjectId = useStore(
    workspace.project,
    (state) => state.selectedObjectId,
  );
  const workspaceBusy = useStore(workspace.ui, (state) => state.busy);
  const activeProcessPresetId = usePresetStore(
    (state) => state.activeProcessPresetId,
  );
  const activeProcessOverrides = usePresetStore(
    (state) => state.activeProcessOverrides,
  );

  const [target, setTarget] = useState<LuminaCompatExportTarget>(
    "lumina-json-v5-current",
  );
  const [exportReport, setExportReport] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTarget("lumina-json-v5-current");
    setExportReport(true);
    setSubmitting(false);
  }, [open]);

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

  const manifest = useMemo(() => {
    if (!open) return null;
    void documentSnapshot;
    void selectedObjectId;
    void activeProcessPresetId;
    void activeProcessOverrides;
    return workspace.analyzeLuminaCompat(target);
  }, [
    open,
    workspace,
    target,
    documentSnapshot,
    selectedObjectId,
    activeProcessPresetId,
    activeProcessOverrides,
  ]);

  if (!open || !manifest) return null;

  const isDisabled = submitting || workspaceBusy;
  const confirmDisabled = isDisabled || manifest.unexportable.length > 0;

  const handleConfirm = async () => {
    if (confirmDisabled) return;
    setSubmitting(true);
    try {
      const ok = await workspace.exportLuminaCompat(target, { exportReport });
      if (ok) {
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
        aria-label={t("lumina_compat_export_title")}
        data-testid="lumina-compat-export-dialog"
        className="relative flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          borderColor: "var(--surface-outline)",
          background: "var(--surface-panel-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {t("lumina_compat_export_title")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              {t("lumina_compat_export_subtitle")}
            </p>
          </div>
          <CloseButton
            label={t("lumina_compat_cancel")}
            onClick={onClose}
            disabled={submitting}
          />
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4">
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
              {t("lumina_compat_target_label")}
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <label
                data-testid="compat-target-current"
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                  target === "lumina-json-v5-current"
                    ? "border-[color:var(--button-primary)] bg-[var(--studio-selected)] text-[var(--studio-text)]"
                    : "border-[color:var(--studio-line)] text-[var(--studio-text)] hover:bg-[var(--studio-surface)]"
                }`}
              >
                <input
                  type="radio"
                  name="lumina-compat-target"
                  value="lumina-json-v5-current"
                  checked={target === "lumina-json-v5-current"}
                  onChange={() => setTarget("lumina-json-v5-current")}
                  disabled={isDisabled}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block font-semibold">
                    {t("lumina_compat_target_current")}
                  </span>
                  <span className="mt-0.5 block opacity-80">
                    {t("lumina_compat_target_current_desc")}
                  </span>
                </span>
              </label>

              <label
                data-testid="compat-target-zip"
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                  target === "lumina-json-v5-per-object-zip"
                    ? "border-[color:var(--button-primary)] bg-[var(--studio-selected)] text-[var(--studio-text)]"
                    : "border-[color:var(--studio-line)] text-[var(--studio-text)] hover:bg-[var(--studio-surface)]"
                }`}
              >
                <input
                  type="radio"
                  name="lumina-compat-target"
                  value="lumina-json-v5-per-object-zip"
                  checked={target === "lumina-json-v5-per-object-zip"}
                  onChange={() => setTarget("lumina-json-v5-per-object-zip")}
                  disabled={isDisabled}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block font-semibold">
                    {t("lumina_compat_target_zip")}
                  </span>
                  <span className="mt-0.5 block opacity-80">
                    {t("lumina_compat_target_zip_desc")}
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {manifest.exportedObjectNames.length > 0 && (
            <div className="rounded-lg border border-slate-200/80 bg-slate-100/60 px-3 py-2 text-xs text-slate-700 dark:border-slate-700/80 dark:bg-slate-800/40 dark:text-slate-300">
              <span className="font-semibold">
                {t("lumina_compat_export_objects_label")} ({manifest.targetVersionLabel}):{" "}
              </span>
              <span>{manifest.exportedObjectNames.join(", ")}</span>
            </div>
          )}

          <div className="grid gap-2.5">
            <DiffCategorySection
              testId="compat-diff-lossless"
              title={t("lumina_compat_diff_lossless")}
              items={manifest.lossless}
              emptyText={t("lumina_compat_diff_empty")}
              toneClass="border-emerald-500/30 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100"
              badgeClass="bg-emerald-500/20 text-emerald-900 dark:text-emerald-100"
            />
            <DiffCategorySection
              testId="compat-diff-convertible"
              title={t("lumina_compat_diff_convertible")}
              items={manifest.convertible}
              emptyText={t("lumina_compat_diff_empty")}
              toneClass="border-[var(--md-pink-accent)]/45 bg-[var(--md-primary-container)]/65 text-[var(--md-on-primary-container)]"
              badgeClass="bg-[var(--md-primary-container-strong)] text-[var(--md-on-primary-container)]"
            />
            <DiffCategorySection
              testId="compat-diff-must-drop"
              title={t("lumina_compat_diff_must_drop")}
              items={manifest.mustDrop}
              emptyText={t("lumina_compat_diff_empty")}
              toneClass="border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100"
              badgeClass="bg-amber-500/20 text-amber-900 dark:text-amber-100"
            />
            <DiffCategorySection
              testId="compat-diff-unexportable"
              title={t("lumina_compat_diff_unexportable")}
              items={manifest.unexportable}
              emptyText={t("lumina_compat_diff_empty")}
              toneClass="border-rose-500/35 bg-rose-500/10 text-rose-950 dark:text-rose-100"
              badgeClass="bg-rose-500/20 text-rose-900 dark:text-rose-100"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              data-testid="compat-export-report-checkbox"
              checked={exportReport}
              onChange={(e) => setExportReport(e.currentTarget.checked)}
              disabled={isDisabled}
            />
            <span>{t("lumina_compat_export_report_checkbox")}</span>
          </label>

          {manifest.unexportable.length > 0 && (
            <p
              role="alert"
              className="text-xs font-medium text-rose-700 dark:text-rose-300"
            >
              {t("lumina_compat_blocked_hint")}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-700">
          <Button
            data-testid="compat-export-cancel-btn"
            label={t("lumina_compat_cancel")}
            variant="secondary"
            onClick={onClose}
            disabled={submitting}
          />
          <Button
            data-testid="compat-export-confirm-btn"
            label={t("lumina_compat_confirm")}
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
