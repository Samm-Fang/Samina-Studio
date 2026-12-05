import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import * as converterApi from "../api/converter";
import * as vectorizerApi from "../api/vectorizer";
import * as apiClient from "../api/client";
import { encodeProjectArchive, decodeProjectArchive } from "../project/archive";
import * as straightPng from "../studio/straightRgbaPng";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { createProjectWorkspace } from "../project/workspace";
import * as workspaceModule from "../project/workspace";
import { resolveSourceFile } from "../utils/sourceFileOrigins";
import {
  applyImageAdjustmentsToRgba,
  createDefaultImageEditAdjustments,
  imageEditorDraftStore,
  makeImageEditorDraftKey,
  quantizeBitmapColors,
  type ImageEditAdjustments,
} from "../studio/imageEditorProcessor";
import ImageEditorWorkspacePage from "../studio/ImageEditorWorkspacePage";
import ImageEditorVectorizerView from "../studio/ImageEditorVectorizerView";
import ProjectLayoutCanvas from "../studio/ProjectLayoutCanvas";
import { useImageEditorVectorizerStore } from "../studio/imageEditorVectorizerStore";

vi.mock("../i18n/context", async () => {
  const { translations } = await import("../i18n/translations");
  const t = (key: string) => key.startsWith("image_editor_curve_") ? translations[key]?.zh ?? key : key;
  return {
    useI18n: () => ({
      t,
      lang: "zh" as const,
    }),
  };
});

function makePixelBuffer(pixels: Array<[number, number, number, number]>): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach(([r, g, b, a], idx) => {
    buf[idx * 4] = r;
    buf[idx * 4 + 1] = g;
    buf[idx * 4 + 2] = b;
    buf[idx * 4 + 3] = a;
  });
  return buf;
}

function pixelAt(buf: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]];
}

describe("applyImageAdjustmentsToRgba pure pixel engine", () => {
  it("limits visible PNG colors and keeps straight alpha and transparent pixels", () => {
    const src = makePixelBuffer([
      [0, 0, 0, 255], [4, 0, 8, 180], [245, 244, 250, 128], [255, 253, 255, 255],
      [120, 90, 0, 0],
    ]);
    quantizeBitmapColors(src, 2);
    const pixels = Array.from({ length: 5 }, (_, x) => pixelAt(src, 5, x, 0));
    expect(pixels.map(pixel => pixel[3])).toEqual([255, 180, 128, 255, 0]);
    expect(pixels[4]).toEqual([120, 90, 0, 0]);
    expect(new Set(pixels.slice(0, 4).map(pixel => pixel.slice(0, 3).join(","))).size).toBe(2);
  });
  it("preserves exact RGBA for identity adjustments and keeps alpha=0 pixels transparent", () => {
    const src = makePixelBuffer([
      [10, 20, 30, 0],
      [100, 150, 200, 128],
      [255, 0, 127, 255],
      [0, 0, 0, 0],
    ]);
    const result = applyImageAdjustmentsToRgba(src, 2, 2, createDefaultImageEditAdjustments());
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(Array.from(result.data)).toEqual(Array.from(src));
  });

  it("computes brightness, contrast, highlights, shadows, temperature, tint, and gamma while 100% preserving alpha", () => {
    // Pixels: [transparent, semi-transparent mid-gray, opaque dark, opaque bright]
    const src = makePixelBuffer([
      [0, 0, 0, 0],
      [128, 128, 128, 128],
      [30, 30, 30, 200],
      [220, 220, 220, 255],
    ]);

    // Brightness +50
    const bright = applyImageAdjustmentsToRgba(src, 2, 2, {
      ...createDefaultImageEditAdjustments(),
      brightness: 50,
    });
    expect(pixelAt(bright.data, 2, 0, 0)).toEqual([0, 0, 0, 0]);
    const [, , , midAlpha] = pixelAt(bright.data, 2, 1, 0);
    expect(midAlpha).toBe(128);
    expect(pixelAt(bright.data, 2, 1, 0)[0]).toBeGreaterThan(180);
    expect(pixelAt(bright.data, 2, 0, 1)[3]).toBe(200);
    expect(pixelAt(bright.data, 2, 1, 1)[3]).toBe(255);

    // Gamma 2.0 lifts midtones, Gamma 0.5 darkens midtones, alpha untouched
    const gammaUp = applyImageAdjustmentsToRgba(src, 2, 2, {
      ...createDefaultImageEditAdjustments(),
      gamma: 2.0,
    });
    const gammaDown = applyImageAdjustmentsToRgba(src, 2, 2, {
      ...createDefaultImageEditAdjustments(),
      gamma: 0.5,
    });
    expect(pixelAt(gammaUp.data, 2, 1, 0)[0]).toBeGreaterThan(170);
    expect(pixelAt(gammaUp.data, 2, 1, 0)[3]).toBe(128);
    expect(pixelAt(gammaDown.data, 2, 1, 0)[0]).toBeLessThan(80);
    expect(pixelAt(gammaDown.data, 2, 1, 0)[3]).toBe(128);
    expect(pixelAt(gammaUp.data, 2, 0, 0)).toEqual([0, 0, 0, 0]);

    // Shadows lift affects dark pixels much more than bright pixels
    const shadowsUp = applyImageAdjustmentsToRgba(src, 2, 2, {
      ...createDefaultImageEditAdjustments(),
      shadows: 80,
    });
    const darkDelta = pixelAt(shadowsUp.data, 2, 0, 1)[0] - 30;
    const brightDelta = pixelAt(shadowsUp.data, 2, 1, 1)[0] - 220;
    expect(darkDelta).toBeGreaterThan(35);
    expect(darkDelta).toBeGreaterThan(brightDelta * 3);
    expect(pixelAt(shadowsUp.data, 2, 0, 1)[3]).toBe(200);

    // Warm temperature boosts R over B while preserving alpha
    const warm = applyImageAdjustmentsToRgba(src, 2, 2, {
      ...createDefaultImageEditAdjustments(),
      temperature: 60,
    });
    const [wr, , wb, wa] = pixelAt(warm.data, 2, 1, 0);
    expect(wr).toBeGreaterThan(wb);
    expect(wa).toBe(128);
    expect(pixelAt(warm.data, 2, 0, 0)).toEqual([0, 0, 0, 0]);
  });

  it("computes saturation and hue rotation accurately and preserves alpha", () => {
    const src = makePixelBuffer([
      [255, 0, 0, 200],
      [0, 0, 0, 0],
    ]);

    // Saturation -100 produces grayscale Rec.709 luminance (0.2126 * 255 ≈ 54) with alpha=200
    const gray = applyImageAdjustmentsToRgba(src, 2, 1, {
      ...createDefaultImageEditAdjustments(),
      saturation: -100,
    });
    const [gr, gg, gb, ga] = pixelAt(gray.data, 2, 0, 0);
    expect(gr).toBe(gg);
    expect(gg).toBe(gb);
    expect(gr).toBeCloseTo(54, 0);
    expect(ga).toBe(200);
    expect(pixelAt(gray.data, 2, 1, 0)).toEqual([0, 0, 0, 0]);

    // Hue +120° shifts pure Red -> pure Green, -120° -> pure Blue
    const green = applyImageAdjustmentsToRgba(src, 2, 1, {
      ...createDefaultImageEditAdjustments(),
      hueDeg: 120,
    });
    expect(pixelAt(green.data, 2, 0, 0)).toEqual([0, 255, 0, 200]);
    expect(pixelAt(green.data, 2, 1, 0)).toEqual([0, 0, 0, 0]);

    const blue = applyImageAdjustmentsToRgba(src, 2, 1, {
      ...createDefaultImageEditAdjustments(),
      hueDeg: -120,
    });
    expect(pixelAt(blue.data, 2, 0, 0)).toEqual([0, 0, 255, 200]);
  });

  it("rotates 90°/180°/270°, flips horizontally/vertically, and crops with exact RGBA preservation", () => {
    // 3x2 distinct pixels:
    // (0,0)=A  (1,0)=B  (2,0)=C
    // (0,1)=D  (1,1)=E  (2,1)=F
    const src = makePixelBuffer([
      [1, 0, 0, 0], [2, 0, 0, 50], [3, 0, 0, 100],
      [4, 0, 0, 150], [5, 0, 0, 200], [6, 0, 0, 255],
    ]);

    // 90° CW -> 2x3:
    // D A
    // E B
    // F C
    const rot90 = applyImageAdjustmentsToRgba(src, 3, 2, {
      ...createDefaultImageEditAdjustments(),
      rotationDeg: 90,
    });
    expect(rot90.width).toBe(2);
    expect(rot90.height).toBe(3);
    expect(pixelAt(rot90.data, 2, 0, 0)).toEqual([4, 0, 0, 150]);
    expect(pixelAt(rot90.data, 2, 1, 0)).toEqual([1, 0, 0, 0]);
    expect(pixelAt(rot90.data, 2, 1, 2)).toEqual([3, 0, 0, 100]);

    // Horizontal flip on 3x2:
    // C B A
    // F E D
    const flipH = applyImageAdjustmentsToRgba(src, 3, 2, {
      ...createDefaultImageEditAdjustments(),
      flipHorizontal: true,
    });
    expect(pixelAt(flipH.data, 3, 0, 0)).toEqual([3, 0, 0, 100]);
    expect(pixelAt(flipH.data, 3, 2, 0)).toEqual([1, 0, 0, 0]);
    expect(pixelAt(flipH.data, 3, 0, 1)).toEqual([6, 0, 0, 255]);

    // Vertical flip on 3x2:
    // D E F
    // A B C
    const flipV = applyImageAdjustmentsToRgba(src, 3, 2, {
      ...createDefaultImageEditAdjustments(),
      flipVertical: true,
    });
    expect(pixelAt(flipV.data, 3, 0, 0)).toEqual([4, 0, 0, 150]);
    expect(pixelAt(flipV.data, 3, 0, 1)).toEqual([1, 0, 0, 0]);

    // Crop middle-right 2x1 of bottom row
    const cropped = applyImageAdjustmentsToRgba(src, 3, 2, {
      ...createDefaultImageEditAdjustments(),
      crop: { x: 1 / 3, y: 0.5, width: 2 / 3, height: 0.5 },
    });
    expect(cropped.width).toBe(2);
    expect(cropped.height).toBe(1);
    expect(pixelAt(cropped.data, 2, 0, 0)).toEqual([5, 0, 0, 200]);
    expect(pixelAt(cropped.data, 2, 1, 0)).toEqual([6, 0, 0, 255]);
  });
});

