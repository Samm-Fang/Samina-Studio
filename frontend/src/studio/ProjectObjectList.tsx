import { memo, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  ChevronLeft as ChevronLeftIcon,
  Copy as DocumentDuplicateIcon,
  Minus as MinusIcon,
  RefreshCw as ArrowPathIcon,
  Scissors as ScissorsIcon,
  Trash2 as TrashIcon,
} from "lucide-react";
import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import type { ObjectDocument } from "../project/types";
import { ACCEPT_IMAGE_FORMATS, isValidImageType } from "../stores/converter";
import { useFileObjectUrl } from "./assetObjectUrl";
import { openImageEditorView } from "./imageEditorViewStore";

const ObjectRowThumbnail = memo(function ObjectRowThumbnail({
  assetId,
  fallbackLabel,
}: {
  assetId: string;
  fallbackLabel: string;
}) {
  const workspace = getProjectWorkspace();
  const file = useMemo(() => {
    if (!assetId) return null;
    try {
      return workspace.assets.get(assetId);
    } catch {
      return null;
    }
  }, [workspace, assetId]);
  const url = useFileObjectUrl(file);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(url) && failedUrl !== url;

  return (
    <span
      className="studio-object-kind"
      data-has-thumb={showImage || undefined}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          src={url!}
          alt=""
          draggable={false}
          className="studio-object-thumb"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        fallbackLabel
      )}
    </span>
  );
});

export default function ProjectObjectList({
  onCollapseSidebar,
}: {
  onCollapseSidebar?: () => void;
} = {}) {
  const workspace = getProjectWorkspace();
  const { t } = useI18n();
  const document = useStore(workspace.project, state => state.document);
  const selected = useStore(workspace.project, state => state.selectedObjectId);
  const busy = useStore(workspace.ui, state => state.busy);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const current = document.objects.find(object => object.id === selected);
  const onPlate = document.objects.filter(object => object.placement === "plate");
  const pending = document.objects.filter(object => object.placement === "pending");

  const currentAssetId = current?.workingImage.assetId ?? null;
  const currentFile = useMemo(() => {
    if (!currentAssetId) return null;
    try {
      return workspace.assets.get(currentAssetId);
    } catch {
      return null;
    }
  }, [workspace, currentAssetId]);

  const previewUrl = useFileObjectUrl(currentFile);

  const handleOpenImageEditor = () => {
    if (!current) return;
    openImageEditorView("pixel");
  };

  const renderObject = (object: ObjectDocument) => {
    const source = document.sources.find(item => item.id === object.sourceId);
    const fallbackLabel =
      source?.kind === "svg"
        ? "SVG"
        : source?.mimeType.split("/").at(-1)?.toUpperCase() ?? "—";
    return (
      <button key={object.id} type="button" className="studio-object-row" disabled={busy}
        aria-pressed={selected === object.id} onClick={() => void workspace.activate(object.id)}>
        <ObjectRowThumbnail
          assetId={object.workingImage.assetId}
          fallbackLabel={fallbackLabel}
        />
        <span className="studio-object-copy"><span className="studio-object-name" title={object.name}>{object.name}</span>
          <span className="studio-muted">{t(object.placement === "plate" ? "project_on_plate" : "project_pending")}</span>
        </span>
        <span className="studio-object-check" aria-hidden="true">{selected === object.id ? "●" : "○"}</span>
      </button>
    );
  };

  return (
    <section className="studio-object-section" aria-label={t("project_objects")}>
      <h2 className="studio-group-heading">
        <span className="flex items-center gap-1.5">
          <span>{t("project_objects")}</span>
          <span className="studio-muted">{onPlate.length}</span>
        </span>
        {onCollapseSidebar && (
          <button
            type="button"
            className="studio-sidebar-collapse-btn"
            data-testid="studio-collapse-left-sidebar"
            aria-label={t("studio_collapse_left_sidebar")}
            onClick={onCollapseSidebar}
          >
            <ChevronLeftIcon className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </h2>
      <div className="studio-object-list" aria-busy={busy}>{onPlate.map(renderObject)}</div>
      <div className="studio-object-actions">
        <Button size="sm" label={t("project_duplicate")} leadingIcon={<DocumentDuplicateIcon className="size-4" />} disabled={busy || !current}
          onClick={() => current && void workspace.duplicate(current.id)} />
        <Button size="sm" label={t(current?.placement === "pending" ? "project_to_plate" : "project_to_pending")}
          leadingIcon={<MinusIcon className="size-4" />} disabled={busy || !current} onClick={() => current && void workspace.togglePlacement(current.id)} />
        <Button size="icon" label={t("project_delete")} icon={<TrashIcon className="size-4" />} tone="danger" disabled={busy || !current}
          onClick={() => current && void workspace.remove(current.id)} />
      </div>
      {current && (
        <div className="studio-object-preview-card" data-testid="project-object-preview-card">
          <input
            ref={replaceInputRef}
            type="file"
            accept={ACCEPT_IMAGE_FORMATS}
            className="hidden"
            aria-label={t("project_replace_object")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file || !current) return;
              if (!isValidImageType(file.type, file.name)) return;
              void workspace.replaceObjectFile(current.id, file);
            }}
          />
          {previewUrl && (
            <div className="studio-object-preview-stage">
              <img
                src={previewUrl}
                alt={current.name}
                className="studio-object-preview-img"
                draggable={false}
              />
            </div>
          )}
          <div className="studio-object-preview-actions">
            <Button
              size="sm"
              variant="secondary"
              data-testid="project-object-replace-btn"
              label={t("project_replace_object")}
              leadingIcon={<ArrowPathIcon className="size-4" />}
              disabled={busy}
              onClick={() => replaceInputRef.current?.click()}
            />
            <Button
              size="sm"
              variant="secondary"
              data-testid="project-object-crop-edit-btn"
              label={t("basic_crop_image")}
              leadingIcon={<ScissorsIcon className="size-4" />}
              disabled={busy}
              onClick={handleOpenImageEditor}
            />
          </div>
        </div>
      )}
      <details className="studio-pending-section">
        <summary>{t("project_pending")} <span className="studio-muted">{pending.length}</span></summary>
        <div className="studio-object-list">{pending.map(renderObject)}</div>
      </details>
    </section>
  );
}
