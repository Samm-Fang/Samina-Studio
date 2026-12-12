import { describe, expect, it, vi } from "vitest";
import { createProject } from "../project/document";
import { createSourceColorInventory } from "../project/sourceColorInventory";
import {
  prepareCrispSvgForColorCount,
  sourceColorDimensions,
  VisibleSourceColorCounter,
} from "../project/sourceColorPixels";
import { resolveQuantizeRange } from "../utils/quantizeRange";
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
  it("prepares SVG markup with crispEdges and viewBox fallback dimensions", () => {
    const prepared = prepareCrispSvgForColorCount(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="120" height="80" fill="#f00"/></svg>',
    );
    expect(prepared.width).toBe(120);
    expect(prepared.height).toBe(80);
    expect(prepared.text).toContain('shape-rendering="crispEdges"');
    expect(prepared.text).toContain('width="120"');
    expect(prepared.text).toContain('height="80"');
  });

  it("marks reachesAllColors true only when source color count is known and uncapped", () => {
    expect(resolveQuantizeRange(null, false)).toMatchObject({ max: 256, canUnlock: false, capped: false, reachesAllColors: false });
    expect(resolveQuantizeRange(5, false)).toMatchObject({ max: 8, canUnlock: false, capped: false, reachesAllColors: true });
    expect(resolveQuantizeRange(120, false)).toMatchObject({ max: 120, canUnlock: false, capped: false, reachesAllColors: true });
    expect(resolveQuantizeRange(517, false)).toMatchObject({ max: 256, canUnlock: true, capped: true, reachesAllColors: false });
    expect(resolveQuantizeRange(517, true)).toMatchObject({ max: 517, canUnlock: true, capped: false, reachesAllColors: true });
    expect(resolveQuantizeRange(20000, true)).toMatchObject({ max: 8192, canUnlock: true, capped: true, reachesAllColors: false });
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

  it("recalculates on SVG replacement, pixel edit, pending-to-plate move, and on-demand pending inspection", async () => {
    const { project, assets, a, b, c } = setup();
    const counts = new Map([[a.file, 520], [b.file, 64], [c.file, 14]]);
    const count = vi.fn(async (file: File) => counts.get(file) ?? null);
    const inventory = createSourceColorInventory(project, assets, count);

    project.getState().execute({
      type: "import",
      sources: [a.source, c.source],
      objects: [a.object, { ...c.object, placement: "pending" }],
    });
    await vi.waitFor(() => expect(inventory.store.getState().maxObjectColors).toBe(520));
    expect(inventory.store.getState().countsByAsset.has(c.assetId)).toBe(false);

    // Inspecting a pending object counts it on demand without changing plate max.
    inventory.ensureAsset(c.assetId);
    await vi.waitFor(() => expect(inventory.store.getState().countsByAsset.get(c.assetId)).toBe(14));
    expect(inventory.store.getState().maxObjectColors).toBe(520);

    // Replacing bitmap object A with SVG asset C lowers plate max to 14.
    project.getState().execute({
      type: "edit-object",
      objectId: a.object.id,
      changes: { workingImage: { assetId: c.assetId, revision: 1 } },
    });
    await vi.waitFor(() => expect(inventory.store.getState().maxObjectColors).toBe(14));

    // Pixel edit producing asset B raises plate max to 64.
    project.getState().execute({
      type: "edit-object",
      objectId: a.object.id,
      changes: { workingImage: { assetId: b.assetId, revision: 2 } },
    });
    await vi.waitFor(() => expect(inventory.store.getState().maxObjectColors).toBe(64));

    // Moving pending object C onto the plate updates total without re-decoding cached C.
    project.getState().execute({
      type: "edit-object",
      objectId: c.object.id,
      changes: { placement: "plate" },
    });
    await vi.waitFor(() => expect(inventory.store.getState().totalObjectColors).toBe(78));
    expect(inventory.store.getState().maxObjectColors).toBe(64);
    inventory.dispose();
  });
});
