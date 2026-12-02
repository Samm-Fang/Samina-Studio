import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CanvasPreviewSurface from "../components/ui/CanvasPreviewSurface";
import { I18nProvider } from "../i18n/context";
import {
  clearPlateLayerImagesCache,
  computePlateCompositeDimensions,
  computePlateObjectCanvasPlacement,
  resolvePlacedPlatePreviewSources,
} from "../project/plateLayerPreview";
import { usePlatePreviewStore, type PlateObjectPreviewEntry } from "../project/platePreview";
import type { ObjectDocument } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import ObjectInspector from "../studio/ObjectInspector";

const mockFetchLayerImages = vi.fn();

vi.mock("../api/converter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/converter")>();
  return {
    ...actual,
    fetchLayerImages: (...args: unknown[]) => mockFetchLayerImages(...args),
  };
});

function makePlacedObject(
  id: string,
  name: string,
  transform: Partial<ObjectDocument["transform"]> = {},
): ObjectDocument {
  return {
    id,
    sourceId: `${id}-src`,
    name,
    placement: "plate",
    transform: {
      xMm: 64,
      yMm: 128,
      widthMm: 50,
      heightMm: 50,
      rotationDeg: 0,
      lockAspectRatio: true,
      ...transform,
    },
    outline: { enabled: false, widthMm: 0 },
    workingImage: { assetId: `${id}-work`, revision: 1 },
    colorEdits: [],
    toolDrafts: {},
    editorCheckpointAssetId: null,
  };
}

function makePlateEntry(
  objectId: string,
  sessionId: string,
  previewUrl: string,
): PlateObjectPreviewEntry {
  return {
    projectId: "proj-plate-layers",
    projectEpoch: 1,
    objectId,
    signature: `sig-${objectId}`,
    status: "ready",
    glbStatus: "idle",
    sessionId,
    previewImageUrl: previewUrl,
    previewBaseImageUrl: previewUrl,
    originalPreviewUrl: previewUrl,
    previewGlbUrl: null,
    palette: [],
    colorContours: {},
    previewWidthMm: 50,
    previewHeightMm: 50,
    previewPixelWidth: 100,
    previewPixelHeight: 100,
    spacerThick: 0.4,
    colorLayerHeightMm: 0.16,
    layerHeightMm: 0.08,
    structureMode: "单面打印",
    enableOutline: false,
    outlineWidth: 0,
    enableCoating: false,
    coatingHeightMm: 0,
    enableRelief: false,
    enableCloisonne: false,
    wireWidthMm: 0,
    wireHeightMm: 0,
    addLoop: false,
    loopWidth: 0,
    loopLength: 0,
    loopHole: 0,
    loopAngle: 0,
    loopOffsetX: 0,
    loopOffsetY: 0,
    loopPositionPreset: "top",
    enableFridgeMagnet: false,
    fridgeMagnets: [],
    colorRemapMap: {},
    colorHeightMap: {},
    resolvedMaterialVersions: null,
    lutMatchMode: null,
    lutMatchInfo: null,
    error: null,
    updatedAt: Date.now(),
  };
}

