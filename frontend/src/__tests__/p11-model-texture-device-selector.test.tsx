import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listGradientCardMaterials } from "../api/extractor";
import { getPrinters, getSlicers } from "../api/system";
import type { PrinterInfo, SlicerOption } from "../api/types";
import { ColorMode } from "../api/types";
import { createModelTextureConversion } from "../modelTexture/configuration";
import { splitConverterSettings } from "../project/converterSettings";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import type { ConverterRecipe } from "../recipe/types";
import { DEFAULT_STATE } from "../stores/converter";
import { DEFAULT_SETTINGS } from "../stores/settingsStore";
import ModelTextureConversionPanel from "../studio/ModelTextureConversionPanel";

vi.mock("../i18n/context", () => ({
  useI18n: () => ({ t: (key: string) => key, lang: "en" }),
}));
vi.mock("../api/system", () => ({
  getPrinters: vi.fn(),
  getSlicers: vi.fn(),
}));
vi.mock("../api/extractor", () => ({
  listGradientCardMaterials: vi.fn(),
}));

const PRINTER_A: PrinterInfo = {
  id: "printer-a",
  display_name: "Printer A",
  brand: "BambuLab",
  bed_width: 256,
  bed_depth: 256,
  bed_height: 256,
  supported_nozzle_sizes: ["0.2", "0.4"],
  supported_slicers: ["BambuStudio"],
  device_profiles: [
    {
      device_profile_id: "dp-a-bambu-02",
      slicer_id: "BambuStudio",
      nozzle_size: "0.2",
      source_profile_name: "Printer A 0.2",
      revision: "1",
      supported: true,
      default_build_plate_id: "plate-a-02",
    },
    {
      device_profile_id: "dp-a-bambu-04",
      slicer_id: "BambuStudio",
      nozzle_size: "0.4",
      source_profile_name: "Printer A 0.4",
      revision: "1",
      supported: true,
      default_build_plate_id: "plate-a-04",
    },
  ],
};

const PRINTER_B: PrinterInfo = {
  id: "printer-b",
  display_name: "Printer B",
  brand: "Voron",
  bed_width: 300,
  bed_depth: 300,
  bed_height: 300,
  supported_nozzle_sizes: ["0.25"],
  supported_slicers: ["OrcaSlicer"],
  device_profiles: [
    {
      device_profile_id: "dp-b-orca-025",
      slicer_id: "OrcaSlicer",
      nozzle_size: "0.25",
      source_profile_name: "Printer B 0.25",
      revision: "1",
      supported: true,
      default_build_plate_id: "plate-b-025",
    },
  ],
};

const MOCK_SLICERS: SlicerOption[] = [
  { id: "BambuStudio", display_name: "Bambu Studio" },
  { id: "OrcaSlicer", display_name: "OrcaSlicer" },
];

function makeSampleRecipe(): ConverterRecipe {
  const shared = splitConverterSettings(
    exportConverterRecipe(DEFAULT_STATE, DEFAULT_SETTINGS),
  ).plate;
  const recipe = createModelTextureConversion(shared);
  recipe.source!.source_version = "legacy";
  recipe.source!.selected_legacy_lut_names = ["sample-lut"];
  recipe.base.lut = { name: "sample-lut", color_mode: ColorMode.FOUR_COLOR_RYBW };
  recipe.device = {
    printer_id: PRINTER_A.id,
    slicer: "BambuStudio",
    nozzle_size: "0.4",
    device_profile_id: "dp-a-bambu-04",
    build_plate_id: "plate-a-04",
    native_filament_profiles: {
      Red: "Bambu PLA Basic Red",
    },
  };
  return recipe;
}

const baseCatalog = {
  luts: [{ name: "sample-lut", color_mode: ColorMode.FOUR_COLOR_RYBW, path: "/sample-lut.npy" }],
  nativeBrands: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPrinters).mockResolvedValue([PRINTER_A, PRINTER_B]);
  vi.mocked(getSlicers).mockResolvedValue(MOCK_SLICERS);
  vi.mocked(listGradientCardMaterials).mockResolvedValue({
    status: "ok",
    message: "",
    materials: [],
  });
});

