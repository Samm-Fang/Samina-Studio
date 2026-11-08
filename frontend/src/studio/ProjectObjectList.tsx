import { useStore } from "zustand";
import { DocumentDuplicateIcon, MinusIcon, TrashIcon } from "@heroicons/react/24/outline";
import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import type { ObjectDocument } from "../project/types";

export default function ProjectObjectList() {
  const workspace = getProjectWorkspace();
  const { t } = useI18n();
  const document = useStore(workspace.project, state => state.document);
  const selected = useStore(workspace.project, state => state.selectedObjectId);
  const busy = useStore(workspace.ui, state => state.busy);
  const current = document.objects.find(object => object.id === selected);
  const onPlate = document.objects.filter(object => object.placement === "plate");
  const pending = document.objects.filter(object => object.placement === "pending");

  const renderObject = (object: ObjectDocument) => {
    const source = document.sources.find(item => item.id === object.sourceId);
    return (
      <button key={object.id} type="button" className="studio-object-row" disabled={busy}
        aria-pressed={selected === object.id} onClick={() => void workspace.activate(object.id)}>
        <span className="studio-object-kind" aria-hidden="true">{source?.kind === "svg" ? "SVG" : source?.mimeType.split("/").at(-1)?.toUpperCase() ?? "—"}</span>
        <span className="studio-object-copy"><span className="studio-object-name" title={object.name}>{object.name}</span>
          <span className="studio-muted">{t(object.placement === "plate" ? "project_on_plate" : "project_pending")}</span>
        </span>
        <span className="studio-object-check" aria-hidden="true">{selected === object.id ? "●" : "○"}</span>
      </button>
    );
  };

  return (
    <section className="studio-object-section" aria-label={t("project_objects")}>
      <h2 className="studio-group-heading">{t("project_objects")} <span className="studio-muted">{onPlate.length}</span></h2>
      <div className="studio-object-list" aria-busy={busy}>{onPlate.map(renderObject)}</div>
      <div className="studio-object-actions">
        <Button size="sm" label={t("project_duplicate")} leadingIcon={<DocumentDuplicateIcon className="size-4" />} disabled={busy || !current}
          onClick={() => current && void workspace.duplicate(current.id)} />
        <Button size="sm" label={t(current?.placement === "pending" ? "project_to_plate" : "project_to_pending")}
          leadingIcon={<MinusIcon className="size-4" />} disabled={busy || !current} onClick={() => current && void workspace.togglePlacement(current.id)} />
        <Button size="icon" label={t("project_delete")} icon={<TrashIcon className="size-4" />} tone="danger" disabled={busy || !current}
          onClick={() => current && void workspace.remove(current.id)} />
      </div>
      <details className="studio-pending-section">
        <summary>{t("project_pending")} <span className="studio-muted">{pending.length}</span></summary>
        <div className="studio-object-list">{pending.map(renderObject)}</div>
      </details>
    </section>
  );
}
