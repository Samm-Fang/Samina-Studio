import { createStore } from "zustand/vanilla";
import { convertGenerate, convertPreview, fetchExportMaterialSelection, selectModelSurface, uploadModelSurface } from "../api/converter";
import { closeSession } from "../api/session";
import { apiErrorToVisibleMessage } from "../api/client";
import type { ExportMaterialSelection, GenerateResponse, PreviewResponse, ModelSurfaceSelectResponse, ModelSurfaceUploadResponse } from "../api/types";
import type { createProjectStore } from "../project/store";
import { ProjectAssets, readImageDimensions } from "../project/importFiles";
import { createModelTextureDocument } from "./document";
import type { ModelTextureDocument } from "./document";
import { buildModelTextureRequests } from "./requests";
import type { ModelTextureCatalog } from "./requests";
import { materialSelectionFromExportError } from "../stores/converter/nativeMaterialSelection";

export interface ModelTextureRuntime {
  busy: boolean;
  error: string | null;
  upload: ModelSurfaceUploadResponse | null;
  surface: ModelSurfaceSelectResponse | null;
  preview: PreviewResponse | null;
  generated: GenerateResponse | null;
  exportSelection: ExportMaterialSelection | null;
}

type SurfaceApi = { upload: typeof uploadModelSurface; select: typeof selectModelSurface };
type ConversionApi = { preview: typeof convertPreview; generate: typeof convertGenerate; close: typeof closeSession;
  checkMaterials: typeof fetchExportMaterialSelection };
// Camera navigation is view state; it cannot change which canonical model/face a request owns.
const keyOf = (document: ModelTextureDocument | undefined) => {
  if (!document) return "";
  const { camera: _camera, ...editing } = document;
  return JSON.stringify(editing);
};