describe("P11 ModelTextureConversionPanel independent device/nozzle selector", () => {
  it("renders device selectors, cascades slicer -> OrcaSlicer to Printer B + 0.25 nozzle, and updates nozzles dynamically", async () => {
    const initialRecipe = makeSampleRecipe();
    const onChange = vi.fn();

    const view = render(
      <ModelTextureConversionPanel
        active={true}
        busy={false}
        recipe={initialRecipe}
        canConfigure={true}
        artworkIsSvg={false}
        catalog={baseCatalog}
        catalogLoading={false}
        catalogFailed={false}
        onRetryCatalog={vi.fn()}
        onConfigure={vi.fn()}
        onChange={onChange}
      />,
    );

    const selectorContainer = screen.getByTestId("model-texture-device-selector");
    const slicerSelect = screen.getByTestId("model-texture-slicer-select") as HTMLSelectElement;
    const printerSelect = screen.getByTestId("model-texture-printer-select") as HTMLSelectElement;
    const nozzleSelect = screen.getByTestId("model-texture-nozzle-select") as HTMLSelectElement;

    expect(selectorContainer).toBeInTheDocument();
    expect(slicerSelect).toBeInTheDocument();
    expect(printerSelect).toBeInTheDocument();
    expect(nozzleSelect).toBeInTheDocument();

    // Wait for printer & slicer catalogs to hydrate
    await waitFor(() => {
      expect(getPrinters).toHaveBeenCalledTimes(1);
      expect(getSlicers).toHaveBeenCalledTimes(1);
      expect(Array.from(nozzleSelect.options).map((o) => o.value)).toEqual(["0.2", "0.4"]);
    });

    // Switching slicer to OrcaSlicer resolves Printer B, nozzle 0.25, profile/plate IDs, and resets native_filament_profiles
    fireEvent.change(slicerSelect, { target: { value: "OrcaSlicer" } });

    expect(onChange).toHaveBeenCalledTimes(1);
    const updatedRecipe = onChange.mock.calls[0][0] as ConverterRecipe;
    expect(updatedRecipe.device).toMatchObject({
      slicer: "OrcaSlicer",
      printer_id: "printer-b",
      nozzle_size: "0.25",
      device_profile_id: "dp-b-orca-025",
      build_plate_id: "plate-b-025",
      native_filament_profiles: {},
    });

    // Re-rendering with the updated recipe reflects Printer B's supported nozzle options
    view.rerender(
      <ModelTextureConversionPanel
        active={true}
        busy={false}
        recipe={updatedRecipe}
        canConfigure={true}
        artworkIsSvg={false}
        catalog={baseCatalog}
        catalogLoading={false}
        catalogFailed={false}
        onRetryCatalog={vi.fn()}
        onConfigure={vi.fn()}
        onChange={onChange}
      />,
    );

    expect(Array.from(nozzleSelect.options).map((o) => o.value)).toEqual(["0.25"]);
    expect(printerSelect.value).toBe("printer-b");
  });

  it("updates available nozzle options dynamically when switching printer directly", async () => {
    const printerBOnBambu: PrinterInfo = {
      ...PRINTER_B,
      supported_slicers: ["BambuStudio", "OrcaSlicer"],
      device_profiles: [
        ...PRINTER_B.device_profiles!,
        {
          device_profile_id: "dp-b-bambu-025",
          slicer_id: "BambuStudio",
          nozzle_size: "0.25",
          source_profile_name: "Printer B Bambu 0.25",
          revision: "1",
          supported: true,
          default_build_plate_id: "plate-b-bambu-025",
        },
      ],
    };
    vi.mocked(getPrinters).mockResolvedValue([PRINTER_A, printerBOnBambu]);

    const initialRecipe = makeSampleRecipe();
    const onChange = vi.fn();

    const view = render(
      <ModelTextureConversionPanel
        active={true}
        busy={false}
        recipe={initialRecipe}
        canConfigure={true}
        artworkIsSvg={false}
        catalog={baseCatalog}
        catalogLoading={false}
        catalogFailed={false}
        onRetryCatalog={vi.fn()}
        onConfigure={vi.fn()}
        onChange={onChange}
      />,
    );

    const printerSelect = screen.getByTestId("model-texture-printer-select") as HTMLSelectElement;
    const nozzleSelect = screen.getByTestId("model-texture-nozzle-select") as HTMLSelectElement;

    await waitFor(() => {
      expect(Array.from(printerSelect.options).map((o) => o.value)).toEqual([
        "printer-a",
        "printer-b",
      ]);
      expect(Array.from(nozzleSelect.options).map((o) => o.value)).toEqual(["0.2", "0.4"]);
    });

    fireEvent.change(printerSelect, { target: { value: "printer-b" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    const nextRecipe = onChange.mock.calls[0][0] as ConverterRecipe;
    expect(nextRecipe.device).toMatchObject({
      slicer: "BambuStudio",
      printer_id: "printer-b",
      nozzle_size: "0.25",
      device_profile_id: "dp-b-bambu-025",
      build_plate_id: "plate-b-bambu-025",
      native_filament_profiles: {},
    });

    view.rerender(
      <ModelTextureConversionPanel
        active={true}
        busy={false}
        recipe={nextRecipe}
        canConfigure={true}
        artworkIsSvg={false}
        catalog={baseCatalog}
        catalogLoading={false}
        catalogFailed={false}
        onRetryCatalog={vi.fn()}
        onConfigure={vi.fn()}
        onChange={onChange}
      />,
    );

    expect(Array.from(nozzleSelect.options).map((o) => o.value)).toEqual(["0.25"]);
  });
});
