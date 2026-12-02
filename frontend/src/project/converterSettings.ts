import type { ConverterRecipe, ConverterRecipeSource } from "../recipe/types";
import type { ConverterState } from "../stores/converter/types";
import { scopedNativeFilamentProfiles } from "../stores/converter/nativeMaterialSelection";
import type { SettingsState } from "../stores/settingsStore";
import type { WorkshopRecipeSource } from "../workshop/types";
import type { ObjectDocument, PlatePlan } from "./types";
import { resolveEffectiveObjectParamsForObject } from "./effectiveObjectParams";

type SharedGeometryKeys = "spacer_thick" | "backing_infill_density_percent" | "structure_mode" | "separate_backing" | "backing_output";
type ObjectSourceKeys = "model_enable" | "model_only" | "model_threshold" | "model_margin";

/** Transitional adapter for existing backend parameters; one owner per field. */
export interface PlateConverterSettings {
  base: Pick<ConverterRecipe["base"], "lut" | "color_mode">;
  geometry: Pick<ConverterRecipe["geometry"], SharedGeometryKeys>;
  /** Plate-global coating setting: affects overall plate Z height across all objects. */
  coating?: ConverterRecipe["coating"];
  source?: Omit<ConverterRecipeSource, ObjectSourceKeys>;
  device: ConverterRecipe["device"];
}

export interface ObjectConverterSettings {
  base: Omit<ConverterRecipe["base"], "lut" | "color_mode" | "target_width_mm" | "target_height_mm">;
  geometry: Omit<ConverterRecipe["geometry"], SharedGeometryKeys>;
  source?: Pick<ConverterRecipeSource, ObjectSourceKeys>;
  features: Omit<ConverterRecipe, "base" | "geometry" | "source" | "device" | "outline" | "coating"> & {
    /** Legacy saved projects may still carry per-object coating; plate.coating takes precedence. */
    coating?: ConverterRecipe["coating"];
  };
  heightmapAssetId: string | null;
  workshopSource: WorkshopRecipeSource | null;
}

export function splitConverterSettings(recipe: ConverterRecipe): {
  plate: PlateConverterSettings;
  object: Omit<ObjectConverterSettings, "heightmapAssetId" | "workshopSource">;
} {
  const value = structuredClone(recipe);
  const { lut, color_mode, target_width_mm: _width, target_height_mm: _height, ...base } = value.base;
  const { spacer_thick, backing_infill_density_percent, structure_mode, separate_backing, backing_output, ...geometry } = value.geometry;
  const { base: _base, geometry: _geometry, source, device, outline: _outline, coating, ...features } = value;
  let sharedSource: PlateConverterSettings["source"];
  let localSource: ObjectConverterSettings["source"];
  if (source) {
    const { model_enable, model_only, model_threshold, model_margin, ...shared } = source;
    sharedSource = shared;
    localSource = { model_enable, model_only, model_threshold, model_margin };
  }
  return {
    plate: { base: { lut, color_mode }, device,
      geometry: { spacer_thick, structure_mode, separate_backing,
        ...(backing_infill_density_percent === undefined ? {} : { backing_infill_density_percent }),
        ...(backing_output === undefined ? {} : { backing_output }) },
      ...(coating ? { coating } : {}),
      ...(sharedSource ? { source: sharedSource } : {}),
    },
    object: { base, geometry, features, ...(localSource ? { source: localSource } : {}) },
  };
}

