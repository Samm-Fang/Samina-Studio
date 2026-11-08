import { describe, expect, it } from "vitest";
import { applyProjectCommand, createProject, fitsPlate, objectBounds } from "../project/document";
import { arrangeCommand, inspectLayout, transformCommand } from "../project/layout";
import { createProjectStore } from "../project/store";
import type { ObjectDocument, ObjectTransform, PlatePlan, SourceAsset } from "../project/types";

const plate: PlatePlan = {
  widthMm: 100, heightMm: 80, materialSlots: [], recipeLibraryVersion: null,
  zBoundariesUm: [], stackingDirection: "bottom-to-top",
  presets: { device: null, material: null, process: null },
};
const source: SourceAsset = {
  id: "source", sha256: "a".repeat(64), filename: "art.svg", mimeType: "image/svg+xml",
  byteLength: 20, kind: "svg", width: 137, height: 53,
};
function artwork(id: string, transform: Partial<ObjectTransform> = {}): ObjectDocument {
  return {
    id, sourceId: source.id, name: `${id}.svg`, placement: "plate",
    transform: { xMm: 50, yMm: 40, widthMm: 41.1, heightMm: 15.9,
      rotationDeg: 0, lockAspectRatio: true, ...transform },
    outline: { enabled: false, widthMm: 0 }, workingImage: { assetId: source.sha256, revision: 0 },
    colorEdits: [], toolDrafts: {}, editorCheckpointAssetId: null,
  };
}
function setup(objects: ObjectDocument[], dimensions: Partial<PlatePlan> = {}) {
  const store = createProjectStore(createProject("layout", "Layout", { ...plate, ...dimensions }));
  store.getState().execute({ type: "import", sources: [source], objects });
  return store;
}

describe("layout transform commands", () => {
  it("preserves the full stored ratio through alternating width and height edits", () => {
    const store = setup([artwork("one")]);
    const ratio = 137 / 53;
    for (let index = 0; index < 12; index++) {
      const current = store.getState().document.objects[0];
      store.getState().execute(transformCommand(current,
        index % 2 ? { heightMm: 19.123456789 } : { widthMm: 73.987654321 }));
      const resized = store.getState().document.objects[0];
      expect(resized.transform.widthMm / resized.transform.heightMm).toBeCloseTo(ratio, 13);
      expect(resized.transform.xMm).toBe(50);
      expect(resized.transform.yMm).toBe(40);
    }
    expect(store.getState().document.objects[0].transform.widthMm).toBeCloseTo(19.123456789 * ratio, 12);
  });

  it("allows independent dimensions after unlocking and locks the new ratio", () => {
    const store = setup([artwork("one")]);
    const edit = (patch: Partial<ObjectTransform>) => store.getState().execute(
      transformCommand(store.getState().document.objects[0], patch));
    edit({ lockAspectRatio: false, widthMm: 71.2345, heightMm: 24.6789 });
    expect(store.getState().document.objects[0].transform).toMatchObject({ widthMm: 71.2345, heightMm: 24.6789 });
    edit({ lockAspectRatio: true });
    edit({ heightMm: 30.1234 });
    expect(store.getState().document.objects[0].transform.widthMm).toBeCloseTo(30.1234 * 71.2345 / 24.6789, 12);
  });

  it("rejects inconsistent locked dimensions without changing document or history", () => {
    const store = setup([artwork("one")]);
    const before = store.getState();
    expect(() => store.getState().execute(transformCommand(before.document.objects[0], {
      widthMm: 40, heightMm: 40,
    }))).toThrow(/aspect ratio/i);
    expect(store.getState().document).toBe(before.document);
    expect(store.getState().past).toBe(before.past);
  });

  it.each([{ widthMm: 0 }, { heightMm: -1 }, { widthMm: Number.NaN }, { xMm: Infinity }, { rotationDeg: Number.NaN }])(
    "rejects invalid transform %j atomically", patch => {
      const store = setup([artwork("one")]);
      const before = store.getState();
      expect(() => store.getState().execute(transformCommand(before.document.objects[0], patch))).toThrow();
      expect(store.getState().document).toBe(before.document);
      expect(store.getState().past).toBe(before.past);
    },
  );
});

