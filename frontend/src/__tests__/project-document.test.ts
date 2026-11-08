import { describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { createProject, fitsPlate } from "../project/document";
import { createProjectStore, hasUnsavedChanges } from "../project/store";
import { importProjectFiles, ProjectAssets, readImageDimensions } from "../project/importFiles";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import type { ObjectDocument, PlatePlan, SourceAsset } from "../project/types";

const plate: PlatePlan = {
  widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null,
  zBoundariesUm: [0, 200, 400, 480, 560], stackingDirection: "bottom-to-top",
  presets: { device: null, material: null, process: null },
};
const source: SourceAsset = {
  id: "source", sha256: "a".repeat(64), filename: "same.svg", mimeType: "image/svg+xml",
  byteLength: 100, kind: "svg", width: 100, height: 50,
};
const object: ObjectDocument = {
  id: "original", sourceId: source.id, name: "same.svg", placement: "plate",
  transform: { xMm: 50, yMm: 50, widthMm: 40, heightMm: 20, rotationDeg: 0, lockAspectRatio: true },
  outline: { enabled: false, widthMm: 1 }, workingImage: { assetId: source.sha256, revision: 0 },
  colorEdits: [{ id: "edit", enabled: true, sourceRevision: 0, maskAssetId: "mask",
    coordinateSpace: "svg-source", constraint: { kind: "target", hex: "#ff0000" } }],
  toolDrafts: { relief: { height: 3 } }, editorCheckpointAssetId: "checkpoint",
};

function setup() {
  const store = createProjectStore(createProject("project", "Test", plate));
  store.getState().execute({ type: "import", sources: [source], objects: [object] });
  return store;
}

describe("project ownership and history", () => {
  it("copies edit data independently while retaining immutable source and checkpoint references", () => {
    const store = setup();
    store.getState().execute({ type: "duplicate", objectId: object.id, newId: "copy" });
    const copy = store.getState().document.objects[1];
    expect(copy.sourceId).toBe(object.sourceId);
    expect(copy.editorCheckpointAssetId).toBe("checkpoint");
    const changed = structuredClone(copy.colorEdits);
    changed[0].constraint = { kind: "target", hex: "#0000ff" };
    store.getState().execute({ type: "edit-object", objectId: "copy", changes: {
      colorEdits: changed, toolDrafts: { relief: { height: 9 } },
    } });
    changed[0].enabled = false;
    expect(store.getState().document.objects[0]).toEqual(object);
    expect(store.getState().document.objects[1].colorEdits[0].enabled).toBe(true);
    expect(store.getState().document.objects[1].toolDrafts).toEqual({ relief: { height: 9 } });
    store.getState().undo();
    expect(store.getState().document.objects[1]).toEqual(copy);
    store.getState().redo();
    expect(store.getState().document.objects[1].colorEdits[0].constraint).toEqual({ kind: "target", hex: "#0000ff" });
  });

  it("moving off plate retains content; deletion and undo restore exact object identity", () => {
    const store = setup();
    store.getState().execute({ type: "edit-object", objectId: object.id, changes: { placement: "pending" } });
    expect(store.getState().document.objects[0]).toEqual({ ...object, placement: "pending" });
    store.getState().select(object.id);
    store.getState().execute({ type: "delete", objectId: object.id });
    expect(store.getState().selectedObjectId).toBeNull();
    expect(store.getState().document.objects).toEqual([]);
    store.getState().undo();
    expect(store.getState().document.objects[0].id).toBe(object.id);
    expect(store.getState().document.objects[0].colorEdits).toEqual(object.colorEdits);
  });

  it("no-op edits retain redo and invalid edits are atomic", () => {
    const store = setup();
    store.getState().execute({ type: "rename", name: "Renamed" });
    store.getState().undo();
    const previous = store.getState();
    store.getState().execute({ type: "rename", name: "Test" });
    expect(store.getState()).toBe(previous);
    expect(() => store.getState().execute({ type: "set-plate", plate: { ...plate, zBoundariesUm: [0, 200, 200] } })).toThrow();
    expect(store.getState()).toBe(previous);
    store.getState().redo();
    expect(store.getState().document.name).toBe("Renamed");
  });

  it("requires masks to be explicitly mapped when working-image revision changes", () => {
    const store = setup();
    expect(() => store.getState().execute({ type: "edit-object", objectId: object.id,
      changes: { workingImage: { assetId: "new", revision: 1 } } })).toThrow(/mask/);
    expect(store.getState().document.objects[0]).toEqual(object);
  });

  it("marks only the exact saved snapshot clean", () => {
    const store = setup();
    const captured = store.getState().document;
    store.getState().execute({ type: "rename", name: "Later edit" });
    store.getState().markSaved(captured);
    expect(hasUnsavedChanges(store.getState())).toBe(true);
    store.getState().undo();
    expect(hasUnsavedChanges(store.getState())).toBe(false);
  });

  it("puts an out-of-bounds copy in pending without moving the original", () => {
    const store = setup();
    const transform = { ...object.transform, xMm: 180 };
    store.getState().execute({ type: "edit-object", objectId: object.id, changes: { transform } });
    store.getState().execute({ type: "duplicate", objectId: object.id, newId: "copy" });
    expect(store.getState().document.objects[0].transform).toEqual(transform);
    expect(store.getState().document.objects[1].placement).toBe("pending");
    expect(fitsPlate({ ...object, transform: { ...object.transform, xMm: 10, rotationDeg: 90 } }, plate)).toBe(true);
  });
});

describe("asynchronous result ownership", () => {
  it("selection changes do not redirect a result or invalidate another object's work", () => {
    const store = setup();
    store.getState().execute({ type: "duplicate", objectId: object.id, newId: "copy" });
    const task = store.getState().beginTask(object.id);
    store.getState().select("copy");
    store.getState().execute({ type: "edit-object", objectId: "copy", changes: { name: "Changed copy" } });
    expect(store.getState().finishTask(task, { preview: "/preview/original.png" })).toBe(true);
    expect(store.getState().derived.copy.status).toBe("dirty");
    expect(store.getState().derived.original.status).toBe("ready");
  });

  it.each(["edit-undo", "delete-undo", "reopen", "newer-task", "plate-undo"])("rejects an obsolete task after %s", transition => {
    const store = setup();
    const task = store.getState().beginTask(object.id);
    if (transition === "edit-undo") {
      store.getState().execute({ type: "edit-object", objectId: object.id, changes: { name: "Changed" } });
      store.getState().undo();
    } else if (transition === "delete-undo") {
      store.getState().execute({ type: "delete", objectId: object.id });
      store.getState().undo();
    } else if (transition === "reopen") {
      store.getState().replace(store.getState().document);
    } else if (transition === "plate-undo") {
      store.getState().execute({ type: "set-plate", plate: { ...plate, zBoundariesUm: [0, 200, 400, 500] } });
      store.getState().undo();
    } else store.getState().beginTask(object.id);
    expect(store.getState().finishTask(task, { preview: "/stale.png" })).toBe(false);
    expect(store.getState().failTask(task, "Old error")).toBe(false);
  });

  it("failure retains the last result for comparison without labelling it current", () => {
    const store = setup();
    const task = store.getState().beginTask(object.id);
    store.getState().finishTask(task, { preview: "/old.png" });
    store.getState().execute({ type: "edit-object", objectId: object.id, changes: { name: "Changed" } });
    const retry = store.getState().beginTask(object.id);
    store.getState().failTask(retry, "Failed to generate");
    expect(store.getState().derived.original).toMatchObject({ status: "failed", artifacts: { preview: "/old.png" } });
    expect(store.getState().document.objects[0].workingImage).toEqual(object.workingImage);
  });
});

describe("atomic original-file import", () => {
  it("retains a non-zero SVG viewport without rasterizing the source", async () => {
    const source = new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 10 100 50"/>'], "original.svg", { type: "image/svg+xml" });
    expect(await readImageDimensions(source)).toEqual({ width: 100, height: 50,
      viewport: { x: -20, y: 10, width: 100, height: 50 } });
  });
  it("retains SVG bytes and same-name objects, deduplicates only immutable content", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const store = setup();
      const assets = new ProjectAssets();
      const file = new File(['<svg viewBox="0 0 10 20"/>'], "same.svg", { type: "image/svg+xml" });
      const ids = await importProjectFiles(store, assets, [file, file], {
        widthMm: 30, dimensions: async () => ({ width: 10, height: 20 }),
      });
      expect(new Set(ids).size).toBe(2);
      expect(store.getState().document.objects).toHaveLength(3);
      expect(store.getState().document.sources).toHaveLength(2);
      const imported = store.getState().document.objects[1];
      expect(await assets.get(imported.workingImage.assetId).text()).toBe(await file.text());
      expect(imported.transform.heightMm).toBe(60);
      expect(store.getState().document.objects[0]).toEqual(object);
      store.getState().undo();
      expect(store.getState().document.objects).toEqual([object]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("does not import delayed files after reopening the same project ID", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const store = setup();
      let resolve!: (size: { width: number; height: number }) => void;
      const pending = importProjectFiles(store, new ProjectAssets(), [new File(["image"], "same.png")], {
        widthMm: 30, dimensions: () => new Promise(done => { resolve = done; }),
      });
      store.getState().replace(store.getState().document);
      resolve({ width: 10, height: 10 });
      await expect(pending).rejects.toThrow(/Project changed/);
      expect(store.getState().document.objects).toEqual([object]);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("portable native project archive", () => {
  it("round-trips source, working content and pending objects independently of runtime", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const store = createProjectStore(createProject("portable", "Artwork", plate));
      const assets = new ProjectAssets();
      const file = new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 0 40 20"/>'], "same.svg", { type: "image/svg+xml" });
      const [id] = await importProjectFiles(store, assets, [file], { widthMm: 30 });
      const working = await assets.add(new File(["edited pixels"], "working.png", { type: "image/png" }));
      const mask = await assets.add(new File(["persistent mask"], "mask.bin"));
      const checkpoint = await assets.add(new File(["portable editor checkpoint"], "editor.gz"));
      store.getState().execute({ type: "edit-object", objectId: id, changes: {
        placement: "pending", workingImage: { assetId: working, revision: 1 },
        editorCheckpointAssetId: checkpoint, toolDrafts: { relief: { height: 4 } },
        colorEdits: [{ id: "mask-edit", enabled: true, sourceRevision: 1, maskAssetId: mask,
          coordinateSpace: "working-pixels", constraint: { kind: "recipe", recipeId: "recipe-version-1" } }],
      } });
      const captured = store.getState().document;
      store.getState().beginTask(id);
      const blob = await encodeProjectArchive(captured, assets);
      store.getState().execute({ type: "delete", objectId: id });
      const restored = await decodeProjectArchive(blob);
      expect(restored.document).toEqual(captured);
      expect(await restored.assets.get(restored.document.sources[0].sha256).text()).toBe(await file.text());
      expect(await restored.assets.get(working).text()).toBe("edited pixels");
      expect(await restored.assets.get(mask).text()).toBe("persistent mask");
      expect(await restored.assets.get(checkpoint).text()).toBe("portable editor checkpoint");
      expect(await blob.text()).not.toContain("processing");
      store.getState().replace(restored.document);
      expect(store.getState().derived[id].status).toBe("dirty");
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(["missing", "corrupt", "future-version"])("rejects %s archives before touching a live project", async damage => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const store = createProjectStore(createProject("portable", "Artwork", plate));
      const assets = new ProjectAssets();
      await importProjectFiles(store, assets, [new File(['<svg viewBox="0 0 10 10"/>'], "source.svg", { type: "image/svg+xml" })], { widthMm: 20 });
      const document = store.getState().document;
      const archive = JSON.parse(await (await encodeProjectArchive(document, assets)).text());
      const id = document.sources[0].sha256;
      if (damage === "missing") delete archive.assets[id];
      else if (damage === "corrupt") archive.assets[id].payload_b64 = btoa("wrong bytes");
      else archive.schemaVersion = 999;
      await expect(decodeProjectArchive(new Blob([JSON.stringify(archive)]))).rejects.toThrow();
      expect(store.getState().document).toBe(document);
    } finally { vi.unstubAllGlobals(); }
  });
});
