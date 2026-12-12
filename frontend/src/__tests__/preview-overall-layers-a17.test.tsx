import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ColorMode, ModelingMode, StructureMode } from "../api/types"
import ActionBar from "../components/sections/ActionBar"
import { filterVisiblePreviewWarnings, filterVisibleVectorDiagnostics } from "../utils/vectorDiagnosticsFilter"
import CanvasPreviewSurface from "../components/ui/CanvasPreviewSurface"
import { I18nProvider } from "../i18n/context"
import { buildOwnedLayerImagesKey } from "../project/physicalStackPlan"
import { getProjectWorkspace } from "../project/workspace"
import {
  buildLayerImagesSourceKey,
  DEFAULT_STATE,
  useConverterStore,
} from "../stores/converter"
import { useSettingsStore } from "../stores/settingsStore"
import ObjectInspector from "../studio/ObjectInspector"

class ControlledDimensionsImage {
  static sizeBySrc = new Map<string, { width: number; height: number }>()
  crossOrigin = ""
  naturalWidth = 200
  naturalHeight = 100
  width = 200
  height = 100
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private _src = ""

  get src() {
    return this._src
  }

  set src(value: string) {
    this._src = value
    const size = ControlledDimensionsImage.sizeBySrc.get(value) ?? { width: 200, height: 100 }
    this.naturalWidth = size.width
    this.naturalHeight = size.height
    this.width = size.width
    this.height = size.height
    this.onload?.()
  }
}

