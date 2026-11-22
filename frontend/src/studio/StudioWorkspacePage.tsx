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
import { resolveWorkbenchExportPlan } from "../project/plateExport";
import { useConverterStore } from "../stores/converter";
import { useWidgetStore } from "../stores/widgetStore";
import { useCreativeDraftStore } from "./creativeDraftStore";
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
  const recoveryWarning = useStore(workspace.ui, state => state.recoveryWarning);
  const recoveryCorrupt = useStore(workspace.ui, state => state.recoveryCorrupt);
  const saved = useStore(workspace.ui, state => state.saved);
  const recovery = useStore(workspace.ui, state => state.recovery);
  const projectId = useStore(workspace.project, state => state.document.id);
  const objects = useStore(workspace.project, state => state.document.objects);
  const plate = useStore(workspace.project, state => state.document.plate);
  const selectedObjectId = useStore(workspace.project, state => state.selectedObjectId);
  useCreativeDraftStore(state => state.entries);
  const objectCount = objects.length;
  const contentCommitStatus = useConverterStore(state => state.contentCommitStatus);
  const replacePreviewLoading = useConverterStore(state => state.replacePreviewLoading);
  const isGenerating = useConverterStore(state => state.isGenerating);
  const reconcileUnknownContentCommit = useConverterStore(state => state.reconcileUnknownContentCommit);
  const batchMode = useConverterStore(state => state.batchMode);
  const puzzleEnabled = useConverterStore(state => state.puzzleEnabled);
  const largeFormatEnabled = useConverterStore(state => state.largeFormatEnabled);
  const modelSurfaceEnabled = useConverterStore(state => state.modelSurfaceEnabled);
  const separateBacking = useConverterStore(state => state.separate_backing);
  const backingOutput = useConverterStore(state => state.backingOutput);
  const backingInfillDensityPercent = useConverterStore(state => state.backing_infill_density_percent);
  const modelingMode = useConverterStore(state => state.modeling_mode);
  const enableRelief = useConverterStore(state => state.enable_relief);
  const enableCloisonne = useConverterStore(state => state.enable_cloisonne);
  const enableFridgeMagnet = useConverterStore(state => state.enable_fridge_magnet);
  const enableCoating = useConverterStore(state => state.enable_coating);
  const enableOutline = useConverterStore(state => state.enable_outline);
  const addLoop = useConverterStore(state => state.add_loop);
  const currentName = objects.find(object => object.id === selectedObjectId)?.name;
  const bedLabel = useConverterStore(state => state.bed_label);
  const imageFile = useConverterStore(state => state.imageFile);
  const exportPlan = resolveWorkbenchExportPlan({
    inWorkbench: true,
    projectId,
    objects,
    plate,
    activeObjectId: workspace.bridge.activeObjectId ?? selectedObjectId,
    liveState: {
      batchMode,
      puzzleEnabled,
      largeFormatEnabled,
      modelSurfaceEnabled,
      separate_backing: separateBacking,
      backingOutput,
      backing_infill_density_percent: backingInfillDensityPercent,
      modeling_mode: modelingMode,
      enable_relief: enableRelief,
      enable_cloisonne: enableCloisonne,
      enable_fridge_magnet: enableFridgeMagnet,
      enable_coating: enableCoating,
      enable_outline: enableOutline,
      add_loop: addLoop,
    },
    hasActiveImage: Boolean(imageFile),
    sourceReady: true,
    batchReady: false,
    largeFormatModelSurfaceConflict: largeFormatEnabled && modelSurfaceEnabled,
  });
  const color2DOverlayOpen = useWidgetStore(state => state.color2DOverlayOpen);
  const [inputContainer, setInputContainer] = useState<HTMLDivElement | null>(null);
  const [sourceContainer, setSourceContainer] = useState<HTMLDivElement | null>(null);
  const [objectContainer, setObjectContainer] = useState<HTMLDivElement | null>(null);
  const [importOpen, setImportOpen] = useState(!imageFile && objectCount === 0);
  const [view, setView] = useState<"layout" | "preview">("layout");

  return (
    <div className="studio-workspace" data-testid="studio-workspace">
      <ProjectToolbar onImport={() => setImportOpen(true)} />
      {contentCommitStatus === "unknown" && (
        <div
          role="alert"
          data-testid="studio-commit-unknown-banner"
          className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          <span>{t("action_sync_editor_commit_hint")}</span>
          <Button
            size="sm"
            variant="secondary"
            label={t("action_sync_editor_commit")}
            data-testid="studio-sync-editor-commit-btn"
            disabled={replacePreviewLoading || isGenerating}
            onClick={() => void reconcileUnknownContentCommit()}
          />
        </div>
      )}
      <div className="studio-workbench">
        <aside className="studio-sidebar" aria-label={t("project_objects")}>
          <div className="studio-sidebar-content">
            {recovery && <div className="studio-recovery" role="status">
              <p>{t("project_recovery_available")} {recovery.name}</p>
              <Button size="sm" label={t("project_recover")} disabled={busy} onClick={() => void workspace.restoreRecovery(() => window.confirm(t("project_discard_on_open")))} />
              <Button size="sm" label={t("project_recovery_discard")} disabled={busy} onClick={() => void workspace.dismissRecovery()} />
            </div>}
            {!recovery && recoveryCorrupt && <div className="studio-recovery" role="alert" data-testid="studio-corrupt-recovery">
              <p>{t("project_recovery_corrupt")}</p>
              <Button size="sm" label={t("project_recovery_clear_corrupt")} data-testid="studio-clear-corrupt-recovery-btn" disabled={busy} onClick={() => void workspace.dismissRecovery()} />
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
          {busy ? (
            <span>{t("project_working")}</span>
          ) : error ? (
            <span role="alert">{t("project_operation_failed")}: {error}</span>
          ) : saved ? (
            <>
              <span data-testid="studio-saved-status">{t("project_saved")}</span>
              {recoveryWarning && (
                <span role="status" data-testid="studio-recovery-warning" className="ml-2 text-amber-700 dark:text-amber-300">
                  {recoveryWarning}
                </span>
              )}
            </>
          ) : recoveryWarning ? (
            <span role="status" data-testid="studio-recovery-warning" className="text-amber-700 dark:text-amber-300">
              {recoveryWarning}
            </span>
          ) : null}
        </div>
        {exportPlan.kind === "blocked" && exportPlan.warningMessage && (
          <span
            role="status"
            data-testid={exportPlan.reasonCode === "puzzle" ? "plate-puzzle-warning" : "plate-export-warning"}
            className="studio-export-limitation"
          >
            {exportPlan.warningMessage}
          </span>
        )}
      </footer>
      <BasicSettings studioSlots={{ input: inputContainer, source: sourceContainer, object: objectContainer }} />
      <ConverterDropIntentBanner intent={dropImportIntent} />
      {color2DOverlayOpen && <Color2DOverlay />}
    </div>
  );
}
