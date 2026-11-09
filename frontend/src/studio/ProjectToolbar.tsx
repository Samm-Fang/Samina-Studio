import { useRef } from "react";
import { useStore } from "zustand";
import { ArrowUturnLeftIcon, ArrowUturnRightIcon, FolderOpenIcon, PlusIcon } from "@heroicons/react/24/outline";
import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";

export default function ProjectToolbar({ onImport, importLabel, disabled = false }: {
  onImport: () => void;
  importLabel?: string;
  disabled?: boolean;
}) {
  const workspace = getProjectWorkspace();
  const { t } = useI18n();
  const name = useStore(workspace.project, state => state.document.name);
  const canUndo = useStore(workspace.project, state => state.past.length > 0);
  const canRedo = useStore(workspace.project, state => state.future.length > 0);
  const projectBusy = useStore(workspace.ui, state => state.busy);
  const busy = disabled || projectBusy;
  const openInput = useRef<HTMLInputElement>(null);

  return (
    <div className="studio-project-toolbar" role="toolbar" aria-label={t("project_objects")}>
      <strong className="studio-project-name" title={name}>{name}</strong>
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
