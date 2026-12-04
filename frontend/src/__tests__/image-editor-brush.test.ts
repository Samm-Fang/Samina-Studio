import { describe, expect, it } from "vitest";
import { imageEditorDraftCommands, hydrateImageEditorDrafts } from "../project/imageEditorDrafts";
import type { ObjectDocument, ProjectDocument } from "../project/types";
import { applyBrushStroke, type ImageEditBrushStroke } from "../studio/imageEditorBrush";
import {
  combineSelectionMasks,
  countSelectedPixels,
  createEllipseSelectionMask,
  createLassoSelectionMask,
  createMagicWandSelectionMask,
  createRectSelectionMask,
  invertSelectionMask,
} from "../studio/imageEditorSelection";
import {
  applyImageAdjustmentsToRgba, createDefaultImageEditAdjustments, imageEditorDraftStore,
  makeImageEditorDraftKey,
} from "../studio/imageEditorProcessor";

const paint: ImageEditBrushStroke = { mode: "paint", color: "#2645fe", diameter: 0.02,
  points: [[0.125, 0.375], [0.875, 0.375]] };
const erase: ImageEditBrushStroke = { ...paint, mode: "erase", points: [[0.625, 0.375]] };

describe("raster brush drafts", () => {
  it("fills a continuous path, erases to transparent, and preserves unrelated RGBA", () => {
    const source = new Uint8ClampedArray(4 * 4 * 4).fill(128);
    const result = applyImageAdjustmentsToRgba(source, 4, 4, {
      ...createDefaultImageEditAdjustments(), brushStrokes: [paint, erase],
    });
    expect(Array.from(result.data.slice(16, 32))).toEqual([
      38, 69, 254, 255, 38, 69, 254, 255, 0, 0, 0, 0, 38, 69, 254, 255,
    ]);
    expect(result.data.slice(0, 16)).toEqual(source.slice(0, 16));
    expect(source.every(value => value === 128)).toBe(true);
  });

  it("clips the stroke to the frozen source mask and detects no-op paint", () => {
    const mask = { width: 4, height: 4, bits: new Uint8Array([0x04, 0]) };
    const source = new Uint8ClampedArray(4 * 4 * 4);
    expect(applyBrushStroke(source, 4, 4, paint, mask)).toBe(true);
    expect(Array.from(source.slice(16, 24))).toEqual([0, 0, 0, 0, 38, 69, 254, 255]);
    expect(applyBrushStroke(source, 4, 4, paint, mask)).toBe(false);
  });

  it("reopens ordered strokes and local undo/redo from an object draft", () => {
    const object = {
      id: "brush-object", workingImage: { assetId: "source", revision: 1 }, toolDrafts: {},
    } as ObjectDocument;
    const project = { id: "brush-project", objects: [object] } as ProjectDocument;
    const key = makeImageEditorDraftKey(project.id, object.id);
    const store = imageEditorDraftStore.getState();
    const base = createDefaultImageEditAdjustments();
    store.commitAdjustment(key, { ...base, brushStrokes: [paint] }, base, "source");
    store.commitAdjustment(key, { ...base, brushStrokes: [paint, erase] });
    const [command] = imageEditorDraftCommands(project, imageEditorDraftStore.getState().drafts);
    if (command?.type !== "edit-object") throw new Error("Object draft was not saved");
    imageEditorDraftStore.setState({ drafts: {} });
    hydrateImageEditorDrafts({ ...project, objects: [{ ...object, ...command.changes }] });
    expect(imageEditorDraftStore.getState().drafts[key].current.brushStrokes).toEqual([paint, erase]);
    expect(store.undo(key)).toBe(true);
    expect(imageEditorDraftStore.getState().drafts[key].current.brushStrokes).toEqual([paint]);
    expect(store.redo(key)).toBe(true);
    expect(imageEditorDraftStore.getState().drafts[key].current.brushStrokes).toEqual([paint, erase]);
    imageEditorDraftStore.setState({ drafts: {} });
  });

  it("supports opacity blending, square tip, flood fill, and blur strokes", () => {
    // 50% opacity paint over white -> blends smoothly without double-darkening
    const white = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    const semiPaint: ImageEditBrushStroke = {
      mode: "paint",
      color: "#000000",
      diameter: 0.25,
      opacity: 0.5,
      shape: "square",
      points: [[0.5, 0.5]],
    };
    expect(applyBrushStroke(white, 4, 4, semiPaint)).toBe(true);
    const centerIdx = (2 * 4 + 2) * 4;
    expect(white[centerIdx]).toBeGreaterThan(100);
    expect(white[centerIdx]).toBeLessThan(150);
    expect(white[centerIdx + 3]).toBe(255);

    // Flood fill fills contiguous region and stops at color boundary
    const split = new Uint8ClampedArray(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const idx = (y * 4 + x) * 4;
        split[idx] = x < 2 ? 10 : 240;
        split[idx + 1] = x < 2 ? 10 : 240;
        split[idx + 2] = x < 2 ? 10 : 240;
        split[idx + 3] = 255;
      }
    }
    const fillStroke: ImageEditBrushStroke = {
      mode: "fill",
      color: "#e6442c",
      diameter: 0.02,
      tolerance: 10,
      points: [[0.1, 0.5]],
    };
    expect(applyBrushStroke(split, 4, 4, fillStroke)).toBe(true);
    expect(split[0]).toBe(230); // left side filled
    expect(split[(0 * 4 + 3) * 4]).toBe(240); // right side untouched

    // Blur stroke softens high-contrast boundary
    const blurStroke: ImageEditBrushStroke = {
      mode: "blur",
      color: "#000000",
      diameter: 0.5,
      opacity: 1,
      points: [[0.5, 0.5]],
    };
    expect(applyBrushStroke(split, 4, 4, blurStroke)).toBe(true);
  });

  it("creates rect, ellipse, lasso, magic-wand selections and supports combine/invert", () => {
    const rect = createRectSelectionMask(8, 8, 0, 0, 0.5, 0.5);
    expect(rect).not.toBeNull();
    expect(countSelectedPixels(rect!)).toBe(16);

    const inverted = invertSelectionMask(rect!);
    expect(inverted).not.toBeNull();
    expect(countSelectedPixels(inverted!)).toBe(48);

    const rect2 = createRectSelectionMask(8, 8, 0.25, 0.25, 0.75, 0.75)!;
    const union = combineSelectionMasks(rect, rect2, "add")!;
    expect(countSelectedPixels(union)).toBe(28);
    const diff = combineSelectionMasks(rect, rect2, "subtract")!;
    expect(countSelectedPixels(diff)).toBe(12);

    const ellipse = createEllipseSelectionMask(16, 16, 0.1, 0.1, 0.9, 0.9);
    expect(ellipse).not.toBeNull();
    expect(countSelectedPixels(ellipse!)).toBeGreaterThan(50);

    const lasso = createLassoSelectionMask(10, 10, [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.9, 0.9],
      [0.1, 0.9],
    ]);
    expect(lasso).not.toBeNull();
    expect(countSelectedPixels(lasso!)).toBe(64);

    const img = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      const idx = i * 4;
      img[idx] = i < 8 ? 200 : 20;
      img[idx + 3] = 255;
    }
    const wand = createMagicWandSelectionMask(img, 4, 4, 0.1, 0.1, 10, true);
    expect(wand).not.toBeNull();
    expect(countSelectedPixels(wand!)).toBe(8);
  });
});
