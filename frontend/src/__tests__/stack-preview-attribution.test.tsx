import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorMode, StructureMode } from "../api/types";
import ActionBar from "../components/sections/ActionBar";
import ColorPreview2D from "../components/sections/ColorPreview2D";
import LayerMaskViewerDialog from "../components/ui/LayerMaskViewerDialog";
import PreviewHoverInspector from "../components/ui/PreviewHoverInspector";
import {
  computeHoverInspectorStyle,
  getHoverInspectorLayout,
} from "../components/ui/previewHoverInspectorUtils";
import { I18nProvider } from "../i18n/context";
import { buildOwnedLayerImagesKey } from "../project/physicalStackPlan";
import { getProjectWorkspace } from "../project/workspace";
import {
  buildLayerImagesSourceKey,
  DEFAULT_STATE,
  useConverterStore,
} from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import { useSlicerStore } from "../stores/slicerStore";
import {
  buildCreativeDraftKey,
  useCreativeDraftStore,
} from "../studio/creativeDraftStore";

describe("Stack, LayerMaskViewerDialog, PreviewHoverInspector & ActionBar attribution", () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: "zh" });
    useCreativeDraftStore.getState().clearAll();
    const workspace = getProjectWorkspace();
    const plate = workspace.project.getState().document.plate;
    workspace.project.getState().replace({
      ...workspace.project.getState().document,
      sources: [],
      objects: [],
      plate: { ...plate, zBoundariesUm: [] },
    });
    useConverterStore.setState({
      ...DEFAULT_STATE,
      color_mode: ColorMode.FOUR_COLOR_CMYW,
      structure_mode: StructureMode.SINGLE_SIDED,
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps LayerMaskViewerDialog open across async previewGlbUrl updates and shows aligned physical Z ranges", () => {
    const workspace = getProjectWorkspace();
    const doc = workspace.project.getState().document;
    const fetchLayerImagesMock = vi.fn(async () => {});
    useConverterStore.setState({
      sessionId: "sid-action",
      source_version: "legacy",
      previewImageUrl: "/api/files/preview.png",
      previewBaseImageUrl: "/api/files/preview.png",
      previewGlbUrl: "/api/files/v1.glb",
      layerImages: [
        { layer_index: 0, name: "Layer 1", url: "/api/files/layer-0.png" },
        { layer_index: 1, name: "Layer 2", url: "/api/files/layer-1.png" },
      ],
      layerImagesLoading: false,
      fetchLayerImages: fetchLayerImagesMock,
    });
    const baseKey = buildLayerImagesSourceKey(useConverterStore.getState());
    const ownedKey = buildOwnedLayerImagesKey(baseKey, {
      projectId: doc.id,
      projectEpoch: workspace.project.getState().projectEpoch,
      objectId: null,
      workingImageRevision: null,
      plateZBoundariesUm: [],
    });
    useConverterStore.setState({ layerImagesSourceKey: ownedKey });

    render(
      <I18nProvider>
        <ActionBar />
      </I18nProvider>,
    );

    // Click layer 1 thumbnail to open LayerMaskViewerDialog
    const layer1Img = screen.getByAltText("第1层");
    fireEvent.click(layer1Img.closest("div.group") ?? layer1Img);

    expect(screen.getByTestId("layer-mask-viewer-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("layer-mask-z-range")).toHaveTextContent("0.00–0.08 mm");
    expect(screen.getByTestId("layer-mask-viewing-badge")).toHaveTextContent("观赏面");
    expect(screen.getByTestId("layer-mask-bed-badge")).toHaveTextContent("打印床 Z=0");

    // Async GLB arrives -> must NOT refetch /layer-images or close LayerMaskViewerDialog!
    act(() => {
      useConverterStore.setState({ previewGlbUrl: "/api/files/v2.glb" });
    });

    expect(screen.getByTestId("layer-mask-viewer-dialog")).toBeInTheDocument();
    expect(fetchLayerImagesMock).not.toHaveBeenCalled();

    // Changing color_layers invalidates layerImages and closes the stale dialog.
    act(() => {
      useConverterStore.getState().setColorLayers(8);
    });

    expect(useConverterStore.getState().layerImages).toEqual([]);
    expect(useConverterStore.getState().layerImagesSourceKey).toBeNull();
    expect(screen.queryByTestId("layer-mask-viewer-dialog")).not.toBeInTheDocument();
  });

  it("invalidates layerImages when setLayerHeightMm or setColorMode is called", () => {
    useConverterStore.setState({
      sessionId: "sid-inval",
      layerImages: [{ layer_index: 0, name: "Layer 1", url: "/l0.png" }],
      layerImagesSourceKey: "some-key",
    });

    useConverterStore.getState().setLayerHeightMm(0.1);
    expect(useConverterStore.getState().layerImages).toEqual([]);
    expect(useConverterStore.getState().layerImagesSourceKey).toBeNull();

    useConverterStore.setState({
      layerImages: [{ layer_index: 0, name: "Layer 1", url: "/l0.png" }],
      layerImagesSourceKey: "some-key-2",
    });
    useConverterStore.getState().setColorMode(ColorMode.FIVE_COLOR_EXT);
    expect(useConverterStore.getState().layerImages).toEqual([]);
    expect(useConverterStore.getState().layerImagesSourceKey).toBeNull();
  });

  it("renders Z range, viewing/bed badges, and extruder/material name consistently in PreviewHoverInspector and LayerMaskViewerDialog", () => {
    const magnifierRef = { current: null };
    render(
      <I18nProvider>
        <PreviewHoverInspector
          dataTestId="test-hover"
          style={{ left: "10px", top: "10px" }}
          magnifierCanvasRef={magnifierRef}
          pixelX={12}
          pixelY={24}
          surfaceHex="00B7EB"
          hoverLayerColors={[
            {
              displayIndex: 1,
              layerName: "Layer 1",
              colorHex: "00B7EB",
              zRangeLabel: "0.00–0.08 mm",
              isViewingSurface: true,
              isBuildPlate: true,
              materialName: "Cyan",
              extruderIndex: 2,
            },
            {
              displayIndex: 2,
              layerName: "Layer 2",
              colorHex: "FFFFFF",
              zRangeLabel: "0.08–0.16 mm",
              isViewingSurface: false,
              isBuildPlate: false,
              materialName: "White",
              extruderIndex: 1,
            },
          ]}
          layerImagesLoading={false}
          showMagnifier={false}
          showLayerDetails={true}
        />
        <LayerMaskViewerDialog
          open={true}
          layers={[
            {
              layer_index: 0,
              name: "Layer 1",
              url: "/api/files/l0.png",
              zRangeLabel: "0.00–0.08 mm",
              isViewingSurface: true,
              isBuildPlate: true,
            },
          ]}
          activeIndex={0}
          onChangeIndex={() => {}}
          onClose={() => {}}
        />
      </I18nProvider>,
    );

    const row1 = screen.getByTestId("hover-layer-row-1");
    expect(row1).toHaveTextContent("0.00–0.08 mm");
    expect(row1).toHaveTextContent("打印床 Z=0");
    expect(row1).toHaveTextContent("E2 Cyan");

    const row2 = screen.getByTestId("hover-layer-row-2");
    expect(row2).toHaveTextContent("0.08–0.16 mm");
    expect(row2).toHaveTextContent("E1 White");

    // LayerMaskViewerDialog suppresses redundant "Layer 1" subtitle while showing Z range & badges
    const dialog = screen.getByTestId("layer-mask-viewer-dialog");
    expect(dialog).toHaveTextContent("第1层");
    expect(dialog).toHaveTextContent("0.00–0.08 mm");
    expect(dialog).not.toHaveTextContent("Layer 1");
  });

  it("blocks stale layerImages while !displayPreviewSettled in ColorPreview2D", async () => {
    vi.useFakeTimers();
    const originalImage = globalThis.Image;
    const loadedSrcs: string[] = [];
    class ControlledImage {
      crossOrigin = "";
      naturalWidth = 100;
      naturalHeight = 100;
      width = 100;
      height = 100;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      get src() {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
        loadedSrcs.push(value);
        // Only settle the first preview; keep /preview-next.png unsettled!
        if (value === "/preview-1.png") {
          this.onload?.();
        }
      }
    }
    globalThis.Image = ControlledImage as unknown as typeof Image;

    try {
      const fetchLayerImagesMock = vi.fn(async () => {});
      useConverterStore.setState({
        sessionId: "sid-settle",
        previewBaseImageUrl: "/preview-1.png",
        previewImageUrl: "/preview-1.png",
        previewPixelWidth: 100,
        previewPixelHeight: 100,
        layerImages: [{ layer_index: 0, name: "Layer 1", url: "/stale-layer-0.png" }],
        layerImagesSourceKey: "wrong-or-stale-key",
        layerImagesLoading: false,
        fetchLayerImages: fetchLayerImagesMock,
      });

      render(
        <I18nProvider>
          <ColorPreview2D />
        </I18nProvider>,
      );

      // Move previewBaseImageUrl to /preview-next.png without settling it -> !displayPreviewSettled!
      act(() => {
        useConverterStore.setState({
          previewBaseImageUrl: "/preview-next.png",
          previewImageUrl: "/preview-next.png",
        });
      });

      // Trigger hover on container: must NOT load /stale-layer-0.png while unsettled!
      const container = screen.getByTestId("color-preview-2d-container");
      act(() => {
        fireEvent.pointerMove(container, { pointerId: 1, clientX: 50, clientY: 50 });
        vi.advanceTimersByTime(220);
      });

      expect(loadedSrcs).not.toContain("/stale-layer-0.png");
      expect(fetchLayerImagesMock).not.toHaveBeenCalled();
    } finally {
      globalThis.Image = originalImage;
      vi.useRealTimers();
    }
  });

  it("does NOT enter an infinite /layer-images retry loop when fetchLayerImages fails in ActionBar", async () => {
    let callCount = 0;
    const failingFetch = vi.fn(async () => {
      callCount += 1;
      useConverterStore.setState({ layerImagesLoading: true });
      await Promise.resolve();
      // Simulate failed fetch: loading returns to false without populating layerImagesSourceKey
      useConverterStore.setState({ layerImagesLoading: false });
      throw new Error("404 session evicted");
    });

    useConverterStore.setState({
      sessionId: "sid-fail-once",
      source_version: "legacy",
      previewImageUrl: "/api/files/fail-preview.png",
      previewBaseImageUrl: "/api/files/fail-preview.png",
      layerImages: [],
      layerImagesSourceKey: null,
      layerImagesLoading: false,
      fetchLayerImages: failingFetch,
    });

    render(
      <I18nProvider>
        <ActionBar />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(callCount).toBe(1);
      expect(useConverterStore.getState().layerImagesLoading).toBe(false);
    });
    // Flush several microtask ticks — must remain called ONLY ONCE for the same key!
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callCount).toBe(1);

    // When the key genuinely changes (new previewBaseImageUrl), it fetches once for the new key.
    act(() => {
      useConverterStore.setState({
        previewImageUrl: "/api/files/fail-preview-v2.png",
        previewBaseImageUrl: "/api/files/fail-preview-v2.png",
      });
    });

    await waitFor(() => {
      expect(callCount).toBe(2);
      expect(useConverterStore.getState().layerImagesLoading).toBe(false);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callCount).toBe(2);
  });

  it("fits 32+ layers in PreviewHoverInspector within 1032x650, 1280x720, and 1440x900 viewports without bottom clipping", () => {
    const viewports: Array<[number, number]> = [
      [1032, 650],
      [1280, 720],
      [1440, 900],
    ];
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;

    try {
      for (const layerCount of [32, 40]) {
        const layout = getHoverInspectorLayout(layerCount, true);
        expect(layout.isDenseGrid).toBe(true);
        expect(layout.columns).toBeGreaterThanOrEqual(3);
        expect(layout.estimatedHeightPx).toBeLessThanOrEqual(650 - 16);

        for (const [vw, vh] of viewports) {
          Object.defineProperty(window, "innerWidth", { value: vw, configurable: true });
          Object.defineProperty(window, "innerHeight", { value: vh, configurable: true });
          const pos = computeHoverInspectorStyle(
            {
              containerX: 120,
              containerY: vh - 60,
              containerWidth: 400,
              containerHeight: vh - 120,
              containerLeft: 260,
              containerTop: 60,
            },
            { layerCount, showMagnifier: true, showLayerDetails: true },
          );
          expect(pos).not.toBeNull();
          const topPx = Number.parseFloat(pos!.top);
          const leftPx = Number.parseFloat(pos!.left);
          expect(topPx).toBeGreaterThanOrEqual(8);
          expect(topPx + layout.estimatedHeightPx).toBeLessThanOrEqual(vh - 8);
          expect(leftPx).toBeGreaterThanOrEqual(8);
          expect(leftPx + layout.widthPx).toBeLessThanOrEqual(vw - 8);
        }
      }

      const layers32 = Array.from({ length: 32 }, (_, idx) => ({
        displayIndex: idx + 1,
        layerName: `Layer ${idx + 1}`,
        colorHex: idx % 2 === 0 ? "00B7EB" : "FFFFFF",
        zRangeLabel: `${(idx * 0.08).toFixed(2)}–${((idx + 1) * 0.08).toFixed(2)} mm`,
        isViewingSurface: idx === 0,
        isBuildPlate: idx === 0,
        materialName: idx % 2 === 0 ? "Cyan" : "White",
        extruderIndex: idx % 2 === 0 ? 2 : 1,
      }));
      const magnifierRef = { current: null };
      render(
        <I18nProvider>
          <PreviewHoverInspector
            dataTestId="hover-32"
            style={{ left: "10px", top: "10px" }}
            magnifierCanvasRef={magnifierRef}
            pixelX={5}
            pixelY={5}
            surfaceHex="00B7EB"
            hoverLayerColors={layers32}
            layerImagesLoading={false}
            showMagnifier={true}
            showLayerDetails={true}
          />
        </I18nProvider>,
      );

      const popover = screen.getByTestId("hover-32");
      const card = popover.firstElementChild as HTMLElement;
      expect(card).toHaveAttribute("data-dense-grid", "true");
      expect(card).toHaveAttribute("data-layout-columns", "3");
      expect(card.style.maxHeight).toBe("calc(100vh - 16px)");
      expect(screen.getByTestId("hover-layer-row-32")).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
    }
  });

  it("masks unapplied creative drafts during dedicated-single export in ActionBar and restores them afterward", async () => {
    const workspace = getProjectWorkspace();
    const doc = workspace.project.getState().document;
    const sha = "c".repeat(64);
    workspace.project.getState().replace({
      ...doc,
      sources: [
        {
          id: "src-puzzle",
          sha256: sha,
          filename: "puzzle.png",
          mimeType: "image/png",
          byteLength: 10,
          kind: "raster",
          width: 100,
          height: 100,
        },
      ],
      objects: [
        {
          id: "obj-puzzle",
          sourceId: "src-puzzle",
          name: "PuzzleObj",
          placement: "plate",
          transform: {
            xMm: 60,
            yMm: 60,
            widthMm: 50,
            heightMm: 50,
            rotationDeg: 0,
            lockAspectRatio: true,
          },
          outline: { enabled: false, widthMm: 0 },
          workingImage: { assetId: sha, revision: 0 },
          colorEdits: [],
          toolDrafts: {},
          editorCheckpointAssetId: null,
        },
      ],
    });
    workspace.project.getState().select("obj-puzzle");
    const activeSpy = vi
      .spyOn(workspace.bridge, "activeObjectId", "get")
      .mockReturnValue("obj-puzzle");

    try {
      const draftKey = buildCreativeDraftKey(doc.id, "obj-puzzle", "puzzle");
      const confirmedPuzzle = {
        puzzleEnabled: true,
        puzzleStyle: DEFAULT_STATE.puzzleStyle,
        puzzleSizingMode: DEFAULT_STATE.puzzleSizingMode,
        pieceWidthMm: 20,
        pieceHeightMm: 20,
        puzzleRows: 3,
        puzzleCols: 3,
        targetPieceCount: 9,
        connectorStyle: DEFAULT_STATE.connectorStyle,
        labelsEnabled: false,
        engraveBackLabels: false,
        irregularityStrength: 0.2,
        minNeckWidthMm: 3,
      };
      const draftPuzzle = { ...confirmedPuzzle, puzzleEnabled: false };
      useCreativeDraftStore.getState().setEntry(draftKey, {
        tool: "puzzle",
        confirmed: confirmedPuzzle,
        draft: draftPuzzle,
        dirty: true,
        updatedAt: Date.now(),
      });
      useSlicerStore.setState({
        isDetecting: false,
        slicers: [],
        selectedSlicerId: null,
        detectSlicers: vi.fn(async () => {}),
      });

      let puzzleEnabledDuringSubmit: boolean | null = null;
      const submitFullPipelineMock = vi.fn(async (): Promise<string | null> => {
        puzzleEnabledDuringSubmit = useConverterStore.getState().puzzleEnabled;
        useConverterStore.setState({ downloadUrl: "/api/download/puzzle.3mf" });
        return "/api/download/puzzle.3mf";
      });

      useConverterStore.setState({
        sessionId: "sid-puzzle",
        imageFile: new File(["x"], "puzzle.png", { type: "image/png" }),
        source_version: "legacy",
        lut_name: "TestLUT",
        lut_names: ["TestLUT"],
        puzzleEnabled: false, // unapplied dirty draft value!
        downloadUrl: null,
        threemfDiskPath: null,
        submitFullPipeline: submitFullPipelineMock,
        fetchLayerImages: vi.fn(async () => {}),
      });

      render(
        <I18nProvider>
          <ActionBar />
        </I18nProvider>,
      );

      const generateBtn = screen.getByRole("button", { name: /生成并下载|生成 3MF|Generate/i });
      fireEvent.click(generateBtn);

      await waitFor(() => {
        expect(submitFullPipelineMock).toHaveBeenCalledTimes(1);
      });
      // During export, confirmed puzzleEnabled=true was applied!
      expect(puzzleEnabledDuringSubmit).toBe(true);
      // Afterward, unapplied dirty draft puzzleEnabled=false is restored cleanly!
      expect(useConverterStore.getState().puzzleEnabled).toBe(false);
    } finally {
      activeSpy.mockRestore();
    }
  });

  it("does NOT enter an infinite /layer-images retry loop when fetchLayerImages fails in ColorPreview2D, and cancels pending hover timer on workingImage revision bump", async () => {
    vi.useFakeTimers();
    const originalImage = globalThis.Image;
    const canvasSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((() => ({
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        translate: vi.fn(),
        setTransform: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([0, 183, 235, 255]) })),
        imageSmoothingEnabled: true,
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext);
    class InstantImage {
      crossOrigin = "";
      complete = false;
      naturalWidth = 100;
      naturalHeight = 100;
      width = 100;
      height = 100;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      get src() {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
        this.complete = true;
        this.onload?.();
      }
    }
    globalThis.Image = InstantImage as unknown as typeof Image;

    try {
      const workspace = getProjectWorkspace();
      const doc = workspace.project.getState().document;
      const sha = "d".repeat(64);
      workspace.project.getState().replace({
        ...doc,
        sources: [
          {
            id: "src-h",
            sha256: sha,
            filename: "h.png",
            mimeType: "image/png",
            byteLength: 10,
            kind: "raster",
            width: 100,
            height: 100,
          },
        ],
        objects: [
          {
            id: "obj-h",
            sourceId: "src-h",
            name: "HoverObj",
            placement: "plate",
            transform: {
              xMm: 60,
              yMm: 60,
              widthMm: 50,
              heightMm: 50,
              rotationDeg: 0,
              lockAspectRatio: true,
            },
            outline: { enabled: false, widthMm: 0 },
            workingImage: { assetId: sha, revision: 0 },
            colorEdits: [],
            toolDrafts: {},
            editorCheckpointAssetId: null,
          },
        ],
      });
      workspace.project.getState().select("obj-h");

      let callCount = 0;
      const failingFetch = vi.fn(async () => {
        callCount += 1;
        useConverterStore.setState({ layerImagesLoading: true });
        await Promise.resolve();
        useConverterStore.setState({ layerImagesLoading: false });
        throw new Error("500 backend error");
      });

      useConverterStore.setState({
        sessionId: "sid-cp2d-fail",
        source_version: "legacy",
        previewBaseImageUrl: "/preview-cp2d-fail.png",
        previewImageUrl: "/preview-cp2d-fail.png",
        previewPixelWidth: 100,
        previewPixelHeight: 100,
        layerImages: [],
        layerImagesSourceKey: null,
        layerImagesLoading: false,
        fetchLayerImages: failingFetch,
      });

      render(
        <I18nProvider>
          <ColorPreview2D />
        </I18nProvider>,
      );

      const container = screen.getByTestId("color-preview-2d-container");
      Object.defineProperty(container, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 300,
          right: 400,
          bottom: 300,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      });
      const canvas = container.querySelector("canvas");
      if (canvas) {
        Object.defineProperty(canvas, "getBoundingClientRect", {
          configurable: true,
          value: () => ({
            left: 0,
            top: 0,
            width: 400,
            height: 300,
            right: 400,
            bottom: 300,
            x: 0,
            y: 0,
            toJSON: () => {},
          }),
        });
      }

      // 1) Arm hover timer, then bump workingImageRevision BEFORE 180ms elapses -> timer must be cancelled!
      act(() => {
        fireEvent.pointerMove(container, { pointerId: 1, clientX: 200, clientY: 150 });
        vi.advanceTimersByTime(50);
      });
      act(() => {
        const cur = workspace.project.getState().document;
        workspace.project.getState().replace({
          ...cur,
          objects: cur.objects.map((o) =>
            o.id === "obj-h"
              ? { ...o, workingImage: { ...o.workingImage, revision: 1 } }
              : o,
          ),
        });
      });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(screen.queryByTestId("main-2d-hover-inspector")).not.toBeInTheDocument();
      expect(callCount).toBe(0);

      // 2) Now allow hover to settle -> failing fetchLayerImages is called ONLY ONCE (no loop)!
      act(() => {
        fireEvent.pointerMove(container, { pointerId: 1, clientX: 210, clientY: 160 });
        vi.advanceTimersByTime(220);
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByTestId("main-2d-hover-inspector")).toBeInTheDocument();
      expect(callCount).toBe(1);
      expect(useConverterStore.getState().layerImagesLoading).toBe(false);
      await act(async () => {
        vi.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(callCount).toBe(1);
    } finally {
      canvasSpy.mockRestore();
      globalThis.Image = originalImage;
      vi.useRealTimers();
    }
  });

  it("cancels late Image.onload when stableImageUrl clears to null in ColorPreview2D", () => {
    const originalImage = globalThis.Image;
    const createdImages: Array<{ src: string; onload: (() => void) | null }> = [];
    class DeferredImage {
      crossOrigin = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      constructor() {
        createdImages.push(this);
      }
      get src() {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
      }
    }
    globalThis.Image = DeferredImage as unknown as typeof Image;

    try {
      useConverterStore.setState({
        sessionId: "sid-preload-1",
        previewImageUrl: "/preview-initial.png",
        previewBaseImageUrl: "/preview-initial.png",
        fetchLayerImages: vi.fn(async () => {}),
      });

      render(
        <I18nProvider>
          <ColorPreview2D />
        </I18nProvider>,
      );

      // Switch to a slow-loading URL, then immediately clear to null before onload fires
      act(() => {
        useConverterStore.setState({
          sessionId: "sid-preload-2",
          previewImageUrl: "/preview-slow-old.png",
          previewBaseImageUrl: "/preview-slow-old.png",
        });
      });
      const slowImg = createdImages.find((img) => img.src === "/preview-slow-old.png");
      expect(slowImg).toBeDefined();

      act(() => {
        useConverterStore.setState({
          sessionId: null,
          previewImageUrl: null,
          previewBaseImageUrl: null,
        });
      });

      // Late onload firing after cleanup must be a no-op (onload cleared & cancelled)
      expect(slowImg!.onload).toBeNull();
      expect(screen.queryByTestId("color-preview-2d-container")).not.toBeInTheDocument();
    } finally {
      globalThis.Image = originalImage;
    }
  });
});