function installCanvasAndImageShims() {
  const imagePixelMap = new Map<string, { width: number; height: number; data: Uint8ClampedArray }>();
  let urlCounter = 0;
  const blobUrlToFile = new Map<string, File>();

  vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:test-${++urlCounter}`;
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
      naturalWidth = 4;
      naturalHeight = 4;
      width = 4;
      height = 4;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        this._src = value;
        const file = blobUrlToFile.get(value);
        if (file && file.name.endsWith(".svg")) {
          this.naturalWidth = 100;
          this.naturalHeight = 50;
          this.width = 100;
          this.height = 50;
        } else if (file && imagePixelMap.has(file.name)) {
          const entry = imagePixelMap.get(file.name)!;
          this.naturalWidth = entry.width;
          this.naturalHeight = entry.height;
          this.width = entry.width;
          this.height = entry.height;
        } else {
          this.naturalWidth = 4;
          this.naturalHeight = 4;
          this.width = 4;
          this.height = 4;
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
          data[i * 4] = 120;
          data[i * 4 + 1] = 80;
          data[i * 4 + 2] = 60;
          data[i * 4 + 3] = i === 0 ? 0 : 255;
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
    callback(new Blob([buf], { type }));
  });

  return { imagePixelMap };
}

function makeRasterFile(name = "photo.png", content = "raster-bytes"): File {
  return new File([content], name, { type: "image/png" });
}

function makeSvgFile(name = "vector-logo.svg"): File {
  return new File(
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#e6442c"/></svg>'],
    name,
    { type: "image/svg+xml" },
  );
}

describe("ImageEditorWorkspacePage local undo/redo, draft persistence, apply, and SVG boundary", () => {
  let workspace: ReturnType<typeof createProjectWorkspace>;
  let imagePixelMap: ReturnType<typeof installCanvasAndImageShims>["imagePixelMap"];

  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("indexedDB", new IDBFactory());
    ({ imagePixelMap } = installCanvasAndImageShims());
    vi.spyOn(converterApi, "decodeEditorRasterRgba").mockImplementation(async file => {
      const { width, height } = imagePixelMap.get(file.name) ?? { width: 4, height: 4 };
      const data = new Uint8ClampedArray(width * height * 4);
      for (let pixel = 0; pixel < width * height; pixel++) {
        data.set([120, 80, 60, pixel === 0 ? 0 : 255], pixel * 4);
      }
      return { width, height, data };
    });
    vi.spyOn(straightPng, "encodeStraightRgbaPng")
      .mockImplementation(async pixels => new Blob([Uint8Array.from(pixels)], { type: "image/png" }));
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS });
    imageEditorDraftStore.getState()._resetAllForTests();
    useImageEditorVectorizerStore.setState({ drafts: {}, projectParams: {} });
    workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("inherits portable adjustments on untouched objects and keeps each object's edits independent", async () => {
    expect(await workspace.importFiles([makeRasterFile("left.png", "left"), makeRasterFile("right.png", "right")])).toBe(true);
    const doc = workspace.project.getState().document;
    const [left, right] = doc.objects;
    const leftKey = makeImageEditorDraftKey(doc.id, left.id);
    const rightKey = makeImageEditorDraftKey(doc.id, right.id);
    const drafts = imageEditorDraftStore.getState();
    drafts.ensureDraft(rightKey, right.workingImage.assetId);
    drafts.ensureDraft(leftKey, left.workingImage.assetId);
    drafts.commitAdjustment(leftKey, { ...createDefaultImageEditAdjustments(), brightness: 45, flipVertical: true });
    await workspace.activate(left.id);
    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    await act(async () => { await workspace.activate(right.id); });
    // Re-select an already visited, untouched object through the editor object controls.
    await act(async () => {
      drafts.ensureDraft(rightKey, right.workingImage.assetId, undefined, false, true);
    });
    expect((screen.getByTestId("slider-brightness") as HTMLInputElement).value).toBe("45");
    drafts.commitAdjustment(rightKey, { ...createDefaultImageEditAdjustments(), brightness: 20 });
    expect(imageEditorDraftStore.getState().drafts[leftKey]?.current.brightness).toBe(45);
  });

  it("converts every eligible bitmap, keeps selection and parameters, and restores the exact original asset", async () => {
    const first = makeRasterFile("left.png", "left");
    const second = makeRasterFile("right.png", "right");
    expect(await workspace.importFiles([first, second, makeSvgFile()])).toBe(true);
    const doc = workspace.project.getState().document;
    const [left, right, native] = doc.objects;
    await workspace.activate(left.id);
    const vectorize = vi.spyOn(vectorizerApi, "vectorizeImage").mockImplementation(async (file) => ({
      status: "success", message: "", svg_url: `/api/files/${file.name}.svg`,
      width: 100, height: 50, num_shapes: 1, num_colors: 1, palette: ["#e6442c"],
    }));
    vi.spyOn(apiClient, "downloadResourceBlob").mockImplementation(async url =>
      new Blob([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><desc>${url}</desc><rect width="100" height="50"/></svg>`],
        { type: "image/svg+xml" }));
    const view = render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId("image-editor-view-tab-vectorizer"));
    fireEvent.click(screen.getByTestId("vectorizer-preset-detail"));
    fireEvent.click(screen.getByTestId("vectorizer-convert-all-btn"));

    await waitFor(() => expect(workspace.project.getState().document.objects.map(o => o.name))
      .toEqual(["left.svg", "right.svg", native.name]));
    expect(workspace.project.getState().selectedObjectId).toBe(left.id);
    expect(vectorize).toHaveBeenCalledTimes(2);
    expect(vectorize).toHaveBeenNthCalledWith(2, second, expect.objectContaining({ detail_level: 0.85 }), expect.any(AbortSignal));
    expect(useImageEditorVectorizerStore.getState().projectParams[doc.id]?.detail_level).toBe(0.85);
    expect(screen.getByTestId("vectorizer-preview-stage")).toBeInTheDocument();
    expect(screen.getByTestId("vectorizer-download-svg-btn")).toBeEnabled();
    const edited = workspace.project.getState().document;
    const reopened = await decodeProjectArchive(await encodeProjectArchive(edited, workspace.assets));
    expect(await reopened.assets.get(right.workingImage.assetId).text()).toBe("right");

    await waitFor(() => expect(screen.getByTestId("vectorizer-restore-bitmap-btn")).toBeEnabled());
    fireEvent.click(screen.getByTestId("vectorizer-restore-bitmap-btn"));
    await waitFor(() => expect(workspace.project.getState().document.objects[0].workingImage.assetId).toBe(left.workingImage.assetId));
    expect(workspace.project.getState().document.objects[0].transform).toEqual(left.transform);
    view.unmount();
  });

  it("keeps native SVG preview tools available and quantizes in place without changing print dimensions", async () => {
    const file = makeSvgFile("native.svg");
    expect(await workspace.importFiles([file])).toBe(true);
    const doc = workspace.project.getState().document;
    const [object] = doc.objects;
    render(<ImageEditorVectorizerView
      projectId={doc.id} objectId={object.id} objectName={object.name}
      workingAssetId={object.workingImage.assetId} workingFile={file} isSvg hasLocalEdits={false}
      hasUnappliedPixelDraft={false} onApplyPixelDraftFirst={vi.fn()} onImportClick={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("img", { name: "native.svg SVG" })).toBeInTheDocument());
    expect(screen.getByTestId("vectorizer-download-svg-btn")).toBeEnabled();
    fireEvent.click(screen.getByTestId("vectorizer-quantize-bitmap-btn"));
    await waitFor(() => expect(workspace.project.getState().document.objects[0].name).toBe("native-bitmap.png"));
    const updated = workspace.project.getState().document;
    expect(updated.objects[0].id).toBe(object.id);
    expect(updated.objects[0].transform).toEqual(object.transform);
  });

  it("paints the selected layout object last with circular handles and an upright measurement", async () => {
    expect(await workspace.importFiles([makeRasterFile("left.png", "left"), makeRasterFile("right.png", "right")])).toBe(true);
    const [left, right] = workspace.project.getState().document.objects;
    await workspace.activate(left.id);
    const { container } = render(<ProjectLayoutCanvas />);
    const order = () => [...container.querySelectorAll("[data-object-id]")].map(node => node.getAttribute("data-object-id"));
    expect(order()).toEqual([right.id, left.id]);
    expect(container.querySelectorAll("circle.studio-layout-resize")).toHaveLength(8);
    expect(screen.getByTestId("layout-selection-measurement")).toHaveTextContent("×");
    expect(screen.getByTestId("layout-selection-measurement")).toHaveTextContent("0°");
    await act(async () => { fireEvent.keyDown(screen.getByRole("button", { name: right.name }), { key: "Enter" }); });
    await waitFor(() => expect(order()).toEqual([left.id, right.id]));
  });

  it("freezes selection independently, previews only selected pixels and clears only the draft target", async () => {
    expect(await workspace.importFiles([makeRasterFile()])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const key = makeImageEditorDraftKey(workspace.project.getState().document.id, object.id);
    const selection = { assetId: await workspace.assets.add(new File([new Uint8Array([0x40, 0])], "selection.bin")), width: 4, height: 4,
      sourceAssetId: object.workingImage.assetId, sourceRevision: object.workingImage.revision };
    vi.spyOn(workspace, "freezeImageEditSelection").mockResolvedValue(selection);
    const read = vi.spyOn(workspace, "readImageEditSelectionMask");
    render(<ImageEditorWorkspacePage onBack={vi.fn()} initialView="pixel" />);
    await act(async () => { fireEvent.click(screen.getByTestId("image-editor-freeze-selection")); });
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());
    expect(imageEditorDraftStore.getState().drafts[key].current.selection).toEqual(selection);
    expect(screen.getByRole("region", { name: "像素调色范围" })).toHaveTextContent("已冻结的二维选区");
    expect(screen.getByTestId("image-editor-apply-btn")).toBeDisabled();
    fireEvent.change(screen.getByTestId("slider-brightness"), { target: { value: "40" } });
    fireEvent.pointerUp(screen.getByTestId("slider-brightness"));
    const canvas = screen.getByTestId("image-editor-preview-canvas") as HTMLCanvasElement;
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, 4, 4).data;
    expect(pixels[4]).toBeGreaterThan(120);
    expect(Array.from(pixels.slice(8, 12))).toEqual([120, 80, 60, 255]);
    const reads = read.mock.calls.length;
    act(() => { useConverterStore.setState({ selectionDocument: null }); });
    expect(imageEditorDraftStore.getState().drafts[key].current.selection).toEqual(selection);
    expect(read).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getByTestId("image-editor-clear-selection-target"));
    expect(imageEditorDraftStore.getState().drafts[key].current.selection).toBeUndefined();
    expect(screen.getByRole("region", { name: "像素调色范围" })).toHaveTextContent("全图");
    fireEvent.click(screen.getByTestId("image-editor-undo-btn"));
    expect(imageEditorDraftStore.getState().drafts[key].current.selection).toEqual(selection);
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("editor-tool-tab-geometry"));
    fireEvent.click(screen.getByRole("button", { name: "顺时针 90°" }));
    expect(screen.getByRole("alert")).toHaveTextContent("选区调色需与裁剪、旋转和翻转分开应用");
    expect(screen.queryByTestId("image-editor-preview-canvas")).not.toBeInTheDocument();
    expect(screen.getByTestId("image-editor-apply-btn")).toBeDisabled();
  });

  it("fails closed while the frozen mask loads or fails and ignores a late mask after scope changes", async () => {
    expect(await workspace.importFiles([makeRasterFile()])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const selection = { assetId: "a".repeat(64), width: 4, height: 4,
      sourceAssetId: object.workingImage.assetId, sourceRevision: object.workingImage.revision };
    vi.spyOn(workspace, "freezeImageEditSelection").mockResolvedValue(selection);
    let rejectMask!: (error: Error) => void;
    vi.spyOn(workspace, "readImageEditSelectionMask").mockReturnValue(new Promise((_resolve, reject) => { rejectMask = reject; }));
    render(<ImageEditorWorkspacePage onBack={vi.fn()} initialView="pixel" />);
    fireEvent.change(screen.getByTestId("slider-brightness"), { target: { value: "40" } });
    fireEvent.pointerUp(screen.getByTestId("slider-brightness"));
    await act(async () => { fireEvent.click(screen.getByTestId("image-editor-freeze-selection")); });
    expect(screen.queryByTestId("image-editor-preview-canvas")).not.toBeInTheDocument();
    expect(screen.getByTestId("image-editor-apply-btn")).toBeDisabled();
    fireEvent.click(screen.getByTestId("image-editor-clear-selection-target"));
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());
    await act(async () => { rejectMask(new Error("late missing mask")); });
    expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument();
    expect(screen.queryByText("late missing mask")).not.toBeInTheDocument();
  });

  it("repaints a frozen tone preview after returning from 2D Color", async () => {
    expect(await workspace.importFiles([makeRasterFile()])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const assetId = await workspace.assets.add(new File([new Uint8Array([0x40, 0])], "selection.bin"));
    const selection = { assetId, width: 4, height: 4,
      sourceAssetId: object.workingImage.assetId, sourceRevision: object.workingImage.revision };
    vi.spyOn(workspace, "freezeImageEditSelection").mockResolvedValue(selection);
    render(<ImageEditorWorkspacePage onBack={vi.fn()} initialView="pixel" />);
    await act(async () => { fireEvent.click(screen.getByTestId("image-editor-freeze-selection")); });
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());
    fireEvent.change(screen.getByTestId("slider-brightness"), { target: { value: "40" } });
    fireEvent.pointerUp(screen.getByTestId("slider-brightness"));
    const originalCanvas = screen.getByTestId<HTMLCanvasElement>("image-editor-preview-canvas");
    const expected = originalCanvas.getContext("2d")!.getImageData(0, 0, 4, 4).data;
    expect(expected[4]).toBeGreaterThan(120);
    fireEvent.click(screen.getByTestId("image-editor-view-tab-color2d"));
    fireEvent.click(screen.getByTestId("draft-switch-continue-btn"));
    expect(screen.queryByTestId("image-editor-preview-canvas")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("image-editor-view-tab-pixel"));
    const mounted = screen.getByTestId<HTMLCanvasElement>("image-editor-preview-canvas");
    expect(mounted).not.toBe(originalCanvas);
    expect([mounted.width, mounted.height]).toEqual([4, 4]);
    expect(mounted.getContext("2d")!.getImageData(0, 0, 4, 4).data).toEqual(expected);
  });

  it("keeps a failed or stale frozen target blocked instead of showing full-image adjustments", async () => {
    expect(await workspace.importFiles([makeRasterFile()])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const selection = { assetId: "a".repeat(64), width: 4, height: 4,
      sourceAssetId: object.workingImage.assetId, sourceRevision: object.workingImage.revision };
    vi.spyOn(workspace, "freezeImageEditSelection").mockResolvedValue(selection);
    vi.spyOn(workspace, "readImageEditSelectionMask").mockRejectedValue(new Error("missing asset"));
    const apply = vi.spyOn(workspace, "applyImageEdit");
    render(<ImageEditorWorkspacePage onBack={vi.fn()} initialView="pixel" />);
    fireEvent.change(screen.getByTestId("slider-brightness"), { target: { value: "40" } });
    fireEvent.pointerUp(screen.getByTestId("slider-brightness"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "使用当前二维选区" })); });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("无法使用选区"));
    expect(screen.queryByTestId("image-editor-preview-canvas")).not.toBeInTheDocument();
    expect(screen.getByTestId("image-editor-apply-btn")).toBeDisabled();
    fireEvent.click(screen.getByTestId("image-editor-compare-btn"));
    expect(screen.queryByTestId("image-editor-preview-canvas")).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "编辑后预览" })).not.toBeInTheDocument();
    const key = makeImageEditorDraftKey(workspace.project.getState().document.id, object.id);
    act(() => {
      imageEditorDraftStore.getState().commitAdjustment(key,
        { ...imageEditorDraftStore.getState().drafts[key].current,
          selection: { ...selection, sourceRevision: selection.sourceRevision + 1 } });
    });
    expect(screen.getByRole("alert")).toHaveTextContent("对象或工作图已变化");
    fireEvent.click(screen.getByTestId("image-editor-apply-btn"));
    expect(apply).not.toHaveBeenCalled();
  });

  it("previews the full working resolution and applies the same selected pixels through the workspace", async () => {
    const width = 1282;
    imagePixelMap.set("wide.png", { width, height: 1, data: new Uint8ClampedArray(width * 4) });
    expect(await workspace.importFiles([makeRasterFile("wide.png")])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const bits = new Uint8Array(Math.ceil(width / 8));
    bits[160] = 0x40; // Last working pixel, beyond the ordinary preview limit.
    const selection = { assetId: await workspace.assets.add(new File([bits], "selection.bin")),
      width, height: 1, sourceAssetId: object.workingImage.assetId,
      sourceRevision: object.workingImage.revision };
    vi.spyOn(workspace, "freezeImageEditSelection").mockResolvedValue(selection);
    const apply = vi.spyOn(workspace, "applyImageEdit");
    render(<ImageEditorWorkspacePage onBack={vi.fn()} initialView="pixel" />);
    await act(async () => { fireEvent.click(screen.getByTestId("image-editor-freeze-selection")); });
    fireEvent.change(screen.getByTestId("slider-brightness"), { target: { value: "40" } });
    fireEvent.pointerUp(screen.getByTestId("slider-brightness"));
    await waitFor(() => expect(screen.getByTestId("image-editor-apply-btn")).toBeEnabled());
    const canvas = screen.getByTestId("image-editor-preview-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBe(width);
    expect(canvas.height).toBe(1);
    const pixels = Array.from(canvas.getContext("2d")!.getImageData(0, 0, width, 1).data);
    expect(pixels.slice(4, 8)).toEqual([120, 80, 60, 255]);
    expect(pixels[(width - 1) * 4]).toBeGreaterThan(120);
    await act(async () => { fireEvent.click(screen.getByTestId("image-editor-apply-btn")); });
    await waitFor(() => expect(apply).toHaveResolved());
    expect(apply).toHaveBeenCalledWith(object.id, expect.objectContaining({
      adjustments: expect.objectContaining({ brightness: 40, selection }), unmappablePolicy: "reject",
    }));
    expect(workspace.ui.getState().error).toBeNull();
    const updated = workspace.project.getState().document.objects[0];
    expect(updated.workingImage.revision).toBe(object.workingImage.revision + 1);
    // Capture the exact input to the straight-RGBA encoder.
    expect(Array.from(new Uint8Array(await workspace.assets.get(updated.workingImage.assetId).arrayBuffer()))).toEqual(pixels);
    expect(converterApi.decodeEditorRasterRgba).toHaveBeenCalledTimes(1);
  });

  it("edits RGB levels with bounded endpoints, shared gamma and one local history step per gesture", async () => {
    expect(await workspace.importFiles([makeRasterFile(), makeRasterFile("other.png", "other-bytes")])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const key = makeImageEditorDraftKey(workspace.project.getState().document.id, object.id);
    const projectHistory = workspace.project.getState().past.length;
    const view = render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());
    expect(screen.getByTestId("editor-tool-tab-adjust")).toBeInTheDocument();
    expect(screen.getByTestId("editor-tool-tab-curves")).toBeEnabled();
    const black = screen.getByTestId("slider-levels-inputBlack");
    fireEvent.change(black, { target: { value: "20" } });
    fireEvent.change(black, { target: { value: "40" } });
    expect(imageEditorDraftStore.getState().drafts[key].past).toHaveLength(0);
    fireEvent.pointerUp(black);
    expect(imageEditorDraftStore.getState().drafts[key].current.levels?.inputBlack).toBe(40);
    expect(imageEditorDraftStore.getState().drafts[key].past).toHaveLength(1);
    expect(screen.getByTestId("slider-levels-inputWhite")).toHaveAttribute("min", "41");
    const canvas = screen.getByTestId("image-editor-preview-canvas") as HTMLCanvasElement;
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    expect(pixels[3]).toBe(0);
    expect(pixels[7]).toBe(255);
    expect(pixels[4]).toBeLessThan(120);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(imageEditorDraftStore.getState().drafts[key].current.levels).toBeUndefined();
    fireEvent.click(screen.getByTestId("image-editor-redo-btn"));
    expect((black as HTMLInputElement).value).toBe("40");
    fireEvent.change(black, { target: { value: "60" } });
    fireEvent.change(black, { target: { value: "40" } });
    fireEvent.pointerUp(black);
    expect(imageEditorDraftStore.getState().drafts[key].past).toHaveLength(1);
    const blackText = screen.getByRole("textbox", { name: "输入黑场" });
    fireEvent.change(blackText, { target: { value: "300" } });
    fireEvent.blur(blackText);
    expect(imageEditorDraftStore.getState().drafts[key].current.levels?.inputBlack).toBe(254);
    fireEvent.click(screen.getByTestId("image-editor-undo-btn"));
    expect((black as HTMLInputElement).value).toBe("40");
    const outputWhite = screen.getByTestId("slider-levels-outputWhite");
    fireEvent.change(outputWhite, { target: { value: "200" } });
    fireEvent.keyUp(outputWhite, { key: "ArrowLeft" });
    const outputBlack = screen.getByTestId("slider-levels-outputBlack");
    expect(outputBlack).toHaveAttribute("max", "200");
    fireEvent.change(outputBlack, { target: { value: "200" } });
    fireEvent.pointerUp(outputBlack);
    expect(imageEditorDraftStore.getState().drafts[key].current.levels)
      .toMatchObject({ outputBlack: 200, outputWhite: 200 });
    const gamma = screen.getByTestId("slider-gamma");
    fireEvent.change(gamma, { target: { value: "1.5" } });
    fireEvent.pointerUp(gamma);
    expect((screen.getByTestId("slider-gamma") as HTMLInputElement).value).toBe("1.5");
    expect(workspace.project.getState().past).toHaveLength(projectHistory);
    view.unmount();
    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    expect((screen.getByTestId("slider-levels-outputWhite") as HTMLInputElement).value).toBe("200");
    const other = workspace.project.getState().document.objects[1];
    await act(async () => {
      fireEvent.change(screen.getByTestId("image-editor-object-select"), { target: { value: other.id } });
    });
    await waitFor(() => expect(workspace.ui.getState().busy).toBe(false));
    expect((screen.getByTestId("slider-levels-outputWhite") as HTMLInputElement).value).toBe("200");
    await act(async () => {
      fireEvent.change(screen.getByTestId("image-editor-object-select"), { target: { value: object.id } });
    });
    await waitFor(() => expect(workspace.ui.getState().busy).toBe(false));
    expect((screen.getByTestId("slider-levels-outputWhite") as HTMLInputElement).value).toBe("200");
    fireEvent.click(screen.getByTestId("image-editor-reset-btn"));
    expect(imageEditorDraftStore.getState().drafts[key].current.levels).toBeUndefined();
  });

  it("applies a brush stroke through the working-image transaction without rounding untouched alpha pixels", async () => {
    const pixel = [47, 12, 180, 7] as const;
    const original = new Uint8ClampedArray(Array.from({ length: 16 }, () => [...pixel]).flat());
    vi.mocked(converterApi.decodeEditorRasterRgba).mockResolvedValueOnce({ width: 4, height: 4, data: original });
    expect(await workspace.importFiles([makeRasterFile("brush-alpha.png")])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const result = await workspace.applyImageEdit(object.id, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        brushStrokes: [{ mode: "paint", color: "#2645fe", diameter: 0.02, points: [[0.125, 0.125]] }],
      },
      unmappablePolicy: "reject",
    });
    expect(result).not.toBeNull();
    const asset = workspace.assets.get(result!.workingAssetId);
    const rgba = new Uint8Array(await asset.arrayBuffer());
    expect(Array.from(rgba.slice(0, 4))).toEqual([38, 69, 254, 255]);
    expect(Array.from(rgba.slice(4))).toEqual(Array.from(original.slice(4)));
  });

  it("edits curves by pointer and precise input with coalesced local history and channel isolation", async () => {
    expect(await workspace.importFiles([makeRasterFile()])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const key = makeImageEditorDraftKey(workspace.project.getState().document.id, object.id);
    const historyBefore = workspace.project.getState().past.length;
    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId("editor-tool-tab-curves"));
    const graph = screen.getByTestId("curve-graph");
    vi.spyOn(graph, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 255, height: 255 } as DOMRect);
    fireEvent.pointerDown(graph, { clientX: 100, clientY: 100, pointerId: 1, button: 0 });
    fireEvent.pointerUp(graph, { pointerId: 1 });
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb).toEqual([
      { x: 0, y: 0 }, { x: 100, y: 155 }, { x: 255, y: 255 },
    ]);
    expect(imageEditorDraftStore.getState().drafts[key].past).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());
    const curveCanvas = screen.getByTestId("image-editor-preview-canvas") as HTMLCanvasElement;
    const curvedPixels = curveCanvas.getContext("2d")!.getImageData(0, 0, curveCanvas.width, curveCanvas.height).data;
    expect(curvedPixels[3]).toBe(0);
    expect(curvedPixels[7]).toBe(255);
    expect(curvedPixels[4]).toBeGreaterThan(120);
    fireEvent.pointerDown(screen.getByTestId("curve-point-1"), { pointerId: 2, button: 0 });
    fireEvent.pointerMove(graph, { clientX: 120, clientY: 80, pointerId: 2 });
    fireEvent.pointerMove(graph, { clientX: 130, clientY: 60, pointerId: 2 });
    fireEvent.pointerUp(graph, { pointerId: 2 });
    expect(imageEditorDraftStore.getState().drafts[key].past).toHaveLength(2);
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb?.[1]).toEqual({ x: 130, y: 195 });
    fireEvent.change(screen.getByLabelText("输出值"), { target: { value: "210" } });
    fireEvent.blur(screen.getByLabelText("输出值"));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb?.[1].y).toBe(210);
    fireEvent.click(screen.getByRole("button", { name: "红色" }));
    expect(screen.getByLabelText("输入值")).toHaveValue(0);
    fireEvent.change(screen.getByLabelText("输出值"), { target: { value: "25" } });
    fireEvent.blur(screen.getByLabelText("输出值"));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.red?.[0].y).toBe(25);
    fireEvent.click(screen.getByRole("button", { name: "重置当前通道" }));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.red).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "RGB" }));
    fireEvent.click(screen.getByTestId("curve-point-1"));
    fireEvent.click(screen.getByRole("button", { name: "删除控制点" }));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves).toBeUndefined();
    fireEvent.click(screen.getByTestId("image-editor-undo-btn"));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb).toHaveLength(3);
    expect(workspace.project.getState().past).toHaveLength(historyBefore);
  });

  it("bounds precise curve coordinates and supports keyboard insertion up to sixteen points", async () => {
    expect(await workspace.importFiles([makeRasterFile()])).toBe(true);
    const object = workspace.project.getState().document.objects[0];
    const key = makeImageEditorDraftKey(workspace.project.getState().document.id, object.id);
    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId("editor-tool-tab-curves"));
    expect(screen.getByLabelText("输入值")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除控制点" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "添加控制点" }));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb).toHaveLength(3);
    fireEvent.change(screen.getByLabelText("输入值"), { target: { value: "-100" } });
    fireEvent.blur(screen.getByLabelText("输入值"));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb?.[1].x).toBe(1);
    fireEvent.keyDown(screen.getByTestId("curve-point-1"), { key: "ArrowUp" });
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb?.[1].y).toBe(129);
    for (let i = 0; i < 13; i++) fireEvent.click(screen.getByRole("button", { name: "添加控制点" }));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb).toHaveLength(16);
    expect(screen.getByRole("button", { name: "添加控制点" })).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId("curve-point-1"), { key: "Delete" });
    expect(imageEditorDraftStore.getState().drafts[key].current.curves?.rgb).toHaveLength(15);
    fireEvent.click(screen.getByRole("button", { name: "重置当前通道" }));
    expect(imageEditorDraftStore.getState().drafts[key].current.curves).toBeUndefined();
  });

  it("keeps RGB levels disabled for SVG originals", async () => {
    expect(await workspace.importFiles([makeSvgFile()])).toBe(true);
    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    for (const field of ["inputBlack", "inputWhite", "outputBlack", "outputWhite"]) {
      expect(screen.getByTestId(`slider-levels-${field}`)).toBeDisabled();
    }
    expect(screen.getByTestId("slider-gamma")).toBeDisabled();
    fireEvent.click(screen.getByTestId("editor-tool-tab-curves"));
    expect(screen.getByLabelText("输出值")).toBeDisabled();
    expect(screen.getByRole("button", { name: "重置当前通道" })).toBeDisabled();
  });

  it("manages isolated local undo/redo with slider coalescing and preserves drafts across unmount/back", async () => {
    const fileA = makeRasterFile("alpha.png", "alpha-bytes");
    const fileB = makeRasterFile("beta.png", "beta-bytes");
    expect(await workspace.importFiles([fileA, fileB])).toBe(true);

    const [objA, objB] = workspace.project.getState().document.objects;
    const projectHistoryBefore = workspace.project.getState().past.length;
    await workspace.activate(objA.id);

    const onBack = vi.fn();
    const view = render(<ImageEditorWorkspacePage onBack={onBack} />);

    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());

    expect(screen.getByTestId("editor-tool-tab-curves")).toBeEnabled();
    expect(screen.getByTestId("editor-tool-tab-brush")).toBeEnabled();

    const brightnessSlider = screen.getByTestId("slider-brightness") as HTMLInputElement;

    // Continuous slider drag updates preview live, commits ONE history entry on pointerUp
    fireEvent.change(brightnessSlider, { target: { value: "20" } });
    fireEvent.change(brightnessSlider, { target: { value: "35" } });
    fireEvent.change(brightnessSlider, { target: { value: "45" } });
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 0 步");

    fireEvent.pointerUp(brightnessSlider);
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 1 步");

    // No-op drag (drag away and back to 45 before pointerUp) adds ZERO history entries
    fireEvent.change(brightnessSlider, { target: { value: "60" } });
    fireEvent.change(brightnessSlider, { target: { value: "45" } });
    fireEvent.pointerUp(brightnessSlider);
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 1 步");

    // Adjust saturation in the unified Color & Levels tab
    const satSlider = screen.getByTestId("slider-saturation") as HTMLInputElement;
    fireEvent.change(satSlider, { target: { value: "-50" } });
    fireEvent.pointerUp(satSlider);
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 2 步");

    // Reset All records one undoable step
    fireEvent.click(screen.getByTestId("image-editor-reset-btn"));
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 3 步");
    expect((screen.getByTestId("slider-saturation") as HTMLInputElement).value).toBe("0");

    // Ctrl+Z performs LOCAL undo only and does NOT touch workspace.undo / project history
    const workspaceUndoSpy = vi.spyOn(workspace, "undo");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(workspaceUndoSpy).not.toHaveBeenCalled();
    expect(workspace.project.getState().past).toHaveLength(projectHistoryBefore);
    expect((screen.getByTestId("slider-saturation") as HTMLInputElement).value).toBe("-50");
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 2 步 · 可重做 1 步");

    // Local redo restores reset
    fireEvent.click(screen.getByTestId("image-editor-redo-btn"));
    expect((screen.getByTestId("slider-saturation") as HTMLInputElement).value).toBe("0");

    // Undo back to { brightness: 45, saturation: -50 }
    fireEvent.click(screen.getByTestId("image-editor-undo-btn"));
    expect((screen.getByTestId("slider-saturation") as HTMLInputElement).value).toBe("-50");

    // Toggle Before/After comparison shows both labeled canvases
    fireEvent.click(screen.getByTestId("image-editor-compare-btn"));
    expect(screen.getByTestId("image-editor-compare-view")).toBeInTheDocument();
    expect(screen.getByText("原工作图")).toBeInTheDocument();
    expect(screen.getByText("编辑后预览")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-original-canvas")).toBeInTheDocument();

    // Return to workbench (unmount) and remount: draft & local history for objA persist!
    fireEvent.click(screen.getByTestId("image-editor-back-btn"));
    expect(onBack).toHaveBeenCalledOnce();
    view.unmount();

    render(<ImageEditorWorkspacePage onBack={onBack} />);
    await waitFor(() => expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 2 步"));
    const keyA = makeImageEditorDraftKey(workspace.project.getState().document.id, objA.id);
    expect(imageEditorDraftStore.getState().drafts[keyA]?.current).toMatchObject({
      brightness: 45,
      saturation: -50,
    });

    // Apply edits to current object -> renders PNG, preserves source origin, flushes 1 project history step, keeps objB intact
    const objBBefore = workspace.project.getState().document.objects[1];
    const objBGenBefore = workspace.project.getState().generations[objB.id];
    await act(async () => {
      fireEvent.click(screen.getByTestId("image-editor-apply-btn"));
    });
    await waitFor(() =>
      expect(workspace.project.getState().past.length).toBe(projectHistoryBefore + 1),
    );
    const updatedImgFile = useConverterStore.getState().imageFile;
    expect(updatedImgFile).not.toBeNull();
    expect(updatedImgFile).not.toBe(fileA);
    expect(updatedImgFile?.type).toBe("image/png");
    expect(resolveSourceFile(updatedImgFile)).toBe(fileA);

    const updatedDoc = workspace.project.getState().document;
    expect(updatedDoc.objects[0].workingImage.revision).toBe(1);
    expect(updatedDoc.objects[1]).toEqual(objBBefore);
    expect(workspace.project.getState().generations[objB.id]).toBe(objBGenBefore);
  });

  it("protects SVG objects from silent raster overwrite and allows creating an independent bitmap copy", async () => {
    const svgFile = makeSvgFile("crest.svg");
    expect(await workspace.importFiles([svgFile])).toBe(true);
    const svgObj = workspace.project.getState().document.objects[0];

    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);

    const banner = screen.getByTestId("svg-vector-protection-banner");
    expect(banner).toHaveTextContent("当前对象为 SVG 矢量图，像素级明暗/色彩调整仅适用于位图");
    expect(screen.getByTestId("slider-brightness")).toBeDisabled();
    expect(screen.getByTestId("image-editor-apply-btn")).toBeDisabled();

    // Clicking "创建位图副本并编辑" imports a new PNG object without overwriting the original SVG
    await act(async () => {
      fireEvent.click(screen.getByTestId("create-bitmap-copy-btn"));
    });

    await waitFor(() =>
      expect(workspace.project.getState().document.objects).toHaveLength(2),
    );
    const doc = workspace.project.getState().document;
    const originalSvgStillPresent = doc.objects.find(o => o.id === svgObj.id);
    expect(originalSvgStillPresent).toBeDefined();
    expect(doc.sources.find(s => s.id === originalSvgStillPresent!.sourceId)?.kind).toBe("svg");

    const bitmapCopy = doc.objects.find(o => o.id !== svgObj.id)!;
    expect(doc.sources.find(s => s.id === bitmapCopy.sourceId)?.kind).toBe("raster");
    expect(bitmapCopy.name).toMatch(/crest-bitmap\.png$/);
    await waitFor(() => expect(workspace.project.getState().selectedObjectId).toBe(bitmapCopy.id));
    expect(workspace.ui.getState().error).toBeNull();

    // Editor now enables pixel adjustments on the new bitmap copy
    await waitFor(() => expect(screen.getByTestId("slider-brightness")).not.toBeDisabled());
    expect(screen.queryByTestId("svg-vector-protection-banner")).not.toBeInTheDocument();

    // Verify local state store holds clean Adjust state for the new bitmap object
    const emptyDraft: Partial<ImageEditAdjustments> =
      imageEditorDraftStore.getState().drafts[makeImageEditorDraftKey(doc.id, bitmapCopy.id)]?.current ?? {};
    expect(emptyDraft.brightness).toBe(0);
  });

  it("keeps per-object drafts and local undo stacks isolated when switching objects via dropdown", async () => {
    const fileA = makeRasterFile("obj-a.png", "bytes-a");
    const fileB = makeRasterFile("obj-b.png", "bytes-b");
    expect(await workspace.importFiles([fileA, fileB])).toBe(true);
    const [objA, objB] = workspace.project.getState().document.objects;
    await workspace.activate(objA.id);

    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("image-editor-preview-canvas")).toBeInTheDocument());

    // Edit objA brightness -> +30
    const sliderA = screen.getByTestId("slider-brightness") as HTMLInputElement;
    fireEvent.change(sliderA, { target: { value: "30" } });
    fireEvent.pointerUp(sliderA);
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 1 步");

    // Switch to objB via top-bar dropdown
    fireEvent.change(screen.getByTestId("image-editor-object-select"), {
      target: { value: objB.id },
    });
    await waitFor(() => expect(workspace.project.getState().selectedObjectId).toBe(objB.id));
    expect((screen.getByTestId("slider-brightness") as HTMLInputElement).value).toBe("30");
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 0 步");

    // Edit objB contrast -> -25
    const contrastB = screen.getByTestId("slider-contrast") as HTMLInputElement;
    fireEvent.change(contrastB, { target: { value: "-25" } });
    fireEvent.pointerUp(contrastB);

    // Switch back to objA: its draft brightness=30 and 1 undo step are intact
    fireEvent.change(screen.getByTestId("image-editor-object-select"), {
      target: { value: objA.id },
    });
    await waitFor(() => expect(workspace.project.getState().selectedObjectId).toBe(objA.id));
    expect((screen.getByTestId("slider-brightness") as HTMLInputElement).value).toBe("30");
    expect((screen.getByTestId("slider-contrast") as HTMLInputElement).value).toBe("0");
    expect(screen.getByTestId("image-editor-history-counts")).toHaveTextContent("可撤销 1 步");
  });

  it("syncs unsaved pre-crop live edits in-place before pushing crop history so 1 undo restores the pre-crop edited object", async () => {
    const fileA = makeRasterFile("crop-undo.png", "crop-undo-bytes");
    expect(await workspace.importFiles([fileA])).toBe(true);
    const objA = workspace.project.getState().document.objects[0];
    await workspace.activate(objA.id);
    const historyBefore = workspace.project.getState().past.length;

    // Make live edits in converter store WITHOUT flushing to project.document first
    const preCropCheckpoint = new File(["pre-crop-checkpoint"], "editor.checkpoint", {
      type: "application/octet-stream",
    });
    useConverterStore.setState({
      target_width_mm: 84,
      target_height_mm: 84,
      enable_outline: true,
      outline_width: 2.2,
      pendingEditorProject: preCropCheckpoint,
      recipe_overrides: [
        { region_id: "region-live", recipe: [1, 2, 1], layer_order: "Top2Bottom" },
      ],
    });
    // project.document still holds pre-live-edit defaults before applyImageEdit runs
    expect(workspace.project.getState().document.objects[0].transform.widthMm).not.toBe(84);
    expect(workspace.project.getState().document.objects[0].editorCheckpointAssetId).toBeNull();

    const migratedCheckpoint = new File(["post-crop-checkpoint"], "editor-cropped.checkpoint", {
      type: "application/octet-stream",
    });
    const applied = await workspace.applyImageEdit(objA.id, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
      },
      transformCheckpoint: vi.fn().mockResolvedValue({
        checkpointFile: migratedCheckpoint,
        hasSurvivingEdits: true,
        retainedRecipeOverrides: 1,
        clippedRecipeOverrides: 0,
        prunedRecipeOverrides: 0,
        selectionRetained: false,
      }),
    });
    expect(applied).not.toBeNull();
    // Exactly 1 history entry pushed (no duplicate pre-crop entry!)
    expect(workspace.project.getState().past).toHaveLength(historyBefore + 1);
    const postCropObj = workspace.project.getState().document.objects[0];
    expect(postCropObj.workingImage.revision).toBe(1);
    expect(postCropObj.transform.widthMm).toBeCloseTo(42, 4);

    // 1 single workspace.undo() restores the exact pre-crop edited object (width=84, outline=true/2.2, pre-crop checkpoint & overrides)!
    expect(await workspace.undo()).toBe(true);
    const restoredObj = workspace.project.getState().document.objects[0];
    expect(restoredObj.workingImage.revision).toBe(0);
    expect(restoredObj.transform.widthMm).toBe(84);
    expect(restoredObj.outline).toEqual({ enabled: true, widthMm: 2.2 });
    expect(restoredObj.editorCheckpointAssetId).not.toBeNull();
    expect(restoredObj.editorCheckpointAssetId).not.toBe(postCropObj.editorCheckpointAssetId);
    expect(await workspace.assets.get(restoredObj.editorCheckpointAssetId!).text()).toBe(
      "pre-crop-checkpoint",
    );
    expect(useConverterStore.getState().target_width_mm).toBe(84);
    expect(useConverterStore.getState().enable_outline).toBe(true);
    expect(useConverterStore.getState().outline_width).toBe(2.2);
    expect(useConverterStore.getState().pendingEditorProject).not.toBeNull();
  });
});
