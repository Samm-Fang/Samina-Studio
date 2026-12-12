import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import {
  Check as CheckIcon,
  Download as ArrowDownTrayIcon,
  FolderOpen as FolderOpenIcon,
  LayoutGrid as Squares2X2Icon,
  PencilLine as PencilSquareIcon,
  Plus as PlusIcon,
  Redo2 as ArrowUturnRightIcon,
  Undo2 as ArrowUturnLeftIcon,
  Upload as ArrowUpTrayIcon,
  X as XMarkIcon,
} from "lucide-react";
import Button from "../components/ui/Button";
import CloseButton from "../components/ui/CloseButton";
import { useI18n } from "../i18n/context";
import {
  HISTORY_MAX_ASSET_BYTES,
  HISTORY_MAX_STEPS,
  hasUnsavedChanges,
} from "../project/store";
import { getProjectWorkspace } from "../project/workspace";
import LargeFormatTilingDialog from "./LargeFormatTilingDialog";
import LuminaCompatExportDialog from "./LuminaCompatExportDialog";

export default function ProjectToolbar({
  onImport,
  importLabel,
  disabled = false,
}: {
  onImport: () => void;
  importLabel?: string;
  disabled?: boolean;
}) {
  const workspace = getProjectWorkspace();
  const { t, lang } = useI18n();
  const name = useStore(workspace.project, (state) => state.document.name);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const beginRename = () => {
    if (busy) return;
    setRenameDraft(name);
    setRenaming(true);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
  };

  const commitRename = () => {
    const trimmed = renameDraft.trim();
    setRenaming(false);
    if (!trimmed || trimmed === name) return;
    workspace.project.getState().execute({ type: "rename", name: trimmed });
  };

  const cancelRename = () => {
    setRenaming(false);
  };
  const objectCount = useStore(
    workspace.project,
    (state) => state.document.objects.length,
  );
  const dirty = useStore(
    workspace.project,
    (state) =>
      hasUnsavedChanges(state) &&
      (state.document.objects.length > 0 ||
        Boolean(state.document.modelTexture) ||
        state.past.length > 0 ||
        state.savedDocument !== null),
  );
  const canUndo = useStore(workspace.project, (state) => state.past.length > 0);
  const canRedo = useStore(
    workspace.project,
    (state) => state.future.length > 0,
  );
  const historyTruncatedTotal = useStore(
    workspace.project,
    (state) => state.historyTruncatedTotal,
  );
  const projectBusy = useStore(workspace.ui, (state) => state.busy);
  const lastImportReport = useStore(
    workspace.ui,
    (state) => state.lastImportReport,
  );
  const saveConflict = useStore(workspace.ui, (state) => state.saveConflict);
  const busy = disabled || projectBusy;

  const openInput = useRef<HTMLInputElement>(null);
  const luminaInput = useRef<HTMLInputElement>(null);
  const [compatExportOpen, setCompatExportOpen] = useState(false);
  const [tilingOpen, setTilingOpen] = useState(false);

  useEffect(() => {
    if (!saveConflict) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !projectBusy) {
        void workspace.resolveSaveConflict("cancel");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [saveConflict, projectBusy, workspace]);

  const maxHistoryMb = Math.round(HISTORY_MAX_ASSET_BYTES / (1024 * 1024));

  return (
    <>
      <div
        className="studio-project-toolbar flex-nowrap overflow-x-auto"
        role="toolbar"
        aria-label={t("project_objects")}
      >
        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          {renaming ? (
            <div className="flex items-center gap-1">
              <input
                ref={renameInputRef}
                type="text"
                data-testid="project-rename-input"
                aria-label={lang === "en" ? "Project name" : "项目名称"}
                value={renameDraft}
                maxLength={120}
                onChange={(event) => setRenameDraft(event.target.value)}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitRename();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    cancelRename();
                  }
                }}
                className="h-7 w-44 rounded-lg border border-[var(--md-pink-accent)] bg-[var(--studio-panel)] px-2 text-xs font-semibold text-[var(--studio-text)] outline-none"
              />
              <button
                type="button"
                data-testid="project-rename-confirm"
                aria-label={lang === "en" ? "Confirm rename" : "确认重命名"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={commitRename}
                className="inline-flex size-6 items-center justify-center rounded-md text-[var(--studio-text)] hover:bg-[var(--studio-surface)]"
              >
                <CheckIcon className="size-3.5" />
              </button>
              <button
                type="button"
                data-testid="project-rename-cancel"
                aria-label={lang === "en" ? "Cancel rename" : "取消重命名"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={cancelRename}
                className="inline-flex size-6 items-center justify-center rounded-md text-[var(--studio-muted)] hover:bg-[var(--studio-surface)]"
              >
                <XMarkIcon className="size-3.5" />
              </button>
            </div>
          ) : (
            <>
              <strong
                className="studio-project-name cursor-pointer"
                title={name}
                onDoubleClick={beginRename}
              >
                {name}
              </strong>
              <button
                type="button"
                data-testid="project-rename-btn"
                disabled={busy}
                aria-label={lang === "en" ? "Rename project" : "重命名项目"}
                title={lang === "en" ? "Rename project" : "重命名项目"}
                onClick={beginRename}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--studio-muted)] transition-colors hover:bg-[var(--studio-surface)] hover:text-[var(--studio-text)] disabled:opacity-40"
              >
                <PencilSquareIcon className="size-3.5" />
              </button>
            </>
          )}
          {dirty && (
            <span
              role="status"
              data-testid="project-unsaved-badge"
              className="md3-badge-in inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--md-primary-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--md-on-primary-container)]"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--md-primary)]" aria-hidden="true" />
              {t("project_unsaved")}
            </span>
          )}
        </div>
        <div className="studio-toolbar-actions shrink-0 flex-nowrap">
          <Button
            size="sm"
            variant="tonal"
            label={importLabel ?? t("project_import_object")}
            leadingIcon={<PlusIcon className="size-3.5" />}
            onClick={onImport}
            disabled={busy}
          />
          <span className="studio-toolbar-divider" aria-hidden="true" />
          <Button
            size="sm"
            variant="ghost"
            label={t("project_open")}
            leadingIcon={<FolderOpenIcon className="size-3.5" />}
            onClick={() => openInput.current?.click()}
            disabled={busy}
          />
          <Button
            size="sm"
            variant="ghost"
            data-testid="toolbar-import-lumina-btn"
            label={t("toolbar_import_lumina")}
            leadingIcon={<ArrowDownTrayIcon className="size-3.5" />}
            onClick={() => luminaInput.current?.click()}
            disabled={busy}
          />
          <Button
            size="sm"
            variant="ghost"
            data-testid="toolbar-compat-export-btn"
            label={t("toolbar_compat_export")}
            leadingIcon={<ArrowUpTrayIcon className="size-3.5" />}
            onClick={() => setCompatExportOpen(true)}
            disabled={busy}
          />
          <span className="studio-toolbar-divider" aria-hidden="true" />
          <Button
            size="sm"
            variant="ghost"
            data-testid="toolbar-large-format-tiling-btn"
            label={t("toolbar_large_format_tiling")}
            leadingIcon={<Squares2X2Icon className="size-3.5" />}
            onClick={() => setTilingOpen(true)}
            disabled={busy || objectCount === 0}
          />
        </div>
        <div className="studio-history-actions shrink-0 flex-nowrap">
          {historyTruncatedTotal > 0 && (
            <span
              role="status"
              data-testid="history-truncated-badge"
              title={t("project_history_truncated_title")
                .replace("{maxSteps}", String(HISTORY_MAX_STEPS))
                .replace("{maxMb}", String(maxHistoryMb))
                .replace("{count}", String(historyTruncatedTotal))}
              className="md3-badge-in shrink-0 whitespace-nowrap rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--studio-muted)]"
            >
              {t("project_history_truncated").replace(
                "{count}",
                String(historyTruncatedTotal),
              )}
            </span>
          )}
          <Button
            variant="ghost"
            size="icon"
            label={t("project_undo")}
            icon={<ArrowUturnLeftIcon className="size-4" />}
            onClick={() => void workspace.undo()}
            disabled={busy || !canUndo}
          />
          <Button
            variant="ghost"
            size="icon"
            label={t("project_redo")}
            icon={<ArrowUturnRightIcon className="size-4" />}
            onClick={() => void workspace.redo()}
            disabled={busy || !canRedo}
          />
        </div>
        <input
          ref={openInput}
          type="file"
          accept=".sami,.samina,.json"
          hidden
          aria-label={t("project_open")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) {
              void workspace.open(file, () =>
                window.confirm(t("project_discard_on_open")),
              );
            }
          }}
        />
        <input
          ref={luminaInput}
          type="file"
          accept=".lumina.json,.json,.png"
          hidden
          aria-label={t("toolbar_import_lumina")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) {
              void workspace.importLumina(file, () =>
                window.confirm(t("project_discard_on_open")),
              );
            }
          }}
        />
      </div>

      {lastImportReport && (
        <div
          role="status"
          data-testid="lumina-import-report-banner"
          className="md3-reveal flex flex-none items-start justify-between gap-3 border-b border-[var(--info-border)] bg-[var(--info-soft)] px-4 py-2 text-xs text-[var(--md-on-surface)]"
        >
          <div className="max-h-28 min-w-0 flex-1 space-y-1 overflow-y-auto">
            <div className="font-semibold">
              {t("lumina_import_report_title")
                .replace("{filename}", lastImportReport.sourceFilename)
                .replace(
                  "{format}",
                  lastImportReport.sourceFormat === "lumina-share-card"
                    ? t("lumina_import_format_share_card")
                    : t("lumina_import_format_json"),
                )
                .replace(
                  "{version}",
                  String(lastImportReport.sourceSchemaVersion),
                )}
            </div>
            <div className="flex flex-wrap gap-3 text-[11px]">
              <span className="text-emerald-800 dark:text-emerald-200">
                <strong>
                  {t("lumina_import_lossless_count").replace(
                    "{count}",
                    String(lastImportReport.losslessFields.length),
                  )}
                  :
                </strong>{" "}
                {lastImportReport.losslessFields.join(", ") || "-"}
              </span>
              <span className="text-sky-800 dark:text-sky-200">
                <strong>
                  {t("lumina_import_converted_count").replace(
                    "{count}",
                    String(lastImportReport.convertedFields.length),
                  )}
                  :
                </strong>{" "}
                {lastImportReport.convertedFields.join(", ") || "-"}
              </span>
              <span className="text-amber-800 dark:text-amber-200">
                <strong>
                  {t("lumina_import_unrecoverable_count").replace(
                    "{count}",
                    String(lastImportReport.unrecoverableFields.length),
                  )}
                  :
                </strong>{" "}
                {lastImportReport.unrecoverableFields.join(", ") || "-"}
              </span>
            </div>
          </div>
          <CloseButton
            data-testid="dismiss-import-report-btn"
            label={t("lumina_import_dismiss")}
            onClick={() => workspace.clearImportReport()}
          />
        </div>
      )}

      <LuminaCompatExportDialog
        open={compatExportOpen}
        onClose={() => setCompatExportOpen(false)}
      />

      <LargeFormatTilingDialog
        open={tilingOpen}
        onClose={() => setTilingOpen(false)}
      />

      {saveConflict &&
        createPortal(
          <div
            className="samina-dialog-root fixed inset-0 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm"
            style={{ background: "var(--surface-scrim)" }}
            onClick={() => {
              if (!projectBusy) void workspace.resolveSaveConflict("cancel");
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-label={t("save_conflict_title")}
              data-testid="save-conflict-dialog"
              className="flex max-h-[85vh] w-full max-w-md flex-col gap-3 overflow-y-auto rounded-2xl border p-5 shadow-2xl"
              style={{
                borderColor: "var(--surface-outline)",
                background: "var(--surface-panel-strong)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t("save_conflict_title")}
                </h2>
                <CloseButton
                  label={t("save_conflict_cancel")}
                  disabled={projectBusy}
                  onClick={() => void workspace.resolveSaveConflict("cancel")}
                />
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {t("save_conflict_desc")}
              </p>
              <dl className="space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-100/60 p-3 text-xs dark:border-slate-700/80 dark:bg-slate-800/40">
                <div>
                  <dt className="font-medium text-slate-500 dark:text-slate-400">
                    {t("save_conflict_path_label")}
                  </dt>
                  <dd className="break-all font-mono text-slate-800 dark:text-slate-200">
                    {saveConflict.filePath}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-slate-500 dark:text-slate-400">
                    {t("save_conflict_pending_label")}
                  </dt>
                  <dd className="break-all font-mono text-slate-800 dark:text-slate-200">
                    {saveConflict.pendingFilename}
                  </dd>
                </div>
              </dl>
              <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
                <Button
                  data-testid="save-conflict-cancel-btn"
                  label={t("save_conflict_cancel")}
                  variant="secondary"
                  disabled={projectBusy}
                  onClick={() => void workspace.resolveSaveConflict("cancel")}
                />
                <Button
                  data-testid="save-conflict-overwrite-btn"
                  label={t("save_conflict_overwrite")}
                  variant="secondary"
                  tone="danger"
                  disabled={projectBusy}
                  onClick={() =>
                    void workspace.resolveSaveConflict("overwrite")
                  }
                />
                <Button
                  data-testid="save-conflict-save-as-btn"
                  label={t("save_conflict_save_as")}
                  variant="primary"
                  disabled={projectBusy}
                  onClick={() => void workspace.resolveSaveConflict("save-as")}
                />
              </div>
            </section>
          </div>,
          document.body,
        )}
    </>
  );
}
