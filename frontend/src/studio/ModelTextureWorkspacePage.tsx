import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { useStore } from "zustand";
import { Box as CubeTransparentIcon, Image as PhotoIcon } from "lucide-react";
import { fetchLutCatalog } from "../api/lut";
import type { ModelSurfaceCameraPose, ModelSurfaceTransformGesture, SurfaceFootprintPayload } from "../components/ModelSurfaceSelector3D";
import ModelTextureCanvas from "../components/modelSurface/ModelTextureCanvas";
import { resolveModelSurfaceArtworkAsset } from "../components/modelSurface/artworkAsset";
import Button from "../components/ui/Button";
import { workstationInputClass } from "../components/ui/panelPrimitives";
import { useThemeConfig } from "../hooks/useThemeConfig";
import { useSessionLease } from "../hooks/useSessionLease";
import { isSupportedModelSurfaceFile } from "../hooks/useConverterDropRouting";
import { useI18n } from "../i18n/context";
import { createModelTextureDocument } from "../modelTexture/document";
import type { ModelTextureDocument } from "../modelTexture/document";
import { createModelTextureConversion } from "../modelTexture/configuration";
import type { ModelTextureCatalog } from "../modelTexture/requests";
import { getProjectWorkspace } from "../project/workspace";
import { normalizeResourceUrl } from "../utils/resourceUrl";
import { MD3_PILL_SPRING } from "../utils/motion";
import ModelTextureConversionPanel from "./ModelTextureConversionPanel";
import ModelTextureExportSelection from "./ModelTextureExportSelection";
import ModelTextureOutput from "./ModelTextureOutput";
import ProjectToolbar from "./ProjectToolbar";
import StudioNumberField from "./StudioNumberField";
import { openModelTextureFromDrop } from "./importModelTextureDrop";
import "./studio.css";
import "./modelTexture.css";

const EMPTY_DOCUMENT = createModelTextureDocument();
const EMPTY_CATALOG: ModelTextureCatalog = { luts: [], nativeBrands: [] };
const KEEP_FILES: readonly string[] = [];
const ARTWORK_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml,.jfif,.svg";
type TransformDraft = {
  kind: ModelSurfaceTransformGesture;
  original: ModelTextureDocument;
  epoch: number;
  placement: ModelTextureDocument["placement"];
  rotation: ModelTextureDocument["rotation"];
  stale: boolean;
};

