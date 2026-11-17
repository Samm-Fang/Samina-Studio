import { afterEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { DEFAULT_STATE } from "../stores/converter";
import { DEFAULT_SETTINGS } from "../stores/settingsStore";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { createProject } from "../project/document";
import { splitConverterSettings, joinConverterSettings } from "../project/converterSettings";
import { createProjectStore } from "../project/store";
import { importProjectFiles, ProjectAssets } from "../project/importFiles";
import { ProjectEditorBridge } from "../project/editorBridge";
import type { CapturedEditor, EditorInput, EditorPort } from "../project/editorBridge";
import type { ConverterRecipe } from "../recipe/types";

afterEach(() => vi.unstubAllGlobals());

async function setup(recipe: ConverterRecipe = exportConverterRecipe(DEFAULT_STATE, DEFAULT_SETTINGS)) {
  vi.stubGlobal("crypto", webcrypto);
  const parts = splitConverterSettings(recipe);
  const store = createProjectStore(createProject("project", "Artwork", {
    widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null,
    zBoundariesUm: [], stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null }, converterSettings: parts.plate,
  }));
  const assets = new ProjectAssets();
  const file = new File(['<svg viewBox="0 0 100 100"/>'], "art.svg", { type: "image/svg+xml" });
  const ids = await importProjectFiles(store, assets, [file, file], { widthMm: recipe.base.target_width_mm });
  for (const object of store.getState().document.objects) {
    store.getState().execute({ type: "edit-object", objectId: object.id, changes: {
      transform: { ...object.transform, widthMm: recipe.base.target_width_mm, heightMm: recipe.base.target_height_mm },
      outline: { enabled: recipe.outline.enable_outline, widthMm: recipe.outline.outline_width },
      converterSettings: { ...parts.object, heightmapAssetId: null, workshopSource: null },
    } });
  }
  let active: EditorInput = { recipe, originalFile: file, workingFile: file, heightmapFile: null, editorFile: null, workshopSource: null };
  const capture = vi.fn(async (): Promise<CapturedEditor> => ({ ...active, isCurrent: () => true }));
  const prepare = vi.fn(async (input: EditorInput) => input);
  const load = vi.fn((input: EditorInput) => { active = input; });
  const port: EditorPort<EditorInput> = { capture, prepare, load };
  const bridge = new ProjectEditorBridge(store, assets, port);
  bridge.bindCurrentObject(ids[0]);
  return { store, assets, file, ids, capture, prepare, load, bridge, getActive: () => active };
}

describe("converter parameter ownership", () => {
  it.each(["legacy", "material"])("round-trips all exported %s fields through distinct owners", async source_version => {
    const recipe = exportConverterRecipe({ ...DEFAULT_STATE,
      source_version: source_version as "legacy" | "material", target_width_mm: 70, target_height_mm: 35,
      enable_outline: true, outline_width: 0.6, materialLayerCount: 8,
      selectedMaterialDirNames: ["cyan", "magenta"], model_only: true,
      enable_relief: true, color_height_map: { ff0000: 0.5 },
    }, DEFAULT_SETTINGS);
    const { store } = await setup(recipe);
    const { document } = store.getState();
    expect(joinConverterSettings(document.objects[0], document.plate)).toEqual(recipe);
    expect(document.objects[0].converterSettings?.base).not.toHaveProperty("target_width_mm");
    expect(document.objects[0].converterSettings?.source).not.toHaveProperty("material_layer_count");
    expect(document.plate.converterSettings?.source).not.toHaveProperty("model_only");
  });

  it("projects updated shared materials to every object without copying another object's dimensions", async () => {
    const { store } = await setup();
    const document = store.getState().document;
    const changed = structuredClone(document.plate);
    changed.converterSettings!.source!.selected_material_dir_names = ["new-profile"];
    store.getState().execute({ type: "set-plate", plate: changed });
    for (const object of store.getState().document.objects) {
      const recipe = joinConverterSettings(object, store.getState().document.plate);
      expect(recipe.source!.selected_material_dir_names).toEqual(["new-profile"]);
      expect(recipe.base.target_width_mm).toBe(object.transform.widthMm);
    }
  });
});

