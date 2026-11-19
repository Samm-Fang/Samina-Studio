import { useState } from "react";
import type { ReactNode } from "react";
import { useStore } from "zustand";
import BasicSettings from "../components/sections/BasicSettings";
import Color2DOverlay from "../components/widget/Color2DOverlay";
import Button from "../components/ui/Button";
import { ConverterDropIntentBanner, useConverterDropRouting } from "../hooks/useConverterDropRouting";
import { useConverterDataInit } from "../hooks/useConverterDataInit";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import {
  findPlatePuzzleConflictNames,
  formatPlatePuzzleUnsupportedError,
} from "../project/plateExport";
import { useConverterStore } from "../stores/converter";
import { useWidgetStore } from "../stores/widgetStore";
import ProjectToolbar from "./ProjectToolbar";
import ProjectObjectList from "./ProjectObjectList";
import ObjectInspector from "./ObjectInspector";
import ProjectLayoutCanvas from "./ProjectLayoutCanvas";
import "./studio.css";

/** Desktop presentation over the existing project service and converter contracts. */
export default function StudioWorkspacePage({ children }: { children: ReactNode }) {
  useConverterDataInit();
  const { dropImportIntent } = useConverterDropRouting();
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const busy = useStore(workspace.ui, state => state.busy);
  const error = useStore(workspace.ui, state => state.error);
  const saved = useStore(workspace.ui, state => state.saved);
  const recovery = useStore(workspace.ui, state => state.recovery);
  const objects = useStore(workspace.project, state => state.document.objects);
  const selectedObjectId = useStore(workspace.project, state => state.selectedObjectId);
  const objectCount = objects.length;
  const placedObjects = objects.filter(object => object.placement === "plate");
  const largeFormatEnabled = useConverterStore(state => state.largeFormatEnabled);
  const modelSurfaceEnabled = useConverterStore(state => state.modelSurfaceEnabled);
  const puzzleConflicts =
    placedObjects.length > 1 && !largeFormatEnabled && !modelSurfaceEnabled
      ? findPlatePuzzleConflictNames(placedObjects)
      : [];
  const currentName = objects.find(object => object.id === selectedObjectId)?.name;
  const bedLabel = useConverterStore(state => state.bed_label);
  const imageFile = useConverterStore(state => state.imageFile);
  const color2DOverlayOpen = useWidgetStore(state => state.color2DOverlayOpen);
  const [inputContainer, setInputContainer] = useState<HTMLDivElement | null>(null);
  const [sourceContainer, setSourceContainer] = useState<HTMLDivElement | null>(null);
  const [objectContainer, setObjectContainer] = useState<HTMLDivElement | null>(null);
  const [importOpen, setImportOpen] = useState(!imageFile && objectCount === 0);
  const [view, setView] = useState<"layout" | "preview">("layout");

  return (
    <div className="studio-workspace" data-testid="studio-workspace">
      <ProjectToolbar onImport={() => setImportOpen(true)} />
      <div className="studio-workbench">
        <aside className="studio-sidebar" aria-label={t("project_objects")}>
          <div className="studio-sidebar-content">
            {recovery && <div className="studio-recovery" role="status">
              <p>{t("project_recovery_available")} {recovery.name}</p>
              <Button size="sm" label={t("project_recover")} disabled={busy} onClick={() => void workspace.restoreRecovery(() => window.confirm(t("project_discard_on_open")))} />
              <Button size="sm" label={t("project_recovery_discard")} disabled={busy} onClick={() => void workspace.dismissRecovery()} />
            </div>}
            <ProjectObjectList />
            <details open={importOpen} onToggle={event => setImportOpen(event.currentTarget.open)} className="studio-import-section">
              <summary>{t("project_import_object")}</summary><div ref={setInputContainer} className="studio-settings-slot" />
            </details>
            <div ref={setSourceContainer} className="studio-settings-slot studio-color-source" />
          </div>
        </aside>
        <section className="studio-viewport" aria-label={t("action_preview")}>
          <div className="studio-viewport-heading">
            <div className="studio-view-switch" role="group" aria-label={t("layout_view")}>
              <button className="ghost-control" type="button" aria-pressed={view === "layout"} onClick={() => setView("layout")}>{t("layout_view")}</button>
              <button className="ghost-control" type="button" aria-pressed={view === "preview"} onClick={() => setView("preview")}>{t("layout_preview")}</button>
            </div>
            <span>{currentName ?? imageFile?.name ?? t("project_untitled")}</span>
          </div>
          <div className="studio-canvas-boundary" data-testid="studio-canvas-boundary">
            <div className="studio-view-panel" hidden={view !== "layout"}><ProjectLayoutCanvas /></div>
            <div className="studio-view-panel" hidden={view !== "preview"}>{children}</div>
            <img className="studio-canvas-watermark" src="/samina-workspace-watermark.webp" alt="" aria-hidden="true" draggable={false} />
          </div>
        </section>
        <ObjectInspector onObjectContainer={setObjectContainer} />
      </div>
      <footer className="studio-statusbar">
        <span className="studio-device-label" title={bedLabel}>{bedLabel}</span>
        <div className="studio-operation-status" aria-live="polite">
          {busy ? <span>{t("project_working")}</span> : error ? <span role="alert">{t("project_operation_failed")}: {error}</span> : saved ? <span>{t("project_saved")}</span> : null}
        </div>
        {puzzleConflicts.length > 0 && (
          <span role="status" data-testid="plate-puzzle-warning" className="studio-export-limitation">
            {formatPlatePuzzleUnsupportedError(puzzleConflicts)}
          </span>
        )}
      </footer>
      <BasicSettings studioSlots={{ input: inputContainer, source: sourceContainer, object: objectContainer }} />
      <ConverterDropIntentBanner intent={dropImportIntent} />
      {color2DOverlayOpen && <Color2DOverlay />}
    </div>
  );
}
