import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LutInfoResponse } from "../api/types";
import { ModelingMode } from "../api/types";
import { I18nProvider } from "../i18n/context";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import { getProjectWorkspace } from "../project/workspace";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import ObjectStackTab from "../studio/ObjectStackTab";

const fetchRegionRecipeMock = vi.hoisted(() => vi.fn());
const listGradientCardMaterialsMock = vi.hoisted(() => vi.fn());

vi.mock("../api/converter", async () => {
  const actual = await vi.importActual<typeof import("../api/converter")>("../api/converter");
  return {
    ...actual,
    fetchRegionRecipe: fetchRegionRecipeMock,
  };
});

vi.mock("../api/extractor", async () => {
  const actual = await vi.importActual<typeof import("../api/extractor")>("../api/extractor");
  return {
    ...actual,
    listGradientCardMaterials: listGradientCardMaterialsMock,
  };
});

const SAMPLE_LUT_INFO: LutInfoResponse = {
  name: "TestLUT_CMYW",
  color_mode: "CMYK",
  color_count: 1024,
  base_channel_idx: 0,
  layer_order: "Top2Bottom",
  max_color_layers: 5,
  layer_height_mm: 0.08,
  palette: [
    { color: "White", color_name: "White", material: "PLA White", hex_color: "FFFFFF" },
    { color: "Cyan", color_name: "Cyan", material: "PLA Cyan", hex_color: "00B7EB" },
    { color: "Magenta", color_name: "Magenta", material: "PLA Magenta", hex_color: "E6007E" },
    { color: "Yellow", color_name: "Yellow", material: "PLA Yellow", hex_color: "FFD400" },
  ],
};

function renderStackTab() {
  return render(
    <I18nProvider>
      <ObjectStackTab />
    </I18nProvider>,
  );
}

