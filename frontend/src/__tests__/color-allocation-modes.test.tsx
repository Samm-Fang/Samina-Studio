import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countImageSourceColors } from "../project/sourceColorInventory";

vi.mock("../project/sourceColorInventory", async (original) => ({
  ...(await original<typeof import("../project/sourceColorInventory")>()),
  countImageSourceColors: vi.fn(),
}));
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import BasicSettings from "../components/sections/BasicSettings";
import PalettePanel from "../components/sections/PalettePanel";
import PreviewHoverInspector from "../components/ui/PreviewHoverInspector";
import { buildGenerateParams, buildPreviewParams } from "../stores/converter/requests";
import { buildConversionSourceParams } from "../stores/converter/sources";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import type { ConverterState } from "../stores/converter/store";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { restoreConverterRecipe } from "../recipe/importRecipe";
import { ColorMode } from "../api/types";
import { I18nProvider } from "../i18n/context";
import * as converterApi from "../api/converter";
import apiClient from "../api/client";
import * as lutApi from "../api/lut";
import * as extractorApi from "../api/extractor";

vi.mock("../api/lut", async () => {
  const actual = await vi.importActual<typeof import("../api/lut")>("../api/lut");
  return {
    ...actual,
    fetchLutInfo: vi.fn(),
    fetchLutCatalog: vi.fn(),
    fetchLutDetailsCatalog: vi.fn(),
  };
});

vi.mock("../api/converter", async () => {
  const actual = await vi.importActual<typeof import("../api/converter")>("../api/converter");
  return {
    ...actual,
    fetchLutList: vi.fn(),
    uploadModelSurface: vi.fn(),
  };
});

vi.mock("../api/extractor", async () => {
  const actual = await vi.importActual<typeof import("../api/extractor")>("../api/extractor");
  return {
    ...actual,
    listGradientCardMaterials: vi.fn(),
  };
});

