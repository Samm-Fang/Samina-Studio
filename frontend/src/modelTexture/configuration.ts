import { ModelingMode, StructureMode } from "../api/types";
import { SVG_HOLE_COMPENSATION_DEFAULTS } from "../constants/svgHoleCompensation";
import type { PlateConverterSettings } from "../project/converterSettings";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE } from "../recipe/types";
import type { ConverterRecipe } from "../recipe/types";
import { MATERIAL_DELTA_E00_TOLERANCE_DEFAULT, SVG_PIXELS_PER_MM_DEFAULT } from "../stores/settingsStore";

/** Explicitly copy project material/device choices into a new, independently editable model recipe. */
export function createModelTextureConversion(shared: PlateConverterSettings): ConverterRecipe {
  const recipe: ConverterRecipe = {
    base: {
      ...shared.base, modeling_mode: ModelingMode.HIGH_FIDELITY,
      target_width_mm: 100, target_height_mm: 100, quantize_colors: 48,
      quantize_colors_unlocked: false, high_precision_3d_preview: false,
      enable_cleanup: true, svg_pixels_per_mm: SVG_PIXELS_PER_MM_DEFAULT,
      ...SVG_HOLE_COMPENSATION_DEFAULTS,
      hue_enable: false, chroma_gate: 15, use_lut_constrained: false, auto_dynamic_range: false,
    },
    source: {
      source_version: "legacy", selected_legacy_lut_names: shared.base.lut.name ? [shared.base.lut.name] : [],
      selected_native_brand_key: "", selected_native_db_names: [], color_layers: null, layer_height_mm: null,
      selected_material_dir_names: [], material_layer_count: 5, material_layer_height_mm: 0.08,
      material_backing_material_dir_name: null, material_dynamic_layer_count_enabled: false,
      material_min_layer_count: 5, material_max_layer_count: 10,
      material_delta_e00_tolerance: MATERIAL_DELTA_E00_TOLERANCE_DEFAULT,
      ...shared.source,
      model_enable: false, model_only: false, model_threshold: null, model_margin: null,
    },
    geometry: {
      spacer_thick: shared.geometry.spacer_thick, backing_infill_density_percent: 100,
      structure_mode: StructureMode.SINGLE_SIDED, separate_backing: false, backing_output: "same_project",
      add_loop: false, loop_width: 4, loop_length: 8, loop_hole: 2.5,
      loop_angle: 0, loop_offset_x: 0, loop_offset_y: 0, loop_position_preset: "top-center",
    },
    relief: { enable_relief: false, auto_height_mode: "darker-higher", color_height_map: {}, heightmap_max_height: 3 },
    outline: { enable_outline: false, outline_width: 2 },
    cloisonne: { enable_cloisonne: false, wire_width_mm: 0.4, wire_height_mm: 0.4 },
    coating: { enable_coating: false, coating_height_mm: 0.08 },
    color_ops: { replacement_regions: [], free_color_set: [], recipe_overrides: [], custom_recipe_history: [] },
    large_format: { large_format_enabled: false, tile_width_mm: 250, tile_height_mm: 250 },
    puzzle: { ...DEFAULT_CONVERTER_RECIPE_PUZZLE },
    fridge_magnet: { enable_fridge_magnet: false, fridge_magnets: [] },
    device: { ...shared.device, enable_base_layer_height_modifier: false },
  };
  // Materials and native presets are arrays/maps: no shared references with the plate or another model.
  return structuredClone(recipe);
}