export function joinConverterSettings(object: ObjectDocument, plate: PlatePlan): ConverterRecipe {
  const local = object.converterSettings;
  const shared = plate.converterSettings;
  if (!local || !shared) throw new Error("Object converter settings are not initialized");
  if (Boolean(local.source) !== Boolean(shared.source)) throw new Error("Incomplete converter source settings");
  let mergedSource =
    shared.source && local.source ? { ...shared.source, ...local.source } : undefined;
  if (mergedSource && mergedSource.source_version === "material" && plate.materialSlots.length > 0) {
    const slotVersions: Record<string, string> = {};
    for (const slot of plate.materialSlots) {
      const key = slot.directoryName ?? slot.profileId;
      if (key && slot.profileVersion && slot.profileVersion !== "unversioned") {
        slotVersions[key] = slot.profileVersion;
      }
    }
    if (Object.keys(slotVersions).length > 0) {
      mergedSource = {
        ...mergedSource,
        selected_material_versions: slotVersions,
      };
    }
  }
  const { coating: legacyLocalCoating, ...localFeatures } = local.features;
  const resolvedCoating: ConverterRecipe["coating"] = shared.coating
    ?? legacyLocalCoating
    ?? { enable_coating: false, coating_height_mm: 0.08 };
  const effective = resolveEffectiveObjectParamsForObject(object, plate).values;
  return structuredClone({
    ...localFeatures,
    coating: resolvedCoating,
    base: {
      ...local.base,
      modeling_mode: effective.modeling_mode,
      quantize_colors: effective.quantize_colors,
      quantize_colors_unlocked: effective.quantize_colors_unlocked,
      color_allocation_mode: effective.color_allocation_mode,
      color_budget: effective.color_budget,
      enable_cleanup: effective.enable_cleanup,
      hue_enable: effective.hue_enable,
      use_lut_constrained: effective.use_lut_constrained,
      auto_dynamic_range: effective.auto_dynamic_range,
      high_precision_3d_preview: effective.high_precision_3d_preview,
      chroma_gate: effective.chroma_gate,
      svg_pixels_per_mm: effective.svg_pixels_per_mm,
      svg_hole_compensation_enabled: effective.svg_hole_compensation_enabled,
      svg_hole_max_area_mm2: effective.svg_hole_max_area_mm2,
      svg_hole_max_width_mm: effective.svg_hole_max_width_mm,
      ...shared.base,
      target_width_mm: object.transform.widthMm,
      target_height_mm: object.transform.heightMm,
    },
    geometry: { ...local.geometry, ...shared.geometry },
    outline: { enable_outline: effective.enable_outline, outline_width: effective.outline_width },
    ...(mergedSource ? { source: mergedSource } : {}),
    device: shared.device,
  });
}

export function syncPlatePresetSettings(
  currentPlate: PlateConverterSettings | undefined,
  settings: Pick<
    SettingsState,
    | "printerModel"
    | "slicerSoftware"
    | "nozzleSize"
    | "deviceProfileId"
    | "buildPlateId"
    | "custom3mfTemplateId"
    | "materialDeltaE00Tolerance"
    | "enableBaseLayerHeightModifier"
    | "enableWipeTowerAutoPlacement"
  >,
  converterState: Pick<
    ConverterState,
    "native_filament_profiles" | "nativeFilamentProfileScope"
  > & Partial<Pick<
    ConverterState,
    | "selectedMaterialDirNames"
    | "selectedMaterialVersions"
    | "source_version"
    | "enable_coating"
    | "coating_height_mm"
  >>,
): PlateConverterSettings | undefined {
  if (!currentPlate) return undefined;
  const nativeFilamentProfiles = scopedNativeFilamentProfiles(
    converterState,
    settings,
  );
  const nextDevice: ConverterRecipe["device"] = {
    printer_id: settings.printerModel,
    slicer: settings.slicerSoftware,
    nozzle_size: settings.nozzleSize,
    device_profile_id: settings.deviceProfileId,
    custom_3mf_template_id: settings.custom3mfTemplateId,
    ...(nativeFilamentProfiles
      ? { native_filament_profiles: nativeFilamentProfiles }
      : {}),
    ...(settings.buildPlateId ? { build_plate_id: settings.buildPlateId } : {}),
    enable_base_layer_height_modifier: settings.enableBaseLayerHeightModifier,
    enable_wipe_tower_auto_placement: settings.enableWipeTowerAutoPlacement,
  };
  let nextSource = currentPlate.source;
  if (nextSource && nextSource.source_version === "material") {
    const dirs = converterState.selectedMaterialDirNames ?? nextSource.selected_material_dir_names;
    const versions = converterState.selectedMaterialVersions;
    const filteredVersions =
      versions && dirs
        ? Object.fromEntries(
            dirs
              .map((dir) => [dir, versions[dir]] as const)
              .filter((entry): entry is readonly [string, string] => Boolean(entry[1])),
          )
        : undefined;
    nextSource = {
      ...nextSource,
      ...(filteredVersions && Object.keys(filteredVersions).length > 0
        ? { selected_material_versions: filteredVersions }
        : {}),
      material_delta_e00_tolerance: settings.materialDeltaE00Tolerance,
    };
  }
  const nextCoating: ConverterRecipe["coating"] | undefined =
    converterState.enable_coating !== undefined
      ? {
          enable_coating: Boolean(converterState.enable_coating),
          coating_height_mm:
            converterState.coating_height_mm
            ?? currentPlate.coating?.coating_height_mm
            ?? 0.08,
          ...(currentPlate.coating?.coating_material !== undefined
            ? { coating_material: currentPlate.coating.coating_material }
            : {}),
        }
      : currentPlate.coating;
  return {
    ...currentPlate,
    ...(nextCoating ? { coating: nextCoating } : {}),
    ...(nextSource ? { source: nextSource } : {}),
    device: nextDevice,
  };
}
