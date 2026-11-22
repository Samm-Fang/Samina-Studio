import { useRef } from "react";
import { useStore } from "zustand";
import { ArrowUturnLeftIcon, ArrowUturnRightIcon, FolderOpenIcon, PlusIcon } from "@heroicons/react/24/outline";
import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { hasUnsavedChanges } from "../project/store";
import { getProjectWorkspace } from "../project/workspace";

export default function ProjectToolbar({ onImport, importLabel, disabled = false }: {
  onImport: () => void;
  importLabel?: string;
  disabled?: boolean;
}) {
  const workspace = getProjectWorkspace();
  const { t } = useI18n();
  const name = useStore(workspace.project, state => state.document.name);
  const dirty = useStore(
    workspace.project,
    state =>
      hasUnsavedChanges(state) &&
      (state.document.objects.length > 0 ||
        Boolean(state.document.modelTexture) ||
        state.past.length > 0 ||
        state.savedDocument !== null),
  );
  const canUndo = useStore(workspace.project, state => state.past.length > 0);
  const canRedo = useStore(workspace.project, state => state.future.length > 0);
  const projectBusy = useStore(workspace.ui, state => state.busy);
  const busy = disabled || projectBusy;
  const openInput = useRef<HTMLInputElement>(null);

  return (
    <div className="studio-project-toolbar" role="toolbar" aria-label={t("project_objects")}>
      <div className="flex min-w-0 items-center gap-2">
        <strong className="studio-project-name" title={name}>{name}</strong>
        {dirty && (
          <span
            role="status"
            data-testid="project-unsaved-badge"
            className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200"
          >
            {t("project_unsaved")}
          </span>
        )}
      </div>
      <div className="studio-toolbar-actions">
        <Button label={importLabel ?? t("project_import_object")} leadingIcon={<PlusIcon className="size-4" />} onClick={onImport} disabled={busy} />
        <Button label={t("project_open")} leadingIcon={<FolderOpenIcon className="size-4" />} onClick={() => openInput.current?.click()} disabled={busy} />
      </div>
      <div className="studio-history-actions">
        <Button label={t("project_undo")} icon={<ArrowUturnLeftIcon className="size-4" />} onClick={() => void workspace.undo()} disabled={busy || !canUndo} />
        <Button label={t("project_redo")} icon={<ArrowUturnRightIcon className="size-4" />} onClick={() => void workspace.redo()} disabled={busy || !canRedo} />
      </div>
      <input ref={openInput} type="file" accept=".samina.json" hidden aria-label={t("project_open")}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void workspace.open(file, () => window.confirm(t("project_discard_on_open")));
        }} />
    </div>
  );
}