describe("ObjectStackTab", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useSettingsStore.setState({ language: "zh" });
    useConverterStore.setState({
      ...DEFAULT_STATE,
      selectedColors: new Set<string>(),
      selectedRegions: [],
      regionData: null,
      selectedColor: null,
      selectionDocument: null,
      recipe_overrides: [],
      materialDynamicRecipes: [],
      selectedLutInfo: SAMPLE_LUT_INFO,
      source_version: "legacy",
      modeling_mode: ModelingMode.HIGH_FIDELITY,
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
    });
    listGradientCardMaterialsMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      materials: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows explicit selection prompt and object layer plan summary when no color or region is selected", () => {
    useConverterStore.setState({
      color_layers: 12,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      modeling_mode: ModelingMode.VECTOR,
      source_version: "legacy",
      selectedColor: null,
      regionData: null,
      selectedRegions: [],
      recipe_overrides: [
        {
          region_id: "region-1",
          recipe: [1, 2, 3],
          layer_order: "Top2Bottom",
        },
      ],
    });

    renderStackTab();

    expect(screen.getByTestId("stack-empty-selection")).toHaveTextContent(
      "请在画布或调色板中选择颜色/区域以检查具体层堆叠",
    );
    const summary = screen.getByTestId("stack-object-summary");
    expect(summary).toHaveTextContent("12 层");
    expect(summary).toHaveTextContent("0.08 mm");
    expect(summary).toHaveTextContent("0.60 mm");
    expect(summary).toHaveTextContent("White");
    expect(summary).toHaveTextContent("矢量");
    expect(summary).toHaveTextContent("经典 LUT");

    // Must never fabricate or expose a single-region recipe when nothing is selected.
    expect(screen.queryByTestId("stack-layer-list")).not.toBeInTheDocument();
    expect(fetchRegionRecipeMock).not.toHaveBeenCalled();
  });

  it("renders all 36 layers without truncating to 8 layers, showing layer index, Z range, material name, and swatch", async () => {
    const recipe36 = Array.from({ length: 36 }, (_, idx) => idx % 4);
    fetchRegionRecipeMock.mockResolvedValueOnce({
      status: "ok",
      message: "ok",
      recipes: [
        {
          region_id: "region-36",
          recipe: recipe36,
          color_layers: 36,
          layer_height_mm: 0.08,
          layer_order: "Bottom2Top",
        },
      ],
    });

    useConverterStore.setState({
      sessionId: "session-36",
      color_layers: 36,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      regionData: {
        regionId: "region-36",
        colorHex: "#00B7EB",
        pixelCount: 420,
        previewUrl: "/preview.png",
      },
    });

    renderStackTab();

    await waitFor(() => {
      expect(fetchRegionRecipeMock).toHaveBeenCalledWith({
        session_id: "session-36",
        region_ids: ["region-36"],
        layer_order: "Top2Bottom",
      });
    });

    const list = await screen.findByTestId("stack-layer-list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(36);

    const scrollBox = screen.getByTestId("stack-layer-scroll");
    expect(scrollBox.style.overflowY).toBe("auto");

    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("LUT");
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("36 层");
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("0.08 mm");
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("0.60 mm");
    expect(screen.getByTestId("stack-backing-row")).toHaveTextContent("0.00–0.60 mm");

    const row1 = screen.getByTestId("stack-layer-row-1");
    expect(row1).toHaveTextContent("#1");
    expect(row1).toHaveTextContent("White");
    expect(row1).toHaveTextContent("0.60–0.68 mm");
    expect(screen.getByTestId("stack-layer-swatch-1")).toHaveStyle({
      backgroundColor: "rgb(255, 255, 255)",
    });

    const row36 = screen.getByTestId("stack-layer-row-36");
    expect(row36).toHaveTextContent("#36");
    expect(row36).toHaveTextContent("Yellow");
    expect(row36).toHaveTextContent("3.40–3.48 mm");
    expect(screen.getByTestId("stack-layer-swatch-36")).toHaveStyle({
      backgroundColor: "rgb(255, 212, 0)",
    });
  });

  it("prioritizes recipe_overrides, shows manual override source, and clears only the active region override", async () => {
    // Top2Bottom recipe: [Cyan(1), Magenta(2), White(0)] -> Bottom-to-Top: White(0), Magenta(2), Cyan(1)
    useConverterStore.setState({
      sessionId: "session-ovr",
      color_layers: 3,
      layer_height_mm: 0.08,
      spacer_thick: 0.4,
      regionData: {
        regionId: "region-a",
        colorHex: "#E6007E",
        pixelCount: 150,
        previewUrl: "/preview.png",
      },
      recipe_overrides: [
        {
          region_id: "region-a",
          recipe: [1, 2, 0],
          layer_order: "Top2Bottom",
        },
        {
          region_id: "region-other",
          recipe: [3, 3, 3],
          layer_order: "Top2Bottom",
        },
      ],
    });

    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      recipes: [
        {
          region_id: "region-a",
          recipe: [0, 0, 0],
          color_layers: 3,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    renderStackTab();

    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("手动配方覆盖");
    expect(fetchRegionRecipeMock).not.toHaveBeenCalled();

    const row1 = screen.getByTestId("stack-layer-row-1");
    expect(row1).toHaveTextContent("White");
    expect(row1).toHaveTextContent("0.40–0.48 mm");

    const row3 = screen.getByTestId("stack-layer-row-3");
    expect(row3).toHaveTextContent("Cyan");
    expect(row3).toHaveTextContent("0.56–0.64 mm");

    const clearBtn = screen.getByTestId("stack-clear-override-btn");
    fireEvent.click(clearBtn);

    expect(useConverterStore.getState().recipe_overrides).toEqual([
      {
        region_id: "region-other",
        recipe: [3, 3, 3],
        layer_order: "Top2Bottom",
      },
    ]);

    await waitFor(() => {
      expect(fetchRegionRecipeMock).toHaveBeenCalledWith({
        session_id: "session-ovr",
        region_ids: ["region-a"],
        layer_order: "Top2Bottom",
      });
    });

    expect(screen.queryByTestId("stack-clear-override-btn")).not.toBeInTheDocument();
    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("LUT");
  });

  it("resolves materialDynamicRecipes in material-archive mode and opens CustomRecipeDialog on edit click", async () => {
    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      recipes: [],
    });
    listGradientCardMaterialsMock.mockResolvedValueOnce({
      status: "ok",
      message: "ok",
      materials: [
        {
          material_name: "Bambu Matte Ivory White",
          directory_name: "bambu/ivory-white",
          material_file_url: null,
          estimated_rgb: [245, 245, 240],
        },
        {
          material_name: "Bambu PLA Cyan",
          directory_name: "bambu/cyan",
          material_file_url: null,
          estimated_rgb: [0, 183, 235],
        },
      ],
    });

    useConverterStore.setState({
      sessionId: "session-mat",
      source_version: "material",
      selectedLutInfo: null,
      selectedMaterialDirNames: ["bambu/ivory-white", "bambu/cyan"],
      materialBackingMaterialDirName: "bambu/ivory-white",
      materialLayerCount: 5,
      materialLayerHeightMm: 0.08,
      spacer_thick: 0.6,
      selectedColor: "1296c8",
      palette: [
        {
          quantized_hex: "1090c0",
          matched_hex: "1296c8",
          pixel_count: 500,
          percentage: 50,
        },
      ],
      materialDynamicRecipes: [
        {
          target_srgb: [16, 144, 192],
          matched_srgb: [18, 150, 200],
          actual_layer_count: 3,
          padding_layer_count: 2,
          actual_recipe_top_to_bottom: [1, 1, 0],
          print_recipe_top_to_bottom: [1, 1, 0, 0, 0],
          selected_delta_e00: 0.9,
          best_range_delta_e00: 0.9,
          fixed_max_delta_e00: 0.9,
          delta_e00_sacrifice: 0,
          layer_cap_options: [],
        },
      ],
    });

    renderStackTab();

    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("材料档案求解");
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("3 层 (+2)");

    await waitFor(() => {
      expect(screen.getByTestId("stack-layer-row-1")).toHaveTextContent(
        "Bambu Matte Ivory White",
      );
    });
    expect(screen.getByTestId("stack-layer-row-3")).toHaveTextContent("Bambu PLA Cyan");

    const editBtn = screen.getByTestId("stack-edit-recipe-btn");
    expect(editBtn).not.toBeDisabled();
    fireEvent.click(editBtn);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("renders all 36 layers from recipe_overrides even without sessionId and disables edit button", () => {
    const recipe36 = Array.from({ length: 36 }, (_, idx) => idx % 4);
    useConverterStore.setState({
      sessionId: null,
      color_layers: 36,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      selectedRegions: [
        {
          regionId: "region-ovr-36",
          colorHex: "#E6007E",
          pixelCount: 80,
          previewUrl: "/preview.png",
        },
      ],
      recipe_overrides: [
        {
          region_id: "region-ovr-36",
          recipe: recipe36,
          layer_order: "Top2Bottom",
        },
      ],
    });

    renderStackTab();

    const list = screen.getByTestId("stack-layer-list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(36);
    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("手动配方覆盖");
    expect(screen.getByTestId("stack-edit-recipe-btn")).toBeDisabled();
    expect(screen.getByTestId("stack-clear-override-btn")).not.toBeDisabled();
    expect(fetchRegionRecipeMock).not.toHaveBeenCalled();
  });

  it("configures, validates, persists, and reloads shared plate zBoundariesUm via the Stack tab product UI", async () => {
    const workspace = getProjectWorkspace();
    const initialPlate = workspace.project.getState().document.plate;
    workspace.project.getState().execute({
      type: "set-plate",
      plate: { ...initialPlate, zBoundariesUm: [] },
    });

    useConverterStore.setState({
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
    });

    renderStackTab();

    // Generate & lock preset Z plan (5 * 80um = 400um color + 3 * 200um = 600um backing).
    fireEvent.click(screen.getByTestId("plate-z-plan-generate-btn"));
    expect(workspace.project.getState().document.plate.zBoundariesUm).toEqual([
      0, 80, 160, 240, 320, 400, 600, 800, 1000,
    ]);
    expect(screen.getByTestId("plate-z-plan-status")).toHaveTextContent("1.00 mm");

    // Reject conflicting manual edit (backing sum 100um != 600um spacer_thick).
    fireEvent.change(screen.getByTestId("plate-z-plan-input"), {
      target: { value: "0, 80, 160, 240, 320, 400, 500" },
    });
    fireEvent.click(screen.getByTestId("plate-z-plan-apply-btn"));
    expect(screen.getByTestId("plate-z-plan-error")).toBeInTheDocument();

    // Apply valid custom backing splits [400, 700, 1000] (2 backing layers of 0.30mm each).
    fireEvent.change(screen.getByTestId("plate-z-plan-input"), {
      target: { value: "0, 80, 160, 240, 320, 400, 700, 1000" },
    });
    fireEvent.click(screen.getByTestId("plate-z-plan-apply-btn"));
    expect(workspace.project.getState().document.plate.zBoundariesUm).toEqual([
      0, 80, 160, 240, 320, 400, 700, 1000,
    ]);

    // Round-trip through .samina.json archive encode/decode.
    const { document } = workspace.project.getState();
    const archiveBlob = await encodeProjectArchive(document, workspace.assets);
    const decoded = await decodeProjectArchive(archiveBlob);
    expect(decoded.document.plate.zBoundariesUm).toEqual([
      0, 80, 160, 240, 320, 400, 700, 1000,
    ]);

    // Clear back to auto mode.
    fireEvent.click(screen.getByTestId("plate-z-plan-clear-btn"));
    expect(workspace.project.getState().document.plate.zBoundariesUm).toEqual([]);
  });
});