/** Independent model editor. Only its durable branch is shared with the project history/archive. */
export function createModelTextureWorkspace(
  project: ReturnType<typeof createProjectStore>, assets: ProjectAssets,
  api: SurfaceApi = { upload: file => uploadModelSurface(file), select: (id, hit) => selectModelSurface(id, hit) },
  conversionApi: ConversionApi = {
    preview: (file, params, signal) => convertPreview(file, params, signal),
    generate: (id, params) => convertGenerate(id, params), close: id => closeSession(id),
    checkMaterials: (id, params) => fetchExportMaterialSelection(id, params),
  },
) {
  const runtime = createStore<ModelTextureRuntime>(() => ({ busy: false, error: null, upload: null, surface: null,
    preview: null, generated: null, exportSelection: null }));
  let sequence = 0;
  let disposed = false;
  let generationParams: ReturnType<typeof buildModelTextureRequests>["generate"] | null = null;
  const generating = new Map<string, number>();
  const pendingClose = new Set<string>();
  const close = (id: string) => {
    if (generating.has(id)) { pendingClose.add(id); return; }
    void conversionApi.close(id).catch(() => { /* Cleanup is best effort; backend TTL remains authoritative. */ });
  };
  const invalidateConversion = () => {
    const id = runtime.getState().preview?.session_id;
    generationParams = null;
    runtime.setState({ preview: null, generated: null, exportSelection: null });
    if (id) close(id);
  };
  const current = () => project.getState().document.modelTexture ?? createModelTextureDocument();
  const commit = (document: ModelTextureDocument) => {
    if (disposed) throw new Error("Model texture workspace is closed");
    project.getState().execute({ type: "set-model-texture", document });
  };
  function edit(document: ModelTextureDocument): boolean {
    try { commit(document); runtime.setState({ error: null }); return true; }
    catch (error) { runtime.setState({ error: apiErrorToVisibleMessage(error) }); return false; }
  }
  const unsubscribe = project.subscribe((next, previous) => {
    const a = next.document.modelTexture;
    const b = previous.document.modelTexture;
    if (next.projectEpoch !== previous.projectEpoch || keyOf(a) !== keyOf(b)) {
      ++sequence;
      invalidateConversion();
      const changedModel = next.projectEpoch !== previous.projectEpoch || a?.model?.assetId !== b?.model?.assetId;
      const changedSelection = changedModel || JSON.stringify(a?.selection) !== JSON.stringify(b?.selection);
      runtime.setState({ busy: false, error: null,
        ...(changedModel ? { upload: null } : {}), ...(changedSelection ? { surface: null } : {}) });
    }
  });

  function begin() {
    if (disposed) throw new Error("Model texture workspace is closed");
    const ticket = ++sequence;
    const state = project.getState();
    const key = keyOf(state.document.modelTexture);
    runtime.setState({ busy: true, error: null });
    return () => !disposed && ticket === sequence && state.projectEpoch === project.getState().projectEpoch &&
      state.document.id === project.getState().document.id && keyOf(project.getState().document.modelTexture) === key;
  }
  async function run(action: (isCurrent: () => boolean) => Promise<void | boolean>): Promise<boolean> {
    const isCurrent = begin();
    try { const committed = await action(isCurrent); return committed === true || isCurrent(); }
    catch (error) {
      if (isCurrent()) {
        const exportSelection = materialSelectionFromExportError(error);
        runtime.setState({ error: apiErrorToVisibleMessage(error), ...(exportSelection ? { exportSelection } : {}) });
      }
      return false;
    } finally { if (isCurrent()) runtime.setState({ busy: false }); }
  }
  function selectionIntent(faceIndex: number, candidateId: string | undefined, response: ModelSurfaceSelectResponse) {
    const indices = response.selection.face_indices;
    if (!Array.isArray(indices) || !indices.length || indices.some(index => !Number.isSafeInteger(index) || index < 0)) {
      throw new Error("The server returned an invalid surface selection");
    }
    return { faceIndex, ...(candidateId ? { candidateId } : {}), faceIndices: [...new Set(indices as number[])].sort((a, b) => a - b) };
  }
  function hit(document: ModelTextureDocument, faceIndex: number, candidateId?: string) {
    return { face_index: faceIndex, ...(candidateId ? { candidate_id: candidateId } : {}), model_transform: {
      rotation_deg: { x: document.rotation.x_deg, y: document.rotation.y_deg, z: document.rotation.z_deg },
    } };
  }

  const workspace = {
    runtime,
    getDocument: current,
    async uploadModel(file: File): Promise<boolean> {
      if (!/\.(stl|obj)$/i.test(file.name) || file.size > 256 * 1024 * 1024) {
        runtime.setState({ error: "Choose an STL/OBJ model no larger than 256 MiB" }); return false;
      }
      const guard = begin();
      try {
        const assetId = await assets.add(file);
        if (!guard()) return false;
        const previous = current();
        commit({ ...createModelTextureDocument(), artwork: previous.artwork, conversion: previous.conversion,
          model: { assetId, filename: file.name, byteLength: file.size } });
        return workspace.restore();
      } catch (error) {
        if (guard()) runtime.setState({ busy: false, error: apiErrorToVisibleMessage(error) });
        return false;
      }
    },
    importArtwork(file: File): Promise<boolean> {
      return run(async isCurrent => {
        const [assetId, dimensions] = await Promise.all([assets.add(file), readImageDimensions(file)]);
        if (!isCurrent()) return;
        commit({ ...current(), artwork: { assetId, filename: file.name, byteLength: file.size,
          width: dimensions.width, height: dimensions.height } });
        return true;
      });
    },
    /** Rebuild canonical server state; saved semantic selection and placement stay unchanged. */
    restore(): Promise<boolean> {
      return run(async isCurrent => {
        const document = current();
        if (!document.model) return;
        const upload = await api.upload(assets.get(document.model.assetId));
        if (!isCurrent()) return;
        let surface: ModelSurfaceSelectResponse | null = null;
        if (document.selection) {
          surface = await api.select(upload.model_file_id, hit(document, document.selection.faceIndex, document.selection.candidateId));
          if (!isCurrent()) return;
          const restored = selectionIntent(document.selection.faceIndex, document.selection.candidateId, surface);
          if (JSON.stringify(restored.faceIndices) !== JSON.stringify([...document.selection.faceIndices].sort((a, b) => a - b))) {
            throw new Error("The saved surface no longer matches the original model");
          }
        }
        invalidateConversion();
        runtime.setState({ upload, surface });
      });
    },
    async selectFace(faceIndex: number, candidateId?: string): Promise<boolean> {
      if (!Number.isSafeInteger(faceIndex) || faceIndex < 0) {
        runtime.setState({ error: "Invalid surface face index" }); return false;
      }
      if (!runtime.getState().upload && !await workspace.restore()) return false;
      const upload = runtime.getState().upload;
      if (!upload) return false;
      const guard = begin();
      try {
        const document = current();
        const surface = await api.select(upload.model_file_id, hit(document, faceIndex, candidateId));
        if (!guard()) return false;
        const selection = selectionIntent(faceIndex, candidateId, surface);
        commit({ ...current(), selection, camera: null, placement: createModelTextureDocument().placement });
        runtime.setState({ surface, busy: false, error: null });
        return true;
      } catch (error) {
        if (guard()) runtime.setState({ busy: false, error: apiErrorToVisibleMessage(error) });
        return false;
      }
    },
    setPlacement(patch: Partial<ModelTextureDocument["placement"]>) {
      const document = current(); return edit({ ...document, placement: { ...document.placement, ...patch } });
    },
    setRotation(patch: Partial<ModelTextureDocument["rotation"]>) {
      const document = current(); return edit({ ...document, rotation: { ...document.rotation, ...patch } });
    },
    setCamera(camera: ModelTextureDocument["camera"]) { return edit({ ...current(), camera }); },
    setConversion(conversion: ModelTextureDocument["conversion"]) { return edit({ ...current(), conversion }); },
    setExportSelection(profiles: Record<string, string>, buildPlateId: string): boolean {
      const document = current();
      if (!document.conversion) { runtime.setState({ error: "Choose a model conversion configuration first" }); return false; }
      const applied = edit({ ...document, conversion: { ...document.conversion, device: {
        ...document.conversion.device, native_filament_profiles: { ...profiles }, build_plate_id: buildPlateId,
      } } });
      if (applied) runtime.setState({ exportSelection: null });
      return applied;
    },
    dismissExportSelection() { runtime.setState({ exportSelection: null }); },
    checkExportSelection(): Promise<boolean> {
      return run(async isCurrent => {
        const preview = runtime.getState().preview;
        const params = generationParams;
        if (!preview || !params) throw new Error("Preview the current model configuration before choosing export materials");
        const selection = await conversionApi.checkMaterials(preview.session_id, structuredClone(params));
        if (isCurrent()) runtime.setState({ exportSelection: selection });
      });
    },
    async preview(catalog: ModelTextureCatalog): Promise<boolean> {
      if (!runtime.getState().surface && !await workspace.restore()) return false;
      return run(async isCurrent => {
        const document = current();
        const { upload, surface } = runtime.getState();
        if (!upload || !surface || !document.artwork) throw new Error("Choose a model surface and artwork before previewing");
        const requests = buildModelTextureRequests(document, upload.model_file_id, surface, catalog);
        // An explicit re-preview also revokes generation from the previous result.
        invalidateConversion();
        const result = await conversionApi.preview(assets.get(document.artwork.assetId), requests.preview);
        if (!isCurrent()) { close(result.session_id); return false; }
        generationParams = requests.generate;
        runtime.setState({ preview: result, generated: null });
      });
    },
    generate(): Promise<boolean> {
      return run(async isCurrent => {
        const preview = runtime.getState().preview;
        const params = generationParams;
        if (!preview || !params) throw new Error("Preview the current model configuration before generating");
        const id = preview.session_id;
        generating.set(id, (generating.get(id) ?? 0) + 1);
        runtime.setState({ generated: null });
        try {
          const selection = await conversionApi.checkMaterials(id, structuredClone(params));
          if (!isCurrent()) return false;
          runtime.setState({ exportSelection: selection.ready ? null : selection });
          if (!selection.ready) throw new Error("Choose compatible native materials and a build plate before generating");
          const generated = await conversionApi.generate(id, structuredClone(params));
          if (isCurrent()) runtime.setState({ generated });
        } finally {
          const count = (generating.get(id) ?? 1) - 1;
          if (count) generating.set(id, count);
          else {
            generating.delete(id);
            if (pendingClose.delete(id)) close(id);
          }
        }
      });
    },
    clearModel() {
      const document = current();
      return edit({ ...createModelTextureDocument(), artwork: document.artwork, conversion: document.conversion });
    },
    dispose() { disposed = true; ++sequence; unsubscribe(); invalidateConversion(); runtime.setState({ busy: false }); },
  };
  return workspace;
}
