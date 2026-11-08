import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NativeBrandGroup } from "../../api/types";
import { DEFAULT_STATE } from "../converter";
import { buildGenerateParams, buildPreviewParams } from "../converter/requests";
import { buildConversionSourceParams, buildMaterialSourceParams } from "../converter/sources";
import type { MaterialSourceSettings } from "../converter/sources";
import type { ConverterState } from "../converter/types";
import { DEFAULT_SETTINGS, useSettingsStore } from "../settingsStore";

const settingsA: MaterialSourceSettings = {
  enableSolverCacheGridSelection: true, solverCacheGridResolution: 128, materialDeltaE00Tolerance: 1.75,
};
const settingsB: MaterialSourceSettings = {
  enableSolverCacheGridSelection: false, solverCacheGridResolution: 2048, materialDeltaE00Tolerance: 0.2,
};
function materialState(overrides: Partial<ConverterState> = {}): ConverterState {
  return {
    ...DEFAULT_STATE, source_version: "material", selectedMaterialDirNames: ["cyan", "white", "black"],
    materialBackingMaterialDirName: "white", materialLayerCount: 7, materialLayerHeightMm: 0.08,
    materialDynamicLayerCountEnabled: false, materialMinLayerCount: 5, materialMaxLayerCount: 9,
    ...overrides,
  };
}
let previousSettings: ReturnType<typeof useSettingsStore.getState>;
beforeEach(() => { previousSettings = useSettingsStore.getState(); });
afterEach(() => { useSettingsStore.setState(previousSettings, true); });

