import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LutInfoResponse } from "../api/types";
import { ColorMode, ModelingMode, StructureMode } from "../api/types";
import { I18nProvider } from "../i18n/context";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import { getProjectWorkspace } from "../project/workspace";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import ObjectStackTab from "../studio/ObjectStackTab";

const fetchRegionRecipeMock = vi.hoisted(() => vi.fn());
const clearRecipeOverrideMock = vi.hoisted(() => vi.fn());
const listGradientCardMaterialsMock = vi.hoisted(() => vi.fn());

vi.mock("../api/converter", async () => {
  const actual = await vi.importActual<typeof import("../api/converter")>("../api/converter");
  return {
    ...actual,
    fetchRegionRecipe: fetchRegionRecipeMock,
    clearRecipeOverride: clearRecipeOverrideMock,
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
      selectedColors: new Set<string>(),
      selectedRegions: [],
      regionData: null,
      selectedColor: null,
      selectionDocument: null,
      recipe_overrides: [],
      materialDynamicRecipes: [],
      selectedLutInfo: SAMPLE_LUT_INFO,
      source_version: "legacy",
      color_mode: ColorMode.FOUR_COLOR_CMYW,
      structure_mode: StructureMode.SINGLE_SIDED,
      modeling_mode: ModelingMode.HIGH_FIDELITY,
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      enable_relief: false,
      enable_cloisonne: false,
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
    expect(summary).toHaveTextContent("面朝下");
    expect(summary).toHaveTextContent("矢量");
    expect(summary).toHaveTextContent("经典 LUT");

    // Must never fabricate or expose a single-region recipe when nothing is selected.
    expect(screen.queryByTestId("stack-layer-list")).not.toBeInTheDocument();
    expect(fetchRegionRecipeMock).not.toHaveBeenCalled();
  });

  it("renders all 36 optical layers plus backing in exact physical face-down Z order (Z=0 viewing surface, backing on top)", async () => {
    // Top2Bottom: optical[0] = Cyan(1) at Z=0..0.08mm; optical[35] = Yellow(3) at Z=2.80..2.88mm; backing at Z=2.88..3.48mm
    const recipe36TopToBottom = Array.from({ length: 36 }, (_, idx) => (idx + 1) % 4);
    fetchRegionRecipeMock.mockResolvedValueOnce({
      status: "ok",
      message: "ok",
      session_id: "session-36",
      recipes: [
        {
          region_id: "region-36",
          recipe: recipe36TopToBottom,
          print_recipe_top_to_bottom: recipe36TopToBottom,
          actual_layer_count: 36,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 36,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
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
    // 36 optical slices + 1 backing slice = 37 physical slices
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(37);

    const scrollBox = screen.getByTestId("stack-layer-scroll");
    expect(scrollBox.style.overflowY).toBe("auto");

    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("LUT");
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("36 层");
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("0.08 mm");
    // Auto-Z backing: round(0.60 / 0.08) = 8 layers = 0.64 mm
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("0.64 mm");

    // Slice #1 at Z=0 is optical[0] = Cyan (E2, Viewing Face + Bed Z=0)
    const row1 = screen.getByTestId("stack-layer-row-1");
    expect(row1).toHaveTextContent("#1");
    expect(row1).toHaveTextContent("E2");
    expect(row1).toHaveTextContent("Cyan");
    expect(row1).toHaveTextContent("观赏面");
    expect(row1).toHaveTextContent("0.00–0.08 mm");
    expect(screen.getByTestId("stack-layer-swatch-1")).toHaveStyle({
      backgroundColor: "rgb(0, 183, 235)",
    });

    // Slice #36 is optical[35] = (35+1)%4 = 0 = White at 2.80–2.88 mm
    const row36 = screen.getByTestId("stack-layer-row-36");
    expect(row36).toHaveTextContent("#36");
    expect(row36).toHaveTextContent("White");
    expect(row36).toHaveTextContent("2.80–2.88 mm");

    // Quantized backing sits ON TOP of color layers in face-down mode: 2.88–3.52 mm
    const backingRow = screen.getByTestId("stack-backing-row");
    expect(backingRow).toHaveTextContent("2.88–3.52 mm");
    expect(items[items.length - 1]).toBe(backingRow);
  });

  it("renders face-up (5-Color Extended) with backing at Z=0 and viewing face on top, and double-sided with mirrored faces", async () => {
    // 5-Color Extended -> face="up": backing 0.00–0.40 mm, optical reversed: White(0) 0.40–0.48, Magenta(2) 0.48–0.56, Cyan(1) [Viewing Face] 0.56–0.64
    useConverterStore.setState({
      sessionId: "session-up",
      color_mode: ColorMode.FIVE_COLOR_EXT,
      structure_mode: StructureMode.SINGLE_SIDED,
      color_layers: 3,
      layer_height_mm: 0.08,
      spacer_thick: 0.4,
      regionData: {
        regionId: "region-up",
        colorHex: "#00B7EB",
        pixelCount: 100,
        previewUrl: "/preview.png",
      },
      recipe_overrides: [
        {
          region_id: "region-up",
          recipe: [1, 2, 0], // Top2Bottom
          layer_order: "Top2Bottom",
        },
      ],
    });

    renderStackTab();

    const listUp = screen.getByTestId("stack-layer-list");
    const itemsUp = within(listUp).getAllByRole("listitem");
    expect(itemsUp).toHaveLength(4);
    expect(itemsUp[0]).toBe(screen.getByTestId("stack-backing-row"));
    expect(itemsUp[0]).toHaveTextContent("0.00–0.40 mm");
    expect(screen.getByTestId("stack-layer-row-2")).toHaveTextContent("White");
    expect(screen.getByTestId("stack-layer-row-2")).toHaveTextContent("0.40–0.48 mm");
    expect(screen.getByTestId("stack-layer-row-4")).toHaveTextContent("Cyan");
    expect(screen.getByTestId("stack-layer-row-4")).toHaveTextContent("观赏面");
    expect(screen.getByTestId("stack-layer-row-4")).toHaveTextContent("0.56–0.64 mm");

    // Switch to Double-sided CMYK -> bottom optical -> middle backing -> top optical
    act(() => {
      useConverterStore.setState({
        color_mode: ColorMode.FOUR_COLOR_CMYW,
        structure_mode: StructureMode.DOUBLE_SIDED,
      });
    });

    const itemsDouble = within(screen.getByTestId("stack-layer-list")).getAllByRole("listitem");
    expect(itemsDouble).toHaveLength(7);
    expect(itemsDouble[0]).toHaveTextContent("Cyan");
    expect(itemsDouble[0]).toHaveTextContent("0.00–0.08 mm");
    expect(itemsDouble[3]).toBe(screen.getByTestId("stack-backing-row"));
    expect(itemsDouble[3]).toHaveTextContent("0.24–0.64 mm");
    expect(itemsDouble[6]).toHaveTextContent("Cyan");
    expect(itemsDouble[6]).toHaveTextContent("0.80–0.88 mm");
  });

  it("prioritizes recipe_overrides and clears them atomically through backend POST /api/convert/clear-recipe-override", async () => {
    // Face-down Top2Bottom override: [Cyan(1), Magenta(2), White(0)]
    useConverterStore.setState({
      sessionId: "session-ovr",
      previewImageUrl: "/api/files/ovr-preview.png",
      previewBaseImageUrl: "/api/files/ovr-preview.png",
      layerImages: [{ layer_index: 0, name: "Layer 1", url: "/api/files/l0.png" }],
      layerImagesSourceKey: "stale-key",
      color_layers: 3,
      layer_height_mm: 0.08,
      spacer_thick: 0.4,
      regionData: {
        regionId: "region-a",
        colorHex: "#E6007E",
        pixelCount: 150,
        previewUrl: "/api/files/ovr-preview.png",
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

    clearRecipeOverrideMock.mockResolvedValueOnce({
      status: "ok",
      message: "Cleared",
      preview_url: "/api/files/restored-preview.png",
      preview_glb_url: null,
      cleared_count: 1,
      override_count: 1,
      recipe_overrides: [
        {
          region_id: "region-other",
          recipe: [3, 3, 3],
          layer_order: "Top2Bottom",
        },
      ],
      color_layers: 3,
      layer_height_mm: 0.08,
      can_undo: true,
      can_redo: false,
      editor_content_revision: 7,
    });

    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-ovr",
      editor_content_revision: 7,
      recipes: [
        {
          region_id: "region-a",
          recipe: [0, 0, 0],
          print_recipe_top_to_bottom: [0, 0, 0],
          actual_layer_count: 3,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 3,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    renderStackTab();

    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("手动配方覆盖");
    expect(fetchRegionRecipeMock).not.toHaveBeenCalled();

    // Face-down: #1 = Cyan at 0.00–0.08 mm, #3 = White at 0.16–0.24 mm, backing 0.24–0.64 mm
    expect(screen.getByTestId("stack-layer-row-1")).toHaveTextContent("Cyan");
    expect(screen.getByTestId("stack-layer-row-1")).toHaveTextContent("0.00–0.08 mm");
    expect(screen.getByTestId("stack-layer-row-3")).toHaveTextContent("White");
    expect(screen.getByTestId("stack-layer-row-3")).toHaveTextContent("0.16–0.24 mm");
    expect(screen.getByTestId("stack-backing-row")).toHaveTextContent("0.24–0.64 mm");

    fireEvent.click(screen.getByTestId("stack-clear-override-btn"));

    await waitFor(() => {
      expect(clearRecipeOverrideMock).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: "session-ovr",
          region_ids: ["region-a"],
        }),
      );
    });

    await waitFor(() => {
      expect(useConverterStore.getState().recipe_overrides).toEqual([
        {
          region_id: "region-other",
          recipe: [3, 3, 3],
          layer_order: "Top2Bottom",
        },
      ]);
      expect(useConverterStore.getState().previewBaseImageUrl).toBe(
        "/api/files/restored-preview.png",
      );
      expect(useConverterStore.getState().layerImages).toEqual([]);
      expect(useConverterStore.getState().layerImagesSourceKey).toBeNull();
    });

    await waitFor(() => {
      expect(fetchRegionRecipeMock).toHaveBeenCalledWith({
        session_id: "session-ovr",
        region_ids: ["region-a"],
        layer_order: "Top2Bottom",
      });
    });

    expect(screen.queryByTestId("stack-clear-override-btn")).not.toBeInTheDocument();
    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("LUT");
    expect(screen.getByTestId("stack-layer-row-1")).toHaveTextContent("White");
  });

  it("renders full print_recipe_top_to_bottom including dynamic material-archive padding slices and prioritizes material palette over stale LUT info", async () => {
    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-mat",
      recipes: [
        {
          region_id: "__select_all_color__:1296c8",
          recipe: [1, 1, 0],
          print_recipe_top_to_bottom: [1, 1, 0, 0, 0],
          actual_layer_count: 3,
          padding_layer_count: 2,
          backing_channel_idx: 0,
          color_layers: 3,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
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

    // Deliberately leave a lingering selectedLutInfo to verify material archive wins!
    useConverterStore.setState({
      sessionId: "session-mat",
      source_version: "material",
      selectedLutInfo: SAMPLE_LUT_INFO,
      selectedMaterialDirNames: ["bambu/ivory-white", "bambu/cyan"],
      materialBackingMaterialDirName: "bambu/ivory-white",
      materialDynamicLayerCountEnabled: true,
      materialMinLayerCount: 3,
      materialMaxLayerCount: 5,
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
    expect(screen.getByTestId("stack-plan-meta")).toHaveTextContent("1.04 mm");

    await waitFor(() => {
      expect(screen.getByTestId("stack-layer-row-1")).toHaveTextContent("Bambu PLA Cyan");
    });
    // All 5 physical optical slices + 1 backing slice = 6 rows (NOT truncated to 3!)
    const rows = within(screen.getByTestId("stack-layer-list")).getAllByRole("listitem");
    expect(rows).toHaveLength(6);
    expect(screen.getByTestId("stack-layer-row-1")).toHaveTextContent("0.00–0.08 mm");
    expect(screen.getByTestId("stack-layer-row-4")).toHaveAttribute("data-slice-role", "padding");
    expect(screen.getByTestId("stack-layer-row-4")).toHaveTextContent("补层");
    expect(screen.getByTestId("stack-layer-row-4")).toHaveTextContent("0.24–0.32 mm");
    expect(screen.getByTestId("stack-layer-row-5")).toHaveAttribute("data-slice-role", "padding");
    expect(screen.getByTestId("stack-layer-row-5")).toHaveTextContent("0.32–0.40 mm");
    expect(screen.getByTestId("stack-backing-row")).toHaveTextContent("0.40–1.04 mm");

    const editBtn = screen.getByTestId("stack-edit-recipe-btn");
    expect(editBtn).not.toBeDisabled();
    fireEvent.click(editBtn);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("never falls back to unverified historical materialDynamicRecipes when sessionId is null and closes dialog on object/session switch", async () => {
    useConverterStore.setState({
      sessionId: null,
      source_version: "material",
      selectedLutInfo: null,
      selectedMaterialDirNames: ["bambu/ivory-white", "bambu/cyan"],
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

    expect(screen.queryByTestId("stack-layer-list")).not.toBeInTheDocument();
    expect(screen.getByTestId("stack-unavailable-notice")).toBeInTheDocument();
  });

  it("flags stale preview when layer_height_mm or color_layers change without re-previewing", async () => {
    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-stale",
      recipes: [
        {
          region_id: "region-s",
          recipe: [1, 2, 0, 0, 0],
          print_recipe_top_to_bottom: [1, 2, 0, 0, 0],
          actual_layer_count: 5,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 5,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    useConverterStore.setState({
      sessionId: "session-stale",
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      regionData: {
        regionId: "region-s",
        colorHex: "#00B7EB",
        pixelCount: 120,
        previewUrl: "/preview.png",
      },
    });

    renderStackTab();
    await screen.findByTestId("stack-layer-list");
    expect(screen.queryByTestId("stack-stale-preview-notice")).not.toBeInTheDocument();

    act(() => {
      useConverterStore.getState().setColorLayers(8);
    });

    await waitFor(() => {
      expect(screen.getByTestId("stack-stale-preview-notice")).toBeInTheDocument();
    });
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
    // 36 optical + 1 backing = 37
    expect(within(list).getAllByRole("listitem")).toHaveLength(37);
    expect(screen.getByTestId("stack-recipe-source")).toHaveTextContent("手动配方覆盖");
    expect(screen.getByTestId("stack-edit-recipe-btn")).toBeDisabled();
    expect(screen.getByTestId("stack-clear-override-btn")).not.toBeDisabled();
    expect(fetchRegionRecipeMock).not.toHaveBeenCalled();
  });

  it("configures, validates, persists, and renders shared plate zBoundariesUm slices directly in the Stack list", async () => {
    const workspace = getProjectWorkspace();
    const initialPlate = workspace.project.getState().document.plate;
    workspace.project.getState().execute({
      type: "set-plate",
      plate: { ...initialPlate, zBoundariesUm: [] },
    });

    useConverterStore.setState({
      sessionId: "session-z",
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      regionData: {
        regionId: "region-z",
        colorHex: "#00B7EB",
        pixelCount: 200,
        previewUrl: "/preview.png",
      },
      recipe_overrides: [
        {
          region_id: "region-z",
          recipe: [1, 2, 3, 0, 0],
          layer_order: "Top2Bottom",
        },
      ],
    });

    renderStackTab();

    // Generate & lock preset Z plan (5 * 80um = 400um color + 3 * 200um = 600um backing).
    fireEvent.click(screen.getByTestId("plate-z-plan-generate-btn"));
    expect(workspace.project.getState().document.plate.zBoundariesUm).toEqual([
      0, 80, 160, 240, 320, 400, 600, 800, 1000,
    ]);
    expect(screen.getByTestId("plate-z-plan-status")).toHaveTextContent("1.00 mm");

    // Stack list immediately renders 5 optical + 3 locked backing slices = 8 rows!
    expect(within(screen.getByTestId("stack-layer-list")).getAllByRole("listitem")).toHaveLength(8);
    expect(screen.getByTestId("stack-backing-row")).toHaveTextContent("0.40–0.60 mm");
    expect(screen.getByTestId("stack-backing-row-7")).toHaveTextContent("0.60–0.80 mm");
    expect(screen.getByTestId("stack-backing-row-8")).toHaveTextContent("0.80–1.00 mm");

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
    expect(within(screen.getByTestId("stack-layer-list")).getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getByTestId("stack-backing-row")).toHaveTextContent("0.40–0.70 mm");
    expect(screen.getByTestId("stack-backing-row-7")).toHaveTextContent("0.70–1.00 mm");

    // Round-trip through .samina.json archive encode/decode.
    const { document } = workspace.project.getState();
    const archiveBlob = await encodeProjectArchive(document, workspace.assets);
    const decoded = await decodeProjectArchive(archiveBlob);
    expect(decoded.document.plate.zBoundariesUm).toEqual([
      0, 80, 160, 240, 320, 400, 700, 1000,
    ]);

    // Clear back to auto mode -> collapses back to 5 optical + 1 quantized Auto-Z backing slab (0.64 mm).
    fireEvent.click(screen.getByTestId("plate-z-plan-clear-btn"));
    expect(workspace.project.getState().document.plate.zBoundariesUm).toEqual([]);
    expect(within(screen.getByTestId("stack-layer-list")).getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByTestId("stack-backing-row")).toHaveTextContent("0.40–1.04 mm");
  });

  it("closes CustomRecipeDialog and clears stale fetched recipe on object switch, workingImage revision bump, and deselect", async () => {
    const workspace = getProjectWorkspace();
    const doc = workspace.project.getState().document;
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    workspace.project.getState().replace({
      ...doc,
      sources: [
        {
          id: "src-a",
          sha256: shaA,
          filename: "a.png",
          mimeType: "image/png",
          byteLength: 10,
          kind: "raster",
          width: 100,
          height: 100,
        },
        {
          id: "src-b",
          sha256: shaB,
          filename: "b.png",
          mimeType: "image/png",
          byteLength: 10,
          kind: "raster",
          width: 100,
          height: 100,
        },
      ],
      objects: [
        {
          id: "obj-a",
          sourceId: "src-a",
          name: "A",
          placement: "plate",
          transform: { xMm: 60, yMm: 60, widthMm: 50, heightMm: 50, rotationDeg: 0, lockAspectRatio: true },
          outline: { enabled: false, widthMm: 0 },
          workingImage: { assetId: shaA, revision: 0 },
          colorEdits: [],
          toolDrafts: {},
          editorCheckpointAssetId: null,
        },
        {
          id: "obj-b",
          sourceId: "src-b",
          name: "B",
          placement: "plate",
          transform: { xMm: 120, yMm: 60, widthMm: 50, heightMm: 50, rotationDeg: 0, lockAspectRatio: true },
          outline: { enabled: false, widthMm: 0 },
          workingImage: { assetId: shaB, revision: 0 },
          colorEdits: [],
          toolDrafts: {},
          editorCheckpointAssetId: null,
        },
      ],
    });
    workspace.project.getState().select("obj-a");

    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-a",
      recipes: [
        {
          region_id: "region-a",
          recipe: [1, 2, 0, 0, 0],
          print_recipe_top_to_bottom: [1, 2, 0, 0, 0],
          actual_layer_count: 5,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 5,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    useConverterStore.setState({
      sessionId: "session-a",
      imageFile: new File(["a"], "a.png", { type: "image/png" }),
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.6,
      regionData: {
        regionId: "region-a",
        colorHex: "#00B7EB",
        pixelCount: 100,
        previewUrl: "/preview-a.png",
      },
    });

    renderStackTab();
    await screen.findByTestId("stack-layer-list");
    fireEvent.click(screen.getByTestId("stack-edit-recipe-btn"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    // Bump workingImage revision on the same object -> dialog closes & stale fetched recipe clears.
    act(() => {
      const current = workspace.project.getState().document;
      workspace.project.getState().replace({
        ...current,
        objects: current.objects.map((obj) =>
          obj.id === "obj-a"
            ? { ...obj, workingImage: { ...obj.workingImage, revision: obj.workingImage.revision + 1 } }
            : obj,
        ),
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Re-open dialog after re-sample, then switch to obj-b -> dialog closes & stale list clears.
    await screen.findByTestId("stack-layer-list");
    fireEvent.click(screen.getByTestId("stack-edit-recipe-btn"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    act(() => {
      workspace.project.getState().select("obj-b");
      useConverterStore.setState({
        sessionId: null,
        imageFile: new File(["b"], "b.png", { type: "image/png" }),
        regionData: null,
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByTestId("stack-layer-list")).not.toBeInTheDocument();
    });

    // Deselect -> shows no-active-object notice instead of stale summary.
    act(() => {
      workspace.project.getState().select(null);
      useConverterStore.setState({ imageFile: null, sessionId: null });
    });

    expect(screen.getByTestId("stack-no-active-object")).toBeInTheDocument();
    expect(screen.queryByTestId("stack-object-summary")).not.toBeInTheDocument();
  });

  it("resets recipeDialogOpen when selection clears so CustomRecipeDialog does not reopen on next selection", async () => {
    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-sel-clear",
      recipes: [
        {
          region_id: "region-1",
          recipe: [1, 2, 0, 0, 0],
          print_recipe_top_to_bottom: [1, 2, 0, 0, 0],
          actual_layer_count: 5,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 5,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    useConverterStore.setState({
      sessionId: "session-sel-clear",
      color_layers: 5,
      layer_height_mm: 0.08,
      spacer_thick: 0.4,
      regionData: {
        regionId: "region-1",
        colorHex: "#00B7EB",
        pixelCount: 100,
        previewUrl: "/preview.png",
      },
    });

    renderStackTab();
    await screen.findByTestId("stack-layer-list");
    fireEvent.click(screen.getByTestId("stack-edit-recipe-btn"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    // Clear selection within the same session (hasSelection drops to false)
    act(() => {
      useConverterStore.setState({ regionData: null, selectedColor: null });
    });
    expect(screen.getByTestId("stack-empty-selection")).toBeInTheDocument();

    // Select another region in the same session -> dialog must NOT pop back open!
    act(() => {
      useConverterStore.setState({
        regionData: {
          regionId: "region-2",
          colorHex: "#E6007E",
          pixelCount: 90,
          previewUrl: "/preview.png",
        },
      });
    });

    await screen.findByTestId("stack-layer-list");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps Material Archive face-down despite lingering 5-Color Extended colorMode, and renders 5-Color Extended -1 air slices without false stale notice", async () => {
    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-mat-5c",
      recipes: [
        {
          region_id: "region-mat",
          recipe: [1, 0, 0, 0, 0],
          print_recipe_top_to_bottom: [1, 0, 0, 0, 0],
          actual_layer_count: 5,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 5,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    // Material Archive with lingering FIVE_COLOR_EXT colorMode must stay face-down!
    useConverterStore.setState({
      sessionId: "session-mat-5c",
      source_version: "material",
      color_mode: ColorMode.FIVE_COLOR_EXT,
      structure_mode: StructureMode.SINGLE_SIDED,
      selectedMaterialDirNames: ["bambu/white", "bambu/cyan"],
      materialLayerCount: 5,
      materialLayerHeightMm: 0.08,
      spacer_thick: 0.4,
      regionData: {
        regionId: "region-mat",
        colorHex: "#00B7EB",
        pixelCount: 100,
        previewUrl: "/preview.png",
      },
    });

    renderStackTab();
    await screen.findByTestId("stack-layer-list");
    const itemsMat = within(screen.getByTestId("stack-layer-list")).getAllByRole("listitem");
    // Face-down: optical slice #1 is at Z=0, backing is last (0.40–0.80 mm)
    expect(itemsMat[0]).toHaveTextContent("0.00–0.08 mm");
    expect(itemsMat[0]).toHaveTextContent("打印床 Z=0");
    expect(itemsMat[itemsMat.length - 1]).toBe(screen.getByTestId("stack-backing-row"));
    expect(itemsMat[itemsMat.length - 1]).toHaveTextContent("0.40–0.80 mm");

    // Now test genuine 5-Color Extended base-1024 recipe with top -1 air layer!
    fetchRegionRecipeMock.mockResolvedValue({
      status: "ok",
      message: "ok",
      session_id: "session-5c-air",
      recipes: [
        {
          region_id: "region-air",
          recipe: [-1, 1, 2, 3, 0, 0],
          print_recipe_top_to_bottom: [-1, 1, 2, 3, 0, 0],
          actual_layer_count: 6,
          padding_layer_count: 0,
          backing_channel_idx: 0,
          color_layers: 6,
          layer_height_mm: 0.08,
          layer_order: "Top2Bottom",
        },
      ],
    });

    act(() => {
      useConverterStore.setState({
        sessionId: "session-5c-air",
        source_version: "legacy",
        color_mode: ColorMode.FIVE_COLOR_EXT,
        selectedLutInfo: { ...SAMPLE_LUT_INFO, max_color_layers: 6 },
        color_layers: null,
        layer_height_mm: 0.08,
        spacer_thick: 0.4,
        regionData: {
          regionId: "region-air",
          colorHex: "#00B7EB",
          pixelCount: 100,
          previewUrl: "/preview.png",
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("stack-layer-row-7")).toHaveAttribute("data-slice-role", "air");
    });
    expect(screen.queryByTestId("stack-stale-preview-notice")).not.toBeInTheDocument();
    expect(screen.getByTestId("stack-layer-row-7")).toHaveTextContent("0.80–0.88 mm");
    expect(screen.getByTestId("stack-layer-row-7")).toHaveTextContent("空气");
    expect(screen.getByTestId("stack-layer-row-7")).not.toHaveTextContent("E1");
    expect(screen.getByTestId("stack-layer-row-6")).toHaveTextContent("观赏面");
    expect(screen.getByTestId("stack-layer-row-6")).toHaveTextContent("0.72–0.80 mm");
  });

  it("displays converter errors immediately with role='alert' on the Stack tab when clearing recipe override fails", async () => {
    useConverterStore.setState({
      sessionId: "session-clear-err",
      color_layers: 3,
      layer_height_mm: 0.08,
      spacer_thick: 0.4,
      regionData: {
        regionId: "region-err",
        colorHex: "#E6007E",
        pixelCount: 80,
        previewUrl: "/preview.png",
      },
      recipe_overrides: [
        {
          region_id: "region-err",
          recipe: [1, 2, 0],
          layer_order: "Top2Bottom",
        },
      ],
    });
    clearRecipeOverrideMock.mockRejectedValueOnce(new Error("无法清除：缺少局部颜色基线"));

    renderStackTab();
    fireEvent.click(screen.getByTestId("stack-clear-override-btn"));

    const alert = await screen.findByTestId("stack-converter-error");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("无法清除：缺少局部颜色基线");
  });
});