describe("P06 color allocation modes, 4-color separation, and budget shortage UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS });
    vi.mocked(converterApi.fetchLutList).mockResolvedValue({ luts: [] });
    vi.mocked(lutApi.fetchLutCatalog).mockResolvedValue({
      legacy_groups: [],
      native_brand_groups: [],
    });
    vi.mocked(lutApi.fetchLutDetailsCatalog).mockResolvedValue({ groups: [] });
    vi.mocked(extractorApi.listGradientCardMaterials).mockResolvedValue({
      status: "ok",
      message: "ok",
      materials: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("wires color_allocation_mode and color_budget through store state and request builders", () => {
    const store = useConverterStore.getState();
    expect(store.color_allocation_mode).toBe("detail_hue_priority");
    expect(store.color_budget).toBeNull();

    store.setColorAllocationMode("gradient_priority");
    store.setColorBudget(12);
    useConverterStore.setState({
      source_version: "material",
      selectedMaterialDirNames: ["Bambu/Red", "Bambu/White"],
      selectedMaterialVersions: { "Bambu/Red": "v2" },
    });

    const updated = useConverterStore.getState();
    const settings = useSettingsStore.getState();
    expect(updated.color_allocation_mode).toBe("gradient_priority");
    expect(updated.color_budget).toBe(12);

    const sourceParams = buildConversionSourceParams(updated, settings);
    expect(sourceParams).not.toBeNull();

    const previewParams = buildPreviewParams(updated, settings, sourceParams!, []);
    expect(previewParams.color_allocation_mode).toBe("gradient_priority");
    expect(previewParams.color_budget).toBe(12);

    const generateParams = buildGenerateParams(updated, settings, sourceParams!, undefined, undefined);
    expect(generateParams.color_allocation_mode).toBe("gradient_priority");
    expect(generateParams.color_budget).toBe(12);
  });

  it("serializes selected_material_versions cleanly as JSON in convertPreview FormData", async () => {
    const postSpy = vi.spyOn(apiClient, "post").mockResolvedValue({
      data: {
        status: "ok",
        message: "ok",
        session_id: "sess-1",
        preview_url: "/preview.png",
        palette: [],
        auto_color_count: 2,
      },
    } as never);

    try {
      const file = new File(["png"], "sample.png", { type: "image/png" });
      await converterApi.convertPreview(file, {
        source_kind: "legacy_single",
        lut_name: "DummyLUT",
        target_width_mm: 100,
        color_mode: ColorMode.FOUR_COLOR_RYBW,
        modeling_mode: DEFAULT_STATE.modeling_mode,
        quantize_colors: 32,
        enable_cleanup: true,
        material_source: "material_archive",
        selected_materials: ["Bambu/Red", "Bambu/White"],
        selected_material_versions: { "Bambu/Red": "v2" },
        color_allocation_mode: "detail_hue_priority",
        color_budget: 6,
      });

      expect(postSpy).toHaveBeenCalledTimes(1);
      const body = postSpy.mock.calls[0]?.[1] as FormData;
      expect(body.get("selected_material_versions")).toBe(
        JSON.stringify({ "Bambu/Red": "v2" }),
      );
      expect(body.get("color_allocation_mode")).toBe("detail_hue_priority");
      expect(body.get("color_budget")).toBe("6");
    } finally {
      postSpy.mockRestore();
    }
  });

  it("exposes mode selector and distinct color_budget control separate from quantize_colors in BasicSettings", () => {
    useConverterStore.setState({
      quantize_colors: 32,
      quantize_colors_unlocked: true,
      color_allocation_mode: "detail_hue_priority",
      color_budget: null,
    });

    render(
      <I18nProvider>
        <BasicSettings />
      </I18nProvider>,
    );

    const modeContainer = screen.getByTestId("color-allocation-mode-selector");
    expect(modeContainer.textContent).toContain("色块细节优先（色相范围优先）");
    expect(modeContainer.textContent).toContain("颜色渐变优先");

    const gradientOption = screen.getByRole("radio", { name: /颜色渐变优先/ });
    fireEvent.click(gradientOption);
    expect(useConverterStore.getState().color_allocation_mode).toBe("gradient_priority");

    const budgetToggleWrap = screen.getByTestId("color-budget-toggle");
    const budgetCheckbox = budgetToggleWrap.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(budgetCheckbox).toBeTruthy();
    fireEvent.click(budgetCheckbox);

    expect(useConverterStore.getState().color_budget).not.toBeNull();
    const budgetSlider = screen.getByTestId("color-budget-slider") as HTMLInputElement;
    fireEvent.change(budgetSlider, { target: { value: "9" } });

    expect(useConverterStore.getState().color_budget).toBe(9);
    // K-Means quantize_colors must remain untouched when changing color_budget
    expect(useConverterStore.getState().quantize_colors).toBe(32);
  });

  it("maps both ranges logarithmically with step=1, gates unlocking, clamps to source colors, and shows All colors only when uncapped", async () => {
    vi.mocked(countImageSourceColors).mockResolvedValue(517);
    useConverterStore.setState({
      imageFile: new File(["fixture"], "many.png", { type: "image/png" }),
      quantize_colors: 32,
      quantize_colors_unlocked: false,
    });
    render(<I18nProvider><BasicSettings /></I18nProvider>);
    const slider = screen.getByRole("slider", { name: "量化颜色数" });
    const input = screen.getByRole("textbox", { name: "量化颜色数 value" });
    const toggle = screen.getByRole("switch", { name: "解锁量化颜色数" });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(slider).toHaveAttribute("aria-valuemin", "8");
    expect(slider).toHaveAttribute("aria-valuemax", "256");
    fireEvent.change(slider, { target: { value: "500" } });
    expect(useConverterStore.getState().quantize_colors).toBe(45);
    fireEvent.keyDown(slider, { key: "End" });
    expect(useConverterStore.getState().quantize_colors).toBe(256);
    // Capped at 256 while the image has 517 colors: must show numeric 256, NOT "所有颜色".
    expect(input).toHaveValue("256");
    expect(slider).toHaveAttribute("aria-valuetext", "256");

    fireEvent.click(toggle);
    expect(slider).toHaveAttribute("aria-valuemax", "517");
    fireEvent.change(slider, { target: { value: "500" } });
    expect(input).toHaveValue("64");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(useConverterStore.getState().quantize_colors).toBe(65);
    fireEvent.keyDown(slider, { key: "End" });
    expect(useConverterStore.getState().quantize_colors).toBe(517);
    expect(input).toHaveValue("所有颜色");
    expect(slider).toHaveAttribute("aria-valuetext", "所有颜色");

    // Stepper button decreases from "所有颜色" (517) by 1 to 516.
    fireEvent.click(screen.getByRole("button", { name: "Decrease 量化颜色数" }));
    expect(useConverterStore.getState().quantize_colors).toBe(516);
    expect(input).toHaveValue("516");

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "337" } });
    fireEvent.blur(input);
    expect(input).toHaveValue("337");
    expect(useConverterStore.getState().quantize_colors).toBe(337);
    fireEvent.click(toggle);
    // Turning unlock off returns to capped 256 (< 517): must show 256, NOT "所有颜色".
    expect(input).toHaveValue("256");
    expect(useConverterStore.getState().quantize_colors).toBe(256);
  });

  it("shows a small image's cap at the endpoint, clamps store quantize_colors, and cannot unlock it", async () => {
    vi.mocked(countImageSourceColors).mockResolvedValue(37);
    useConverterStore.setState({
      imageFile: new File(["fixture"], "few.png", { type: "image/png" }),
      quantize_colors: 64,
      quantize_colors_unlocked: true,
    });
    render(<I18nProvider><BasicSettings /></I18nProvider>);
    const slider = screen.getByRole("slider", { name: "量化颜色数" });
    await waitFor(() => expect(slider).toHaveAttribute("aria-valuemax", "37"));
    // Max source color count clamps quantize_colors and disables unlock automatically.
    await waitFor(() => expect(useConverterStore.getState().quantize_colors).toBe(37));
    expect(useConverterStore.getState().quantize_colors_unlocked).toBe(false);
    const toggle = screen.getByRole("switch", { name: "解锁量化颜色数" });
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: "量化颜色数 value" })).toHaveValue("所有颜色");

    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(useConverterStore.getState().quantize_colors).toBe(36);
    expect(screen.getByRole("textbox", { name: "量化颜色数 value" })).toHaveValue("36");
  });

  it("keeps numeric 8192 label when unlocked image exceeds the engine ceiling", async () => {
    vi.mocked(countImageSourceColors).mockResolvedValue(20000);
    useConverterStore.setState({
      imageFile: new File(["fixture"], "huge.png", { type: "image/png" }),
      quantize_colors: 48,
      quantize_colors_unlocked: true,
    });
    render(<I18nProvider><BasicSettings /></I18nProvider>);
    const slider = screen.getByRole("slider", { name: "量化颜色数" });
    const input = screen.getByRole("textbox", { name: "量化颜色数 value" });
    await waitFor(() => expect(slider).toHaveAttribute("aria-valuemax", "8192"));
    fireEvent.keyDown(slider, { key: "End" });
    expect(useConverterStore.getState().quantize_colors).toBe(8192);
    expect(input).toHaveValue("8192");
  });

  it("renders 4 distinct color concepts and actionable budget shortage banner with remediation in PalettePanel", () => {
    useConverterStore.setState({
      sessionId: null,
      selectionMode: "select-all",
      color_allocation_mode: "gradient_priority",
      color_budget: 2,
      palette: [
        {
          quantized_hex: "#E53935",
          matched_hex: "#D84339",
          source_hex: "#FF2A1F",
          target_hex: "#E53935",
          predicted_hex: "#D84339",
          delta_e00: 2.15,
          recipe_id: "rcp-crimson-01",
          pixel_count: 420,
          percentage: 68,
        },
        {
          quantized_hex: "#1E88E5",
          matched_hex: "#2B78C5",
          source_hex: "#008CFF",
          target_hex: "#1E88E5",
          predicted_hex: "#2B78C5",
          delta_e00: 1.42,
          recipe_id: "rcp-azure-02",
          pixel_count: 198,
          percentage: 32,
        },
      ],
      colorAllocationDiagnostics: {
        mode: "gradient_priority",
        quantize_colors: 32,
        color_budget: 2,
        filament_slot_count: 4,
        achievable_candidate_count: 16,
        required_distinct_regions: 5,
        distinct_output_recipes: 2,
        budget_shortage: true,
        budget_conflict_regions: [
          {
            region_id: "region-eye-accent",
            source_hex: "#FFD600",
            merged_into_hex: "#D84339",
            lost_contrast_de00: 14.8,
            area_ratio: 0.04,
            reason: "budget_exceeded",
          },
        ],
        remediation_hints: [
          "Increase color_budget to at least 5 or switch to detail_hue_priority.",
        ],
        quality_metrics: { mean_de00: 1.8 },
      },
    });

    render(
      <I18nProvider>
        <PalettePanel />
      </I18nProvider>,
    );

    const crimsonChip = screen.getByTestId("palette-item-#D84339");
    fireEvent.click(crimsonChip);

    const fourColorInspector = screen.getByTestId("palette-four-color-inspector");
    expect(fourColorInspector.textContent).toContain("原图色");
    expect(fourColorInspector.textContent).toContain("#FF2A1F");
    expect(fourColorInspector.textContent).toContain("目标色");
    expect(fourColorInspector.textContent).toContain("#E53935");
    expect(fourColorInspector.textContent).toContain("预测匹配色");
    expect(fourColorInspector.textContent).toContain("#D84339");
    expect(fourColorInspector.textContent).toContain("2.15");
    expect(fourColorInspector.textContent).toContain("rcp-crimson-01");

    const banner = screen.getByTestId("color-budget-shortage-banner");
    expect(banner.textContent).toContain("#FFD600");
    expect(banner.textContent).toContain("#D84339");
    expect(banner.textContent).toContain("14.8");

    fireEvent.click(screen.getByTestId("remediation-inspect-region-region-eye-accent"));
    expect(useConverterStore.getState().selectedColor).toBe("#D84339");

    fireEvent.click(screen.getByTestId("remediation-increase-budget-btn"));
    expect(useConverterStore.getState().color_budget).toBe(5);

    fireEvent.click(screen.getByTestId("remediation-switch-mode-btn"));
    expect(useConverterStore.getState().color_allocation_mode).toBe("detail_hue_priority");
  });

  it("displays 4 distinct color concepts inside PreviewHoverInspector", () => {
    render(
      <I18nProvider>
        <PreviewHoverInspector
          dataTestId="hover-inspector-test"
          style={{ left: 10, top: 10 }}
          magnifierCanvasRef={createRef<HTMLCanvasElement>()}
          pixelX={12}
          pixelY={24}
          surfaceHex="#D84339"
          sourceHex="#FF2A1F"
          targetHex="#E53935"
          predictedHex="#D84339"
          deltaE00={1.85}
          recipeId="rcp-09"
          hoverLayerColors={[]}
          layerImagesLoading={false}
        />
      </I18nProvider>,
    );

    const card = screen.getByTestId("hover-four-color-concepts");
    expect(card.textContent).toContain("原图色");
    expect(card.textContent).toContain("#FF2A1F");
    expect(card.textContent).toContain("目标色");
    expect(card.textContent).toContain("#E53935");
    expect(card.textContent).toContain("预测匹配色");
    expect(card.textContent).toContain("#D84339");
    expect(card.textContent).toContain("1.85");
    expect(card.textContent).toContain("rcp-09");
  });

  it("round-trips color_allocation_mode and color_budget through share-card export/import", () => {
    const state = {
      ...DEFAULT_STATE,
      lut_name: "LUT-A",
      color_mode: ColorMode.FOUR_COLOR_RYBW,
      color_allocation_mode: "gradient_priority",
      color_budget: 11,
    } as ConverterState;

    const exported = exportConverterRecipe(state, DEFAULT_SETTINGS, "/luts/a.json");
    expect(exported.base.color_allocation_mode).toBe("gradient_priority");
    expect(exported.base.color_budget).toBe(11);

    const { state: restored } = restoreConverterRecipe(
      {
        format: "lumina-recipe",
        schema_version: 5,
        app_version: "0.0.0",
        created_at: new Date().toISOString(),
        source: "converter",
        cover: { width: 10, height: 10, mime_type: "image/png" },
        asset: {
          primary: {
            filename: "x.png",
            mime_type: "image/png",
            byte_size: 4,
            encoding: "base64",
            payload_b64: "dGVzdA==",
          },
        },
        recipe: { converter: exported },
        compat: { min_schema_version: 5 },
        warnings: [],
      },
      [{ name: "LUT-A", color_mode: ColorMode.FOUR_COLOR_RYBW, path: "/luts/a.json" }],
    );

    expect(restored.color_allocation_mode).toBe("gradient_priority");
    expect(restored.color_budget).toBe(11);
  });
});
