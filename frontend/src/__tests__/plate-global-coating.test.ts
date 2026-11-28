import { describe, expect, it } from "vitest";
import {
  joinConverterSettings,
  splitConverterSettings,
  syncPlatePresetSettings,
} from "../project/converterSettings";
import type { ConverterRecipe } from "../recipe/types";
import type { ObjectDocument, PlatePlan } from "../project/types";

function makeBaseRecipe(enableCoating: boolean, heightMm = 0.08): ConverterRecipe {
  return {
    base: {
      lut: "test.npy",
      color_mode: "4-Color (RYBW)",
      target_width_mm: 60,
      target_height_mm: 60,
      modeling_mode: "high-fidelity",
      quantize_colors: 48,
      enable_cleanup: true,
    },
    geometry: {
      spacer_thick: 1.2,
      structure_mode: "Double-sided",
      separate_backing: false,
      add_loop: false,
      loop_width: 4,
      loop_length: 8,
      loop_hole: 2.5,
      loop_angle: 0,
      loop_offset_x: 0,
      loop_offset_y: 0,
    },
    outline: {
      enable_outline: false,
      outline_width: 2,
    },
    coating: {
      enable_coating: enableCoating,
      coating_height_mm: heightMm,
    },
    relief: {
      enable_relief: false,
      auto_height_mode: "darker-higher",
      color_height_map: {},
      heightmap_max_height: 5,
    },
    cloisonne: {
      enable_cloisonne: false,
      wire_width_mm: 0.4,
      wire_height_mm: 0.4,
    },
    fridge_magnet: {
      enable_fridge_magnet: false,
      fridge_magnets: [],
    },
    puzzle: {
      puzzle_enabled: false,
      puzzle_style: "regular",
      puzzle_sizing_mode: "piece_size",
      piece_width_mm: 20,
      piece_height_mm: 20,
      puzzle_rows: 3,
      puzzle_cols: 3,
      target_piece_count: 12,
      connector_style: "classic",
      labels_enabled: false,
      engrave_back_labels: false,
      irregularity_strength: 0.35,
      min_neck_width_mm: 1.2,
    },
    large_format: {
      large_format_enabled: false,
      tile_x: 2,
      tile_y: 2,
    },
    device: {
      printer_id: "bambu-h2d",
      slicer: "BambuStudio",
      nozzle_size: "0.4",
      device_profile_id: null,
      custom_3mf_template_id: null,
      enable_base_layer_height_modifier: true,
      enable_wipe_tower_auto_placement: true,
    },
  } as unknown as ConverterRecipe;
}

describe("Plate-global transparent coating coupling", () => {
  it("stores coating on PlateConverterSettings and applies uniformly to every object on the plate", () => {
    const { plate: plateSettings, object: objASettings } = splitConverterSettings(
      makeBaseRecipe(true, 0.12),
    );
    const { object: objBSettings } = splitConverterSettings(
      makeBaseRecipe(false, 0.04),
    );

    expect(plateSettings.coating).toEqual({
      enable_coating: true,
      coating_height_mm: 0.12,
    });
    expect("coating" in objASettings.features).toBe(false);
    expect("coating" in objBSettings.features).toBe(false);

    const plate: PlatePlan = {
      widthMm: 256,
      heightMm: 256,
      recipeLibraryVersion: "v1",
      zBoundariesUm: [0, 80, 160],
      stackingDirection: "bottom-to-top",
      presets: { device: null, material: null, process: "builtin-process-standard" },
      materialSlots: [],
      converterSettings: plateSettings,
    };

    const makeObj = (id: string, settings: typeof objASettings): ObjectDocument =>
      ({
        id,
        name: id,
        transform: { xMm: 0, yMm: 0, widthMm: 60, heightMm: 60, rotationDeg: 0, scaleX: 1, scaleY: 1 },
        outline: { enabled: false, widthMm: 2 },
        converterSettings: { ...settings, heightmapAssetId: null, workshopSource: null },
      }) as unknown as ObjectDocument;

    const objA = makeObj("obj-a", objASettings);
    const objB = makeObj("obj-b", objBSettings);

    // When plate coating is enabled, BOTH objects receive enabled=true & 0.12mm
    expect(joinConverterSettings(objA, plate).coating).toEqual({
      enable_coating: true,
      coating_height_mm: 0.12,
    });
    expect(joinConverterSettings(objB, plate).coating).toEqual({
      enable_coating: true,
      coating_height_mm: 0.12,
    });

    // When coating is turned OFF via syncPlatePresetSettings, BOTH objects immediately turn OFF
    const disabledPlateSettings = syncPlatePresetSettings(
      plateSettings,
      {
        printerModel: "bambu-h2d",
        slicerSoftware: "BambuStudio",
        nozzleSize: "0.4",
        deviceProfileId: "",
        buildPlateId: "",
        custom3mfTemplateId: "",
        materialDeltaE00Tolerance: 1.5,
        enableBaseLayerHeightModifier: true,
        enableWipeTowerAutoPlacement: true,
      },
      {
        native_filament_profiles: {},
        nativeFilamentProfileScope: null,
        enable_coating: false,
        coating_height_mm: 0.08,
      },
    );
    const updatedPlate: PlatePlan = {
      ...plate,
      converterSettings: disabledPlateSettings,
    };

    expect(joinConverterSettings(objA, updatedPlate).coating).toEqual({
      enable_coating: false,
      coating_height_mm: 0.08,
    });
    expect(joinConverterSettings(objB, updatedPlate).coating).toEqual({
      enable_coating: false,
      coating_height_mm: 0.08,
    });
  });

  it("falls back safely to legacy per-object coating for older saved projects without plate.coating", () => {
    const { plate: plateSettings, object: objSettings } = splitConverterSettings(
      makeBaseRecipe(false, 0.08),
    );
    const legacyPlate: PlatePlan = {
      widthMm: 256,
      heightMm: 256,
      recipeLibraryVersion: "v1",
      zBoundariesUm: [0, 80, 160],
      stackingDirection: "bottom-to-top",
      presets: { device: null, material: null, process: "builtin-process-standard" },
      materialSlots: [],
      converterSettings: {
        ...plateSettings,
        coating: undefined,
      },
    };
    const legacyObj = {
      id: "legacy",
      name: "legacy",
      transform: { xMm: 0, yMm: 0, widthMm: 60, heightMm: 60, rotationDeg: 0, scaleX: 1, scaleY: 1 },
      outline: { enabled: false, widthMm: 2 },
      converterSettings: {
        ...objSettings,
        features: {
          ...objSettings.features,
          coating: { enable_coating: true, coating_height_mm: 0.08 },
        },
        heightmapAssetId: null,
        workshopSource: null,
      },
    } as unknown as ObjectDocument;

    expect(joinConverterSettings(legacyObj, legacyPlate).coating).toEqual({
      enable_coating: true,
      coating_height_mm: 0.08,
    });
  });
});
