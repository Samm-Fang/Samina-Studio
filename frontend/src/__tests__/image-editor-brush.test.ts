import { describe, expect, it } from "vitest";
import { imageEditorDraftCommands, hydrateImageEditorDrafts } from "../project/imageEditorDrafts";
import type { ObjectDocument, ProjectDocument } from "../project/types";
import { applyBrushStroke, type ImageEditBrushStroke } from "../studio/imageEditorBrush";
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
});
