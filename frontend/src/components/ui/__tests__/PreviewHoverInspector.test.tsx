import { createRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { DEFAULT_STATE, useConverterStore } from "../../../stores/converter"
import PreviewHoverInspector from "../PreviewHoverInspector"
import { computeHoverInspectorStyle } from "../previewHoverInspectorUtils"

vi.mock("../../../i18n/context", () => ({
  useI18n: () => ({ t: (key: string) => key, lang: "zh" as const }),
}))

describe("PreviewHoverInspector", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 300 })
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 650 })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("switches the layer list to a compact grid when more than six layers are visible", () => {
    render(
      <PreviewHoverInspector
        dataTestId="hover-inspector"
        style={{ left: "0px", top: "0px" }}
        magnifierCanvasRef={createRef<HTMLCanvasElement>()}
        pixelX={12}
        pixelY={34}
        surfaceHex="ABCDEF"
        hoverLayerColors={Array.from({ length: 10 }, (_, index) => ({
          displayIndex: index + 1,
          layerName: `Layer ${index + 1}`,
          colorHex: index % 2 === 0 ? "112233" : null,
        }))}
        layerImagesLoading={false}
      />,
    )

    const card = screen.getByTestId("hover-inspector").firstElementChild as HTMLElement
    expect(card.style.maxWidth).toBe("calc(100vw - 16px)")
    const list = screen.getByRole("list")
    expect(list.className).toContain("grid")
    expect(list.className).toContain("grid-cols-2")
    expect(list.className).not.toContain("overflow-y-auto")
    expect(screen.getAllByRole("listitem")).toHaveLength(10)
  })

  it("uses the larger layer count when estimating hover inspector placement", () => {
    const sample = {
      containerX: 120,
      containerY: 420,
      containerWidth: 100,
      containerHeight: 100,
      containerLeft: 100,
      containerTop: 400,
      pixelX: 40,
      pixelY: 50,
      naturalWidth: 200,
      naturalHeight: 200,
    }

    const compactStyle = computeHoverInspectorStyle(sample, {
      layerCount: 1,
      showMagnifier: true,
      showLayerDetails: true,
    })
    const expandedStyle = computeHoverInspectorStyle(sample, {
      layerCount: 10,
      showMagnifier: true,
      showLayerDetails: true,
    })

    expect(compactStyle).toEqual({ left: "36px", top: "72px" })
    expect(expandedStyle).toEqual({ left: "8px", top: "8px" })
  })

  it("never fabricates a matched palette entry when surfaceHex is null (transparent alpha hole)", () => {
    useConverterStore.setState({
      ...DEFAULT_STATE,
      palette: [
        {
          quantized_hex: "#112233",
          matched_hex: "#112233",
          source_hex: "#102030",
          target_hex: "#112233",
          predicted_hex: "#122436",
          percentage: 50,
          pixel_count: 100,
        },
      ],
    })

    render(
      <PreviewHoverInspector
        dataTestId="hover-inspector-transparent"
        style={{ left: "0px", top: "0px" }}
        magnifierCanvasRef={createRef<HTMLCanvasElement>()}
        pixelX={5}
        pixelY={6}
        surfaceHex={null}
        hoverLayerColors={[]}
        layerImagesLoading={false}
        showMagnifier={false}
        showLayerDetails={false}
        surfaceLabelKey="viewer_hover_predicted_color"
        showColorConcepts={true}
      />,
    )

    expect(screen.getByTestId("hover-inspector-transparent")).toHaveTextContent("viewer_hover_transparent")
    expect(screen.queryByTestId("hover-four-color-concepts")).not.toBeInTheDocument()
  })

  it("renders distinct predicted pixel, target color, and predicted print color labels in overall mode", () => {
    useConverterStore.setState({
      ...DEFAULT_STATE,
      palette: [
        {
          quantized_hex: "#112233",
          matched_hex: "#112233",
          source_hex: "#102030",
          target_hex: "#224466",
          predicted_hex: "#1A334D",
          delta_e00: 1.25,
          recipe_id: "0-1-2",
          percentage: 50,
          pixel_count: 100,
        },
      ],
    })

    render(
      <PreviewHoverInspector
        dataTestId="hover-inspector-overall"
        style={{ left: "0px", top: "0px" }}
        magnifierCanvasRef={createRef<HTMLCanvasElement>()}
        pixelX={10}
        pixelY={20}
        surfaceHex="112233"
        hoverLayerColors={[]}
        layerImagesLoading={false}
        showMagnifier={false}
        showLayerDetails={false}
        surfaceLabelKey="viewer_hover_predicted_color"
        showColorConcepts={true}
      />,
    )

    const inspector = screen.getByTestId("hover-inspector-overall")
    expect(inspector).toHaveTextContent("viewer_hover_predicted_color")
    expect(inspector).toHaveTextContent("#112233")
    const concepts = screen.getByTestId("hover-four-color-concepts")
    expect(concepts).toHaveTextContent("palette_concept_target_color")
    expect(concepts).toHaveTextContent("#224466")
    expect(concepts).toHaveTextContent("palette_concept_predicted_color")
    expect(concepts).toHaveTextContent("#1A334D")
  })
})
