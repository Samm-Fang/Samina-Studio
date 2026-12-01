import { describe, expect, it } from "vitest";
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
} from "../studio/imageEditorProcessor";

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