describe("confirmed editor switching", () => {
  it("captures object edits and checkpoint before activating another object", async () => {
    const env = await setup();
    const edited = structuredClone(env.getActive().recipe);
    edited.outline = { enable_outline: true, outline_width: 2.5 };
    const checkpoint = new File(["confirmed pixels and masks"], "editor.gz");
    env.capture.mockResolvedValueOnce({ ...env.getActive(), recipe: edited, editorFile: checkpoint, isCurrent: () => true });
    await env.bridge.activate(env.ids[1]);
    expect(env.bridge.activeObjectId).toBe(env.ids[1]);
    expect(env.store.getState().selectedObjectId).toBe(env.ids[1]);
    expect(env.store.getState().document.objects[0].outline).toEqual({ enabled: true, widthMm: 2.5 });
    const checkpointId = env.store.getState().document.objects[0].editorCheckpointAssetId!;
    expect(await env.assets.get(checkpointId).text()).toBe("confirmed pixels and masks");
    expect(env.getActive().recipe.outline).not.toEqual(edited.outline);
    await env.bridge.activate(env.ids[0]);
    expect(env.getActive().recipe.outline).toEqual(edited.outline);
    expect(await env.getActive().editorFile!.text()).toBe("confirmed pixels and masks");
  });

  it("leaves the current editor and selection intact when the receipt barrier rejects capture", async () => {
    const env = await setup();
    env.capture.mockRejectedValueOnce(new Error("Unknown commit receipt"));
    await expect(env.bridge.activate(env.ids[1])).rejects.toThrow(/Unknown/);
    expect(env.load).not.toHaveBeenCalled();
    expect(env.store.getState().selectedObjectId).toBe(env.ids[0]);
    expect(env.bridge.activeObjectId).toBe(env.ids[0]);
    expect(env.bridge.isBusy).toBe(false);
  });

  it("does not switch if the editor changes during asynchronous asset capture", async () => {
    const env = await setup();
    const before = env.store.getState().document;
    env.capture.mockResolvedValueOnce({ ...env.getActive(), isCurrent: () => false });
    await expect(env.bridge.activate(env.ids[1])).rejects.toThrow(/changed/);
    expect(env.store.getState().document).toBe(before);
    expect(env.load).not.toHaveBeenCalled();
  });

  it("prepares without mutation and restores the previous object if synchronous loading fails", async () => {
    const env = await setup();
    env.load.mockImplementationOnce(() => { throw new Error("Load failed"); });
    await expect(env.bridge.activate(env.ids[1])).rejects.toThrow(/Load failed/);
    expect(env.load).toHaveBeenCalledTimes(2);
    expect(env.bridge.activeObjectId).toBe(env.ids[0]);
    expect(env.store.getState().selectedObjectId).toBe(env.ids[0]);
  });

  it("serializes switching and refuses a prepared result after project replacement", async () => {
    const env = await setup();
    let release!: (input: EditorInput) => void;
    let prepared!: EditorInput;
    env.prepare.mockImplementationOnce(input => { prepared = input; return new Promise(resolve => { release = resolve; }); });
    const pending = env.bridge.activate(env.ids[1]);
    await vi.waitFor(() => expect(env.prepare).toHaveBeenCalled());
    await expect(env.bridge.activate(env.ids[1])).rejects.toThrow(/already/);
    env.store.getState().replace(env.store.getState().document);
    release(prepared);
    await expect(pending).rejects.toThrow(/Project changed/);
    expect(env.load).not.toHaveBeenCalled();
  });
});