describe("conservative automatic layout", () => {
  it("packs rotated outlined bounds with the requested gap, leaves pending objects, and records one undo step", () => {
    const rotated = artwork("rotated", { widthMm: 30, heightMm: 14, rotationDeg: 90 });
    rotated.outline = { enabled: true, widthMm: 2 };
    const tilted = artwork("tilted", { widthMm: 25, heightMm: 10, rotationDeg: 30 });
    tilted.outline = { enabled: true, widthMm: 1.25 };
    const third = artwork("third", { widthMm: 44, heightMm: 18 });
    const pending = artwork("pending", { xMm: -200, yMm: 300, widthMm: 500 });
    pending.placement = "pending";
    const store = setup([rotated, tilted, third, pending], { widthMm: 70, heightMm: 80 });
    const before = store.getState();
    store.getState().execute(arrangeCommand(before.document, 3.75));
    const arranged = store.getState().document;
    expect(store.getState().past).toHaveLength(before.past.length + 1);
    expect(arranged.objects[3]).toEqual(pending);
    const placed = arranged.objects.filter(object => object.placement === "plate");
    for (const [index, object] of placed.entries()) {
      expect(fitsPlate(object, arranged.plate)).toBe(true);
      expect(object.transform).toMatchObject({ widthMm: before.document.objects[index].transform.widthMm,
        heightMm: before.document.objects[index].transform.heightMm,
        rotationDeg: before.document.objects[index].transform.rotationDeg });
      const a = objectBounds(object);
      for (const other of placed.slice(index + 1)) {
        const b = objectBounds(other);
        const clearance = Math.max(b.minX - a.maxX, a.minX - b.maxX, b.minY - a.maxY, a.minY - b.maxY);
        expect(clearance).toBeGreaterThanOrEqual(3.75 - 1e-10);
      }
    }
    expect(objectBounds(arranged.objects[0])).toMatchObject({ widthMm: 18, heightMm: 34 });
    store.getState().undo();
    expect(store.getState().document).toEqual(before.document);
    store.getState().redo();
    expect(store.getState().document).toEqual(arranged);
  });

  it("reports an object that cannot fit after rotation and outline and retains every original position", () => {
    const oversized = artwork("outlined", { widthMm: 70, heightMm: 20, rotationDeg: 90 });
    oversized.outline = { enabled: true, widthMm: 6 };
    const store = setup([artwork("fits", { widthMm: 20, heightMm: 20 }), oversized], { heightMm: 80 });
    const before = store.getState();
    expect(() => store.getState().execute(arrangeCommand(before.document, 2))).toThrow(/outlined.svg/);
    expect(store.getState().document).toBe(before.document);
    expect(store.getState().past).toBe(before.past);
  });

  it("does not partially publish earlier placements when the final shelf exceeds the plate", () => {
    const store = setup([artwork("one", { widthMm: 60, heightMm: 45 }), artwork("two", { widthMm: 60, heightMm: 45 })]);
    const before = store.getState();
    expect(() => store.getState().execute(arrangeCommand(before.document, 2))).toThrow(/two.svg/);
    expect(store.getState().document).toBe(before.document);
    expect(store.getState().past).toBe(before.past);
  });

  it.each([-1, Number.NaN, Infinity])("rejects invalid gap %s", gap => {
    const store = setup([artwork("one")]);
    expect(() => arrangeCommand(store.getState().document, gap)).toThrow(/gap/i);
  });

  it.each([0, 90, 180, 270, 360, 450, 720, -90, -360])("allows exact %s-degree edge fits without a floating-point overhang", rotationDeg => {
    const swapped = Math.abs(rotationDeg % 180) === 90;
    const object = artwork("one", { widthMm: swapped ? 80 : 100, heightMm: swapped ? 100 : 80, rotationDeg });
    const store = setup([object]);
    const arranged = applyProjectCommand(store.getState().document, arrangeCommand(store.getState().document, 0));
    expect(fitsPlate(arranged.objects[0], plate)).toBe(true);
    expect(objectBounds(arranged.objects[0])).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 80, widthMm: 100, heightMm: 80 });
  });
});

describe("layout bounds warnings", () => {
  it("uses rotated outlined extents, excludes pending objects, and treats edge contact as non-overlap", () => {
    const rotated = artwork("rotated", { xMm: 8, yMm: 40, widthMm: 30, heightMm: 10, rotationDeg: 90 });
    rotated.outline = { enabled: true, widthMm: 4 };
    const touching = artwork("touching", { xMm: 27, yMm: 40, widthMm: 20, heightMm: 10 });
    const tilted = artwork("tilted", { xMm: 45, yMm: 40, widthMm: 20, heightMm: 20, rotationDeg: 45 });
    const pending = artwork("pending", { xMm: 8, yMm: 40, widthMm: 1000, heightMm: 1000 });
    pending.placement = "pending";
    const store = setup([rotated, touching, tilted, pending]);
    const before = store.getState().document;
    expect(inspectLayout(before)).toEqual({ outsidePlate: ["rotated"], overlappingBounds: [["touching", "tilted"]] });
    expect(store.getState().document).toBe(before);
  });

  it("updates warnings after an outline edit without moving the artwork", () => {
    const left = artwork("left", { xMm: 10, yMm: 20, widthMm: 20, heightMm: 20 });
    const right = artwork("right", { xMm: 31, yMm: 20, widthMm: 20, heightMm: 20 });
    const store = setup([left, right]);
    expect(inspectLayout(store.getState().document)).toEqual({ outsidePlate: [], overlappingBounds: [] });
    store.getState().execute({ type: "edit-object", objectId: left.id, changes: { outline: { enabled: true, widthMm: 2 } } });
    expect(inspectLayout(store.getState().document)).toEqual({ outsidePlate: ["left"], overlappingBounds: [["left", "right"]] });
    expect(store.getState().document.objects[0].transform).toEqual(left.transform);
  });
});