describe("converter source request snapshots", () => {
  it("uses explicit material settings A while the global workspace contains settings B", () => {
    useSettingsStore.setState(settingsB);
    const state = materialState();
    const expected = {
      source_kind: "legacy_single", lut_name: "__material_archive__", material_source: "material_archive",
      selected_materials: ["cyan", "white", "black"], material_layer_count: 7, material_layer_height_mm: 0.08,
      material_grid_resolution: 128, material_backing_material_index: 1,
      material_dynamic_layer_count_enabled: false, material_min_layer_count: 5, material_max_layer_count: 9,
      material_delta_e00_tolerance: 1.75,
    };
    expect(buildMaterialSourceParams(state, settingsA)).toEqual(expected);
    expect(buildConversionSourceParams(state, settingsA)).toEqual(expected);
    expect(useSettingsStore.getState()).toMatchObject(settingsB);
  });

  it("keeps built preview and generation requests unchanged after global settings and source inputs change", () => {
    const state = materialState();
    const explicitSettings = { ...DEFAULT_SETTINGS, ...settingsA };
    useSettingsStore.setState(settingsB);
    const source = buildConversionSourceParams(state, explicitSettings)!;
    const preview = buildPreviewParams(state, explicitSettings, source, []);
    const generate = buildGenerateParams(state, explicitSettings, source, undefined, 14);
    const previewBefore = structuredClone(preview);
    const generateBefore = structuredClone(generate);
    useSettingsStore.setState({ enableSolverCacheGridSelection: true, solverCacheGridResolution: 1024, materialDeltaE00Tolerance: 4.5 });
    explicitSettings.solverCacheGridResolution = 512;
    explicitSettings.materialDeltaE00Tolerance = 3;
    state.selectedMaterialDirNames.splice(0, 3, "replacement");
    expect(preview).toEqual(previewBefore);
    expect(generate).toEqual(generateBefore);
    expect(preview).toMatchObject({ selected_materials: ["cyan", "white", "black"],
      material_grid_resolution: 128, material_delta_e00_tolerance: 1.75 });
    expect(generate).toMatchObject({ selected_materials: ["cyan", "white", "black"],
      material_grid_resolution: 128, material_delta_e00_tolerance: 1.75, editor_content_revision: 14 });
  });

  it("gives independent documents independent material arrays even when requests share an input array", () => {
    const state = materialState();
    const other = { ...state, materialBackingMaterialDirName: "black" };
    const first = buildMaterialSourceParams(state, settingsA);
    const second = buildMaterialSourceParams(other, settingsB);
    first.selected_materials[0] = "edited-first-request";
    expect(state.selectedMaterialDirNames).toEqual(["cyan", "white", "black"]);
    expect(second.selected_materials).toEqual(["cyan", "white", "black"]);
    expect(first.material_backing_material_index).toBe(1);
    expect(second.material_backing_material_index).toBe(2);
    expect(first.material_delta_e00_tolerance).toBe(1.75);
    expect(second.material_delta_e00_tolerance).toBe(0.2);
    second.selected_materials.push("edited-second-request");
    expect(first.selected_materials).toEqual(["edited-first-request", "white", "black"]);
    expect(state.selectedMaterialDirNames).toEqual(["cyan", "white", "black"]);
  });

  it.each([
    { enabled: false, grid: 2048 as const, tolerance: 0, expected: undefined },
    { enabled: true, grid: 64 as const, tolerance: 0, expected: 64 },
    { enabled: true, grid: 2048 as const, tolerance: 5, expected: 2048 },
  ])("honors the explicit grid switch and tolerance at $grid / $tolerance", ({ enabled, grid, tolerance, expected }) => {
    useSettingsStore.setState(settingsB);
    const source = buildMaterialSourceParams(materialState(), {
      enableSolverCacheGridSelection: enabled, solverCacheGridResolution: grid, materialDeltaE00Tolerance: tolerance,
    });
    expect(source.material_grid_resolution).toBe(expected);
    expect(source.material_delta_e00_tolerance).toBe(tolerance);
  });

  it("retains dynamic layer caps and explicit material order without modifying its inputs", () => {
    const state = materialState({ materialDynamicLayerCountEnabled: true });
    const before = structuredClone({ materials: state.selectedMaterialDirNames, settings: settingsA });
    expect(buildConversionSourceParams(state, settingsA)).toMatchObject({
      selected_materials: ["cyan", "white", "black"], material_backing_material_index: 1,
      material_layer_count: 9, material_min_layer_count: 5, material_max_layer_count: 9,
      material_dynamic_layer_count_enabled: true,
    });
    expect({ materials: state.selectedMaterialDirNames, settings: settingsA }).toEqual(before);
  });

  it.each([
    { names: ["primary.npy"], expected: { source_kind: "legacy_single", lut_name: "primary.npy" } },
    { names: ["primary.npy", "secondary.npy"], expected: {
      source_kind: "legacy_multi", lut_name: "primary.npy", lut_names: ["primary.npy", "secondary.npy"],
    } },
  ])("preserves the legacy source payload for $names independently of material settings", ({ names, expected }) => {
    const state = materialState({ source_version: "legacy", lut_name: names[0], lut_names: names });
    expect(buildConversionSourceParams(state, settingsA)).toEqual(expected);
    expect(buildConversionSourceParams(state, settingsB)).toEqual(expected);
  });

  it.each([false, true])("preserves native database selection and predictive-model parameters (predictive=%s)", predictive => {
    const brand: NativeBrandGroup = {
      brand_key: "native-a", material_type: "PETG", vendor: "Vendor A", display_name: "Native A",
      db_options: ["A1", "A2"].map(name => ({ name, path: `/${name}.json`, color_mode: "8-Color Max" })),
      default_db_names: ["A1"], supported_modes: [{ color_layers: 6, layer_height_mm: 0.08 }],
      ...(predictive ? { package_name: "native-model" } : {}),
    };
    const state = materialState({ source_version: "native", nativeBrandGroups: [brand],
      selectedNativeBrandKey: brand.brand_key, selectedNativeDbNames: ["A2", "A1"],
      color_layers: 6, layer_height_mm: 0.08,
      model_enable: true, model_only: false, model_threshold: 1.25, model_margin: 0.75 });
    const expected = {
      source_kind: "native_bundle", material_type: "PETG", vendor: "Vendor A", db_names: ["A2", "A1"],
      color_layers: 6, layer_height_mm: 0.08,
      ...(predictive ? { model_enable: true, model_only: false, model_threshold: 1.25, model_margin: 0.75 } : {}),
    };
    expect(buildConversionSourceParams(state, settingsA)).toEqual(expected);
    expect(buildConversionSourceParams(state, settingsB)).toEqual(expected);
  });
});
