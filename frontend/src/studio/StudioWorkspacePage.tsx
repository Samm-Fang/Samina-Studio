import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { MD3_PILL_SPRING } from "../utils/motion";
import { useStore } from "zustand";
import { listGradientCardMaterials } from "../api/extractor";
import type { SavedMaterialLibraryItem } from "../api/types";
import BasicSettings from "../components/sections/BasicSettings";
import Button from "../components/ui/Button";
import { ConverterDropIntentBanner, useConverterDropRouting } from "../hooks/useConverterDropRouting";
import { useConverterDataInit } from "../hooks/useConverterDataInit";
import { useI18n } from "../i18n/context";
import { tRuntime } from "../i18n/runtime";
import { normalizePlateViewDisplay } from "../project/effectiveObjectParams";
import { getProjectWorkspace, importProjectImages, inspectPlateMaterialUpgrades } from "../project/workspace";
import { usePlatePreviewStore } from "../project/platePreview";
import { resolveWorkbenchExportPlan } from "../project/plateExport";
import { ACCEPT_IMAGE_FORMATS, useConverterStore } from "../stores/converter";
import { useCreativeDraftStore } from "./creativeDraftStore";
import LayoutPreviewGlitchCanvas, {
  LAYOUT_PREVIEW_TRANSITION_TOTAL_MS,
} from "./LayoutPreviewGlitchCanvas";
import {
  captureLayoutTransitionSnapshot,
  type Quad2D,
} from "./layoutPreviewProjection";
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
  const document = useStore(workspace.project, state => state.document);
  const projectId = document.id;
  const objects = document.objects;
  const plate = document.plate;
  const selectedObjectId = useStore(workspace.project, state => state.selectedObjectId);
  useCreativeDraftStore(state => state.entries);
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
  const [sourceContainer, setSourceContainer] = useState<HTMLDivElement | null>(null);
  const [objectContainer, setObjectContainer] = useState<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const view = usePlatePreviewStore((state) => state.studioViewportView);
  const setView = usePlatePreviewStore((state) => state.setStudioViewportView);
  const [materialLibrary, setMaterialLibrary] = useState<SavedMaterialLibraryItem[]>([]);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);

  // Layout <-> 3D Preview projective warp & micro-glitch transition state
  const canvasBoundaryRef = useRef<HTMLDivElement>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const transitionRafRef = useRef<number | null>(null);
  const [viewTransition, setViewTransition] = useState<{
    id: number;
    direction: "to-preview" | "to-layout";
    phase: "start" | "active";
    warpMatrix: string;
    containerWidth: number;
    containerHeight: number;
    plateQuad: Quad2D;
  } | null>(null);

  const clearViewTransition = useCallback(() => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    if (transitionRafRef.current !== null) {
      window.cancelAnimationFrame(transitionRafRef.current);
      transitionRafRef.current = null;
    }
    setViewTransition(null);
  }, []);

  useEffect(() => clearViewTransition, [clearViewTransition]);

  const handleSwitchViewportView = useCallback(
    (nextMode: "layout" | "preview") => {
      if (nextMode === view) return;
      clearViewTransition();

      const prefersReducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const boundary = canvasBoundaryRef.current;
      if (prefersReducedMotion || !boundary) {
        setView(nextMode);
        return;
      }

      const containerRect = boundary.getBoundingClientRect();
      if (nextMode === "preview") {
        // Capture exact 2D -> 3D homography while Layout SVG is still laid out
        const snap = captureLayoutTransitionSnapshot(containerRect);
        setView("preview");
        if (!snap) return;

        const plateQuad: Quad2D = [
          { x: snap.dstQuad[0].x + snap.svgOffsetX, y: snap.dstQuad[0].y + snap.svgOffsetY },
          { x: snap.dstQuad[1].x + snap.svgOffsetX, y: snap.dstQuad[1].y + snap.svgOffsetY },
          { x: snap.dstQuad[2].x + snap.svgOffsetX, y: snap.dstQuad[2].y + snap.svgOffsetY },
          { x: snap.dstQuad[3].x + snap.svgOffsetX, y: snap.dstQuad[3].y + snap.svgOffsetY },
        ];
        const transitionId = Date.now();
        setViewTransition({
          id: transitionId,
          direction: "to-preview",
          phase: "start",
          warpMatrix: snap.matrix3d,
          containerWidth: snap.containerWidth,
          containerHeight: snap.containerHeight,
          plateQuad,
        });
        transitionRafRef.current = window.requestAnimationFrame(() => {
          transitionRafRef.current = window.requestAnimationFrame(() => {
            transitionRafRef.current = null;
            setViewTransition((prev) =>
              prev && prev.id === transitionId ? { ...prev, phase: "active" } : prev,
            );
          });
        });
        transitionTimerRef.current = window.setTimeout(() => {
          transitionTimerRef.current = null;
          setViewTransition((prev) => (prev && prev.id === transitionId ? null : prev));
        }, LAYOUT_PREVIEW_TRANSITION_TOTAL_MS);
      } else {
        // Reverse: switch to layout, wait 1 frame to measure, warp from 3D quad -> flat 2D
        setView("layout");
        const transitionId = Date.now();
        transitionRafRef.current = window.requestAnimationFrame(() => {
          const freshRect = canvasBoundaryRef.current?.getBoundingClientRect();
          const snap = freshRect ? captureLayoutTransitionSnapshot(freshRect) : null;
          if (!snap) return;
          const plateQuad: Quad2D = [
            { x: snap.srcQuad[0].x + snap.svgOffsetX, y: snap.srcQuad[0].y + snap.svgOffsetY },
            { x: snap.srcQuad[1].x + snap.svgOffsetX, y: snap.srcQuad[1].y + snap.svgOffsetY },
            { x: snap.srcQuad[2].x + snap.svgOffsetX, y: snap.srcQuad[2].y + snap.svgOffsetY },
            { x: snap.srcQuad[3].x + snap.svgOffsetX, y: snap.srcQuad[3].y + snap.svgOffsetY },
          ];
          setViewTransition({
            id: transitionId,
            direction: "to-layout",
            phase: "start",
            warpMatrix: snap.matrix3d,
            containerWidth: snap.containerWidth,
            containerHeight: snap.containerHeight,
            plateQuad,
          });
          transitionRafRef.current = window.requestAnimationFrame(() => {
            transitionRafRef.current = null;
            setViewTransition((prev) =>
              prev && prev.id === transitionId ? { ...prev, phase: "active" } : prev,
            );
          });
          transitionTimerRef.current = window.setTimeout(() => {
            transitionTimerRef.current = null;
            setViewTransition((prev) => (prev && prev.id === transitionId ? null : prev));
          }, 430);
        });
      }
    },
    [clearViewTransition, setView, view],
  );

  const hasPinnedMaterialSlots = plate.materialSlots.length > 0;
  useEffect(() => {
    if (!hasPinnedMaterialSlots) {
      setMaterialLibrary([]);
      return;
    }
    let cancelled = false;
    void listGradientCardMaterials()
      .then((response) => {
        if (!cancelled) {
          setMaterialLibrary(response.materials ?? []);
        }
      })
      .catch(() => {
        // Keep current pinned slot state usable when library check fails offline.
      });
    return () => {
      cancelled = true;
    };
  }, [hasPinnedMaterialSlots, plate.materialSlots]);

  const upgradeCandidates = useMemo(
    () => inspectPlateMaterialUpgrades(document, materialLibrary),
    [document, materialLibrary],
  );

  const viewDisplay = normalizePlateViewDisplay(plate.viewDisplay);

  // Desktop keyboard shortcuts for project undo/redo and Save / Save As
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        if (workspace.ui.getState().busy) return;
        if (event.shiftKey) {
          void workspace.saveAs();
        } else {
          void workspace.save();
        }
        return;
      }
      const target = event.target;
      const isTextInput =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement && target.type !== "range") ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (isTextInput) return;
      if (key === "z" && !event.shiftKey) {
        if (workspace.ui.getState().busy || workspace.project.getState().past.length === 0) return;
        event.preventDefault();
        void workspace.undo();
      } else if (key === "y" || (key === "z" && event.shiftKey)) {
        if (workspace.ui.getState().busy || workspace.project.getState().future.length === 0) return;
        event.preventDefault();
        void workspace.redo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [workspace]);

  return (
    <div className="studio-workspace" data-testid="studio-workspace">
      <input
        ref={importInputRef}
        type="file"
        multiple
        accept={ACCEPT_IMAGE_FORMATS}
        className="hidden"
        aria-label={t("project_import_object")}
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = "";
          if (files.length > 0) {
            importProjectImages(files);
          }
        }}
      />
      <ProjectToolbar onImport={() => importInputRef.current?.click()} />
      {upgradeCandidates.length > 0 && (
        <div
          role="status"
          data-testid="material-upgrade-available-banner"
          className="md3-reveal flex flex-none flex-wrap items-center justify-between gap-2 border-b border-[var(--md-pink-accent)]/45 bg-[var(--md-primary-container)] px-4 py-1.5 text-xs text-[var(--md-on-primary-container)]"
        >
          <span>{t("plate_material_upgrade_banner")}</span>
          <Button
            size="sm"
            variant="secondary"
            label={t("plate_material_upgrade_preview_btn")}
            data-testid="open-material-upgrade-modal-btn"
            disabled={busy}
            onClick={() => setUpgradeModalOpen(true)}
          />
        </div>
      )}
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
            <div ref={setSourceContainer} className="studio-settings-slot studio-color-source" />
          </div>
        </aside>
        <section className="studio-viewport" aria-label={t("action_preview")}>
          <div className="studio-viewport-heading">
            <div className="studio-view-switch" role="group" aria-label={t("layout_view")}>
              {(["layout", "preview"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={view === mode}
                  onClick={() => handleSwitchViewportView(mode)}
                >
                  {view === mode && (
                    <motion.span
                      layoutId="studio-view-switch-pill"
                      className="studio-view-switch-pill"
                      transition={MD3_PILL_SPRING}
                    />
                  )}
                  {t(mode === "layout" ? "layout_view" : "layout_preview")}
                </button>
              ))}
            </div>
            <span>{currentName ?? imageFile?.name ?? t("project_untitled")}</span>
          </div>
          <div
            ref={canvasBoundaryRef}
            className="studio-canvas-boundary"
            data-testid="studio-canvas-boundary"
            data-view-bg={viewDisplay.backgroundColor ?? ""}
            style={
              viewDisplay.backgroundColor
                ? { backgroundColor: viewDisplay.backgroundColor }
                : undefined
            }
          >
            <div
              className="studio-view-panel studio-layout-view-panel"
              data-transition-dir={viewTransition?.direction}
              data-transition-phase={viewTransition?.phase}
              hidden={view !== "layout" && viewTransition?.direction !== "to-preview"}
            >
              <ProjectLayoutCanvas
                transitioning={Boolean(viewTransition)}
                warpTransform={
                  viewTransition
                    ? viewTransition.direction === "to-preview"
                      ? viewTransition.phase === "active"
                        ? viewTransition.warpMatrix
                        : "matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)"
                      : viewTransition.phase === "start"
                        ? viewTransition.warpMatrix
                        : "matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)"
                    : undefined
                }
              />
            </div>
            <div
              className="studio-view-panel"
              data-testid="studio-preview-view-panel"
              data-inactive={view !== "preview" || undefined}
              aria-hidden={view !== "preview" || undefined}
              data-view-opacity={String(viewDisplay.opacity)}
              style={{ opacity: viewDisplay.opacity }}
            >
              {children}
            </div>
            {viewTransition && (
              <LayoutPreviewGlitchCanvas
                key={viewTransition.id}
                width={viewTransition.containerWidth}
                height={viewTransition.containerHeight}
                plateQuad={viewTransition.plateQuad}
                direction={viewTransition.direction}
              />
            )}
          </div>
        </section>
        <ObjectInspector onObjectContainer={setObjectContainer} />
      </div>
      <footer className="studio-statusbar">
        <span className="studio-device-label" title={bedLabel}>{bedLabel}</span>
        {plate.materialSlots.length > 0 && (
          <div
            data-testid="plate-material-version-badges"
            className="flex flex-wrap items-center gap-1 text-[11px]"
          >
            {plate.materialSlots.map((slot) => (
              <span
                key={slot.id}
                data-testid={`plate-material-badge-${slot.id}`}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[var(--studio-text)]"
                style={{
                  borderColor: "var(--surface-outline)",
                  background: "var(--surface-panel)",
                }}
              >
                <span className="max-w-24 truncate">{slot.directoryName ?? slot.profileId}</span>
                <span className="font-mono font-semibold">{slot.profileVersion}</span>
              </span>
            ))}
          </div>
        )}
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
      <BasicSettings studioSlots={{ input: null, source: sourceContainer, object: objectContainer }} />
      <ConverterDropIntentBanner intent={dropImportIntent} />
      {upgradeModalOpen && upgradeCandidates.length > 0 && (
        <div
          data-testid="material-upgrade-impact-modal-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "var(--surface-scrim)" }}
          onClick={() => setUpgradeModalOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={t("plate_material_upgrade_modal_title")}
            data-testid="material-upgrade-impact-modal"
            className="flex max-h-[85vh] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-2xl border p-5 shadow-2xl"
            style={{
              borderColor: "var(--surface-outline)",
              background: "var(--surface-panel-strong)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-50">
              {t("plate_material_upgrade_modal_title")}
            </h3>
            <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
              {t("plate_material_upgrade_modal_desc")}
            </p>
            <ul className="grid gap-2">
              {upgradeCandidates.map((candidate) => (
                <li
                  key={candidate.slotId}
                  data-testid={`material-upgrade-candidate-${candidate.slotId}`}
                  className="rounded-xl border p-3 text-xs"
                  style={{
                    borderColor: "var(--surface-outline)",
                    background: "var(--surface-panel)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-900 dark:text-slate-100">
                    <span>{candidate.directoryName ?? candidate.profileId}</span>
                    <span className="font-mono text-[var(--md-primary)]">
                      {candidate.currentVersionId} → {candidate.latestVersionId}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                    {tRuntime("plate_material_upgrade_affected_objects", {
                      count: candidate.affectedObjectNames.length,
                    })}
                    {candidate.affectedObjectNames.length > 0
                      ? `: ${candidate.affectedObjectNames.join(", ")}`
                      : ""}
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                data-testid="cancel-material-upgrade-btn"
                label={t("plate_material_upgrade_cancel_btn")}
                variant="secondary"
                onClick={() => setUpgradeModalOpen(false)}
                disabled={busy}
              />
              <Button
                data-testid="confirm-material-upgrade-btn"
                label={t("plate_material_upgrade_confirm_btn")}
                variant="primary"
                disabled={busy}
                onClick={() => {
                  void workspace.upgradePlateMaterials(upgradeCandidates, materialLibrary).then((ok) => {
                    if (ok) {
                      setUpgradeModalOpen(false);
                    }
                  });
                }}
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