describe("CanvasPreviewSurface zoom controls & whole-plate layer preview", () => {
  const OriginalImage = globalThis.Image;

  beforeEach(() => {
    clearPlateLayerImagesCache();
    mockFetchLayerImages.mockReset();
    usePlatePreviewStore.getState().resetAll();
  });

  afterEach(() => {
    globalThis.Image = OriginalImage;
    vi.restoreAllMocks();
  });

  it("zooms in, zooms out, and resets via CanvasPreviewSurface zoom controls", () => {
    render(
      <I18nProvider>
        <CanvasPreviewSurface
          src="/api/files/layer-1.png"
          alt="Layer 1"
          resetLabel="重置缩放"
          showZoomControls={true}
          minScale={0.25}
          maxScale={8}
        />
      </I18nProvider>,
    );

    const surface = screen.getByTestId("canvas-preview-surface");
    expect(surface).toHaveAttribute("data-preview-scale", "1");
    expect(screen.getByTestId("canvas-preview-zoom-percent")).toHaveTextContent("100%");

    fireEvent.click(screen.getByTestId("canvas-preview-zoom-in"));
    expect(Number(surface.getAttribute("data-preview-scale"))).toBeCloseTo(1.25, 4);
    expect(screen.getByTestId("canvas-preview-zoom-percent")).toHaveTextContent("125%");

    fireEvent.click(screen.getByTestId("canvas-preview-zoom-out"));
    expect(Number(surface.getAttribute("data-preview-scale"))).toBeCloseTo(1, 4);
    expect(screen.getByTestId("canvas-preview-zoom-percent")).toHaveTextContent("100%");

    fireEvent.click(screen.getByTestId("canvas-preview-zoom-in"));
    fireEvent.click(screen.getByTestId("canvas-preview-zoom-reset"));
    expect(surface).toHaveAttribute("data-preview-scale", "1");
  });

  it("maps plate coordinates and aspect ratio accurately for whole-plate compositing", () => {
    expect(computePlateCompositeDimensions(256, 256, 1024)).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(computePlateCompositeDimensions(300, 150, 1000)).toEqual({
      width: 1000,
      height: 500,
    });

    const placement = computePlateObjectCanvasPlacement(
      { xMm: 64, yMm: 192, widthMm: 64, heightMm: 32, rotationDeg: 90 },
      { widthMm: 256, heightMm: 256 },
      1024,
      1024,
    );
    expect(placement.cx).toBeCloseTo(256, 4);
    expect(placement.cy).toBeCloseTo(256, 4);
    expect(placement.width).toBeCloseTo(256, 4);
    expect(placement.height).toBeCloseTo(128, 4);
    expect(placement.rotationRad).toBeCloseTo(-Math.PI / 2, 6);
  });

  it("resolves ready placed objects and ignores unplaced objects", () => {
    const objA = makePlacedObject("obj-a", "A");
    const objB: ObjectDocument = { ...makePlacedObject("obj-b", "B"), placement: "pending" };
    const entryA = makePlateEntry("obj-a", "sid-a", "/api/files/a.png");

    const { placedObjects, readySources } = resolvePlacedPlatePreviewSources({
      objects: [objA, objB],
      entries: { "obj-a": entryA },
      selectedObjectId: null,
      liveConverter: {
        sessionId: null,
        previewImageUrl: null,
        previewBaseImageUrl: null,
        layerImages: [],
        layerHeightMm: 0.08,
        spacerThick: 0.4,
        structureMode: "单面打印",
      },
    });

    expect(placedObjects).toHaveLength(1);
    expect(readySources).toHaveLength(1);
    expect(readySources[0].sessionId).toBe("sid-a");
  });

  it("renders whole-plate overall and layer-by-layer previews in ObjectInspector global scope", async () => {
    class InstantImage {
      crossOrigin = "";
      naturalWidth = 64;
      naturalHeight = 64;
      width = 64;
      height = 64;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = InstantImage as unknown as typeof Image;

    const fakeCtx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      strokeRect: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      setTransform: vi.fn(),
      scale: vi.fn(),
      strokeStyle: "",
      lineWidth: 1,
      imageSmoothingEnabled: true,
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      ((id: string) => (id === "2d" ? fakeCtx : null)) as typeof HTMLCanvasElement.prototype.getContext,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(null);
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,iVBORw0KGgo=",
    );

    mockFetchLayerImages.mockImplementation(async (sid: string) => ({
      session_id: sid,
      layer_order: "Top2Bottom",
      total_layers: 2,
      layer_height_mm: 0.08,
      layers: [
        { layer_index: 0, name: "Layer 1", url: `/api/files/${sid}-layer-0.png` },
        { layer_index: 1, name: "Layer 2", url: `/api/files/${sid}-layer-1.png` },
      ],
    }));

    const workspace = getProjectWorkspace();
    const doc = workspace.project.getState().document;
    const objA = makePlacedObject("obj-a", "A", { xMm: 70, yMm: 128 });
    const objB = makePlacedObject("obj-b", "B", { xMm: 186, yMm: 128 });
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    workspace.project.getState().replace({
      ...doc,
      id: "proj-plate-layers",
      sources: [
        {
          id: "obj-a-src",
          sha256: shaA,
          filename: "a.png",
          mimeType: "image/png",
          byteLength: 100,
          kind: "raster",
          width: 64,
          height: 64,
        },
        {
          id: "obj-b-src",
          sha256: shaB,
          filename: "b.png",
          mimeType: "image/png",
          byteLength: 100,
          kind: "raster",
          width: 64,
          height: 64,
        },
      ],
      objects: [objA, objB],
      plate: { ...doc.plate, widthMm: 256, heightMm: 256, zBoundariesUm: [0, 80, 160] },
    });
    workspace.project.getState().select(null);

    useConverterStore.setState({
      imageFile: null,
      sessionId: null,
      previewImageUrl: null,
      previewBaseImageUrl: null,
      layerImages: [],
    });

    usePlatePreviewStore.getState().upsertEntry(makePlateEntry("obj-a", "sid-a", "/api/files/a-overall.png"));
    usePlatePreviewStore.getState().upsertEntry(makePlateEntry("obj-b", "sid-b", "/api/files/b-overall.png"));

    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByTestId("inspector-scope-global"));
    fireEvent.click(screen.getByTestId("inspector-tab-preview"));

    await waitFor(() => {
      expect(screen.getByTestId("plate-overall-preview-thumb")).toBeInTheDocument();
      expect(screen.getByTestId("plate-layer-thumb-0")).toBeInTheDocument();
      expect(screen.getByTestId("plate-layer-thumb-1")).toBeInTheDocument();
    });

    expect(mockFetchLayerImages).toHaveBeenCalledWith("sid-a");
    expect(mockFetchLayerImages).toHaveBeenCalledWith("sid-b");
    expect(screen.getByTestId("plate-preview-status-banner")).toHaveAttribute("data-status", "ready");

    // Clicking a plate layer thumbnail opens LayerMaskViewerDialog in layers mode
    await act(async () => {
      fireEvent.click(screen.getByTestId("plate-layer-thumb-1"));
    });

    const dialog = screen.getByTestId("layer-mask-viewer-dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog.className).toContain("h-[84vh]");
    expect(screen.getByTestId("viewer-mode-layers")).toHaveAttribute("aria-selected", "true");

    // Close dialog, open via footer eye button, close, then toggle global -> object -> global:
    // must NOT unexpectedly re-open LayerMaskViewerDialog.
    fireEvent.click(screen.getByTestId("layer-mask-viewer-overlay"));
    expect(screen.queryByTestId("layer-mask-viewer-dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("footer-open-overall-preview-btn"));
    expect(screen.getByTestId("layer-mask-viewer-dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("layer-mask-viewer-overlay"));
    expect(screen.queryByTestId("layer-mask-viewer-dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("inspector-scope-object"));
    fireEvent.click(screen.getByTestId("inspector-scope-global"));
    expect(screen.queryByTestId("layer-mask-viewer-dialog")).not.toBeInTheDocument();

    // Updating overallUrl under the same sessionId (in-place Color 2D mutation) must refetch layer images.
    mockFetchLayerImages.mockClear();
    await act(async () => {
      usePlatePreviewStore
        .getState()
        .upsertEntry(makePlateEntry("obj-a", "sid-a", "/api/files/a-overall-v2.png"));
    });
    await waitFor(() => {
      expect(mockFetchLayerImages).toHaveBeenCalledWith("sid-a");
    });
  });
});
