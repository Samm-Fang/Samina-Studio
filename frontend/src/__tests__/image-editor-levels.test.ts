import { describe, expect, it } from "vitest";
import { inflateSync, crc32 } from "node:zlib";
import { encodeStraightRgbaPng } from "../studio/straightRgbaPng";
import {
  applyImageAdjustmentsToRgba,
  areImageEditAdjustmentsEqual,
  classifyImageEditMaskImpact,
  cloneImageEditAdjustments,
  createDefaultImageEditAdjustments,
  DEFAULT_IMAGE_EDIT_LEVELS,
  hasImageEditAdjustments,
  hasToneOrColorAdjustments,
  imageEditorDraftStore,
  normalizeImageEditAdjustments,
  normalizeImageEditLevels,
  type ImageEditSelectionMask,
} from "../studio/imageEditorProcessor";

async function readPng(blob: Blob): Promise<Buffer> {
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
  return Buffer.from(bytes);
}

async function decodeStraightPng(blob: Blob): Promise<{ width: number; height: number; data: number[] }> {
  expect(blob.type).toBe("image/png");
  const png = await readPng(blob);
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const imageData: Buffer[] = [];
  const types: string[] = [];
  let width = 0;
  let height = 0;
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const payload = png.subarray(offset + 8, offset + 8 + length);
    expect(png.readUInt32BE(offset + 8 + length)).toBe(crc32(png.subarray(offset + 4, offset + 8 + length)));
    types.push(type);
    if (type === "IHDR") {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      expect([...payload.subarray(8)]).toEqual([8, 6, 0, 0, 0]);
    } else if (type === "IDAT") imageData.push(payload);
    else if (type === "IEND") expect(length).toBe(0);
    else throw new Error(`Unexpected PNG chunk ${type}`);
    offset += 12 + length;
  }
  expect(offset).toBe(png.length);
  expect(types[0]).toBe("IHDR");
  expect(types.at(-1)).toBe("IEND");
  const scanlines = inflateSync(Buffer.concat(imageData));
  expect(scanlines.length).toBe((width * 4 + 1) * height);
  const data: number[] = [];
  for (let row = 0; row < height; row += 1) {
    const start = row * (width * 4 + 1);
    expect(scanlines[start]).toBe(0);
    data.push(...scanlines.subarray(start + 1, start + 1 + width * 4));
  }
  return { width, height, data };
}

describe("straight RGBA PNG encoding", () => {
  it("retains hidden RGB, low alpha, row order and a caller's offset view", async () => {
    const storage = new Uint8ClampedArray([
      99, 99, 99, 99,
      41, 117, 223, 0, 17, 93, 182, 1,
      201, 71, 39, 127, 12, 144, 250, 255,
      88, 88, 88, 88,
    ]);
    const original = storage.slice();
    const result = await decodeStraightPng(await encodeStraightRgbaPng(storage.subarray(4, 20), 2, 2));
    expect(result).toEqual({ width: 2, height: 2, data: [
      41, 117, 223, 0, 17, 93, 182, 1,
      201, 71, 39, 127, 12, 144, 250, 255,
    ] });
    expect(storage).toEqual(original);
  });

  it("preserves wide scanlines and rows spanning compression input chunks", async () => {
    const source = Uint8ClampedArray.from({ length: 17001 * 3 * 4 }, (_, index) => (index * 73 + 19) % 256);
    const result = await decodeStraightPng(await encodeStraightRgbaPng(source, 17001, 3));
    expect(result.width).toBe(17001);
    expect(result.height).toBe(3);
    expect(result.data).toEqual([...source]);
  });

  it.each([[0, 1], [1, -1], [1.5, 1], [NaN, 1], [1, Infinity], [0x80000000, 1], [1, 0x80000000], [1, 1]])(
    "rejects invalid dimensions or a mismatched RGBA buffer (%s x %s)", async (width, height) => {
      await expect(encodeStraightRgbaPng(new Uint8ClampedArray(3), width, height)).rejects.toThrow(/RGBA|dimensions/i);
    },
  );
});

