import { useStore } from "zustand";
import { useRef } from "react";
import { useI18n } from "../i18n/context";
import Button from "../components/ui/Button";
import { getProjectWorkspace } from "./workspace";

/** Transitional object entry point; the desktop shell will reuse this project service. */
export default function ProjectObjectsPanel() {
  const workspace = getProjectWorkspace();
  const document = useStore(workspace.project, state => state.document);
  const selected = useStore(workspace.project, state => state.selectedObjectId);
  const canUndo = useStore(workspace.project, state => state.past.length > 0);
  const canRedo = useStore(workspace.project, state => state.future.length > 0);
  const busy = useStore(workspace.ui, state => state.busy);
  const error = useStore(workspace.ui, state => state.error);
  const saved = useStore(workspace.ui, state => state.saved);
  const recovery = useStore(workspace.ui, state => state.recovery);
  const { t } = useI18n();
  const openInput = useRef<HTMLInputElement>(null);
  const current = document.objects.find(object => object.id === selected);
  return (
    <section aria-label={t("project_objects")} className="mb-3 flex min-h-0 flex-col gap-2 rounded-lg border border-[var(--surface-divider)] p-2">
      <div className="text-sm font-semibold">{t("project_objects")}</div>
      {recovery && <div className="flex flex-wrap items-center gap-1" role="status">
        <span className="w-full text-xs">{t("project_recovery_available")} {recovery.name}</span>
        <Button size="sm" label={t("project_recover")} disabled={busy}
          onClick={() => void workspace.restoreRecovery(() => window.confirm(t("project_discard_on_open")))} />
        <Button size="sm" label={t("project_recovery_discard")} disabled={busy} onClick={() => void workspace.dismissRecovery()} />
      </div>}
      <div className="max-h-40 min-h-0 overflow-y-auto" aria-busy={busy}>
        {document.objects.map(object => (
          <button key={object.id} type="button" disabled={busy} aria-pressed={selected === object.id}
            className="ghost-control flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm"
            onClick={() => void workspace.activate(object.id)}>
            <span aria-hidden="true">{selected === object.id ? "●" : "○"}</span>
            <span className="min-w-0 flex-1 truncate" title={object.name}>{object.name}</span>
            <span className="shrink-0 text-xs">{t(object.placement === "plate" ? "project_on_plate" : "project_pending")}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        <input ref={openInput} type="file" accept=".sami,.samina,.json" className="hidden" aria-label={t("project_open")}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void workspace.open(file, () => window.confirm(t("project_discard_on_open")));
          }} />
        <Button size="sm" label={t("project_open")} disabled={busy} onClick={() => openInput.current?.click()} />
        <Button size="sm" label={t("project_duplicate")} disabled={busy || !current}
          onClick={() => current && void workspace.duplicate(current.id)} />
        <Button size="sm" label={t(current?.placement === "pending" ? "project_to_plate" : "project_to_pending")}
          disabled={busy || !current} onClick={() => current && void workspace.togglePlacement(current.id)} />
        <Button size="sm" label={t("project_save")} disabled={busy || document.objects.length === 0} onClick={() => void workspace.save()} />
        <Button size="sm" label={t("project_delete")} disabled={busy || !current} tone="danger"
          onClick={() => current && void workspace.remove(current.id)} />
        <Button size="sm" label={t("project_undo")} disabled={busy || !canUndo} onClick={() => void workspace.undo()} />
        <Button size="sm" label={t("project_redo")} disabled={busy || !canRedo} onClick={() => void workspace.redo()} />
      </div>
      {busy && <p role="status" className="text-xs">{t("project_working")}</p>}
      {saved && <p role="status" className="text-xs">{t("project_saved")}</p>}
      {error && <p role="alert" className="break-words text-xs">{t("project_operation_failed")}: {error}</p>}
      {document.objects.length > 1 && <p className="text-xs">{t("project_export_transition")}</p>}
    </section>
  );
}
