import type { LutInfo, ModelSurfaceSelectResponse, NativeBrandGroup } from "../api/types";
import { restoreConverterParameters } from "../recipe/importRecipe";
import { buildGenerateParams, buildPreviewParams } from "../stores/converter/requests";
import type { ConversionRequestSettings, ConversionRequestState } from "../stores/converter/requests";
import { buildConversionSourceParams, resolveConverterSourceSelection } from "../stores/converter/sources";
import type { ConversionSourceState } from "../stores/converter/sources";
import { MATERIAL_DELTA_E00_TOLERANCE_DEFAULT, SVG_PIXELS_PER_MM_DEFAULT } from "../stores/settingsStore";
import type { ModelTextureDocument } from "./document";

export interface ModelTextureCatalog {
  luts: LutInfo[];
  nativeBrands: NativeBrandGroup[];
}

/** Reconstruct both requests from one durable model configuration, never the active 2D editor. */
export function buildModelTextureRequests(document: ModelTextureDocument, modelFileId: string,
  surface: ModelSurfaceSelectResponse, catalog: ModelTextureCatalog) {
  const recipe = document.conversion;
  if (!recipe || !document.model || !document.artwork || !document.selection) {
    throw new Error("Choose a model, artwork, surface and conversion configuration before previewing");
  }
  if (recipe.geometry.add_loop || recipe.relief.enable_relief || recipe.coating.enable_coating ||
    recipe.cloisonne.enable_cloisonne || recipe.fridge_magnet?.enable_fridge_magnet ||
    recipe.large_format.large_format_enabled || recipe.puzzle?.puzzle_enabled ||
    recipe.device.enable_base_layer_height_modifier || recipe.geometry.structure_mode !== "Single-sided" ||
    recipe.geometry.separate_backing || (recipe.geometry.backing_infill_density_percent ?? 100) !== 100) {
    throw new Error("Model texture requires single-sided solid backing without separate backing, relief, coating, loops, magnets, cloisonne, puzzle or large format");
  }
  if (recipe.color_ops.recipe_overrides?.length || recipe.color_ops.free_color_set.length) {
    throw new Error("Model texture cannot restore session-bound region recipes or free colors; remove them before previewing");
  }
  const { state: restored, warnings } = restoreConverterParameters(recipe, catalog.luts);
  if (warnings.length) throw new Error(`The saved model configuration needs attention: ${warnings.join("; ")}`);
  const state = {
    ...restored, nativeBrandGroups: catalog.nativeBrands, lutListFull: catalog.luts,
    selectionDocument: null,
    modelSurfaceEnabled: true, modelSurfaceModelFileId: modelFileId,
    modelSurfaceSelection: surface.selection, modelSurfaceFootprint: surface.footprint,
    modelSurfacePlacement: document.placement, modelSurfaceModelRotation: document.rotation,
  } satisfies ConversionRequestState & ConversionSourceState;
  const selection = resolveConverterSourceSelection(state);
  if (!selection.isReady) throw new Error("The configured model texture material source is unavailable");
  if (state.source_version === "native" && (selection.native.brand?.brand_key !== state.selectedNativeBrandKey ||
    selection.db_names.length !== state.selectedNativeDbNames.length ||
    selection.db_names.some((name, index) => name !== state.selectedNativeDbNames[index]) ||
    selection.color_layers !== state.color_layers || selection.layer_height_mm !== state.layer_height_mm)) {
    throw new Error("The saved native material selection no longer matches the available catalog");
  }
  const settings = {
    printerModel: recipe.device.printer_id, slicerSoftware: recipe.device.slicer,
    nozzleSize: recipe.device.nozzle_size as ConversionRequestSettings["nozzleSize"],
    deviceProfileId: recipe.device.device_profile_id ?? "", buildPlateId: recipe.device.build_plate_id ?? "",
    custom3mfTemplateId: recipe.device.custom_3mf_template_id ?? null,
    enableBaseLayerHeightModifier: false,
    enableWipeTowerAutoPlacement: recipe.device.enable_wipe_tower_auto_placement ?? false,
    svgPixelsPerMm: recipe.base.svg_pixels_per_mm ?? SVG_PIXELS_PER_MM_DEFAULT,
    enableSmoothVectorPreview: false, theme: "light",
  } satisfies ConversionRequestSettings;
  const source = buildConversionSourceParams(state, {
    // No implicit dependency on the 2D editor's current cache preference.
    enableSolverCacheGridSelection: false, solverCacheGridResolution: 64,
    materialDeltaE00Tolerance: recipe.source?.material_delta_e00_tolerance ?? MATERIAL_DELTA_E00_TOLERANCE_DEFAULT,
  });
  if (!source) throw new Error("The configured model texture material source is unavailable");
  return structuredClone({
    preview: buildPreviewParams(state, settings, source, restored.replacement_regions),
    generate: buildGenerateParams(state, settings, source, restored.replacement_regions, undefined),
  });
}