describe("P09/A17 Unified Overall Predicted Color, Layer Preview & Diagnostics Locate", () => {
  const originalImage = globalThis.Image

  beforeEach(() => {
    useSettingsStore.setState({ language: "zh" })
    const workspace = getProjectWorkspace()
    const plate = workspace.project.getState().document.plate
    workspace.project.getState().replace({
      ...workspace.project.getState().document,
      sources: [],
      objects: [],
      plate: { ...plate, zBoundariesUm: [] },
    })
    useConverterStore.setState({
      ...DEFAULT_STATE,
      color_mode: ColorMode.FOUR_COLOR_CMYW,
      structure_mode: StructureMode.SINGLE_SIDED,
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
    })
  })

  afterEach(() => {
    cleanup()
    globalThis.Image = originalImage
    ControlledDimensionsImage.sizeBySrc.clear()
    vi.restoreAllMocks()
  })

  it("preserves camera zoom/pan across src changes when natural dimensions match, resets on dimension change, and focuses normalized box", () => {
    ControlledDimensionsImage.sizeBySrc.set("/overall.png", { width: 200, height: 100 })
    ControlledDimensionsImage.sizeBySrc.set("/layer-0.png", { width: 200, height: 100 })
    ControlledDimensionsImage.sizeBySrc.set("/different-size.png", { width: 400, height: 400 })
    globalThis.Image = ControlledDimensionsImage as unknown as typeof Image

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      setTransform: vi.fn(),
      imageSmoothingEnabled: true,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const { rerender } = render(
      <I18nProvider>
        <div style={{ width: 400, height: 300 }}>
          <CanvasPreviewSurface
            src="/overall.png"
            alt="overall"
            preserveCameraOnSrcChange={true}
            resetLabel="重置缩放"
          />
        </div>
      </I18nProvider>,
    )

    const surface = screen.getByTestId("canvas-preview-surface")
    Object.defineProperty(surface, "getBoundingClientRect", {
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
    })

    // Zoom & pan on first src
    act(() => {
      fireEvent.wheel(surface, { deltaY: -200, clientX: 200, clientY: 150 })
    })
    const zoomedScale = Number(surface.getAttribute("data-preview-scale"))
    expect(zoomedScale).toBeGreaterThan(1)

    // Switch src with identical natural dimensions -> camera preserved
    rerender(
      <I18nProvider>
        <div style={{ width: 400, height: 300 }}>
          <CanvasPreviewSurface
            src="/layer-0.png"
            alt="layer-0"
            preserveCameraOnSrcChange={true}
            resetLabel="重置缩放"
          />
        </div>
      </I18nProvider>,
    )
    expect(Number(surface.getAttribute("data-preview-scale"))).toBeCloseTo(zoomedScale, 5)

    // Focus normalized box -> centers & highlights
    rerender(
      <I18nProvider>
        <div style={{ width: 400, height: 300 }}>
          <CanvasPreviewSurface
            src="/layer-0.png"
            alt="layer-0"
            preserveCameraOnSrcChange={true}
            resetLabel="重置缩放"
            focusNormalizedBox={{
              x0: 0.7,
              y0: 0.7,
              x1: 0.9,
              y1: 0.9,
              label: "Conflict #1",
              key: "p06-1:1",
            }}
          />
        </div>
      </I18nProvider>,
    )
    expect(screen.getByTestId("canvas-preview-focus-box")).toBeInTheDocument()
    expect(screen.getByTestId("canvas-preview-focus-label")).toHaveTextContent("Conflict #1")
    expect(Number(surface.getAttribute("data-preview-translate-x"))).not.toBe(0)

    // Explicit reset always resets to fit
    fireEvent.click(screen.getByRole("button", { name: "重置缩放" }))
    expect(Number(surface.getAttribute("data-preview-scale"))).toBe(1)
    expect(Number(surface.getAttribute("data-preview-translate-x"))).toBe(0)
    expect(Number(surface.getAttribute("data-preview-translate-y"))).toBe(0)

    // Zoom again, then switch to different natural dimensions -> resets to fit
    act(() => {
      fireEvent.wheel(surface, { deltaY: -200, clientX: 200, clientY: 150 })
    })
    expect(Number(surface.getAttribute("data-preview-scale"))).toBeGreaterThan(1)

    rerender(
      <I18nProvider>
        <div style={{ width: 400, height: 300 }}>
          <CanvasPreviewSurface
            src="/different-size.png"
            alt="diff"
            preserveCameraOnSrcChange={true}
            resetLabel="重置缩放"
          />
        </div>
      </I18nProvider>,
    )
    expect(Number(surface.getAttribute("data-preview-scale"))).toBe(1)
  })

  it("unifies ObjectInspector Preview tab, ActionBar, owned snapshot status, and P06/P07 diagnostic locate", () => {
    ControlledDimensionsImage.sizeBySrc.set("/api/files/predicted-overall.png", { width: 200, height: 100 })
    globalThis.Image = ControlledDimensionsImage as unknown as typeof Image
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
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
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 0]) })),
      canvas: document.createElement("canvas"),
      imageSmoothingEnabled: true,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext)
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
      left: 0,
      top: 0,
      width: 400,
      height: 300,
      right: 400,
      bottom: 300,
      x: 0,
      y: 0,
      toJSON: () => {},
    }))

    const workspace = getProjectWorkspace()
    const doc = workspace.project.getState().document
    const sha = "a".repeat(64)
    workspace.project.getState().replace({
      ...doc,
      sources: [
        {
          id: "src-a17",
          sha256: sha,
          filename: "artwork.svg",
          mimeType: "image/svg+xml",
          byteLength: 100,
          kind: "svg",
          width: 100,
          height: 50,
        },
      ],
      objects: [
        {
          id: "obj-a17",
          sourceId: "src-a17",
          name: "ArtworkObj",
          placement: "plate",
          transform: {
            xMm: 60,
            yMm: 60,
            widthMm: 100,
            heightMm: 50,
            rotationDeg: 0,
            lockAspectRatio: true,
          },
          outline: { enabled: false, widthMm: 0 },
          workingImage: { assetId: sha, revision: 2 },
          colorEdits: [],
          toolDrafts: {},
          editorCheckpointAssetId: null,
        },
      ],
      plate: { ...doc.plate, zBoundariesUm: [0, 80, 160] },
    })
    workspace.project.getState().select("obj-a17")

    // Unmatched state: has imageFile, no previewImageUrl/sessionId -> must NOT show raw imageFile as preview!
    useConverterStore.setState({
      imageFile: new File(["raw"], "artwork.svg", { type: "image/svg+xml" }),
      imagePreviewUrl: "blob:raw-source-image",
      sessionId: null,
      previewImageUrl: null,
      previewBaseImageUrl: null,
      fetchLayerImages: vi.fn(async () => {}),
    })

    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    )

    fireEvent.click(screen.getByRole("tab", { name: "预览" }))
    expect(screen.getByTestId("preview-overall-status-banner")).toHaveAttribute("data-status", "unmatched")
    expect(screen.queryByTestId("studio-overall-preview-thumb")).not.toBeInTheDocument()

    // Now populate owned preview + P06 & P07 diagnostics
    act(() => {
      useConverterStore.setState({
        sessionId: "sid-a17",
        source_version: "legacy",
        modeling_mode: ModelingMode.VECTOR,
        previewImageUrl: "/api/files/predicted-overall.png",
        previewBaseImageUrl: "/api/files/predicted-overall.png",
        previewPixelWidth: 200,
        previewPixelHeight: 100,
        preview_width_mm: 100,
        preview_height_mm: 50,
        target_width_mm: 100,
        target_height_mm: 50,
        layerImages: [
          { layer_index: 0, name: "Layer 1", url: "/api/files/layer-0.png" },
          { layer_index: 1, name: "Layer 2", url: "/api/files/layer-1.png" },
        ],
        colorAllocationDiagnostics: {
          mode: "detail_hue_priority",
          quantize_colors: 8,
          color_budget: 4,
          filament_slot_count: 4,
          distinct_output_recipes: 4,
          achievable_candidate_count: 10,
          required_distinct_regions: 5,
          budget_shortage: true,
          budget_conflict_regions: [
            {
              region_id: 7,
              source_hex: "#FF0000",
              target_hex: "#FF0000",
              merged_into_hex: "#CC3322",
              lost_contrast_de00: 5.2,
              bbox_px: [20, 10, 60, 50],
              reason: "budget_exceeded",
            },
          ],
          remediation_hints: [],
          quality_metrics: {},
        },
        vectorDiagnostics: [
          {
            region_index: 1,
            kind: "narrow_feature",
            min_width_mm: 0.18,
            threshold_mm: 0.42,
            bbox_mm: [10, 10, 20, 20],
            centroid_mm: [15, 15],
            message: "Vector narrow_feature in region #1 (0.180 mm < 0.42 mm line width for 0.4 mm nozzle) at (15.00, 15.00) mm; original geometry preserved.",
          },
          {
            region_index: 2,
            kind: "narrow_bridge",
            min_width_mm: 0.21,
            threshold_mm: 0.42,
            bbox_mm: [22, 10, 30, 20],
            centroid_mm: [26, 15],
            message: "Vector narrow_bridge in region #2 (0.210 mm < 0.42 mm line width for 0.4 mm nozzle) at (26.00, 15.00) mm; original geometry preserved.",
          },
          {
            region_index: 3,
            kind: "narrow_stroke",
            min_width_mm: 0.25,
            threshold_mm: 0.42,
            bbox_mm: [50, 25, 75, 40],
            centroid_mm: [62.5, 32.5],
            message: "Stroke 0.25 mm < 0.42 mm",
          },
        ],
      })
      const baseKey = buildLayerImagesSourceKey(useConverterStore.getState())
      const ownedKey = buildOwnedLayerImagesKey(baseKey, {
        projectId: workspace.project.getState().document.id,
        projectEpoch: workspace.project.getState().projectEpoch,
        objectId: "obj-a17",
        workingImageRevision: 2,
        plateZBoundariesUm: [0, 80, 160],
      })
      useConverterStore.setState({ layerImagesSourceKey: ownedKey })
    })

    expect(screen.getByTestId("preview-overall-status-banner")).toHaveAttribute("data-status", "ready")
    expect(screen.getByTestId("studio-overall-preview-thumb")).toBeInTheDocument()

    // Diagnostic items for P06 and P07 are rendered
    const diagButtons = screen.getAllByTestId("preview-diagnostic-item")
    expect(diagButtons).toHaveLength(2)

    // Click P07 vector diagnostic item -> opens LayerMaskViewerDialog in overall mode focused on normalized box
    fireEvent.click(diagButtons[1])
    expect(screen.getByTestId("layer-mask-viewer-dialog")).toBeInTheDocument()
    expect(screen.getByTestId("viewer-mode-overall")).toHaveAttribute("aria-selected", "true")
    expect(screen.getByTestId("canvas-preview-focus-box")).toBeInTheDocument()
    expect(screen.getByTestId("canvas-preview-focus-label")).toHaveTextContent("narrow_stroke #3")

    // Close and open via overall thumbnail
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByTestId("layer-mask-viewer-dialog")).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId("studio-overall-preview-thumb"))
    expect(screen.getByTestId("layer-mask-viewer-dialog")).toBeInTheDocument()
    expect(screen.getByTestId("viewer-mode-overall")).toHaveAttribute("aria-selected", "true")

    // Stale state when layerImagesSourceKey does not match current owned key
    act(() => {
      useConverterStore.setState({ layerImagesSourceKey: "stale-owned-key" })
    })
    expect(screen.getByTestId("preview-overall-status-banner")).toHaveAttribute("data-status", "stale")
    expect(screen.getByTestId("viewer-stale-banner")).toBeInTheDocument()
  })

  it("suppresses narrow_feature and narrow_bridge warnings while keeping actionable warnings", () => {
    const rawDiags = [
      { kind: "narrow_feature" as const },
      { kind: "narrow_bridge" as const },
      { kind: "narrow_stroke" as const },
      { kind: "narrow_hole" as const },
      { kind: "unprintable_fragment" as const },
      { kind: "projection_collapsed" as const },
    ]
    const visible = filterVisibleVectorDiagnostics(rawDiags)
    expect(visible.map((d) => d.kind)).toEqual([
      "narrow_stroke",
      "narrow_hole",
      "unprintable_fragment",
      "projection_collapsed",
    ])

    const noisyOnlyWarnings = [
      "Vector narrow_feature in region #1 (0.120 mm < 0.42 mm line width for 0.4 mm nozzle) at (10.00, 10.00) mm; original geometry preserved.",
      "Vector narrow_bridge in region #2 (0.190 mm < 0.42 mm line width for 0.4 mm nozzle) at (15.00, 10.00) mm; original geometry preserved.",
      "... and 14 additional vector detail(s) narrower than 0.42 mm; original geometry preserved.",
      "Large-format tile seam adjusted by 0.2 mm.",
    ]
    expect(filterVisiblePreviewWarnings(noisyOnlyWarnings, [])).toEqual([
      "Large-format tile seam adjusted by 0.2 mm.",
    ])

    const mixedWarnings = [
      ...noisyOnlyWarnings,
      "Vector narrow_stroke in region #3 (0.250 mm < 0.42 mm line width for 0.4 mm nozzle) at (20.00, 20.00) mm; original geometry preserved.",
    ]
    expect(filterVisiblePreviewWarnings(mixedWarnings, visible)).toEqual([
      "... and 14 additional vector detail(s) narrower than 0.42 mm; original geometry preserved.",
      "Large-format tile seam adjusted by 0.2 mm.",
      "Vector narrow_stroke in region #3 (0.250 mm < 0.42 mm line width for 0.4 mm nozzle) at (20.00, 20.00) mm; original geometry preserved.",
    ])
  })

  it("renders standalone ActionBar with open-overall-preview-btn", () => {
    useConverterStore.setState({
      ...DEFAULT_STATE,
      sessionId: "sid-standalone",
      previewImageUrl: "/api/files/overall.png",
      previewBaseImageUrl: "/api/files/overall.png",
      fetchLayerImages: vi.fn(async () => {}),
    })

    render(
      <I18nProvider>
        <ActionBar />
      </I18nProvider>,
    )

    fireEvent.click(screen.getByTestId("open-overall-preview-btn"))
    expect(screen.getByTestId("layer-mask-viewer-dialog")).toBeInTheDocument()
    expect(screen.getByTestId("viewer-mode-overall")).toHaveAttribute("aria-selected", "true")
  })
})