describe("whole-plate input snapshot", () => {
  it("adopts the active editor, excludes pending objects and resolves every asset", async () => {
    const env = await setup();
    const third = await importProjectFiles(env.store, env.assets,
      [new File(['<svg viewBox="0 0 10 10"/>'], "pending.svg", { type: "image/svg+xml" })], { widthMm: 20 });
    env.store.getState().execute({ type: "edit-object", objectId: third[0], changes: { placement: "pending" } });
    const edited = structuredClone(env.getActive().recipe);
    edited.outline = { enable_outline: true, outline_width: 1.25 };
    const checkpoint = new File(["checkpoint bytes"], "editor.gz");
    env.capture.mockResolvedValueOnce({ ...env.getActive(), recipe: edited, editorFile: checkpoint, isCurrent: () => true });

    const snapshot = await env.bridge.capturePlate();

    expect(snapshot.objects.map(item => item.objectId)).toEqual(env.ids);
    expect(snapshot.document).toBe(env.store.getState().document);
    expect(snapshot.projectEpoch).toBe(env.store.getState().projectEpoch);
    const first = snapshot.objects[0];
    expect(first.generation).toBe(env.store.getState().generations[env.ids[0]]);
    expect(first.input.recipe.outline).toEqual(edited.outline);
    expect(await first.input.editorFile!.text()).toBe("checkpoint bytes");
    expect(await first.input.originalFile.text()).toBe(await env.file.text());
    expect(snapshot.objects[1].input.editorFile).toBeNull();
    // Capturing never loads another object into the live editor.
    expect(env.load).not.toHaveBeenCalled();
    expect(env.bridge.activeObjectId).toBe(env.ids[0]);
    expect(env.bridge.isBusy).toBe(false);
  });

  it("is frozen and keeps its confirmed inputs after later edits invalidate the generation", async () => {
    const env = await setup();
    const snapshot = await env.bridge.capturePlate();
    const generation = snapshot.objects[1].generation;
    const width = snapshot.objects[1].input.recipe.base.target_width_mm;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.objects[1].input.recipe.base)).toBe(true);
    expect(() => { (snapshot.objects[1].input.recipe.base as { target_width_mm: number }).target_width_mm = 1; }).toThrow();

    const object = env.store.getState().document.objects[1];
    env.store.getState().execute({ type: "edit-object", objectId: object.id,
      changes: { transform: { ...object.transform, widthMm: width + 10 } } });

    expect(snapshot.objects[1].input.recipe.base.target_width_mm).toBe(width);
    expect(snapshot.document.objects[1].transform.widthMm).toBe(width);
    // A result produced from the old snapshot no longer owns the object's current generation.
    expect(env.store.getState().generations[object.id]).not.toBe(generation);
  });

  it("returns no snapshot and keeps the document when the receipt barrier rejects capture", async () => {
    const env = await setup();
    const before = env.store.getState().document;
    env.capture.mockRejectedValueOnce(new Error("Unknown commit receipt"));
    await expect(env.bridge.capturePlate()).rejects.toThrow(/Unknown/);
    expect(env.store.getState().document).toBe(before);
    expect(env.bridge.isBusy).toBe(false);
  });

  it("rejects when the editor changes during asynchronous capture", async () => {
    const env = await setup();
    env.capture.mockResolvedValueOnce({ ...env.getActive(), isCurrent: () => false });
    await expect(env.bridge.capturePlate()).rejects.toThrow(/changed/);
    expect(env.bridge.isBusy).toBe(false);
  });

  it("rejects a capture that finishes after the project was replaced", async () => {
    const env = await setup();
    let release!: (value: CapturedEditor) => void;
    env.capture.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = env.bridge.capturePlate();
    await vi.waitFor(() => expect(env.capture).toHaveBeenCalled());
    await expect(env.bridge.capturePlate()).rejects.toThrow(/already/);
    env.store.getState().replace(env.store.getState().document);
    release({ ...env.getActive(), isCurrent: () => true });
    await expect(pending).rejects.toThrow(/changed/);
    expect(env.bridge.isBusy).toBe(false);
  });

  it("refuses an empty plate", async () => {
    const env = await setup();
    for (const id of env.ids) {
      env.store.getState().execute({ type: "edit-object", objectId: id, changes: { placement: "pending" } });
    }
    await expect(env.bridge.capturePlate()).rejects.toThrow(/no objects/);
  });
});
