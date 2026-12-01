import { describe, expect, it } from "vitest";
import {
  applyImageAdjustmentsToRgba,
  areImageEditAdjustmentsEqual,
  classifyImageEditMaskImpact,
  cloneImageEditAdjustments,
  createDefaultImageEditAdjustments,
  hasToneOrColorAdjustments,
  normalizeImageEditAdjustments,
  normalizeImageEditCurve,
} from "../studio/imageEditorProcessor";

describe("RGB tone curves", () => {
  it("applies levels, master curve and channel curve in order and preserves RGBA alpha", () => {
    const source = new Uint8ClampedArray([40, 60, 80, 127, 11, 22, 33, 0]);
    const result = applyImageAdjustmentsToRgba(source, 2, 1, {
      ...createDefaultImageEditAdjustments(),
      levels: { inputBlack: 20, inputWhite: 120, outputBlack: 0, outputWhite: 200 },
      curves: {
        rgb: [{ x: 120, y: 60 }],
        red: [{ x: 40, y: 80 }],
        green: [{ x: 40, y: 80 }],
        blue: [{ x: 0, y: 10 }, { x: 60, y: 100 }],
      },
    });
    expect([...result.data]).toEqual([40, 80, 100, 127, 11, 22, 33, 0]);
    expect([...source]).toEqual([40, 60, 80, 127, 11, 22, 33, 0]);
  });

  it("leaves untouched channels and identity pixels exact", () => {
    const bytes = new Uint8ClampedArray([64, 72, 93, 255, 255, 194, 15, 1]);
    const base = createDefaultImageEditAdjustments();
    const identityWithAnchor = { ...base, curves: { rgb: [{ x: 128, y: 128 }] } };
    expect(applyImageAdjustmentsToRgba(bytes, 2, 1, identityWithAnchor).data).toEqual(bytes);
    expect(hasToneOrColorAdjustments(identityWithAnchor)).toBe(false);
    expect(areImageEditAdjustmentsEqual(identityWithAnchor, base)).toBe(false);
    const redOnly = { ...base, curves: { red: [{ x: 0, y: 255 }, { x: 255, y: 0 }] } };
    expect([...applyImageAdjustmentsToRgba(bytes, 2, 1, redOnly).data])
      .toEqual([191, 72, 93, 255, 0, 194, 15, 1]);
    expect(classifyImageEditMaskImpact(redOnly, true)).toBe("confirm-clear");
  });

  it("retains fractional values between levels and a steep curve", () => {
    const result = applyImageAdjustmentsToRgba(new Uint8ClampedArray([1, 0, 0, 255]), 1, 1, {
      ...createDefaultImageEditAdjustments(),
      levels: { inputBlack: 0, inputWhite: 255, outputBlack: 0, outputWhite: 100 },
      curves: { red: [{ x: 1, y: 200 }] },
    });
    expect([...result.data]).toEqual([78, 0, 0, 255]);
  });

  it("restores canonical points with both endpoints and a bounded number of interior points", () => {
    expect(normalizeImageEditCurve([
      { x: 128, y: 130 }, { x: 14, y: -12 }, { x: 127.6, y: 150.6 },
      { x: NaN, y: 10 }, { x: -2, y: 20 }, { x: 256, y: 100 },
    ])).toEqual([{ x: 0, y: 20 }, { x: 14, y: 0 }, { x: 128, y: 151 }, { x: 255, y: 100 }]);
    const many = normalizeImageEditCurve(Array.from({ length: 40 }, (_, x) => ({ x: x + 1, y: x })));
    expect(many).toHaveLength(16);
    expect(many.at(-1)).toEqual({ x: 255, y: 255 });
    expect(normalizeImageEditAdjustments({
      curves: { rgb: [{ x: 0, y: 0 }, { x: 255, y: 255 }] },
    })).not.toHaveProperty("curves");
    expect(normalizeImageEditAdjustments(JSON.parse('{"curves":{"rgb":{"0":1},"red":[null,{}]}}')))
      .not.toHaveProperty("curves");
  });

  it("keeps independent history snapshots when callers mutate their point arrays", () => {
    const first = normalizeImageEditAdjustments({ curves: { rgb: [{ x: 50, y: 100 }] } });
    const second = cloneImageEditAdjustments(first);
    second.curves!.rgb![1].y = 200;
    expect(first.curves?.rgb?.[1].y).toBe(100);
    expect(areImageEditAdjustmentsEqual(first, second)).toBe(false);
  });
});
