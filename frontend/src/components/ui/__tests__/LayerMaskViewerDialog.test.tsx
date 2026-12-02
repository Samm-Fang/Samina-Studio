import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import LayerMaskViewerDialog from "../LayerMaskViewerDialog"

let capturedCanvasPreviewSurfaceProps: Record<string, unknown> | null = null

vi.mock("../../../i18n/context", () => ({
  useI18n: () => ({ t: (key: string) => key, lang: "zh" as const }),
}))

vi.mock("../CanvasPreviewSurface", () => ({
  default: (props: Record<string, unknown>) => {
    capturedCanvasPreviewSurfaceProps = props
    return (
      <canvas
        data-testid="layer-mask-canvas-preview"
        role="img"
        aria-label={String(props.alt ?? "")}
        data-src={String(props.src ?? "")}
      />
    )
  },
}))

describe("LayerMaskViewerDialog", () => {
  beforeEach(() => {
    capturedCanvasPreviewSurfaceProps = null
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("renders the active layer inside a canvas preview surface", () => {
    render(
      <LayerMaskViewerDialog
        open
        layers={[
          { layer_index: 0, name: "Layer 1", url: "/api/files/layer-1.png" },
          { layer_index: 1, name: "Layer 2", url: "/api/files/layer-2.png" },
        ]}
        activeIndex={0}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    const previewSurface = screen.getByTestId("layer-mask-canvas-preview")
    expect(previewSurface.tagName).toBe("CANVAS")
    expect(previewSurface).toHaveAttribute("data-src", "/api/files/layer-1.png")

    const dialog = screen.getByTestId("layer-mask-viewer-dialog")
    expect(dialog.querySelector("img")).toBeNull()
  })

  it("shows the magnifier inspector after hover and redraws when the preview buffer becomes available", async () => {
    vi.useFakeTimers()

    const drawImage = vi.fn()
    const magnifierContext = {
      clearRect: vi.fn(),
      drawImage,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      canvas: { width: 152, height: 152 },
      set imageSmoothingEnabled(_value: boolean) {},
      set strokeStyle(_value: string) {},
      set lineWidth(_value: number) {},
    } as unknown as CanvasRenderingContext2D

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      ((contextId: string) => (contextId === "2d" ? magnifierContext : null)) as typeof HTMLCanvasElement.prototype.getContext,
    )

    render(
      <LayerMaskViewerDialog
        open
        layers={[{ layer_index: 0, name: "Layer 1", url: "/api/files/layer-1.png" }]}
        activeIndex={0}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    const hoverHandler = capturedCanvasPreviewSurfaceProps?.onHoverSample as
      | ((sample: {
          containerX: number
          containerY: number
          containerWidth: number
          containerHeight: number
          containerLeft: number
          containerTop: number
          pixelX: number
          pixelY: number
          naturalWidth: number
          naturalHeight: number
        } | null) => void)
      | undefined
    const surfaceReadyHandler = capturedCanvasPreviewSurfaceProps?.onSurfaceReady as
      | ((payload: {
          image: HTMLImageElement
          previewBuffer: {
            width: number
            height: number
            context: CanvasRenderingContext2D
          } | null
        } | null) => void)
      | undefined

    expect(hoverHandler).toBeTypeOf("function")
    expect(surfaceReadyHandler).toBeTypeOf("function")

    act(() => {
      hoverHandler?.({
        containerX: 96,
        containerY: 72,
        containerWidth: 320,
        containerHeight: 220,
        containerLeft: 40,
        containerTop: 60,
        pixelX: 200,
        pixelY: 120,
        naturalWidth: 600,
        naturalHeight: 400,
      })
      vi.advanceTimersByTime(180)
    })

    expect(screen.getByTestId("layer-mask-hover-inspector")).toBeInTheDocument()
    expect(drawImage).not.toHaveBeenCalled()

    const previewBufferContext = {
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([12, 34, 56, 255]) })),
      canvas: document.createElement("canvas"),
    } as unknown as CanvasRenderingContext2D

    act(() => {
      surfaceReadyHandler?.({
        image: document.createElement("img"),
        previewBuffer: {
          width: 600,
          height: 400,
          context: previewBufferContext,
        },
      })
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(drawImage.mock.calls.some((call) => call.length >= 9)).toBe(true)
    expect(screen.getByText("#0C2238")).toBeInTheDocument()
  })

  it("closes when the overlay is clicked", () => {
    const onClose = vi.fn()

    render(
      <LayerMaskViewerDialog
        open
        layers={[{ layer_index: 0, name: "Layer 1", url: "/api/files/layer-1.png" }]}
        activeIndex={0}
        onChangeIndex={vi.fn()}
        onClose={onClose}
      />,
    )

    fireEvent.click(screen.getByTestId("layer-mask-viewer-overlay"))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("supports Esc and arrow keys for navigation", () => {
    const onClose = vi.fn()
    const onChangeIndex = vi.fn()

    render(
      <LayerMaskViewerDialog
        open
        layers={[
          { layer_index: 0, name: "Layer 1", url: "/api/files/layer-1.png" },
          { layer_index: 1, name: "Layer 2", url: "/api/files/layer-2.png" },
          { layer_index: 2, name: "Layer 3", url: "/api/files/layer-3.png" },
        ]}
        activeIndex={1}
        onChangeIndex={onChangeIndex}
        onClose={onClose}
      />,
    )

    fireEvent.keyDown(document, { key: "ArrowRight" })
    expect(onChangeIndex).toHaveBeenLastCalledWith(2)

    fireEvent.keyDown(document, { key: "ArrowLeft" })
    expect(onChangeIndex).toHaveBeenLastCalledWith(0)

    fireEvent.keyDown(document, { key: "Escape" })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("switches between overall and layers modes, hides layer stepping in overall mode, and restores lastLayerIndex", () => {
    const onChangeIndex = vi.fn()
    const layers = [
      { layer_index: 0, name: "Layer 1", url: "/api/files/layer-1.png" },
      { layer_index: 1, name: "Layer 2", url: "/api/files/layer-2.png" },
      { layer_index: 2, name: "Layer 3", url: "/api/files/layer-3.png" },
    ]

    const { rerender } = render(
      <LayerMaskViewerDialog
        open
        layers={layers}
        activeIndex={1}
        onChangeIndex={onChangeIndex}
        onClose={vi.fn()}
        overallPreviewUrl="/api/files/overall-predicted.png"
        overallStatus="ready"
      />,
    )

    expect(capturedCanvasPreviewSurfaceProps?.preserveCameraOnSrcChange).toBe(true)
    expect(screen.getByText("2 / 3")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("viewer-mode-overall"))
    expect(screen.queryByText("2 / 3")).not.toBeInTheDocument()
    expect(screen.queryByLabelText("action_layer_prev")).not.toBeInTheDocument()
    expect(screen.queryByLabelText("action_layer_next")).not.toBeInTheDocument()
    expect(screen.getByTestId("layer-mask-canvas-preview")).toHaveAttribute(
      "data-src",
      "/api/files/overall-predicted.png",
    )

    // Arrow keys must not step layers in overall mode
    onChangeIndex.mockClear()
    fireEvent.keyDown(document, { key: "ArrowRight" })
    fireEvent.keyDown(document, { key: "ArrowLeft" })
    expect(onChangeIndex).not.toHaveBeenCalled()

    // Simulate parent clearing activeIndex while in overall mode, then returning to layers
    rerender(
      <LayerMaskViewerDialog
        open
        layers={layers}
        activeIndex={null}
        onChangeIndex={onChangeIndex}
        onClose={vi.fn()}
        overallPreviewUrl="/api/files/overall-predicted.png"
        overallStatus="ready"
      />,
    )
    fireEvent.click(screen.getByTestId("viewer-mode-layers"))
    expect(onChangeIndex).toHaveBeenCalledWith(1)
  })

  it("renders explicit overall status states for loading/failed/unmatched and stale banner without raw image fallback", () => {
    const { rerender } = render(
      <LayerMaskViewerDialog
        open
        mode="overall"
        layers={[]}
        activeIndex={null}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
        overallPreviewUrl={null}
        overallStatus="unmatched"
      />,
    )

    expect(screen.getByTestId("viewer-overall-status")).toHaveAttribute("data-status", "unmatched")
    expect(screen.queryByTestId("layer-mask-canvas-preview")).not.toBeInTheDocument()

    rerender(
      <LayerMaskViewerDialog
        open
        mode="overall"
        layers={[]}
        activeIndex={null}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
        overallPreviewUrl="/api/files/stale-but-real.png"
        overallStatus="loading"
      />,
    )
    expect(screen.getByTestId("viewer-overall-status")).toHaveAttribute("data-status", "loading")
    expect(screen.queryByTestId("layer-mask-canvas-preview")).not.toBeInTheDocument()

    rerender(
      <LayerMaskViewerDialog
        open
        mode="overall"
        layers={[]}
        activeIndex={null}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
        overallPreviewUrl="/api/files/stale-but-real.png"
        overallStatus="failed"
        overallStatusMessage="Solver failed"
      />,
    )
    expect(screen.getByTestId("viewer-overall-status")).toHaveAttribute("data-status", "failed")
    expect(screen.getByTestId("viewer-overall-status")).toHaveTextContent("Solver failed")
    expect(screen.queryByTestId("layer-mask-canvas-preview")).not.toBeInTheDocument()

    rerender(
      <LayerMaskViewerDialog
        open
        mode="overall"
        layers={[]}
        activeIndex={null}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
        overallPreviewUrl="/api/files/stale-but-real.png"
        overallStatus="stale"
      />,
    )
    expect(screen.getByTestId("viewer-stale-banner")).toBeInTheDocument()
    expect(screen.getByTestId("layer-mask-canvas-preview")).toHaveAttribute(
      "data-src",
      "/api/files/stale-but-real.png",
    )
  })

  it("focuses diagnostic regions and keeps alpha holes transparent in overall hover inspector", async () => {
    vi.useFakeTimers()
    const onSelectDiagnostic = vi.fn()

    render(
      <LayerMaskViewerDialog
        open
        mode="overall"
        layers={[]}
        activeIndex={null}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
        overallPreviewUrl="/api/files/overall-predicted.png"
        overallStatus="ready"
        diagnosticRegions={[
          {
            id: "p06-1",
            kind: "budget_conflict",
            title: "#FF0000 → #EE3322",
            detail: "Lost contrast ΔE00 4.50",
            normalizedBox: { x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 },
            targetHex: "#FF0000",
            predictedHex: "#EE3322",
          },
        ]}
        onSelectDiagnostic={onSelectDiagnostic}
      />,
    )

    fireEvent.click(screen.getByTestId("viewer-diagnostic-item"))
    expect(onSelectDiagnostic).toHaveBeenCalledWith("p06-1")
    expect(capturedCanvasPreviewSurfaceProps?.focusNormalizedBox).toMatchObject({
      x0: 0.1,
      y0: 0.2,
      x1: 0.3,
      y1: 0.4,
      label: "#FF0000 → #EE3322",
    })

    const hoverHandler = capturedCanvasPreviewSurfaceProps?.onHoverSample as (sample: unknown) => void
    const surfaceReadyHandler = capturedCanvasPreviewSurfaceProps?.onSurfaceReady as (payload: unknown) => void

    const alphaHoleContext = {
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([255, 0, 0, 0]) })),
      canvas: document.createElement("canvas"),
    } as unknown as CanvasRenderingContext2D

    act(() => {
      surfaceReadyHandler({
        image: document.createElement("img"),
        previewBuffer: { width: 100, height: 100, context: alphaHoleContext },
      })
      hoverHandler({
        containerX: 40,
        containerY: 40,
        containerWidth: 200,
        containerHeight: 200,
        containerLeft: 0,
        containerTop: 0,
        pixelX: 10,
        pixelY: 10,
        naturalWidth: 100,
        naturalHeight: 100,
      })
      vi.advanceTimersByTime(180)
    })

    expect(screen.getByTestId("layer-mask-hover-inspector")).toHaveTextContent("viewer_hover_transparent")
    expect(screen.queryByTestId("hover-four-color-concepts")).not.toBeInTheDocument()
  })

  it("assigns explicit viewport height to the dialog and enables zoom controls on the preview surface", () => {
    render(
      <LayerMaskViewerDialog
        open
        mode="overall"
        overallPreviewUrl="/api/files/overall.png"
        overallStatus="ready"
        layers={[{ layer_index: 0, name: "Layer 1", url: "/api/files/layer-1.png" }]}
        activeIndex={0}
        onChangeIndex={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    const dialog = screen.getByTestId("layer-mask-viewer-dialog")
    expect(dialog.className).toContain("h-[84vh]")
    expect(dialog.className).toContain("max-h-[95vh]")
    expect(capturedCanvasPreviewSurfaceProps?.showZoomControls).toBe(true)
    expect(capturedCanvasPreviewSurfaceProps?.resetOnDoubleClick).toBe(true)
    expect(capturedCanvasPreviewSurfaceProps?.maxScale).toBe(8)
  })
})
