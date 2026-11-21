import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorMode, StructureMode } from "../api/types";
import ActionBar from "../components/sections/ActionBar";
import ColorPreview2D from "../components/sections/ColorPreview2D";
import LayerMaskViewerDialog from "../components/ui/LayerMaskViewerDialog";
import PreviewHoverInspector from "../components/ui/PreviewHoverInspector";
import { I18nProvider } from "../i18n/context";
import { buildOwnedLayerImagesKey } from "../project/physicalStackPlan";
import { getProjectWorkspace } from "../project/workspace";
import {
  buildLayerImagesSourceKey,
  DEFAULT_STATE,
  useConverterStore,
} from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";

describe("Stack, LayerMaskViewerDialog, PreviewHoverInspector & ActionBar attribution", () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: "zh" });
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
});
