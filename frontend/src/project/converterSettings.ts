import type { ConverterRecipe, ConverterRecipeSource } from "../recipe/types";
import type { WorkshopRecipeSource } from "../workshop/types";
import type { ObjectDocument, PlatePlan } from "./types";

type SharedGeometryKeys = "spacer_thick" | "backing_infill_density_percent" | "structure_mode" | "separate_backing" | "backing_output";
type ObjectSourceKeys = "model_enable" | "model_only" | "model_threshold" | "model_margin";

/** Transitional adapter for existing backend parameters; one owner per field. */
export interface PlateConverterSettings {
  base: Pick<ConverterRecipe["base"], "lut" | "color_mode">;
  geometry: Pick<ConverterRecipe["geometry"], SharedGeometryKeys>;
  source?: Omit<ConverterRecipeSource, ObjectSourceKeys>;
  device: ConverterRecipe["device"];
}

export interface ObjectConverterSettings {
  base: Omit<ConverterRecipe["base"], "lut" | "color_mode" | "target_width_mm" | "target_height_mm">;
  geometry: Omit<ConverterRecipe["geometry"], SharedGeometryKeys>;
  source?: Pick<ConverterRecipeSource, ObjectSourceKeys>;
  features: Omit<ConverterRecipe, "base" | "geometry" | "source" | "device" | "outline">;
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
  const { base: _base, geometry: _geometry, source, device, outline: _outline, ...features } = value;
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
  return structuredClone({
    ...local.features,
    base: { ...local.base, ...shared.base,
      target_width_mm: object.transform.widthMm, target_height_mm: object.transform.heightMm },
    geometry: { ...local.geometry, ...shared.geometry },
    outline: { enable_outline: object.outline.enabled, outline_width: object.outline.widthMm },
    ...(shared.source && local.source ? { source: { ...shared.source, ...local.source } } : {}),
    device: shared.device,
  });
}