describe("frozen selection pixel adjustments", () => {
  it("fails closed when a frozen selection has no matching mask", () => {
    const adjustments = { ...createDefaultImageEditAdjustments(), brightness: 20,
      selection: { assetId: "a".repeat(64), sourceAssetId: "b".repeat(64), sourceRevision: 0, width: 2, height: 2 } };
    const source = new Uint8ClampedArray(16).fill(255);
    expect(() => applyImageAdjustmentsToRgba(source, 2, 2, adjustments)).toThrow(/selection.*mask/i);
    expect(() => applyImageAdjustmentsToRgba(source, 2, 2, adjustments,
      { width: 1, height: 1, bits: new Uint8Array([0x80]) })).toThrow(/selection.*mask/i);
  });

  it("maps working pixel centers to an asymmetric preview mask including holes and byte crossings", () => {
    const source = Uint8ClampedArray.from({ length: 7 * 5 * 4 }, (_, i) =>
      i % 4 === 3 ? [0, 1, 127, 255][Math.floor(i / 4) % 4] : (i * 13 + 29) % 256);
    const original = source.slice();
    // Preview 4x3 rows: 1001 / 1011 / 0100, packed MSB-first without row padding.
    const mask = { width: 4, height: 3, bits: new Uint8Array([0b10011011, 0b01000000]) };
    const originalBits = mask.bits.slice();
    const adjustments = { ...createDefaultImageEditAdjustments(),
      levels: { inputBlack: 24, inputWhite: 204, outputBlack: 9, outputWhite: 219 },
      curves: { red: [{ x: 0, y: 10 }, { x: 120, y: 190 }, { x: 255, y: 240 }] },
      brightness: 12, contrast: -15, gamma: 1.8, temperature: 18, tint: -9,
      highlights: -22, shadows: 35, saturation: -25, hueDeg: 30 };
    const full = applyImageAdjustmentsToRgba(source, 7, 5, adjustments);
    const scoped = applyImageAdjustmentsToRgba(source, 7, 5, adjustments, mask);
    const selectedRows = [
      [1, 1, 0, 0, 0, 1, 1], [1, 1, 0, 0, 0, 1, 1],
      [1, 1, 0, 1, 1, 1, 1], [0, 0, 1, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0, 0],
    ];
    selectedRows.flat().forEach((selected, index) => {
      const start = index * 4;
      expect([...scoped.data.slice(start, start + 4)]).toEqual(
        [...(selected ? full.data : source).slice(start, start + 4)]);
      expect(scoped.data[start + 3]).toBe(source[start + 3]);
    });
    expect(source).toEqual(original);
    expect(mask.bits).toEqual(originalBits);
  });

  it("samples source coordinates before rotation, flip and crop", () => {
    const source = new Uint8ClampedArray([
      10, 20, 30, 127, 40, 50, 60, 255, 70, 80, 90, 1,
      100, 110, 120, 255, 130, 140, 150, 255, 160, 170, 180, 255,
    ]);
    const result = applyImageAdjustmentsToRgba(source, 3, 2, {
      ...createDefaultImageEditAdjustments(), rotationDeg: 90, flipHorizontal: true,
      crop: { x: 0, y: 0, width: 0.5, height: 1 },
      levels: { inputBlack: 0, inputWhite: 255, outputBlack: 87, outputWhite: 87 },
    }, { width: 3, height: 2, bits: new Uint8Array([0b10000100]) });
    expect(result).toEqual({ width: 1, height: 3, data: new Uint8ClampedArray([
      87, 87, 87, 127, 40, 50, 60, 255, 70, 80, 90, 1,
    ]) });
  });

  it("treats an empty mask as a no-op and preserves existing unscoped behavior", () => {
    const source = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 127]);
    const adjustments = { ...createDefaultImageEditAdjustments(), brightness: 80 };
    expect(applyImageAdjustmentsToRgba(source, 2, 1, adjustments, {
      width: 3, height: 1, bits: new Uint8Array([0]),
    }).data).toEqual(source);
    expect([...applyImageAdjustmentsToRgba(source, 2, 1, adjustments).data]).toEqual([
      112, 122, 132, 255, 142, 152, 162, 127,
    ]);
  });

  it.each([
    { width: 0, height: 1, bits: new Uint8Array(0) },
    { width: 1, height: -1, bits: new Uint8Array(1) },
    { width: 1.5, height: 1, bits: new Uint8Array(1) },
    { width: 1, height: NaN, bits: new Uint8Array(1) },
    { width: Infinity, height: 1, bits: new Uint8Array(1) },
    { width: Number.MAX_SAFE_INTEGER, height: 2, bits: new Uint8Array(1) },
    { width: 3, height: 1, bits: new Uint8Array(0) },
    { width: 3, height: 1, bits: new Uint8Array(2) },
    { width: 3, height: 1, bits: new Uint8Array([0b10000001]) },
    { width: 3, height: 1, bits: [128] },
  ])("rejects malformed packed selection masks: %j", (mask) => {
    expect(() => applyImageAdjustmentsToRgba(new Uint8ClampedArray([1, 2, 3, 255]),
      1, 1, createDefaultImageEditAdjustments(), mask as ImageEditSelectionMask)).toThrow(/selection mask/i);
  });
});

