import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import * as converterApi from "../api/converter";
import * as straightPng from "../studio/straightRgbaPng";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { encodeProjectArchive } from "../project/archive";
import { createRecoveryStorage } from "../project/recovery";
import { hasUnsavedChanges } from "../project/store";
import * as platePreview from "../project/platePreview";
import { createProjectWorkspace } from "../project/workspace";
import * as workspaceModule from "../project/workspace";
import { resolveSourceFile } from "../utils/sourceFileOrigins";
import {
  classifyImageEditMaskImpact,
  computeTransformedObjectDimensions,
  createDefaultImageEditAdjustments,
  imageEditorDraftStore,
  makeImageEditorDraftKey,
  transformMaskAssetFile,
} from "../studio/imageEditorProcessor";
import ImageEditorWorkspacePage from "../studio/ImageEditorWorkspacePage";

vi.mock("../i18n/context", () => ({
  useI18n: () => ({ t: (key: string) => key, lang: "zh" as const }),
}));

function installSizedCanvasShims(sizeByFilename: Record<string, { width: number; height: number }>) {
  let urlCounter = 0;
  const blobUrlToFile = new Map<string, File>();

  vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:tx-test-${++urlCounter}`;
    if (blob instanceof File) blobUrlToFile.set(url, blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
    blobUrlToFile.delete(url);
  });

  vi.stubGlobal(
    "Image",
    class MockImage {
      private _src = "";
      naturalWidth = 100;
      naturalHeight = 100;
      width = 100;
      height = 100;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        this._src = value;
        const file = blobUrlToFile.get(value);
        const match = file ? sizeByFilename[file.name] : undefined;
        if (match) {
          this.naturalWidth = match.width;
          this.naturalHeight = match.height;
          this.width = match.width;
          this.height = match.height;
        } else if (file && file.name.endsWith(".svg")) {
          this.naturalWidth = 100;
          this.naturalHeight = 50;
          this.width = 100;
          this.height = 50;
        } else {
          this.naturalWidth = 100;
          this.naturalHeight = 100;
          this.width = 100;
          this.height = 100;
        }
        if (value) {
          queueMicrotask(() => this.onload?.());
        }
      }
      get src() {
        return this._src;
      }
    },
  );

  const canvasBuffers = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((function (
    this: HTMLCanvasElement,
  ) {
    return {
      clearRect: () => {
        canvasBuffers.set(this, new Uint8ClampedArray(this.width * this.height * 4));
      },
      drawImage: (img: { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }) => {
        const w = this.width || img.naturalWidth || 4;
        const h = this.height || img.naturalHeight || 4;
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          data[i * 4] = 180;
          data[i * 4 + 1] = 90;
          data[i * 4 + 2] = 40;
          data[i * 4 + 3] = 255;
        }
        canvasBuffers.set(this, data);
      },
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: canvasBuffers.get(this) ?? new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (imageData: { data: Uint8ClampedArray }) => {
        canvasBuffers.set(this, new Uint8ClampedArray(imageData.data));
      },
    };
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext);

  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type = "image/png",
  ) {
    const buf = canvasBuffers.get(this) ?? new Uint8ClampedArray([1, 2, 3, 255]);
    const header = new TextEncoder().encode(`PNG:${this.width}x${this.height}:`);
    const combined = new Uint8Array(header.length + buf.byteLength);
    combined.set(header, 0);
    combined.set(buf, header.length);
    callback(new Blob([combined], { type }));
  });
}

describe("image edit mask-impact classification, dimension scaling, and mask transform helpers", () => {
  it("classifies mappable geometry vs unmappable tone/color/flip adjustments accurately", () => {
    const base = createDefaultImageEditAdjustments();
    expect(classifyImageEditMaskImpact({ ...base, brightness: 40 }, false)).toBe("none");
    expect(classifyImageEditMaskImpact({ ...base, rotationDeg: 90 }, true)).toBe("migrate");
    expect(classifyImageEditMaskImpact({ ...base, rotationDeg: 180 }, true)).toBe("migrate");
    expect(classifyImageEditMaskImpact({ ...base, rotationDeg: 270 }, true)).toBe("migrate");
    expect(
      classifyImageEditMaskImpact(
        { ...base, rotationDeg: 90, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
        true,
      ),
    ).toBe("migrate");
    expect(classifyImageEditMaskImpact({ ...base, brightness: 10 }, true)).toBe("confirm-clear");
    expect(classifyImageEditMaskImpact({ ...base, gamma: 1.5 }, true)).toBe("confirm-clear");
    expect(classifyImageEditMaskImpact({ ...base, saturation: -20 }, true)).toBe("confirm-clear");
    expect(classifyImageEditMaskImpact({ ...base, flipHorizontal: true }, true)).toBe("confirm-clear");
    expect(classifyImageEditMaskImpact({ ...base, flipVertical: true }, true)).toBe("confirm-clear");
  });

  it("swaps physical W×H on 90°/270° rotation and scales physical W×H proportionally on crop", () => {
    const rotated = computeTransformedObjectDimensions(
      { widthMm: 100, heightMm: 50 },
      100,
      50,
      { rotationDeg: 90, crop: null },
    );
    expect(rotated).toMatchObject({
      widthMm: 50,
      heightMm: 100,
      geomWidthPx: 50,
      geomHeightPx: 100,
      cropXPx: 0,
      cropYPx: 0,
      outputWidthPx: 50,
      outputHeightPx: 100,
    });

    const cropped = computeTransformedObjectDimensions(
      { widthMm: 80, heightMm: 80 },
      100,
      100,
      { rotationDeg: 0, crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 } },
    );
    expect(cropped).toMatchObject({
      widthMm: 40,
      heightMm: 40,
      cropXPx: 50,
      cropYPx: 50,
      outputWidthPx: 50,
      outputHeightPx: 50,
    });

    const rotatedAndCropped = computeTransformedObjectDimensions(
      { widthMm: 100, heightMm: 50 },
      100,
      50,
      { rotationDeg: 90, crop: { x: 0, y: 0, width: 1, height: 0.5 } },
    );
    expect(rotatedAndCropped).toMatchObject({
      widthMm: 50,
      heightMm: 50,
      outputWidthPx: 50,
      outputHeightPx: 50,
    });
  });

  it("rotates, clips, and prunes JSON working-pixel mask assets and rejects unsupported binaries", async () => {
    // 3x2 mask with active pixels at (0,0) and (2,1):
    // 1 0 0
    // 0 0 1
    const jsonMask = new File(
      [JSON.stringify({ width: 3, height: 2, data: [1, 0, 0, 0, 0, 1] })],
      "region.mask.json",
      { type: "application/json" },
    );

    // 90° CW -> 2x3:
    // 0 1
    // 0 0
    // 1 0
    const rotated = await transformMaskAssetFile(jsonMask, { rotationDeg: 90, crop: null });
    expect(rotated.status).toBe("retained");
    expect(rotated.file).not.toBeNull();
    expect(JSON.parse(await rotated.file!.text())).toEqual({
      width: 2,
      height: 3,
      data: [0, 1, 0, 0, 1, 0],
    });

    // Crop top-left 1x1 -> only (0,0) survives (clipped)
    const clipped = await transformMaskAssetFile(jsonMask, {
      rotationDeg: 0,
      crop: { x: 0, y: 0, width: 1 / 3, height: 0.5 },
    });
    expect(clipped.status).toBe("clipped");
    expect(JSON.parse(await clipped.file!.text())).toEqual({
      width: 1,
      height: 1,
      data: [1],
    });

    // Crop top-right 1x1 -> empty (pruned)
    const pruned = await transformMaskAssetFile(jsonMask, {
      rotationDeg: 0,
      crop: { x: 2 / 3, y: 0, width: 1 / 3, height: 0.5 },
    });
    expect(pruned).toEqual({ file: null, status: "pruned" });

    // Unsupported binary format rejects deterministically
    const rawBin = new File(["opaque-bytes"], "mask.bin", { type: "application/octet-stream" });
    await expect(transformMaskAssetFile(rawBin, { rotationDeg: 90, crop: null })).rejects.toThrow(
      /unsupported mask format/i,
    );
  });

  it("resets stale dirty drafts when baseAssetId changes externally (e.g. after Project Undo)", () => {
    imageEditorDraftStore.getState()._resetAllForTests();
    const key = makeImageEditorDraftKey("proj-1", "obj-1");
    imageEditorDraftStore.getState().ensureDraft(key, "asset-v1");
    imageEditorDraftStore.getState().commitAdjustment(
      key,
      { ...createDefaultImageEditAdjustments(), brightness: 25 },
      undefined,
      "asset-v1",
    );
    expect(imageEditorDraftStore.getState().drafts[key]?.dirty).toBe(true);
    expect(imageEditorDraftStore.getState().drafts[key]?.current.brightness).toBe(25);

    // Same asset keeps dirty draft
    imageEditorDraftStore.getState().ensureDraft(key, "asset-v1");
    expect(imageEditorDraftStore.getState().drafts[key]?.current.brightness).toBe(25);

    // Asset changed by external Project Undo/Redo resets stale draft cleanly
    imageEditorDraftStore.getState().ensureDraft(key, "asset-v0");
    expect(imageEditorDraftStore.getState().drafts[key]?.baseAssetId).toBe("asset-v0");
    expect(imageEditorDraftStore.getState().drafts[key]?.dirty).toBe(false);
    expect(imageEditorDraftStore.getState().drafts[key]?.current.brightness).toBe(0);
    expect(imageEditorDraftStore.getState().drafts[key]?.past).toHaveLength(0);
  });
});

describe("Step 3 image edit & local color/recipe mask transactions", () => {
  let workspace: ReturnType<typeof createProjectWorkspace>;

  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("indexedDB", new IDBFactory());
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS });
    imageEditorDraftStore.getState()._resetAllForTests();
    workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
  });

  afterEach(() => {
    workspace.disposeRuntime();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openRasterSelectionFixture() {
    installSizedCanvasShims({ "scoped.png": { width: 4, height: 2 } });
    expect(await workspace.importFiles([new File(["scope-original"], "scoped.png", { type: "image/png" })])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const data = new Uint8ClampedArray(Array.from({ length: 8 }, () => [180, 90, 40, 255]).flat());
    data.set([120, 80, 60, 0, 73, 111, 182, 1], 4);
    vi.spyOn(converterApi, "decodeEditorRasterRgba").mockResolvedValue({ width: 4, height: 2, data });
    vi.spyOn(straightPng, "encodeStraightRgbaPng")
      .mockImplementation(async pixels => new Blob([Uint8Array.from(pixels)], { type: "image/png" }));
    const selection = {
      selection_revision: 17, content_revision: 3, editor_content_revision: 5,
      selected_pixel_count: 2, selected_component_count: 1,
      selected_color_hexes: [], region_ids: [], components: [], contours: [],
      can_undo: true, can_redo: false,
    };
    useConverterStore.setState({
      sessionId: "confirmed-scope-session",
      previewPixelWidth: 4,
      previewPixelHeight: 2,
      selectionDocument: selection,
    });
    vi.spyOn(converterApi, "getEditorSelection").mockResolvedValue(selection);
    const snapshot: Awaited<ReturnType<typeof converterApi.getEditorSelectionMask>> = {
      selection_revision: 17, content_revision: 3, editor_content_revision: 5,
      width: 4, height: 2, mask_b64: btoa(String.fromCharCode(0x81)),
      source_sha256: object.workingImage.assetId,
      source_width: 4, source_height: 2, source_orientation: 1,
      coordinate_space: "raster-full-extent-v1",
    };
    const request = vi.spyOn(converterApi, "getEditorSelectionMask").mockResolvedValue(snapshot);
    return { object, selection, snapshot, request };
  }

  it("freezes the confirmed object selection and keeps its pixels when the temporary selection changes", async () => {
    const { object, selection, request } = await openRasterSelectionFixture();
    const ref = await workspace.freezeImageEditSelection(object.id);
    expect(ref).toMatchObject({
      sourceAssetId: object.workingImage.assetId,
      sourceRevision: object.workingImage.revision,
      width: 4, height: 2,
    });
    expect(request).toHaveBeenCalledWith("confirmed-scope-session", {
      selection_revision: 17, content_revision: 3, editor_content_revision: 5,
    });
    useConverterStore.setState({ selectionDocument: { ...selection, selection_revision: 18 } });
    expect(await workspace.readImageEditSelectionMask(ref!)).toEqual({
      width: 4, height: 2, bits: new Uint8Array([0x81]),
    });
  });

  it("rejects a mismatched or superseded mask response before assigning a draft asset", async () => {
    const { object, selection, snapshot, request } = await openRasterSelectionFixture();
    request.mockResolvedValueOnce({
      ...snapshot,
      source_sha256: "0".repeat(64),
    });
    expect(await workspace.freezeImageEditSelection(object.id)).toBeNull();
    const before = workspace.project.getState().document;
    request.mockImplementationOnce(async () => {
      useConverterStore.setState({ selectionDocument: { ...selection, selection_revision: 18 } });
      return snapshot;
    });
    expect(await workspace.freezeImageEditSelection(object.id)).toBeNull();
    expect(workspace.project.getState().document).toBe(before);
  });

  it("aligns a raw EXIF-rotated preview mask with the browser working image", async () => {
    const { object, snapshot, request } = await openRasterSelectionFixture();
    request.mockResolvedValueOnce({ ...snapshot, source_orientation: 6 });
    const ref = await workspace.freezeImageEditSelection(object.id);
    expect(ref).toMatchObject({ width: 2, height: 4 });
    expect(await workspace.readImageEditSelectionMask(ref!)).toEqual({
      width: 2, height: 4, bits: new Uint8Array([0x42]),
    });
  });

  it("applies only the frozen pixels and replaces the old checkpoint after re-matching", async () => {
    const { object } = await openRasterSelectionFixture();
    const frozen = await workspace.freezeImageEditSelection(object.id);
    const oldFile = new File(["checkpoint-before"], "before.json.gz");
    const newFile = new File(["checkpoint-after"], "after.json.gz");
    vi.spyOn(converterApi, "exportEditorProject").mockResolvedValue(oldFile);
    const rematch = vi.spyOn(platePreview, "rematchImageEditorCheckpoint").mockResolvedValue({
      checkpointFile: newFile, selectionRetained: true, retainedRecipeOverrides: 0,
    });

    const result = await workspace.applyImageEdit(object.id, {
      adjustments: { ...createDefaultImageEditAdjustments(), selection: frozen!, brightness: 30 },
    });
    expect(result?.migration).toMatchObject({ impact: "rematch", selectionRetained: true });
    const current = workspace.project.getState().document.objects[0];
    expect(rematch.mock.calls[0]?.[1].workingImage.assetId).toBe(current.workingImage.assetId);
    expect(rematch.mock.calls[0]?.[3]).toBe(object.workingImage.assetId);
    expect(await workspace.assets.get(current.editorCheckpointAssetId!).text()).toBe("checkpoint-after");
    const pixels = new Uint8Array(await workspace.assets.get(current.workingImage.assetId).arrayBuffer());
    expect([...pixels.slice(4, 28)]).toEqual([
      120, 80, 60, 0, 73, 111, 182, 1,
      ...Array.from({ length: 4 }, () => [180, 90, 40, 255]).flat(),
    ]);
    expect([...pixels.slice(0, 3)]).not.toEqual([180, 90, 40]);
    expect([...pixels.slice(28, 31)]).not.toEqual([180, 90, 40]);

    expect(await workspace.undo()).toBe(true);
    const prior = workspace.project.getState().document.objects[0];
    expect(prior.workingImage).toEqual(object.workingImage);
    expect(await workspace.assets.get(prior.editorCheckpointAssetId!).text()).toBe("checkpoint-before");
  });

  it("keeps the source and project history when re-matching cannot preserve existing constraints", async () => {
    const { object } = await openRasterSelectionFixture();
    const frozen = await workspace.freezeImageEditSelection(object.id);
    vi.spyOn(converterApi, "exportEditorProject").mockResolvedValue(new File(["legacy"], "legacy.json.gz"));
    const rematch = vi.spyOn(platePreview, "rematchImageEditorCheckpoint")
      .mockRejectedValue(new Error("Missing authored mask"));
    const { document, past } = workspace.project.getState();
    const result = await workspace.applyImageEdit(object.id, {
      adjustments: { ...createDefaultImageEditAdjustments(), selection: frozen!, brightness: 30 },
    });
    expect(result).toBeNull();
    expect(rematch).toHaveBeenCalledOnce();
    expect(workspace.project.getState().document).toBe(document);
    expect(workspace.project.getState().past).toBe(past);
    expect(useConverterStore.getState().sessionId).toBe("confirmed-scope-session");
  });

  it("reopens unapplied drafts and their separate undo branches from a normal project save", async () => {
    installSizedCanvasShims({});
    const files = ["first", "second"].map(name => new File([name], `${name}.png`, { type: "image/png" }));
    expect(await workspace.importFiles(files)).toBe(true);
    const { document, past } = workspace.project.getState();
    const [first, second] = document.objects;
    const firstKey = makeImageEditorDraftKey(document.id, first.id);
    const secondKey = makeImageEditorDraftKey(document.id, second.id);
    const drafts = imageEditorDraftStore.getState();
    const defaults = createDefaultImageEditAdjustments();
    drafts.commitAdjustment(firstKey, { ...defaults, brightness: 12 }, defaults, first.workingImage.assetId);
    drafts.commitAdjustment(firstKey, { ...defaults, brightness: 30 });
    drafts.undo(firstKey);
    const levels = { inputBlack: 25, inputWhite: 230, outputBlack: 10, outputWhite: 240 };
    const channels = { rgb: [{ x: 0, y: 0 }, { x: 128, y: 170 }, { x: 255, y: 255 }] };
    const otherCurve = { red: [{ x: 0, y: 10 }, { x: 255, y: 255 }] };
    drafts.commitAdjustment(secondKey, { ...defaults, contrast: 25, levels, curves: channels }, defaults, second.workingImage.assetId);
    drafts.commitAdjustment(secondKey, { ...defaults, contrast: 25, levels, curves: otherCurve });
    drafts.undo(secondKey);
    drafts.previewAdjustment(secondKey, { ...defaults, contrast: 70, levels, curves: otherCurve });
    const save = vi.fn(async (_request: { bytes: Uint8Array }) => ({ status: "saved" }));
    vi.stubGlobal("electronAPI", { saveGeneratedFile: save });
    expect(await workspace.save()).toBe(true);
    expect(workspace.project.getState().past).toEqual(past);
    expect(hasUnsavedChanges(workspace.project.getState())).toBe(false);

    imageEditorDraftStore.getState()._resetAllForTests();
    const reopened = createProjectWorkspace();
    try {
      expect(await reopened.open(new File([new Uint8Array(save.mock.calls[0][0].bytes)], "saved.samina.json"), () => true)).toBe(true);
      const restored = imageEditorDraftStore.getState();
      expect(restored.drafts[firstKey]).toMatchObject({
        baseAssetId: first.workingImage.assetId, current: { brightness: 12 },
        past: [{ brightness: 0 }], future: [{ brightness: 30 }], dirty: true,
      });
      expect(restored.redo(firstKey)).toBe(true);
      expect(imageEditorDraftStore.getState().drafts[firstKey].current.brightness).toBe(30);
      expect(restored.drafts[secondKey].current).toMatchObject({ brightness: 0, contrast: 25, levels, curves: channels });
      expect(restored.redo(secondKey)).toBe(true);
      expect(imageEditorDraftStore.getState().drafts[secondKey].current.curves).toEqual(otherCurve);
      expect(reopened.project.getState().document.objects.map(object => object.workingImage))
        .toEqual(document.objects.map(object => object.workingImage));

      // A confirmed edit may keep the same PNG bytes but still advance its revision.
      reopened.project.getState().execute({
        type: "edit-object",
        objectId: first.id,
        changes: {
          workingImage: { ...first.workingImage, revision: first.workingImage.revision + 1 },
          toolDrafts: {},
        },
      });
      restored.markApplied(firstKey, first.workingImage.assetId);
      expect(await reopened.undo()).toBe(true);
      expect(imageEditorDraftStore.getState().drafts[firstKey].current.brightness).toBe(12);
      expect(imageEditorDraftStore.getState().drafts[firstKey].future[0]?.brightness).toBe(30);
    } finally {
      reopened.disposeRuntime();
    }
  });

  it("marks confirmed draft edits dirty, recovers them, and leaves drag previews out of the current project snapshot", async () => {
    installSizedCanvasShims({});
    expect(await workspace.importFiles([new File(["art"], "art.png", { type: "image/png" })])).toBe(true);
    await workspace.bridge.flush();
    const { document, past } = workspace.project.getState();
    const object = document.objects[0];
    workspace.project.getState().markSaved(document);
    const stop = workspace.startRecovery();
    try {
      await vi.waitFor(() => expect(workspace.ui.getState().recoveryReady).toBe(true));
      const key = makeImageEditorDraftKey(document.id, object.id);
      const defaults = createDefaultImageEditAdjustments();
      const drafts = imageEditorDraftStore.getState();
      drafts.ensureDraft(key, object.workingImage.assetId);
      drafts.previewAdjustment(key, { ...defaults, gamma: 1.45 });
      expect(workspace.project.getState().document).toBe(document);
      drafts.commitAdjustment(key, { ...defaults, gamma: 1.45 }, defaults);
      expect(hasUnsavedChanges(workspace.project.getState())).toBe(true);
      expect(workspace.project.getState().past).toEqual(past);

      const storage = createRecoveryStorage();
      await vi.waitFor(async () => expect((await storage.read())[0]?.projectId).toBe(document.id), { timeout: 4500 });
      expect(workspace.project.getState().past).toEqual(past);
      stop();
      drafts._resetAllForTests();
      const reopened = createProjectWorkspace();
      const finish = reopened.startRecovery();
      try {
        await vi.waitFor(() => expect(reopened.ui.getState().recovery?.projectId).toBe(document.id));
        await reopened.restoreRecovery(() => true);
        expect(reopened.ui.getState().error).toBeNull();
        expect(reopened.project.getState().document.id).toBe(document.id);
        expect(imageEditorDraftStore.getState().drafts[key]?.current.gamma).toBe(1.45);
      } finally {
        finish();
        reopened.disposeRuntime();
      }
    } finally {
      stop();
    }
  }, 12000);

  it("Repro 1: 90° CW rotation swaps W×H, migrates editor checkpoint, preserves immutable source, and round-trips Undo/Redo", async () => {
    installSizedCanvasShims({
      "wide.png": { width: 100, height: 50 },
      "wide-edited.png": { width: 50, height: 100 },
    });
    const widePng = new File(["wide-png-source-bytes"], "wide.png", { type: "image/png" });
    useConverterStore.setState({ target_width_mm: 100, target_height_mm: 50 });
    expect(await workspace.importFiles([widePng])).toBe(true);
    const objId = workspace.project.getState().document.objects[0].id;
    const sourceShaBefore = workspace.project.getState().document.sources[0].sha256;

    // Simulate active backend session with a committed local recipe override
    const origCheckpoint = new File(["original-checkpoint-gz"], "editor.json.gz", {
      type: "application/gzip",
    });
    const migratedCheckpoint = new File(["migrated-rot90-checkpoint-gz"], "editor-rot90.json.gz", {
      type: "application/gzip",
    });
    vi.spyOn(converterApi, "exportEditorProject").mockResolvedValue(origCheckpoint);
    const transformSpy = vi.spyOn(converterApi, "transformEditorProject").mockResolvedValue({
      checkpointFile: migratedCheckpoint,
      hasSurvivingEdits: true,
      retainedRecipeOverrides: 1,
      clippedRecipeOverrides: 0,
      prunedRecipeOverrides: 0,
      selectionRetained: true,
      width: 500,
      height: 1000,
      targetWidthMm: 50,
    });

    useConverterStore.setState({
      sessionId: "sess-rot-1",
      regionReplacementCount: 1,
      recipe_overrides: [
        { region_id: "__editor_selection__:1", recipe: [1, 0, 2], layer_order: "Top2Bottom" },
      ],
    });
    await workspace.bridge.flush();
    const beforeDoc = workspace.project.getState().document;
    const beforePastLen = workspace.project.getState().past.length;
    const origCheckpointId = beforeDoc.objects[0].editorCheckpointAssetId;
    expect(origCheckpointId).not.toBeNull();

    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "裁剪与几何" }));
    fireEvent.click(screen.getByTestId("rotate-cw-90-btn"));

    await act(async () => {
      fireEvent.click(screen.getByTestId("image-editor-apply-btn"));
    });

    await waitFor(() =>
      expect(workspace.project.getState().document.objects[0].workingImage.revision).toBe(1),
    );

    // Backend transform received exact geometry & swapped target width
    expect(transformSpy).toHaveBeenCalledOnce();
    expect(transformSpy.mock.calls[0][0]).toMatchObject({
      sourceWidthPx: 100,
      sourceHeightPx: 50,
      rotationDeg: 90,
      cropXPx: 0,
      cropYPx: 0,
      cropWidthPx: 50,
      cropHeightPx: 100,
      newTargetWidthMm: 50,
    });

    const afterDoc = workspace.project.getState().document;
    expect(workspace.project.getState().past).toHaveLength(beforePastLen + 1);
    expect(afterDoc.sources[0].sha256).toBe(sourceShaBefore);
    expect(await workspace.assets.get(sourceShaBefore).text()).toBe("wide-png-source-bytes");
    expect(afterDoc.objects[0].transform).toMatchObject({ widthMm: 50, heightMm: 100 });
    expect(afterDoc.objects[0].editorCheckpointAssetId).not.toBeNull();
    expect(afterDoc.objects[0].editorCheckpointAssetId).not.toBe(origCheckpointId);
    expect(await workspace.assets.get(afterDoc.objects[0].editorCheckpointAssetId!).text()).toBe(
      "migrated-rot90-checkpoint-gz",
    );

    // Live converter store synchronized atomically
    const convAfter = useConverterStore.getState();
    expect(convAfter.sessionId).toBeNull();
    expect(convAfter.target_width_mm).toBe(50);
    expect(convAfter.target_height_mm).toBe(100);
    expect(resolveSourceFile(convAfter.imageFile)).toBe(widePng);
    expect(await convAfter.pendingEditorProject!.text()).toBe("migrated-rot90-checkpoint-gz");
    expect(screen.getByTestId("image-editor-statusbar")).toHaveTextContent("保留 1 项");

    // Project Undo restores pre-edit working image, W×H (100×50), and original checkpoint
    expect(await workspace.undo()).toBe(true);
    const undoneObj = workspace.project.getState().document.objects.find(o => o.id === objId)!;
    expect(undoneObj.workingImage.revision).toBe(0);
    expect(undoneObj.transform).toMatchObject({ widthMm: 100, heightMm: 50 });
    expect(undoneObj.editorCheckpointAssetId).toBe(origCheckpointId);
    expect(useConverterStore.getState().target_width_mm).toBe(100);
    expect(useConverterStore.getState().target_height_mm).toBe(50);
    expect(await useConverterStore.getState().pendingEditorProject!.text()).toBe(
      "original-checkpoint-gz",
    );

    // Project Redo restores rotated working image, W×H (50×100), and migrated checkpoint
    expect(await workspace.redo()).toBe(true);
    const redoneObj = workspace.project.getState().document.objects.find(o => o.id === objId)!;
    expect(redoneObj.workingImage.revision).toBe(1);
    expect(redoneObj.transform).toMatchObject({ widthMm: 50, heightMm: 100 });
    expect(redoneObj.editorCheckpointAssetId).toBe(afterDoc.objects[0].editorCheckpointAssetId);
    expect(await useConverterStore.getState().pendingEditorProject!.text()).toBe(
      "migrated-rot90-checkpoint-gz",
    );
  });

  it("Repro 2: Crop scales W×H proportionally, migrates/prunes masks, survives object switch and .samina.json save/reopen", async () => {
    installSizedCanvasShims({
      "square.png": { width: 100, height: 100 },
      "other.png": { width: 60, height: 60 },
      "square-edited.png": { width: 50, height: 50 },
    });
    const squarePng = new File(["square-source-bytes"], "square.png", { type: "image/png" });
    const otherPng = new File(["other-source-bytes"], "other.png", { type: "image/png" });
    useConverterStore.setState({ target_width_mm: 80, target_height_mm: 80 });
    expect(await workspace.importFiles([squarePng, otherPng])).toBe(true);
    const [objA, objB] = workspace.project.getState().document.objects;
    const origSourceSha = workspace.project.getState().document.sources.find(
      s => s.id === objA.sourceId,
    )!.sha256;

    const origCheckpoint = new File(["crop-orig-cp"], "editor.json.gz", {
      type: "application/gzip",
    });
    const migratedCropCheckpoint = new File(["crop-migrated-cp"], "editor-crop.json.gz", {
      type: "application/gzip",
    });
    useConverterStore.setState({ pendingEditorProject: origCheckpoint });
    await workspace.bridge.flush();

    const transformMock = vi.fn().mockResolvedValue({
      checkpointFile: migratedCropCheckpoint,
      hasSurvivingEdits: true,
      retainedRecipeOverrides: 1,
      clippedRecipeOverrides: 1,
      prunedRecipeOverrides: 1,
      selectionRetained: false,
      width: 400,
      height: 400,
      targetWidthMm: 40,
    });

    const applied = await workspace.applyImageEdit(objA.id, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
      },
      transformCheckpoint: transformMock,
    });

    expect(applied).not.toBeNull();
    expect(applied!.widthMm).toBe(40);
    expect(applied!.heightMm).toBe(40);
    expect(applied!.migration).toMatchObject({
      impact: "migrate",
      hasSurvivingEdits: true,
      retainedRecipeOverrides: 1,
      clippedRecipeOverrides: 1,
      prunedRecipeOverrides: 1,
    });
    expect(transformMock.mock.calls[0][0]).toMatchObject({
      sourceWidthPx: 100,
      sourceHeightPx: 100,
      rotationDeg: 0,
      cropXPx: 50,
      cropYPx: 50,
      cropWidthPx: 50,
      cropHeightPx: 50,
      newTargetWidthMm: 40,
    });

    // Switch to objB and back to objA -> cropped dimensions & migrated checkpoint survive
    expect(await workspace.activate(objB.id)).toBe(true);
    expect(useConverterStore.getState().pendingEditorProject).toBeNull();
    expect(await workspace.activate(objA.id)).toBe(true);
    expect(useConverterStore.getState().target_width_mm).toBe(40);
    expect(useConverterStore.getState().target_height_mm).toBe(40);
    expect(await useConverterStore.getState().pendingEditorProject!.text()).toBe("crop-migrated-cp");

    // Save .samina.json and reopen in a brand-new workspace
    const { document: savedDoc, past, future } = workspace.project.getState();
    const archiveBlob = await encodeProjectArchive(savedDoc, workspace.assets, { past, future });
    const reopened = createProjectWorkspace();
    try {
      expect(
        await reopened.open(new File([archiveBlob], "cropped.samina.json"), () => true),
      ).toBe(true);
      const reopenedObj = reopened.project.getState().document.objects.find(o => o.id === objA.id)!;
      expect(reopenedObj.transform).toMatchObject({ widthMm: 40, heightMm: 40 });
      expect(reopenedObj.workingImage.revision).toBe(1);
      expect(
        reopened.project.getState().document.sources.find(s => s.id === reopenedObj.sourceId)!.sha256,
      ).toBe(origSourceSha);
      expect(await reopened.assets.get(origSourceSha).text()).toBe("square-source-bytes");
      expect(await reopened.assets.get(reopenedObj.editorCheckpointAssetId!).text()).toBe(
        "crop-migrated-cp",
      );
      expect(await useConverterStore.getState().pendingEditorProject!.text()).toBe(
        "crop-migrated-cp",
      );
    } finally {
      reopened.disposeRuntime();
    }

    // All-pruned crop clears editorCheckpointAssetId cleanly
    const allPrunedMock = vi.fn().mockResolvedValue({
      checkpointFile: null,
      hasSurvivingEdits: false,
      retainedRecipeOverrides: 0,
      clippedRecipeOverrides: 0,
      prunedRecipeOverrides: 2,
      selectionRetained: false,
      width: 200,
      height: 200,
      targetWidthMm: 20,
    });
    const prunedResult = await workspace.applyImageEdit(objA.id, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
      },
      transformCheckpoint: allPrunedMock,
    });
    expect(prunedResult).not.toBeNull();
    expect(prunedResult!.migration).toMatchObject({
      hasSurvivingEdits: false,
      prunedRecipeOverrides: 2,
    });
    expect(workspace.project.getState().document.objects[0].editorCheckpointAssetId).toBeNull();
    expect(useConverterStore.getState().pendingEditorProject).toBeNull();
  });

  it("Repro 3: unmappable brightness edit prompts before applying; Cancel leaves zero mutation; Confirm clears atomically and Project Undo restores both image & edits", async () => {
    installSizedCanvasShims({
      "tone.png": { width: 80, height: 80 },
      "tone-edited.png": { width: 80, height: 80 },
    });
    const pngFile = new File(["tone-source-bytes"], "tone.png", { type: "image/png" });
    expect(await workspace.importFiles([pngFile])).toBe(true);
    const objId = workspace.project.getState().document.objects[0].id;

    const origCheckpoint = new File(["local-edits-checkpoint"], "editor.json.gz", {
      type: "application/gzip",
    });
    vi.spyOn(converterApi, "exportEditorProject").mockResolvedValue(origCheckpoint);
    const transformSpy = vi.spyOn(converterApi, "transformEditorProject");
    useConverterStore.setState({
      sessionId: "sess-tone-1",
      regionReplacementCount: 2,
      recipe_overrides: [
        { region_id: "__editor_selection__:3", recipe: [0, 1, 2], layer_order: "Top2Bottom" },
      ],
      replacement_regions: [
        { quantized_hex: "ff0000", matched_hex: "e6442c", replacement_hex: "00aa44" },
      ],
    });
    await workspace.bridge.flush();

    const docBefore = workspace.project.getState().document;
    const pastLenBefore = workspace.project.getState().past.length;
    const origWorkingAssetId = docBefore.objects[0].workingImage.assetId;
    const origCheckpointId = docBefore.objects[0].editorCheckpointAssetId!;

    // Headless reject policy refuses unmappable flip with zero mutation
    const rejected = await workspace.applyImageEdit(objId, {
      adjustments: { ...createDefaultImageEditAdjustments(), flipHorizontal: true },
    });
    expect(rejected).toBeNull();
    expect(workspace.project.getState().document).toBe(docBefore);
    expect(workspace.project.getState().past).toHaveLength(pastLenBefore);

    // UI flow: drag brightness to +30 and click Apply -> confirmation modal appears
    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());

    const brightnessSlider = screen.getByTestId("slider-brightness") as HTMLInputElement;
    fireEvent.change(brightnessSlider, { target: { value: "30" } });
    fireEvent.pointerUp(brightnessSlider);

    fireEvent.click(screen.getByTestId("image-editor-apply-btn"));

    const dialog = await screen.findByTestId("image-editor-unmappable-confirm-dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-unmappable-affected-summary")).toHaveTextContent(
      "1 项自定义配方覆盖",
    );
    expect(transformSpy).not.toHaveBeenCalled();

    // Clicking Cancel preserves original working image, local edits, AND unapplied draft
    fireEvent.click(screen.getByTestId("image-editor-confirm-cancel-btn"));
    expect(screen.queryByTestId("image-editor-unmappable-confirm-dialog")).not.toBeInTheDocument();
    expect(workspace.project.getState().document).toBe(docBefore);
    expect(workspace.project.getState().past).toHaveLength(pastLenBefore);
    expect((screen.getByTestId("slider-brightness") as HTMLInputElement).value).toBe("30");

    // Re-click Apply -> Confirm & Clear -> atomic single history step clears checkpoint & updates working image
    fireEvent.click(screen.getByTestId("image-editor-apply-btn"));
    await screen.findByTestId("image-editor-unmappable-confirm-dialog");
    await act(async () => {
      fireEvent.click(screen.getByTestId("image-editor-confirm-clear-btn"));
    });

    await waitFor(() =>
      expect(workspace.project.getState().document.objects[0].workingImage.revision).toBe(1),
    );
    const clearedObj = workspace.project.getState().document.objects[0];
    expect(workspace.project.getState().past).toHaveLength(pastLenBefore + 1);
    expect(clearedObj.workingImage.assetId).not.toBe(origWorkingAssetId);
    expect(clearedObj.editorCheckpointAssetId).toBeNull();
    expect(clearedObj.colorEdits).toEqual([]);
    expect(clearedObj.converterSettings?.features.color_ops.recipe_overrides).toEqual([]);
    expect(clearedObj.converterSettings?.features.color_ops.replacement_regions).toEqual([]);
    expect(useConverterStore.getState().pendingEditorProject).toBeNull();
    expect(screen.getByTestId("image-editor-statusbar")).toHaveTextContent(
      "已应用图像编辑并清除无法映射的局部改色/配方掩码",
    );

    // Project Undo atomically restores BOTH the pre-edit working image AND the pre-edit checkpoint!
    expect(await workspace.undo()).toBe(true);
    const restoredObj = workspace.project.getState().document.objects[0];
    expect(restoredObj.workingImage.assetId).toBe(origWorkingAssetId);
    expect(restoredObj.workingImage.revision).toBe(0);
    expect(restoredObj.editorCheckpointAssetId).toBe(origCheckpointId);
    expect(await useConverterStore.getState().pendingEditorProject!.text()).toBe(
      "local-edits-checkpoint",
    );
  });

  it("Repro 4: migrates ObjectDocument.colorEdits atomically without store divergence and aborts cleanly on migration failure", async () => {
    installSizedCanvasShims({
      "masked.png": { width: 4, height: 4 },
      "masked-edited.png": { width: 2, height: 2 },
    });
    const pngFile = new File(["masked-4x4-bytes"], "masked.png", { type: "image/png" });
    useConverterStore.setState({ target_width_mm: 40, target_height_mm: 40 });
    expect(await workspace.importFiles([pngFile])).toBe(true);
    const obj = workspace.project.getState().document.objects[0];

    // Mask 1 covers only top-left pixel (0,0); Mask 2 covers bottom-right pixel (3,3)
    const topLeftData = new Array(16).fill(0);
    topLeftData[0] = 1;
    const bottomRightData = new Array(16).fill(0);
    bottomRightData[15] = 1;
    const mask1Id = await workspace.assets.add(
      new File([JSON.stringify({ width: 4, height: 4, data: topLeftData })], "m1.mask.json", {
        type: "application/json",
      }),
    );
    const mask2Id = await workspace.assets.add(
      new File([JSON.stringify({ width: 4, height: 4, data: bottomRightData })], "m2.mask.json", {
        type: "application/json",
      }),
    );
    workspace.project.getState().execute({
      type: "edit-object",
      objectId: obj.id,
      changes: {
        colorEdits: [
          {
            id: "edit-top-left",
            enabled: true,
            sourceRevision: 0,
            maskAssetId: mask1Id,
            coordinateSpace: "working-pixels",
            constraint: { kind: "target", hex: "#ff0000" },
          },
          {
            id: "edit-bottom-right",
            enabled: true,
            sourceRevision: 0,
            maskAssetId: mask2Id,
            coordinateSpace: "working-pixels",
            constraint: { kind: "recipe", recipeId: "recipe-42" },
          },
        ],
      },
    });

    // Crop bottom-right 2x2: edit-top-left is pruned, edit-bottom-right migrates to revision 1
    const applied = await workspace.applyImageEdit(obj.id, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
      },
    });
    expect(applied).not.toBeNull();
    expect(applied!.migration).toMatchObject({
      impact: "migrate",
      migratedColorEdits: 1,
      prunedColorEdits: 1,
      hasSurvivingEdits: true,
    });

    const migratedObj = workspace.project.getState().document.objects[0];
    expect(migratedObj.workingImage.revision).toBe(1);
    expect(migratedObj.transform).toMatchObject({ widthMm: 20, heightMm: 20 });
    expect(migratedObj.colorEdits).toHaveLength(1);
    expect(migratedObj.colorEdits[0]).toMatchObject({
      id: "edit-bottom-right",
      sourceRevision: 1,
    });
    expect(JSON.parse(await workspace.assets.get(migratedObj.colorEdits[0].maskAssetId).text())).toEqual({
      width: 2,
      height: 2,
      data: [0, 0, 0, 1],
    });

    // Subsequent bridge.flush() succeeds without throwing mask-mapping error (no divergence!)
    await expect(workspace.bridge.flush()).resolves.toBeUndefined();

    // Backend checkpoint transform failure leaves document, history, and live store completely untouched
    const cpFile = new File(["cp-fail-test"], "editor.json.gz", { type: "application/gzip" });
    useConverterStore.setState({ pendingEditorProject: cpFile });
    await workspace.bridge.flush();
    const snapshotBeforeFail = workspace.project.getState().document;
    const pastLenBeforeFail = workspace.project.getState().past.length;
    const liveFileBeforeFail = useConverterStore.getState().imageFile;

    const failed = await workspace.applyImageEdit(obj.id, {
      adjustments: { ...createDefaultImageEditAdjustments(), rotationDeg: 90 },
      transformCheckpoint: vi.fn().mockRejectedValue(new Error("Checkpoint grid mismatch")),
    });
    expect(failed).toBeNull();
    expect(workspace.ui.getState().error).toMatch(/Checkpoint grid mismatch/);
    expect(workspace.project.getState().document).toBe(snapshotBeforeFail);
    expect(workspace.project.getState().past).toHaveLength(pastLenBeforeFail);
    expect(useConverterStore.getState().imageFile).toBe(liveFileBeforeFail);
  });

  it("refuses raster applyImageEdit on SVG objects while preserving original SVG untouched", async () => {
    installSizedCanvasShims({});
    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#e6442c"/></svg>'],
      "logo.svg",
      { type: "image/svg+xml" },
    );
    expect(await workspace.importFiles([svgFile])).toBe(true);
    const beforeDoc = workspace.project.getState().document;
    const objId = beforeDoc.objects[0].id;

    const result = await workspace.applyImageEdit(objId, {
      adjustments: { ...createDefaultImageEditAdjustments(), rotationDeg: 90 },
    });
    expect(result).toBeNull();
    expect(workspace.ui.getState().error).toMatch(/SVG vector files/i);
    expect(workspace.project.getState().document).toBe(beforeDoc);
  });

  it("preserves project.document, past, future Redo stack, and activeObjectId when applyImageEdit rejects or fails without prior flush (#45 P1 #2)", async () => {
    const pngFile = new File(["unflushed-bytes"], "unflushed.png", { type: "image/png" });
    const otherPng = new File(["other-bytes"], "other.png", { type: "image/png" });
    installSizedCanvasShims({
      "unflushed.png": { width: 40, height: 20 },
      "other.png": { width: 40, height: 20 },
    });
    expect(await workspace.importFiles([pngFile, otherPng])).toBe(true);
    const [objA, objB] = workspace.project.getState().document.objects;
    expect(await workspace.activate(objA.id)).toBe(true);
    // Create a Redo entry in project.future so we can verify rejected applyImageEdit never wipes it.
    expect(await workspace.transformObject(objA.id, { xMm: 90 })).toBe(true);
    expect(await workspace.undo()).toBe(true);
    expect(workspace.project.getState().future.length).toBeGreaterThan(0);

    // Add unflushed live spatial edits (do NOT call bridge.flush!).
    useConverterStore.setState({
      sessionId: "sess-unflushed",
      regionReplacementCount: 1,
      recipe_overrides: [{ region_id: "r1", recipe: [0, 1], layer_order: "Top2Bottom" }],
    });
    const docBefore = workspace.project.getState().document;
    const pastLenBefore = workspace.project.getState().past.length;
    const futureLenBefore = workspace.project.getState().future.length;

    // 1) Unmappable edit with default policy ("reject") must not mutate doc/past/future.
    const rejected = await workspace.applyImageEdit(objA.id, {
      adjustments: { ...createDefaultImageEditAdjustments(), brightness: 20 },
    });
    expect(rejected).toBeNull();
    expect(workspace.project.getState().document).toBe(docBefore);
    expect(workspace.project.getState().past).toHaveLength(pastLenBefore);
    expect(workspace.project.getState().future).toHaveLength(futureLenBefore);

    // 2) Calling applyImageEdit on an inactive SVG object must NOT switch activeObjectId.
    useConverterStore.setState({ sessionId: null });
    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#ff0000"/></svg>'],
      "inactive.svg",
      { type: "image/svg+xml" },
    );
    expect(await workspace.importFiles([svgFile])).toBe(true);
    const svgObj = workspace.project.getState().document.objects.find((o) => o.name === "inactive.svg")!;
    expect(await workspace.activate(objB.id)).toBe(true);
    const activeBeforeSvgReject = workspace.bridge.activeObjectId;
    const svgRejected = await workspace.applyImageEdit(svgObj.id, {
      adjustments: { ...createDefaultImageEditAdjustments(), rotationDeg: 90 },
    });
    expect(svgRejected).toBeNull();
    expect(workspace.bridge.activeObjectId).toBe(activeBeforeSvgReject);
  });

  it("preserves newer plate settings changed while applyImageEdit checkpoint migration is in flight (#44 P1 #4)", async () => {
    const pngFile = new File(["inflight-plate-bytes"], "inflight-plate.png", { type: "image/png" });
    installSizedCanvasShims({ "inflight-plate.png": { width: 40, height: 20 } });
    useConverterStore.setState({
      bedSizes: [
        { label: "H2D (350×320 mm)", width_mm: 350, height_mm: 320, is_default: false, printer_id: "bambu-h2d" },
        { label: "A1 mini (180×180 mm)", width_mm: 180, height_mm: 180, is_default: false, printer_id: "bambu-a1-mini" },
      ],
    });
    expect(await workspace.importFiles([pngFile])).toBe(true);
    const objId = workspace.project.getState().document.objects[0].id;
    const cpFile = new File(["cp"], "editor.json.gz", { type: "application/gzip" });
    useConverterStore.setState({ pendingEditorProject: cpFile });
    await workspace.bridge.flush();

    let resolveTransform!: (val: Awaited<ReturnType<typeof converterApi.transformEditorProject>>) => void;
    const editPromise = workspace.applyImageEdit(objId, {
      adjustments: { ...createDefaultImageEditAdjustments(), rotationDeg: 90 },
      transformCheckpoint: () =>
        new Promise((resolve) => {
          resolveTransform = resolve;
        }),
    });
    await waitFor(() => expect(resolveTransform).toBeDefined());

    // Change printer mid-flight while transformCheckpoint is pending.
    useSettingsStore.getState().setPrinterModel("bambu-a1-mini");

    resolveTransform({
      checkpointFile: new File(["cp-rot"], "editor_rot.json.gz", { type: "application/gzip" }),
      hasSurvivingEdits: true,
      retainedRecipeOverrides: 1,
      clippedRecipeOverrides: 0,
      prunedRecipeOverrides: 0,
      selectionRetained: false,
      width: 20,
      height: 40,
      targetWidthMm: 20,
    });

    const applied = await editPromise;
    expect(applied).not.toBeNull();
    expect(useSettingsStore.getState().printerModel).toBe("bambu-a1-mini");
    expect(workspace.project.getState().document.plate.widthMm).toBe(180);
    expect(workspace.project.getState().document.plate.converterSettings?.device.printer_id).toBe("bambu-a1-mini");
  });

  it("clamps extreme crop dimensions to MIN_TARGET_WIDTH_MM (0.5mm) and reports clipped colorEdits accurately (#45 P2 #4 & #5)", async () => {
    const dims = computeTransformedObjectDimensions(
      { widthMm: 10, heightMm: 10 },
      100,
      100,
      {
        rotationDeg: 0,
        crop: { x: 0, y: 0, width: 0.02, height: 0.02 },
      },
    );
    expect(dims.widthMm).toBe(0.5);
    expect(dims.heightMm).toBe(0.5);

    const pngFile = new File(["clip-mask-bytes"], "clip-mask.png", { type: "image/png" });
    installSizedCanvasShims({ "clip-mask.png": { width: 4, height: 4 } });
    expect(await workspace.importFiles([pngFile])).toBe(true);
    const obj = workspace.project.getState().document.objects[0];
    // Mask spans left & right halves -> right-half crop clips (not retains) it.
    const maskFile = new File(
      [JSON.stringify({ width: 4, height: 4, data: [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] })],
      "mask-clip.json",
      { type: "application/json" },
    );
    const maskId = await workspace.assets.add(maskFile);
    workspace.project.getState().execute({
      type: "edit-object",
      objectId: obj.id,
      changes: {
        colorEdits: [
          {
            id: "edit-clip",
            enabled: true,
            sourceRevision: 0,
            maskAssetId: maskId,
            coordinateSpace: "working-pixels",
            constraint: { kind: "target", hex: "#ff0000" },
          },
        ],
      },
    });
    const applied = await workspace.applyImageEdit(obj.id, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        crop: { x: 0.5, y: 0, width: 0.5, height: 1 },
      },
    });
    expect(applied).not.toBeNull();
    expect(applied!.migration).toMatchObject({
      migratedColorEdits: 0,
      clippedColorEdits: 1,
      prunedColorEdits: 0,
      hasSurvivingEdits: true,
    });
  });

  it("retains a standalone image draft when saving it as a project object", async () => {
    installSizedCanvasShims({});
    const first = new File(["first"], "first.png", { type: "image/png" });
    const current = new File(["current"], "current.png", { type: "image/png" });
    useConverterStore.setState({ imageFile: first });
    render(<ImageEditorWorkspacePage onBack={() => {}} />);
    const setBrightness = (value: string) => {
      const slider = screen.getByTestId("slider-brightness");
      fireEvent.change(slider, { target: { value } });
      fireEvent.pointerUp(slider);
    };
    setBrightness("45");
    act(() => useConverterStore.setState({ imageFile: current }));
    expect(screen.getByTestId("slider-brightness")).toHaveValue("0");
    setBrightness("25");

    const save = vi.fn(async () => ({ status: "saved" }));
    vi.stubGlobal("electronAPI", { saveGeneratedFile: save });
    await act(async () => { expect(await workspace.save()).toBe(true); });
    const { document } = workspace.project.getState();
    const object = document.objects[0];
    expect(object.name).toBe("current.png");
    expect(object.toolDrafts.imageEditorV1).toMatchObject({
      baseAssetId: object.workingImage.assetId, current: { brightness: 25 }, past: [{ brightness: 0 }],
    });
    expect(screen.getByTestId("slider-brightness")).toHaveValue("25");
  });

  it("protects pre-adopt standalone converter images with confirmation modal, Escape close, Ctrl+Z isolation, and adopt+apply (#45 P1 #1 & #43 P2 #4)", async () => {
    const standalonePng = new File(["standalone-bytes"], "standalone.png", { type: "image/png" });
    installSizedCanvasShims({ "standalone.png": { width: 40, height: 20 } });
    vi.spyOn(converterApi, "exportEditorProject").mockResolvedValue(
      new File(["standalone-cp"], "editor_state.json.gz", { type: "application/gzip" }),
    );
    // Put image directly into useConverterStore WITHOUT importing into project.document.objects!
    useConverterStore.setState({
      imageFile: standalonePng,
      sessionId: "sess-standalone",
      regionReplacementCount: 1,
      recipe_overrides: [{ region_id: "r1", recipe: [0, 1], layer_order: "Top2Bottom" }],
    });
    expect(workspace.project.getState().document.objects).toHaveLength(0);

    const onBack = vi.fn();
    render(<ImageEditorWorkspacePage onBack={onBack} />);

    // Adjust brightness (unmappable) and click Apply -> MUST open confirmation modal (never silently wipe!).
    const brightnessSlider = await screen.findByTestId("slider-brightness");
    await act(async () => {
      fireEvent.change(brightnessSlider, { target: { value: "25" } });
      fireEvent.pointerUp(brightnessSlider);
    });
    const applyBtn = screen.getByTestId("image-editor-apply-btn");
    await act(async () => {
      fireEvent.click(applyBtn);
    });

    const dialog = await screen.findByTestId("image-editor-unmappable-confirm-dialog");
    expect(dialog).toBeInTheDocument();

    // Ctrl+Z while modal is open must NOT mutate the draft behind the modal.
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    });
    expect(screen.getByTestId("image-editor-unmappable-confirm-dialog")).toBeInTheDocument();

    // Escape closes the modal cleanly without mutating the project.
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByTestId("image-editor-unmappable-confirm-dialog")).not.toBeInTheDocument();
    expect(workspace.project.getState().document.objects).toHaveLength(0);

    // Re-open and confirm -> adopts standalone image into project and commits undoably.
    await act(async () => {
      fireEvent.click(applyBtn);
    });
    const confirmBtn = await screen.findByTestId("image-editor-confirm-clear-btn");
    await act(async () => {
      fireEvent.click(confirmBtn);
    });
    await waitFor(() => {
      expect(workspace.project.getState().document.objects).toHaveLength(1);
      expect(workspace.project.getState().document.objects[0].workingImage.revision).toBe(1);
    });
  });
});
