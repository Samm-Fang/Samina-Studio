import { describe, expect, it, vi } from "vitest";
import { createProject } from "../project/document";
import { createSourceColorInventory } from "../project/sourceColorInventory";
import { sourceColorDimensions, VisibleSourceColorCounter } from "../project/sourceColorPixels";
import { createProjectStore } from "../project/store";
import type { ObjectDocument, PlatePlan, SourceAsset } from "../project/types";

const plate: PlatePlan = {
  widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null,
  zBoundariesUm: [], stackingDirection: "bottom-to-top",
  presets: { device: null, material: null, process: null },
};

function image(id: string, format = "png") {
  const mimeType = format === "svg" ? "image/svg+xml" : "image/png";
  const filename = id + "." + format;
  const assetId = id.repeat(64);
  const source: SourceAsset = {
    id: "s-" + id, sha256: assetId, filename, mimeType, byteLength: 1,
    kind: format === "svg" ? "svg" : "raster", width: 1, height: 1,
  };
  const object: ObjectDocument = {
    id: "o-" + id, sourceId: source.id, name: filename, placement: "plate",
    transform: {
      xMm: 50, yMm: 50, widthMm: 20, heightMm: 20, rotationDeg: 0, lockAspectRatio: true,
    },
    outline: { enabled: false, widthMm: 1 },
    workingImage: { assetId, revision: 0 },
    colorEdits: [], toolDrafts: {}, editorCheckpointAssetId: null,
  };
  const file = new File(["a"], filename, { type: mimeType });
  return { source, object, file, assetId };
}

function setup() {
  const project = createProjectStore(createProject("test", "Test", plate));
  const a = image("a"), b = image("b"), c = image("c", "svg");
  const all = [a, b, c];
  const files = new Map(all.map((entry) => [entry.assetId, entry.file]));
  const assets = {
    get(id: string): File {
      const file = files.get(id);
      if (!file) throw new Error("missing");
      return file;
    },
  };
  return { project, assets, a, b, c };
}

describe("visible source colors", () => {
  it("counts distinct RGB keys across tiles; alpha below 10 is invisible", () => {
    const count = new VisibleSourceColorCounter();
    count.add(new Uint8ClampedArray([
      0, 0, 31, 9, 0, 0, 31, 10, 0, 0, 32, 255,
      255, 255, 255, 255, 0, 0, 31, 222,
    ]));
    count.add(new Uint8ClampedArray([0, 0, 32, 255, 127, 0, 0, 255]));
    expect(count.size).toBe(4);
    expect(new VisibleSourceColorCounter().size).toBe(0);
  });

  it("counts over 8192 precisely instead of clamping or sampling native rasters", () => {
    const count = new VisibleSourceColorCounter();
    const rgba = new Uint8ClampedArray(9001 * 4);
    for (let i = 0; i < 9001; i++) {
      rgba.set([i >>> 16, (i >>> 8) & 255, i & 255, 255], i * 4);
    }
    count.add(rgba);
    expect(count.size).toBe(9001);
    expect(sourceColorDimensions(4000, 2000, false)).toEqual([4000, 2000]);
    expect(sourceColorDimensions(4000, 2000, true)).toEqual([384, 192]);
  });
});

describe("project source color inventory", () => {
  it("sums physical objects, peaks at the most colorful object, caches by asset and follows edit/undo", async () => {
    const { project, assets, a, b, c } = setup();
    const counts = new Map([[a.file, 112], [b.file, 180], [c.file, 683]]);
    const count = vi.fn(async (file: File) => counts.get(file) ?? null);
    const inventory = createSourceColorInventory(project, assets, count);

    project.getState().execute({
      type: "import", sources: [a.source, b.source, c.source],
      objects: [a.object, b.object, { ...c.object, placement: "pending" }],
    });
    await vi.waitFor(() => expect(inventory.store.getState().totalObjectColors).toBe(292));
    expect(inventory.store.getState().maxObjectColors).toBe(180);
    expect(count).toHaveBeenCalledTimes(2);
    project.getState().execute({ type: "duplicate", objectId: a.object.id, newId: "a-copy" });
    expect(inventory.store.getState().totalObjectColors).toBe(404);
    expect(count).toHaveBeenCalledTimes(2);

    project.getState().execute({
      type: "edit-object", objectId: a.object.id,
      changes: { workingImage: { assetId: c.assetId, revision: 1 } },
    });
    await vi.waitFor(() => expect(inventory.store.getState().totalObjectColors).toBe(975));
    expect(inventory.store.getState().maxObjectColors).toBe(683);
    expect(inventory.store.getState().estimated).toBe(true);
    project.getState().undo();
    expect(inventory.store.getState().totalObjectColors).toBe(404);
    expect(inventory.store.getState().maxObjectColors).toBe(180);
    expect(inventory.store.getState().estimated).toBe(false);
    project.getState().redo();
    expect(inventory.store.getState().totalObjectColors).toBe(975);
    expect(count).toHaveBeenCalledTimes(3);
    inventory.dispose();
  });

  it("does not use a stale count from an object removed during decode; decode failures remain unknown", async () => {
    const { project, assets, a, b } = setup();
    let finish: (count: number) => void = () => undefined;
    const count = (file: File) => file === a.file
      ? new Promise<number>((resolve) => { finish = resolve; })
      : Promise.reject(new Error("cannot decode"));
    const inventory = createSourceColorInventory(project, assets, count);
    project.getState().execute({
      type: "import", sources: [a.source, b.source], objects: [a.object, b.object],
    });
    expect(inventory.store.getState().pending).toBe(true);
    project.getState().execute({ type: "delete", objectId: a.object.id });
    finish(999);
    await vi.waitFor(() => expect(inventory.store.getState().pending).toBe(false));
    expect(inventory.store.getState().maxObjectColors).toBeNull();
    expect(inventory.store.getState().totalObjectColors).toBeNull();
    expect(inventory.store.getState().countsByAsset.size).toBe(0);
    project.getState().undo();
    expect(inventory.store.getState().maxObjectColors).toBe(999);
    expect(inventory.store.getState().totalObjectColors).toBeNull();
    inventory.dispose();
  });
});
