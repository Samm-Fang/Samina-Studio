import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { convertPreview, convertGenerate, fetchExportMaterialSelection, selectModelSurface, uploadModelSurface } from "../api/converter";
import type { closeSession } from "../api/session";
import type { ExportMaterialSelection, GenerateResponse, PreviewResponse } from "../api/types";
import { StructureMode } from "../api/types";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { useSettingsStore } from "../stores/settingsStore";
import { createModelTextureConversion } from "../modelTexture/configuration";
import { splitConverterSettings } from "../project/converterSettings";
import type { ModelSurfaceSelectResponse, ModelSurfaceUploadResponse } from "../api/types";
import { createModelTextureDocument } from "../modelTexture/document";
import { createModelTextureWorkspace } from "../modelTexture/workspace";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import { createProject } from "../project/document";
import { importProjectFiles, ProjectAssets } from "../project/importFiles";
import { createProjectStore } from "../project/store";
import type { PlatePlan } from "../project/types";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";

const plate: PlatePlan = {
  widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null, zBoundariesUm: [],
  stackingDirection: "bottom-to-top", presets: { device: null, material: null, process: null },
};
const workspaces: ReturnType<typeof createModelTextureWorkspace>[] = [];
let previousConverter: ReturnType<typeof useConverterStore.getState>;
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  previousConverter = useConverterStore.getState();
});
afterEach(() => {
  workspaces.splice(0).forEach(workspace => workspace.dispose());
  useConverterStore.setState(previousConverter, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function model(name = "original.stl") { return new File(["solid original\nendsolid original\n"], name, { type: "model/stl" }); }
function artwork(name = "art.svg") { return new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 7 137 53"/>'], name, { type: "image/svg+xml" }); }
function uploaded(id = "model-current"): ModelSurfaceUploadResponse {
  return { status: "ok", model_file_id: id, summary: {
    vertex_count: 8, face_count: 12, bounds_min_mm: [0, 0, 0], bounds_max_mm: [20, 30, 10],
    extents_mm: [20, 30, 10], is_watertight: true, is_winding_consistent: true, body_count: 1, unit_warning: null,
  }, surface_candidates: [], warnings: [] };
}
function selected(id = "selection-current", faceIndices = [2, 3]): ModelSurfaceSelectResponse {
  return { status: "ok", selection_id: id,
    selection: { face_indices: faceIndices, normal: [0, 0, 1], plane_origin: [0, 0, 10], face_count: faceIndices.length, area_mm2: 600 },
    footprint: { frame: { origin: [0, 0, 10], normal: [0, 0, 1], u_axis: [1, 0, 0], v_axis: [0, 1, 0] },
      outer: [[0, 0], [20, 0], [20, 30], [0, 30]], holes: [], bounds_min: [0, 0], bounds_max: [20, 30],
      bounds_width_mm: 20, bounds_height_mm: 30, area_mm2: 600, hole_count: 0, face_indices: faceIndices }, warnings: [] };
}
function previewed(id = "model-preview"): PreviewResponse {
  return { session_id: id, status: "ok", message: "", preview_url: "/preview.png", preview_glb_url: null,
    palette: [], dimensions: { width: 20, height: 30 }, warnings: [] };
}
function exportSelection(ready = true): ExportMaterialSelection {
  return { ready, materials: [], build_plates: [], issues: [], slicer_id: "test", machine_uid: "machine",
    nozzle_uid: "0.4", device_profile_id: "profile", machine_profile_id: "machine", build_plate_uid: "plate" };
}
function setup() {
  const project = createProjectStore(createProject("model-project", "Independent editors", plate));
  const assets = new ProjectAssets();
  const api = {
    upload: vi.fn<typeof uploadModelSurface>().mockResolvedValue(uploaded()),
    select: vi.fn<typeof selectModelSurface>().mockResolvedValue(selected()),
  };
  const conversion = {
    preview: vi.fn<typeof convertPreview>().mockResolvedValue(previewed()),
    generate: vi.fn<typeof convertGenerate>().mockResolvedValue({ status: "ok", message: "", download_url: "/download/final.3mf" }),
    close: vi.fn<typeof closeSession>().mockResolvedValue(undefined),
    checkMaterials: vi.fn<typeof fetchExportMaterialSelection>().mockResolvedValue(exportSelection()),
  };
  const workspace = createModelTextureWorkspace(project, assets, api, conversion);
  workspaces.push(workspace);
  return { project, assets, api, workspace, conversion };
}

async function readyToPreview() {
  const context = setup();
  await context.workspace.uploadModel(model());
  await context.workspace.selectFace(2);
  await context.workspace.importArtwork(artwork());
  const recipe = exportConverterRecipe({ ...DEFAULT_STATE, source_version: "material", selectedMaterialDirNames: ["cyan", "white"],
    materialBackingMaterialDirName: "white", structure_mode: StructureMode.SINGLE_SIDED, backing_infill_density_percent: 100,
    separate_backing: false, add_loop: false, enable_relief: false, enable_coating: false, enable_cloisonne: false,
    enable_fridge_magnet: false, largeFormatEnabled: false, puzzleEnabled: false },
  { ...useSettingsStore.getState(), enableBaseLayerHeightModifier: false });
  context.workspace.setConversion(recipe);
  return context;
}

describe("model-owned preview and generation", () => {
  const catalog = { luts: [], nativeBrands: [] };
  it("opens ready export choices without generating and can dismiss or apply unchanged choices", async () => {
    const { workspace, conversion, project } = await readyToPreview();
    expect(await workspace.checkExportSelection()).toBe(false);
    expect(conversion.checkMaterials).not.toHaveBeenCalled();
    expect(await workspace.preview(catalog)).toBe(true);
    expect(await workspace.checkExportSelection()).toBe(true);
    expect(workspace.runtime.getState().exportSelection?.ready).toBe(true);
    expect(conversion.generate).not.toHaveBeenCalled();
    workspace.dismissExportSelection();
    expect(workspace.runtime.getState().exportSelection).toBeNull();
    const recipe = workspace.getDocument().conversion!;
    const profiles = recipe.device.native_filament_profiles ?? {};
    const plateId = recipe.device.build_plate_id ?? "";
    expect(workspace.setExportSelection(profiles, plateId)).toBe(true);
    expect(await workspace.preview(catalog)).toBe(true);
    expect(await workspace.checkExportSelection()).toBe(true);
    const document = project.getState().document;
    const preview = workspace.runtime.getState().preview;
    expect(workspace.setExportSelection(profiles, plateId)).toBe(true);
    expect(project.getState().document).toBe(document);
    expect(workspace.runtime.getState().preview).toBe(preview);
    expect(workspace.runtime.getState().exportSelection).toBeNull();
  });
  it("does not publish export choices for an edited model", async () => {
    const { workspace, conversion } = await readyToPreview();
    expect(await workspace.preview(catalog)).toBe(true);
    const pending = deferred<ExportMaterialSelection>();
    conversion.checkMaterials.mockReturnValueOnce(pending.promise);
    const task = workspace.checkExportSelection();
    workspace.setPlacement({ scale: 1.5 });
    pending.resolve(exportSelection());
    expect(await task).toBe(false);
    expect(workspace.runtime.getState().exportSelection).toBeNull();
  });
  it("initializes an independent model configuration from explicitly chosen project settings", async () => {
    const { workspace } = await readyToPreview();
    const shared = splitConverterSettings(workspace.getDocument().conversion!).plate;
    shared.geometry.structure_mode = "Double-sided";
    shared.geometry.separate_backing = true;
    shared.device.enable_base_layer_height_modifier = true;
    shared.device.native_filament_profiles = { cyan: "Cyan PETG" };
    const recipe = createModelTextureConversion(shared);
    expect(recipe.geometry).toMatchObject({ structure_mode: "Single-sided", separate_backing: false, backing_infill_density_percent: 100 });
    expect(recipe.device).toMatchObject({ enable_base_layer_height_modifier: false, native_filament_profiles: { cyan: "Cyan PETG" } });
    shared.source!.selected_material_dir_names.push("black");
    shared.device.native_filament_profiles.cyan = "Other";
    expect(recipe.source!.selected_material_dir_names).toEqual(["cyan", "white"]);
    expect(recipe.device.native_filament_profiles).toEqual({ cyan: "Cyan PETG" });
    expect(workspace.setConversion(recipe)).toBe(true);
    expect(await workspace.preview(catalog)).toBe(true);
  });
  it("requires explicit model-native export choices and re-previews them without changing 2D settings", async () => {
    const { workspace, conversion } = await readyToPreview();
    const required = exportSelection(false);
    conversion.checkMaterials.mockResolvedValueOnce(required);
    expect(await workspace.preview(catalog)).toBe(true);
    expect(await workspace.generate()).toBe(false);
    expect(conversion.generate).not.toHaveBeenCalled();
    expect(workspace.runtime.getState().exportSelection).toEqual(required);
    const old2d = useConverterStore.getState();
    const oldSettings = useSettingsStore.getState();
    expect(workspace.setExportSelection({ cyan: "Cyan PETG" }, "textured")).toBe(true);
    expect(workspace.runtime.getState().preview).toBeNull();
    expect(useConverterStore.getState()).toBe(old2d);
    expect(useSettingsStore.getState()).toBe(oldSettings);
    expect(await workspace.preview(catalog)).toBe(true);
    expect(await workspace.generate()).toBe(true);
    expect(conversion.generate.mock.calls[0][1]).toMatchObject({ native_filament_profiles: { cyan: "Cyan PETG" }, build_plate_id: "textured" });
  });
  it("does not generate when the model changes during material preflight", async () => {
    const { workspace, conversion } = await readyToPreview();
    const result = exportSelection();
    const pending = deferred<typeof result>();
    conversion.checkMaterials.mockReturnValueOnce(pending.promise);
    expect(await workspace.preview(catalog)).toBe(true);
    const task = workspace.generate();
    workspace.setPlacement({ scale: 2 });
    expect(conversion.close).not.toHaveBeenCalled();
    pending.resolve(result);
    expect(await task).toBe(false);
    expect(conversion.generate).not.toHaveBeenCalled();
    expect(conversion.close).toHaveBeenCalledWith("model-preview");
  });
  it("retains actionable native choices when generation rejects a changed material catalog", async () => {
    const { workspace, conversion } = await readyToPreview();
    const selection = exportSelection(false);
    conversion.generate.mockRejectedValueOnce({ response: { status: 422, data: {
      detail: { error: "native_material_selection_required", material_selection: selection },
    } } });
    expect(await workspace.preview(catalog)).toBe(true);
    expect(await workspace.generate()).toBe(false);
    expect(workspace.runtime.getState().exportSelection).toEqual(selection);
    expect(workspace.runtime.getState().generated).toBeNull();
    expect(workspace.runtime.getState().busy).toBe(false);
  });
  it("revokes the old preview when explicit model analysis replaces canonical IDs", async () => {
    const { workspace, api, conversion } = await readyToPreview();
    expect(await workspace.preview(catalog)).toBe(true);
    api.upload.mockResolvedValueOnce(uploaded("reanalyzed"));
    expect(await workspace.restore()).toBe(true);
    expect(workspace.runtime.getState().upload?.model_file_id).toBe("reanalyzed");
    expect(workspace.runtime.getState().preview).toBeNull();
    expect(conversion.close).toHaveBeenCalledWith("model-preview");
    expect(await workspace.generate()).toBe(false);
    expect(await workspace.preview(catalog)).toBe(true);
    expect(conversion.preview.mock.calls[1][1].surface_model_file_id).toBe("reanalyzed");
  });
  it("requires its own preview and uses captured surface, material and device settings", async () => {
    const { workspace, conversion } = await readyToPreview();
    expect(await workspace.generate()).toBe(false);
    expect(conversion.generate).not.toHaveBeenCalled();
    expect(await workspace.preview(catalog)).toBe(true);
    expect(conversion.preview.mock.calls[0][0].name).toBe("art.svg");
    expect(conversion.preview.mock.calls[0][1]).toMatchObject({ surface_model_file_id: "model-current", selected_materials: ["cyan", "white"], material_backing_material_index: 1 });
    useConverterStore.setState({ sessionId: "unrelated-2d", selectedMaterialDirNames: ["black"] });
    expect(await workspace.generate()).toBe(true);
    expect(conversion.generate).toHaveBeenCalledWith("model-preview", expect.objectContaining({ selected_materials: ["cyan", "white"], surface_model_file_id: "model-current" }));
    expect(workspace.runtime.getState().generated?.download_url).toBe("/download/final.3mf");
  });
  it("rejects unsupported settings instead of silently discarding them", async () => {
    const { workspace, conversion } = await readyToPreview();
    const recipe = workspace.getDocument().conversion!;
    workspace.setConversion({ ...recipe, relief: { ...recipe.relief, enable_relief: true } });
    expect(await workspace.preview(catalog)).toBe(false);
    expect(conversion.preview).not.toHaveBeenCalled();
    expect(workspace.runtime.getState().error).toMatch(/single-sided/);
  });
  it("rejects a missing native brand instead of accepting a catalog fallback", async () => {
    const { workspace, conversion } = await readyToPreview();
    const recipe = workspace.getDocument().conversion!;
    workspace.setConversion({ ...recipe, source: { ...recipe.source!, source_version: "native",
      selected_native_brand_key: "missing-brand", selected_native_db_names: ["A1"], color_layers: 5, layer_height_mm: 0.08 } });
    expect(await workspace.preview({ luts: [], nativeBrands: [{ brand_key: "other-brand", material_type: "PLA",
      vendor: "Other", display_name: "Other", db_options: [{ name: "A1", path: "/a.json", color_mode: "8-Color Max" }],
      default_db_names: ["A1"], supported_modes: [{ color_layers: 5, layer_height_mm: 0.08 }] }] })).toBe(false);
    expect(conversion.preview).not.toHaveBeenCalled();
    expect(workspace.runtime.getState().error).toMatch(/native material selection/);
  });
  it("closes late preview sessions after a model edit and refuses stale generation", async () => {
    const { workspace, conversion } = await readyToPreview();
    const pending = deferred<PreviewResponse>();
    conversion.preview.mockReturnValueOnce(pending.promise);
    const task = workspace.preview(catalog);
    workspace.setPlacement({ offset_x_mm: 3 });
    pending.resolve(previewed());
    expect(await task).toBe(false);
    expect(conversion.close).toHaveBeenCalledWith("model-preview");
    expect(workspace.runtime.getState().preview).toBeNull();
    expect(await workspace.generate()).toBe(false);
  });
  it("keeps camera navigation valid but retires edited sessions only after in-flight generation settles", async () => {
    const { workspace, conversion } = await readyToPreview();
    expect(await workspace.preview(catalog)).toBe(true);
    const pending = deferred<GenerateResponse>();
    conversion.generate.mockReturnValueOnce(pending.promise);
    const task = workspace.generate();
    await vi.waitFor(() => expect(conversion.generate).toHaveBeenCalledOnce());
    workspace.setCamera({ position: [0, -100, 200], target: [0, 0, 0], up: [0, 0, 1], fov: 45, near: 0.1, far: 2000 });
    expect(workspace.runtime.getState().preview?.session_id).toBe("model-preview");
    workspace.setRotation({ z_deg: 30 });
    expect(conversion.close).not.toHaveBeenCalled();
    pending.resolve({ status: "ok", message: "", download_url: "/download/stale.3mf" });
    expect(await task).toBe(false);
    expect(conversion.close).toHaveBeenCalledWith("model-preview");
    expect(workspace.runtime.getState().generated).toBeNull();
  });
  it("closes its preview on disposal without closing the independent final download", async () => {
    const { workspace, conversion } = await readyToPreview();
    expect(await workspace.preview(catalog)).toBe(true);
    expect(await workspace.generate()).toBe(true);
    workspace.dispose();
    expect(conversion.close.mock.calls).toEqual([["model-preview"]]);
  });
  it("keeps the newest preview when requests resolve out of order", async () => {
    const { workspace, conversion } = await readyToPreview();
    const older = deferred<PreviewResponse>();
    conversion.preview.mockReturnValueOnce(older.promise).mockResolvedValueOnce(previewed("newer"));
    const first = workspace.preview(catalog);
    expect(await workspace.preview(catalog)).toBe(true);
    older.resolve(previewed("older"));
    expect(await first).toBe(false);
    expect(workspace.runtime.getState().preview?.session_id).toBe("newer");
    expect(conversion.close.mock.calls).toEqual([["older"]]);
    expect(await workspace.generate()).toBe(true);
    expect(conversion.generate.mock.calls[0][0]).toBe("newer");
  });
  it("cleans up a preview arriving after disposal", async () => {
    const { workspace, conversion } = await readyToPreview();
    const pending = deferred<PreviewResponse>();
    conversion.preview.mockReturnValueOnce(pending.promise);
    const task = workspace.preview(catalog);
    workspace.dispose();
    pending.resolve(previewed());
    expect(await task).toBe(false);
    expect(workspace.runtime.getState().preview).toBeNull();
    expect(conversion.close).toHaveBeenCalledWith("model-preview");
  });
});

describe("independent model texture document and runtime", () => {
  it("rejects an incomplete archived model branch before replacing any live state", async () => {
    const { workspace, project, assets } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    const document = project.getState().document;
    const archive = JSON.parse(await (await encodeProjectArchive(document, assets)).text());
    delete archive.document.modelTexture.model;
    await expect(decodeProjectArchive(new Blob([JSON.stringify(archive)]))).rejects.toThrow(/incomplete model texture/i);
    expect(project.getState().document).toBe(document);
  });

  it("keeps canonical restore valid when only the saved camera changes", async () => {
    const { workspace, api, project } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    expect(await workspace.selectFace(2)).toBe(true);
    const upload = deferred<ModelSurfaceUploadResponse>();
    api.upload.mockReturnValueOnce(upload.promise);
    const pending = workspace.restore();
    const camera = { position: [50, 40, 30] as [number, number, number], target: [0, 0, 0] as [number, number, number],
      up: [0, 0, 1] as [number, number, number], fov: 45, near: 0.1, far: 5000 };
    expect(workspace.setCamera(camera)).toBe(true);
    expect(workspace.runtime.getState().busy).toBe(true);
    upload.resolve(uploaded("fresh-camera-independent"));
    expect(await pending).toBe(true);
    expect(project.getState().document.modelTexture?.camera).toEqual(camera);
    expect(workspace.runtime.getState().upload?.model_file_id).toBe("fresh-camera-independent");
  });

  it("keeps model editing separate from 2D objects, selection, derived results and the active converter", async () => {
    const { project, assets, workspace } = setup();
    const [id] = await importProjectFiles(project, assets, [artwork("two-dimensional.svg")], { widthMm: 60 });
    project.getState().select(id);
    const task = project.getState().beginTask(id);
    expect(project.getState().finishTask(task, { preview: "/api/files/2d-preview" })).toBe(true);
    useConverterStore.setState({ ...DEFAULT_STATE, imageFile: artwork("active-2d.svg"), target_width_mm: 83.125, target_height_mm: 32.75 });
    const converter = useConverterStore.getState();
    const before = project.getState();
    expect(await workspace.uploadModel(model())).toBe(true);
    expect(await workspace.importArtwork(artwork("model-art.svg"))).toBe(true);
    expect(await workspace.selectFace(2, "surface-2")).toBe(true);
    workspace.setPlacement({ offset_x_mm: 2.5, rotation_deg: 17.25, scale: 0.8 });
    workspace.setRotation({ x_deg: 12, z_deg: 48 });
    expect(project.getState().document.objects).toEqual(before.document.objects);
    expect(project.getState().document.sources).toEqual(before.document.sources);
    expect(project.getState().selectedObjectId).toBe(id);
    expect(project.getState().derived[id]).toBe(before.derived[id]);
    expect(project.getState().generations[id]).toBe(before.generations[id]);
    expect(useConverterStore.getState()).toBe(converter);
    const modelDocument = workspace.getDocument();
    project.getState().execute({ type: "edit-object", objectId: id, changes: { transform: {
      ...before.document.objects[0].transform, widthMm: 91.25,
    } } });
    expect(workspace.getDocument()).toEqual(modelDocument);
    expect(workspace.runtime.getState().surface?.selection_id).toBe("selection-current");
  });

  it("rejects an older upload response even when the exact same File instance is uploaded twice", async () => {
    const { api, workspace, project } = setup();
    const first = deferred<ModelSurfaceUploadResponse>();
    const second = deferred<ModelSurfaceUploadResponse>();
    api.upload.mockReset().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const file = model();
    const pendingFirst = workspace.uploadModel(file);
    await vi.waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
    const pendingSecond = workspace.uploadModel(file);
    await vi.waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
    second.resolve(uploaded("newer-upload"));
    expect(await pendingSecond).toBe(true);
    const document = project.getState().document;
    first.resolve(uploaded("older-upload"));
    expect(await pendingFirst).toBe(false);
    expect(workspace.runtime.getState()).toMatchObject({ busy: false, error: null, upload: { model_file_id: "newer-upload" } });
    expect(project.getState().document).toBe(document);
  });

  it("publishes only the latest face selection and keeps its matching canonical runtime surface", async () => {
    const { api, workspace } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    const first = deferred<ModelSurfaceSelectResponse>();
    const second = deferred<ModelSurfaceSelectResponse>();
    api.select.mockReset().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const oldSelection = workspace.selectFace(2, "surface-2");
    const newSelection = workspace.selectFace(6, "surface-6");
    second.resolve(selected("newer-selection", [7, 6]));
    expect(await newSelection).toBe(true);
    first.resolve(selected("older-selection", [2, 3]));
    expect(await oldSelection).toBe(false);
    expect(workspace.getDocument().selection).toEqual({ faceIndex: 6, candidateId: "surface-6", faceIndices: [6, 7] });
    expect(workspace.runtime.getState().surface?.selection_id).toBe("newer-selection");
    expect(workspace.runtime.getState().busy).toBe(false);
  });

  it.each(["upload", "select"] as const)("does not publish a late %s after replacing even the same project ID", async operation => {
    const { api, workspace, project } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    const upload = deferred<ModelSurfaceUploadResponse>();
    const selection = deferred<ModelSurfaceSelectResponse>();
    api.upload.mockReturnValueOnce(upload.promise);
    api.select.mockReturnValueOnce(selection.promise);
    const pending = operation === "upload" ? workspace.restore() : workspace.selectFace(2);
    project.getState().replace(project.getState().document);
    const afterReplace = project.getState();
    upload.resolve(uploaded("stale-model"));
    selection.resolve(selected("stale-selection"));
    expect(await pending).toBe(false);
    expect(project.getState().document).toBe(afterReplace.document);
    expect(project.getState().past).toBe(afterReplace.past);
    expect(workspace.runtime.getState()).toEqual({ busy: false, error: null, upload: null, surface: null, preview: null, generated: null, exportSelection: null });
  });

  it("rebuilds upload and canonical selection from original bytes without changing saved placement, rotation or history", async () => {
    const { api, workspace, project, assets } = setup();
    const original = model();
    expect(await workspace.uploadModel(original)).toBe(true);
    expect(await workspace.importArtwork(artwork())).toBe(true);
    expect(await workspace.selectFace(2, "surface-2")).toBe(true);
    workspace.setPlacement({ mode: "inset", offset_x_mm: 3.125, offset_y_mm: -2.25, scale: 0.7, rotation_deg: 38, inset_mm: 1.2 });
    workspace.setRotation({ x_deg: 180, y_deg: 12.5, z_deg: -43.25 });
    workspace.setCamera({ position: [50, 80, 30], target: [0, 0, 10], up: [0, 1, 0], fov: 45, near: 0.1, far: 5000 });
    const archive = await encodeProjectArchive(project.getState().document, assets);
    const restored = await decodeProjectArchive(archive);
    assets.replaceFrom(restored.assets);
    project.getState().replace(restored.document);
    const before = project.getState();
    expect(workspace.runtime.getState().upload).toBeNull();
    api.upload.mockClear().mockResolvedValue(uploaded("fresh-model-id"));
    api.select.mockClear().mockResolvedValue(selected("fresh-selection-id", [3, 2]));
    expect(await workspace.restore()).toBe(true);
    expect(api.upload).toHaveBeenCalledOnce();
    expect(await api.upload.mock.calls[0][0].text()).toBe(await original.text());
    expect(api.select).toHaveBeenCalledExactlyOnceWith("fresh-model-id", { face_index: 2, candidate_id: "surface-2",
      model_transform: { rotation_deg: { x: 180, y: 12.5, z: -43.25 } } });
    expect(project.getState().document).toBe(before.document);
    expect(project.getState().past).toBe(before.past);
    expect(workspace.runtime.getState()).toMatchObject({ busy: false, error: null,
      upload: { model_file_id: "fresh-model-id" }, surface: { selection_id: "fresh-selection-id" } });
  });

  it("rejects restored faces that differ from the saved selection without publishing partial new runtime", async () => {
    const { api, workspace, project } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    expect(await workspace.selectFace(2, "surface-2")).toBe(true);
    workspace.setPlacement({ offset_x_mm: 9.125 });
    project.getState().replace(project.getState().document);
    const before = project.getState();
    api.upload.mockResolvedValueOnce(uploaded("replacement-upload"));
    api.select.mockResolvedValueOnce(selected("wrong-selection", [2, 4]));
    expect(await workspace.restore()).toBe(false);
    expect(project.getState().document).toBe(before.document);
    expect(project.getState().past).toBe(before.past);
    expect(workspace.runtime.getState()).toMatchObject({ busy: false, upload: null, surface: null });
    expect(workspace.runtime.getState().error).toMatch(/no longer matches/i);
  });

  it("archives model and artwork referenced only by history and restores their exact bytes through undo", async () => {
    const { workspace, project, assets } = setup();
    const original = model();
    const picture = artwork();
    expect(await workspace.uploadModel(original)).toBe(true);
    expect(await workspace.importArtwork(picture)).toBe(true);
    expect(await workspace.selectFace(2)).toBe(true);
    const modelDocument = workspace.getDocument();
    const projectWithModel = project.getState().document;
    project.getState().execute({ type: "set-model-texture", document: createModelTextureDocument() });
    const { document, past, future } = project.getState();
    const archive = await encodeProjectArchive(document, assets, { past, future });
    const restored = await decodeProjectArchive(archive);
    expect(restored.document.modelTexture?.model).toBeNull();
    expect(await restored.assets.get(modelDocument.model!.assetId).text()).toBe(await original.text());
    expect(await restored.assets.get(modelDocument.artwork!.assetId).text()).toBe(await picture.text());
    expect(await archive.text()).not.toContain("model-current");
    expect(await archive.text()).not.toContain("selection-current");
    project.getState().replace(restored.document, restored.history);
    project.getState().undo();
    expect(project.getState().document).toEqual(projectWithModel);
    project.getState().redo();
    expect(project.getState().document).toEqual(document);
  });

  it.each(["model", "artwork"] as const)("rejects a mismatched %s byte length in historical archive metadata", async kind => {
    const { workspace, project, assets } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    expect(await workspace.importArtwork(artwork())).toBe(true);
    const before = project.getState().document;
    project.getState().execute({ type: "set-model-texture", document: createModelTextureDocument() });
    const { document, past, future } = project.getState();
    const archive = JSON.parse(await (await encodeProjectArchive(document, assets, { past, future })).text());
    archive.history.past.at(-1).modelTexture[kind].byteLength++;
    await expect(decodeProjectArchive(new Blob([JSON.stringify(archive)]))).rejects.toThrow(/size mismatch/i);
    expect(project.getState().document).not.toBe(before);
    expect(project.getState().document).toBe(document);
  });

  it.each([
    { description: "NaN offset", edit: (workspace: ReturnType<typeof createModelTextureWorkspace>) => workspace.setPlacement({ offset_x_mm: Number.NaN, scale: 1.5 }) },
    { description: "zero scale", edit: (workspace: ReturnType<typeof createModelTextureWorkspace>) => workspace.setPlacement({ scale: 0, inset_mm: 1 }) },
    { description: "negative inset", edit: (workspace: ReturnType<typeof createModelTextureWorkspace>) => workspace.setPlacement({ inset_mm: -1, rotation_deg: 35 }) },
    { description: "infinite rotation", edit: (workspace: ReturnType<typeof createModelTextureWorkspace>) => workspace.setRotation({ x_deg: Infinity, z_deg: 90 }) },
    { description: "zero camera up", edit: (workspace: ReturnType<typeof createModelTextureWorkspace>) => workspace.setCamera({ position: [10, 20, 30], target: [0, 0, 0], up: [0, 0, 0], fov: 45, near: 0.1, far: 5000 }) },
  ])("reports $description without partially updating the document or server state", async ({ edit }) => {
    const { workspace, project } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    const before = project.getState();
    const runtime = workspace.runtime.getState();
    expect(edit(workspace)).toBe(false);
    expect(project.getState().document).toBe(before.document);
    expect(project.getState().past).toBe(before.past);
    expect(workspace.runtime.getState().error).toMatch(/invalid/i);
    expect(workspace.runtime.getState().upload).toBe(runtime.upload);
    expect(workspace.runtime.getState().surface).toBe(runtime.surface);
    expect(workspace.runtime.getState().busy).toBe(runtime.busy);
  });

  it("leaves the saved selection and history unchanged after an invalid server selection", async () => {
    const { workspace, project, api } = setup();
    expect(await workspace.uploadModel(model())).toBe(true);
    expect(await workspace.selectFace(2)).toBe(true);
    const before = project.getState();
    const surface = workspace.runtime.getState().surface;
    api.select.mockResolvedValueOnce(selected("invalid-selection", [-1]));
    expect(await workspace.selectFace(4)).toBe(false);
    expect(project.getState().document).toBe(before.document);
    expect(project.getState().past).toBe(before.past);
    expect(workspace.runtime.getState().surface).toBe(surface);
    expect(workspace.runtime.getState().error).toMatch(/invalid surface selection/i);
  });

  it("does not publish a pending upload after disposal", async () => {
    const { workspace, api, project } = setup();
    const upload = deferred<ModelSurfaceUploadResponse>();
    api.upload.mockReturnValueOnce(upload.promise);
    const pending = workspace.uploadModel(model());
    await vi.waitFor(() => expect(api.upload).toHaveBeenCalledOnce());
    workspace.dispose();
    const document = project.getState().document;
    upload.resolve(uploaded("closed-workspace"));
    expect(await pending).toBe(false);
    expect(project.getState().document).toBe(document);
    expect(workspace.runtime.getState()).toMatchObject({ busy: false, upload: null });
  });
});