function useAssetUrl(file: File | null) {
  const [resource, setResource] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setResource({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return resource?.file === file ? resource.url : null;
}

export default function ModelTextureWorkspacePage({ active }: { active: boolean }) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const editor = workspace.modelTexture;
  const document = useStore(workspace.project, state => state.document.modelTexture) ?? EMPTY_DOCUMENT;
  const plate = useStore(workspace.project, state => state.document.plate);
  const projectEpoch = useStore(workspace.project, state => state.projectEpoch);
  const gesture = useRef<TransformDraft | null>(null);
  const [draft, setDraft] = useState<TransformDraft | null>(null);
  const ownsDraft = Boolean(draft && !draft.stale && draft.original === document && draft.epoch === projectEpoch);
  const placement = ownsDraft ? draft!.placement : document.placement;
  const rotation = ownsDraft ? draft!.rotation : document.rotation;
  const transforming = Boolean(draft);
  const projectUi = useStore(workspace.ui, state => state);
  const { busy: modelBusy, error, upload, surface, preview, generated, exportSelection } = useStore(editor.runtime, state => state);
  const busy = modelBusy || projectUi.busy;
  useSessionLease(preview?.session_id, "converter", KEEP_FILES, false);
  const modelFile = document.model ? workspace.assets.get(document.model.assetId) : null;
  const artworkFile = document.artwork ? workspace.assets.get(document.artwork.assetId) : null;
  const artworkUrl = useAssetUrl(artworkFile);
  const artworkAspectRatio = document.artwork ? document.artwork.width / document.artwork.height : null;
  const artworkAsset = useMemo(() => artworkUrl ? {
    kind: "source-image" as const, url: artworkUrl, sourceAspectRatio: artworkAspectRatio,
  } : null, [artworkUrl, artworkAspectRatio]);
  const previewAsset = useMemo(() => resolveModelSurfaceArtworkAsset({
    sourceImageUrl: artworkUrl, sourceAspectRatio: artworkAspectRatio,
    processedPreviewUrl: transforming ? null : normalizeResourceUrl(preview?.preview_url), modelSurfaceEnabled: true,
    modelFileId: upload?.model_file_id, selectionId: surface?.selection_id,
    sessionId: preview?.session_id, previewRequestRevision: 0, placement,
  }), [artworkUrl, artworkAspectRatio, placement, preview, surface, transforming, upload]);
  const missingRuntime = Boolean(modelFile && (!upload || (document.selection && !surface)));
  const ready = Boolean(modelFile && !missingRuntime);
  const theme = useThemeConfig();
  const [showGrid, setShowGrid] = useState(true);
  const [panel, setPanel] = useState<"placement" | "conversion">("placement");
  const [catalog, setCatalog] = useState<ModelTextureCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const modelInput = useRef<HTMLInputElement>(null);
  const artworkInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (active && missingRuntime && !busy && !error) void editor.restore();
  }, [active, busy, editor, error, missingRuntime, projectEpoch]);

  const conversion = document.conversion;
  const sourceVersion = conversion?.source?.source_version ?? "legacy";
  const needsCatalog = Boolean(conversion && sourceVersion !== "material");
  useEffect(() => {
    if (!active || !needsCatalog) return;
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogFailed(false);
    fetchLutCatalog(controller.signal).then(response => {
      if (controller.signal.aborted) return;
      const luts = new Map(response.legacy_groups.flatMap(group => group.items).map(lut => [lut.name, lut]));
      setCatalog({ luts: [...luts.values()], nativeBrands: response.native_brand_groups });
    }).catch(() => {
      if (!controller.signal.aborted) setCatalogFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setCatalogLoading(false);
    });
    return () => controller.abort();
  }, [active, catalogAttempt, needsCatalog]);
  useEffect(() => {
    if (exportSelection) setPanel("conversion");
  }, [exportSelection]);

  // A draft never enters the durable project. Any external document write permanently
  // revokes its ownership, including undo followed by redo back to the same snapshot.
  useEffect(() => workspace.project.subscribe((next, previous) => {
    const current = gesture.current;
    if (current && (next.document !== previous.document || next.projectEpoch !== previous.projectEpoch)) {
      current.stale = true;
      setDraft({ ...current });
    }
  }), [workspace]);
  const canEdit = useCallback(() => active && !gesture.current && !editor.runtime.getState().busy && !workspace.ui.getState().busy,
    [active, editor, workspace]);
  const beginTransform = useCallback((kind: ModelSurfaceTransformGesture) => {
    if (!canEdit()) return false;
    const state = workspace.project.getState();
    const original = state.document.modelTexture;
    if (!original) return false;
    gesture.current = { kind, original, epoch: state.projectEpoch, placement: original.placement,
      rotation: original.rotation, stale: false };
    setDraft(gesture.current);
    return true;
  }, [canEdit, workspace]);
  const finishTransform = useCallback((kind: ModelSurfaceTransformGesture, cancel: boolean) => {
    const current = gesture.current;
    if (!current || current.kind !== kind) return;
    gesture.current = null;
    setDraft(null);
    const state = workspace.project.getState();
    if (cancel || current.stale || current.epoch !== state.projectEpoch || state.document.modelTexture !== current.original ||
      editor.runtime.getState().busy || workspace.ui.getState().busy) return;
    if (kind === "placement") editor.setPlacement(current.placement);
    else editor.setRotation(current.rotation);
  }, [editor, workspace]);
  useEffect(() => {
    if (!active && gesture.current) finishTransform(gesture.current.kind, true);
  }, [active, finishTransform]);
  const updatePlacement = useCallback((patch: Partial<ModelTextureDocument["placement"]>) => {
    const current = gesture.current;
    if (current) {
      if (current.kind === "placement" && !current.stale) {
        current.placement = { ...current.placement, ...patch };
        setDraft({ ...current });
      }
      return;
    }
    if (canEdit()) editor.setPlacement(patch);
  }, [canEdit, editor]);
  const updateRotation = useCallback((patch: Partial<ModelTextureDocument["rotation"]>) => {
    const current = gesture.current;
    if (current) {
      if (current.kind === "rotation" && !current.stale) {
        current.rotation = { ...current.rotation, ...patch };
        setDraft({ ...current });
      }
      return;
    }
    if (canEdit()) editor.setRotation(patch);
  }, [canEdit, editor]);
  const updateCamera = useCallback((camera: ModelSurfaceCameraPose) =>
    active && canEdit() && editor.setCamera(camera), [active, canEdit, editor]);
  const selectFace = useCallback((faceIndex: number, candidateId?: string) => {
    if (canEdit()) void editor.selectFace(faceIndex, candidateId);
  }, [canEdit, editor]);
  const fitArtwork = useCallback(() => updatePlacement(EMPTY_DOCUMENT.placement), [updatePlacement]);

  const footprint = surface?.footprint as SurfaceFootprintPayload | undefined;
  const warnings = Array.from(new Set([...(upload?.warnings ?? []), ...(surface?.warnings ?? [])]));
  const outputWarnings = Array.from(new Set([...(preview?.warnings ?? []), ...(generated?.warnings ?? [])]));
  const controlsBusy = busy || transforming;
  const canPlaceArtwork = Boolean(ready && surface && artworkFile) && !controlsBusy;
  const modelName = document.model?.filename;
  const artworkName = document.artwork?.filename;
  const configuredLuts = conversion?.source?.selected_legacy_lut_names;
  const lutNames = configuredLuts?.length ? configuredLuts : [conversion?.base.lut.name ?? ""].filter(Boolean);
  let previewBlocked: string | null = null;
  if (!ready || !surface || !artworkFile) previewBlocked = "model_texture_preview_needs_assets";
  else if (!conversion) previewBlocked = "model_texture_preview_needs_configuration";
  else if (sourceVersion === "material" && !conversion.source?.selected_material_dir_names.length) {
    previewBlocked = "model_texture_preview_needs_material";
  } else if (sourceVersion === "legacy") {
    if (catalogLoading) previewBlocked = "model_texture_catalog_loading";
    else if (!catalog) previewBlocked = "model_texture_preview_needs_catalog";
    else if (!lutNames.length || lutNames.some(name => !catalog.luts.some(lut => lut.name === name))) {
      previewBlocked = "model_texture_preview_needs_lut";
    }
  } else if (sourceVersion !== "material" && !catalog?.nativeBrands.some(brand => brand.brand_key === conversion.source?.selected_native_brand_key)) {
    previewBlocked = "model_texture_source_unavailable";
  }
  const downloadUrl = normalizeResourceUrl(generated?.download_url);
  const previewIsBaked = previewAsset?.kind === "surface-uv";

  return <div className="studio-workspace model-texture-workspace" data-testid="model-texture-workspace"
    onDragOver={event => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if (!canEdit()) return;
      const files = Array.from(event.dataTransfer.files);
      const model = files.find(isSupportedModelSurfaceFile);
      const artwork = files.find(file => /\.(png|jpe?g|jfif|webp|svg)$/i.test(file.name));
      if (model) void openModelTextureFromDrop(model, artwork);
      else if (artwork) void editor.importArtwork(artwork);
    }}>
    <ProjectToolbar importLabel={t("model_surface_upload_model")} onImport={() => modelInput.current?.click()} disabled={modelBusy || transforming} />
    <input ref={modelInput} type="file" accept=".stl,.obj" hidden aria-label={t("model_surface_upload_model")}
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file && canEdit()) void editor.uploadModel(file);
      }} />
    <input ref={artworkInput} type="file" accept={ARTWORK_ACCEPT} hidden aria-label={t("model_texture_import_artwork")}
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file && canEdit()) void editor.importArtwork(file);
      }} />
    <div className="studio-workbench model-texture-workbench">
      <aside className="studio-sidebar" aria-label={t("model_texture_assets")}>
        <div className="studio-sidebar-content model-texture-sidebar">
          {projectUi.recovery && <div className="studio-recovery" role="status">
            <p>{t("project_recovery_available")} {projectUi.recovery.name}</p>
            <Button size="sm" label={t("project_recover")} disabled={controlsBusy} onClick={() => void workspace.restoreRecovery(() => window.confirm(t("project_discard_on_open")))} />
            <Button size="sm" label={t("project_recovery_discard")} disabled={controlsBusy} onClick={() => void workspace.dismissRecovery()} />
          </div>}
          <section className="model-texture-section">
            <h2 className="studio-group-heading">{t("model_texture_assets")}</h2>
            <div className="model-texture-asset">
              <CubeTransparentIcon className="size-5" aria-hidden="true" />
              <span title={modelName}>{modelName ?? t("model_texture_no_model")}</span>
            </div>
            {upload?.summary.extents_mm && <p className="studio-muted">{upload.summary.extents_mm.map(value => Number(value.toFixed(2))).join(" × ")} {t("layout_mm")}</p>}
            {modelName && <Button size="sm" label={t("model_texture_remove_model")} disabled={controlsBusy} onClick={() => editor.clearModel()} />}
            <div className="model-texture-asset">
              <PhotoIcon className="size-5" aria-hidden="true" />
              <span title={artworkName}>{artworkName ?? t("model_texture_no_artwork")}</span>
            </div>
            {artworkAsset && <img src={artworkAsset.url} alt={artworkName ?? ""} className="model-texture-thumbnail" draggable={false} />}
            <Button size="sm" label={t("model_texture_import_artwork")} disabled={controlsBusy} onClick={() => artworkInput.current?.click()} />
          </section>
          {modelName && <section className="model-texture-section">
            <h2 className="studio-group-heading">{t("model_texture_surface")}</h2>
            <p className="studio-muted">{document.selection ? t("model_surface_status_selected") : t("model_texture_pick_surface")}</p>
            {footprint?.bounds_width_mm !== undefined && footprint.bounds_height_mm !== undefined && <p className="studio-muted">
              {footprint.bounds_width_mm.toFixed(2)} × {footprint.bounds_height_mm.toFixed(2)} {t("layout_mm")}
            </p>}
            <Button size="sm" label={t(missingRuntime && error ? "model_texture_retry_analysis" : "model_texture_reanalyze")}
              disabled={controlsBusy} onClick={() => { if (canEdit()) void editor.restore(); }} />
            {upload && upload.surface_candidates.length > 0 && <details>
              <summary>{t("model_texture_candidate_list")} ({upload.surface_candidates.length})</summary>
              <div className="model-texture-candidates">
                {upload.surface_candidates.map((candidate, index) => <button key={candidate.id} type="button" className="action-control"
                  disabled={controlsBusy} aria-pressed={document.selection?.candidateId === candidate.id}
                  onClick={() => selectFace(candidate.face_index, candidate.id)}>
                  {t("model_texture_surface")} {index + 1} · {Number(candidate.area_mm2.toFixed(1))} {t("model_texture_square_mm")}
                </button>)}
              </div>
            </details>}
            {warnings.map(warning => <p className="studio-layout-warning" key={warning}>{warning}</p>)}
          </section>}
        </div>
      </aside>
      <section className="studio-viewport" aria-label={t("model_texture_view")}>
        <div className="studio-viewport-heading">
          <strong>{t("tab.modelTexture")}</strong>
          <span>{plate.widthMm} × {plate.heightMm} {t("layout_mm")}</span>
          {previewIsBaked && <span className="model-texture-preview-badge">{t("model_texture_color_preview")}</span>}
        </div>
        <div className="studio-canvas-boundary">
          {ready && modelFile ? <ModelTextureCanvas
            key={`${projectEpoch}:${document.model?.assetId}`} active={active} colors={theme}
            bed={{ widthMm: plate.widthMm, heightMm: plate.heightMm, gridVisible: showGrid }}
            selector={{
              file: modelFile, artworkAsset: previewAsset, footprint, surfaceCandidates: upload?.surface_candidates,
              placement, modelRotation: rotation, selectionId: surface?.selection_id,
              selectionReady: Boolean(surface), selecting: busy || !active, bedGridVisible: showGrid,
              onSelectFace: selectFace, onUpdatePlacement: updatePlacement,
              onUpdateModelRotation: updateRotation, onFitArtwork: fitArtwork,
              onTransformGestureStart: beginTransform, onTransformGestureEnd: finishTransform,
              onBedGridVisibleChange: setShowGrid, restoredCamera: document.camera, onCameraPoseChange: updateCamera,
            }} /> : <div className="model-texture-empty">
              <CubeTransparentIcon className="size-12" aria-hidden="true" />
              <p>{modelName ? t("model_texture_analysis_pending") : t("model_texture_empty_hint")}</p>
            </div>}
          {busy && <div className="model-texture-busy-overlay" aria-hidden="true" />}
        </div>
      </section>
      <aside className="studio-inspector" aria-label={t("model_texture_parameters")}>
        <div className="studio-inspector-tabs model-texture-inspector-tabs" role="group" aria-label={t("model_texture_parameters")}>
          {(
            [
              { id: "placement", labelKey: "model_texture_parameters" },
              { id: "conversion", labelKey: "model_texture_conversion_tab" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={panel === item.id}
              onClick={() => setPanel(item.id)}
            >
              {panel === item.id && (
                <motion.span
                  layoutId="model-texture-inspector-pill"
                  className="studio-inspector-tab-pill"
                  transition={MD3_PILL_SPRING}
                />
              )}
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        <div className="studio-inspector-content">
          <div className="studio-tab-panel" hidden={panel !== "placement"}>
          <section className="model-texture-section">
            <h2 className="studio-group-heading">{t("model_texture_placement")}</h2>
            <label className="studio-transform-field">{t("model_texture_placement_mode")}
              <select className={workstationInputClass} value={placement.mode} disabled={!canPlaceArtwork}
                onChange={event => updatePlacement({ mode: event.target.value === "inset" ? "inset" : "edge_to_edge" })}>
                <option value="edge_to_edge">{t("model_surface_mode_edge")}</option>
                <option value="inset">{t("model_surface_mode_inset")}</option>
              </select>
            </label>
            <div className="studio-transform-grid">
              <StudioNumberField label={t("model_surface_offset_x")} value={placement.offset_x_mm} disabled={!canPlaceArtwork} onCommit={offset_x_mm => updatePlacement({ offset_x_mm })} />
              <StudioNumberField label={t("model_surface_offset_y")} value={placement.offset_y_mm} disabled={!canPlaceArtwork} onCommit={offset_y_mm => updatePlacement({ offset_y_mm })} />
              <StudioNumberField label={t("model_surface_scale")} value={placement.scale} disabled={!canPlaceArtwork} min={0.1} max={10} onCommit={scale => updatePlacement({ scale })} />
              <StudioNumberField label={t("model_surface_rotation")} value={placement.rotation_deg} disabled={!canPlaceArtwork} onCommit={rotation_deg => updatePlacement({ rotation_deg })} />
              {placement.mode === "inset" && <StudioNumberField label={t("model_surface_inset")} value={placement.inset_mm} disabled={!canPlaceArtwork} min={0} onCommit={inset_mm => updatePlacement({ inset_mm })} />}
            </div>
            <Button size="sm" label={t("model_surface_fit")} disabled={!canPlaceArtwork} onClick={fitArtwork} />
          </section>
          <section className="model-texture-section">
            <h2 className="studio-group-heading">{t("model_texture_pose")}</h2>
            <div className="studio-transform-grid">
              <StudioNumberField label={t("model_surface_rotation_x")} value={rotation.x_deg} disabled={!ready || controlsBusy} onCommit={x_deg => updateRotation({ x_deg })} />
              <StudioNumberField label={t("model_surface_rotation_y")} value={rotation.y_deg} disabled={!ready || controlsBusy} onCommit={y_deg => updateRotation({ y_deg })} />
              <StudioNumberField label={t("model_surface_rotation_z")} value={rotation.z_deg} disabled={!ready || controlsBusy} onCommit={z_deg => updateRotation({ z_deg })} />
            </div>
          </section>
          </div>
          <div className="studio-tab-panel" hidden={panel !== "conversion"}>
            {panel === "conversion" && exportSelection && conversion && <ModelTextureExportSelection
              key={preview?.session_id}
              selection={exportSelection} savedProfiles={conversion.device.native_filament_profiles ?? {}}
              busy={controlsBusy} onApply={(profiles, buildPlateId) => {
                if (canEdit()) editor.setExportSelection(profiles, buildPlateId);
              }} onCancel={() => { if (canEdit()) editor.dismissExportSelection(); }} />}
            <ModelTextureConversionPanel active={active && panel === "conversion"} busy={controlsBusy} recipe={conversion}
              canConfigure={Boolean(plate.converterSettings)} artworkIsSvg={/\.svg$/i.test(artworkName ?? "")}
              catalog={catalog} catalogLoading={catalogLoading} catalogFailed={catalogFailed} onRetryCatalog={() => setCatalogAttempt(value => value + 1)}
              onConfigure={() => {
                const shared = workspace.project.getState().document.plate.converterSettings;
                if (shared && canEdit()) editor.setConversion(createModelTextureConversion(shared));
              }}
              onChange={recipe => { if (canEdit()) editor.setConversion(recipe); }} />
            {outputWarnings.length > 0 && <section className="model-texture-section">
              <h2 className="studio-group-heading">{t("model_texture_output_warnings")}</h2>
              {outputWarnings.map(warning => <p key={warning} className="studio-layout-warning">{t(warning)}</p>)}
            </section>}
          </div>
        </div>
        <ModelTextureOutput active={active} busy={controlsBusy} canSave={Boolean(document.model || document.artwork || conversion)}
          previewBlocked={previewBlocked} hasPreview={Boolean(preview)} downloadUrl={downloadUrl}
          canGenerate={Boolean(preview && !exportSelection)}
          onSave={() => { if (canEdit()) void workspace.save(); }}
          onPreview={() => { if (canEdit() && !previewBlocked) void editor.preview(catalog ?? EMPTY_CATALOG); }}
          onGenerate={() => { if (canEdit() && !exportSelection) void editor.generate(); }}
          onCheckExport={() => { if (canEdit() && preview) void editor.checkExportSelection(); }} />
      </aside>
    </div>
    <footer className="studio-statusbar">
      <div className="studio-operation-status" aria-live="polite">
        {controlsBusy ? <span>{t(modelBusy || transforming ? "model_texture_working" : "project_working")}</span>
          : exportSelection ? <span role={exportSelection.ready ? "status" : "alert"}>{t(exportSelection.ready
            ? "model_texture_export_edit_hint" : "model_texture_export_selection_hint")}</span>
            : error || projectUi.error ? <span role="alert">{error ?? projectUi.error}</span>
              : projectUi.saved ? <span>{t("project_saved")}</span>
                : <span>{t(generated ? "model_texture_generated" : previewIsBaked ? "model_texture_color_preview" : "model_texture_source_preview")}</span>}
      </div>
    </footer>
  </div>;
}