describe("global RGB levels", () => {
  it("clips input endpoints and maps sRGB channels into the output interval", () => {
    const result = applyImageAdjustmentsToRgba(
      new Uint8ClampedArray([0, 50, 100, 255, 150, 200, 255, 128]),
      2, 1,
      {
        ...createDefaultImageEditAdjustments(),
        levels: { inputBlack: 50, inputWhite: 150, outputBlack: 20, outputWhite: 220 },
      },
    );
    expect([...result.data]).toEqual([20, 20, 120, 255, 220, 220, 220, 128]);
  });

  it("preserves legacy defaults and treats explicit identity levels as absent", () => {
    const legacy = createDefaultImageEditAdjustments();
    const explicit = { ...legacy, levels: { ...DEFAULT_IMAGE_EDIT_LEVELS } };
    expect(DEFAULT_IMAGE_EDIT_LEVELS).toEqual({ inputBlack: 0, inputWhite: 255, outputBlack: 0, outputWhite: 255 });
    expect(normalizeImageEditAdjustments(explicit)).toEqual(legacy);
    expect(normalizeImageEditAdjustments(explicit)).not.toHaveProperty("levels");
    expect(areImageEditAdjustmentsEqual(legacy, explicit)).toBe(true);
    expect(hasImageEditAdjustments(explicit)).toBe(false);
    expect(hasToneOrColorAdjustments(explicit)).toBe(false);
    const bytes = new Uint8ClampedArray([1, 128, 255, 0, 17, 93, 182, 1, 255, 0, 82, 255]);
    expect(applyImageAdjustmentsToRgba(bytes, 3, 1, explicit).data).toEqual(bytes);
  });

  it("normalizes finite integers and ordered input/output intervals without mutating callers", () => {
    expect(normalizeImageEditLevels()).toEqual(DEFAULT_IMAGE_EDIT_LEVELS);
    expect(normalizeImageEditLevels(null)).toEqual(DEFAULT_IMAGE_EDIT_LEVELS);
    expect(normalizeImageEditLevels({ inputBlack: NaN, inputWhite: Infinity, outputBlack: -Infinity, outputWhite: NaN })).toEqual(DEFAULT_IMAGE_EDIT_LEVELS);
    const source = { inputBlack: 300, inputWhite: -5, outputBlack: 250.5, outputWhite: 20 };
    expect(normalizeImageEditLevels(source)).toEqual({ inputBlack: 254, inputWhite: 255, outputBlack: 251, outputWhite: 251 });
    expect(source).toEqual({ inputBlack: 300, inputWhite: -5, outputBlack: 250.5, outputWhite: 20 });
    expect(normalizeImageEditLevels({ inputBlack: -3, inputWhite: 100.6, outputBlack: -2, outputWhite: 400 })).toEqual({ inputBlack: 0, inputWhite: 101, outputBlack: 0, outputWhite: 255 });
  });

  it("keeps alpha and invisible RGB untouched while supporting a constant output", () => {
    const source = new Uint8ClampedArray([41, 117, 223, 0, 0, 127, 255, 1, 0, 127, 255, 128]);
    const original = source.slice();
    const result = applyImageAdjustmentsToRgba(source, 3, 1, {
      ...createDefaultImageEditAdjustments(),
      levels: { inputBlack: 255, inputWhite: 255, outputBlack: 87, outputWhite: 87 },
    });
    expect([...result.data]).toEqual([41, 117, 223, 0, 87, 87, 87, 1, 87, 87, 87, 128]);
    expect(source).toEqual(original);
  });

  it("maps levels before existing white balance, gamma and tone operations", () => {
    const existing = { ...createDefaultImageEditAdjustments(), gamma: 2, brightness: 10, temperature: 30 };
    const levels = { inputBlack: 50, inputWhite: 150, outputBlack: 20, outputWhite: 220 };
    // Chosen samples map exactly to byte values, so no intermediate rounding is needed.
    const expected = applyImageAdjustmentsToRgba(new Uint8ClampedArray([20, 120, 220, 178]), 1, 1, existing);
    const actual = applyImageAdjustmentsToRgba(new Uint8ClampedArray([50, 100, 150, 178]), 1, 1, { ...existing, levels });
    expect(actual).toEqual(expected);
  });

  it("detects levels as tone changes and canonicalizes equality", () => {
    const base = createDefaultImageEditAdjustments();
    const adjusted = { ...base, levels: { inputBlack: 50, inputWhite: 200, outputBlack: 0, outputWhite: 255 } };
    expect(hasToneOrColorAdjustments(adjusted)).toBe(true);
    expect(hasImageEditAdjustments(adjusted)).toBe(true);
    expect(classifyImageEditMaskImpact(adjusted, true)).toBe("confirm-clear");
    expect(classifyImageEditMaskImpact(adjusted, false)).toBe("none");
    expect(areImageEditAdjustmentsEqual(base, adjusted)).toBe(false);
    expect(areImageEditAdjustmentsEqual(adjusted, { ...adjusted, levels: { ...adjusted.levels, inputBlack: 49.6 } })).toBe(true);
  });

  it("deep clones levels and retains independent history snapshots", () => {
    const adjusted = { ...createDefaultImageEditAdjustments(), levels: { inputBlack: 50, inputWhite: 200, outputBlack: 0, outputWhite: 255 } };
    const copy = cloneImageEditAdjustments(adjusted);
    copy.levels!.inputBlack = 80;
    expect(adjusted.levels.inputBlack).toBe(50);
    const store = imageEditorDraftStore.getState();
    const key = "levels-test:object-a";
    const otherKey = "levels-test:object-b";
    store.ensureDraft(key, "asset-a");
    store.ensureDraft(otherKey, "asset-b");
    store.commitAdjustment(key, adjusted);
    adjusted.levels.inputBlack = 110;
    expect(imageEditorDraftStore.getState().drafts[key].current.levels!.inputBlack).toBe(50);
    expect(store.commitAdjustment(key, copy)).toBe(true);
    store.undo(key);
    expect(imageEditorDraftStore.getState().drafts[key].current.levels!.inputBlack).toBe(50);
    store.redo(key);
    expect(imageEditorDraftStore.getState().drafts[key].current.levels!.inputBlack).toBe(80);
    expect(imageEditorDraftStore.getState().drafts[otherKey].dirty).toBe(false);
    store.discardDraft(key);
    store.discardDraft(otherKey);
  });
});
