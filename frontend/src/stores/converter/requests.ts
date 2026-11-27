import type { ColorReplacementItem, LutColorEntry, PaletteEntry } from "../../api/types";
import { svgHoleCompensationOptions } from "../../constants/svgHoleCompensation";
import { computeAutoHeightMap, toAbsoluteReliefHeightMap } from "../../utils/colorUtils";
import type { SettingsState } from "../settingsStore";
import { newestEditorContentRevision } from "./editorRevision";
import { scopedNativeFilamentProfiles } from "./nativeMaterialSelection";
import {
  buildConversionSourceParams,
  clampAbsoluteReliefHeightMap,
  getMaterialArchiveReliefMinimumTotalHeight,
  normalizePublicColorMode,
  resolveColorMatchingWeights,
  resolveMaterialPrintLayerCount,
  resolveRecipeAwareLayerCount,
} from "./sources";
import type { ConverterState } from "./types";

/** Explicit request data: no store actions, UI flags, URLs or unrelated project state. */
export type ConversionRequestState = Pick<ConverterState,
  | "add_loop" | "autoHeightMode" | "auto_dynamic_range" | "backingOutput"
  | "backing_infill_density_percent" | "coating_height_mm" | "color_height_map" | "color_layers"
  | "color_mode" | "enable_cleanup" | "enable_cloisonne" | "enable_coating"
  | "enable_fridge_magnet" | "enable_outline" | "enable_relief" | "free_color_set"
  | "fridge_magnets" | "heightmap_max_height" | "high_precision_3d_preview" | "largeFormatEnabled"
  | "layer_height_mm" | "loop_angle" | "loop_hole" | "loop_length"
  | "loop_offset_x" | "loop_offset_y" | "loop_position_preset" | "loop_width"
  | "materialLayerHeightMm" | "modelSurfaceEnabled" | "modelSurfaceFootprint" | "modelSurfaceModelFileId"
  | "modelSurfaceModelRotation" | "modelSurfacePlacement" | "modelSurfaceSelection" | "modeling_mode"
  | "outline_width" | "quantize_colors" | "color_allocation_mode" | "color_budget"
  | "recipe_overrides" | "regionReplacementCount"
  | "selectionDocument" | "separate_backing" | "source_version" | "spacer_thick"
  | "structure_mode" | "target_width_mm" | "use_lut_constrained" | "wire_height_mm"
  | "wire_width_mm"
> & Parameters<typeof resolveColorMatchingWeights>[0]
  & Parameters<typeof resolveMaterialPrintLayerCount>[0]
  & Parameters<typeof resolveRecipeAwareLayerCount>[0]
  & Parameters<typeof getMaterialArchiveReliefMinimumTotalHeight>[0]
  & Parameters<typeof scopedNativeFilamentProfiles>[0]
  & Parameters<typeof svgHoleCompensationOptions>[0];

export type ConversionRequestSettings = Pick<SettingsState,
  | "buildPlateId" | "custom3mfTemplateId" | "deviceProfileId" | "enableBaseLayerHeightModifier"
  | "enableSmoothVectorPreview" | "enableWipeTowerAutoPlacement" | "nozzleSize" | "printerModel"
  | "slicerSoftware" | "svgPixelsPerMm" | "theme"
> & Parameters<typeof scopedNativeFilamentProfiles>[1];

type SourceParams = NonNullable<ReturnType<typeof buildConversionSourceParams>>;

function buildConversionInputParams(
  state: ConversionRequestState,
  settings: ConversionRequestSettings,
  sourceParams: SourceParams,
) {

  return {
    ...sourceParams,
    color_layers:
      state.source_version === "material"
        ? resolveMaterialPrintLayerCount(state)
        : sourceParams.source_kind === "native_bundle"
          ? (sourceParams.color_layers ?? undefined)
          : (state.color_layers ?? undefined),
    layer_height_mm:
      state.source_version === "material"
        ? state.materialLayerHeightMm
        : sourceParams.source_kind === "native_bundle"
          ? (sourceParams.layer_height_mm ?? undefined)
          : (state.layer_height_mm ?? undefined),
    target_width_mm: state.target_width_mm,
    color_mode: normalizePublicColorMode(state.color_mode),
    modeling_mode: state.modeling_mode,
    quantize_colors: state.quantize_colors,
    color_allocation_mode: state.color_allocation_mode ?? "detail_hue_priority",
    color_budget: state.color_budget ?? null,
    high_precision_3d_preview: state.high_precision_3d_preview,
    enable_cleanup: state.enable_cleanup,
    enable_outline: state.enable_outline,
    outline_width:
      state.enable_outline || state.outline_width >= 0.5
        ? state.outline_width
        : 1.5,
    svg_pixels_per_mm: settings.svgPixelsPerMm,
    ...svgHoleCompensationOptions(state),
    ...resolveColorMatchingWeights(state),
    use_lut_constrained: state.use_lut_constrained,
    auto_dynamic_range: state.auto_dynamic_range,
  };
}
function buildOutputParams(
  state: ConversionRequestState,
  settings: ConversionRequestSettings,
) {

  return {
    spacer_thick: state.spacer_thick,
    backing_infill_density_percent:
      state.backing_infill_density_percent,
    structure_mode: state.structure_mode,
    separate_backing: state.separate_backing,
    backing_output: state.separate_backing ? state.backingOutput : "same_project",
    enable_relief: state.enable_relief,
    enable_coating: state.enable_coating,
    coating_height_mm: state.coating_height_mm,
    printer_id: settings.printerModel,
    slicer: settings.slicerSoftware,
    nozzle_size: settings.nozzleSize,
    device_profile_id: settings.deviceProfileId,
    build_plate_id: settings.buildPlateId,
    custom_3mf_template_id: settings.custom3mfTemplateId,
    native_filament_profiles: scopedNativeFilamentProfiles(state, settings),
    enable_base_layer_height_modifier:
      settings.enableBaseLayerHeightModifier,
    enable_wipe_tower_auto_placement:
      settings.enableWipeTowerAutoPlacement,
  };
}
function buildSurfaceParams(state: Pick<ConverterState,
  "modelSurfaceEnabled" | "modelSurfaceModelFileId" | "modelSurfaceSelection" |
  "modelSurfaceFootprint" | "modelSurfacePlacement" | "modelSurfaceModelRotation">) {
  return state.modelSurfaceEnabled &&
    state.modelSurfaceModelFileId &&
    state.modelSurfaceSelection &&
    state.modelSurfaceFootprint
    ? {
      surface_model_file_id: state.modelSurfaceModelFileId,
      surface_selection_json: JSON.stringify(state.modelSurfaceSelection),
      surface_footprint_json: JSON.stringify(state.modelSurfaceFootprint),
      surface_placement_json: JSON.stringify(state.modelSurfacePlacement),
      surface_model_transform_json: JSON.stringify({
        rotation_deg: {
          x: state.modelSurfaceModelRotation.x_deg,
          y: state.modelSurfaceModelRotation.y_deg,
          z: state.modelSurfaceModelRotation.z_deg,
        },
      }),
    }
    : {};
}

function buildReliefParams(
  state: ConversionRequestState,
) {
  const reliefMinimumTotalHeight =
    getMaterialArchiveReliefMinimumTotalHeight(state);
  const reliefHeightmapMaxHeight = state.enable_relief
    ? Math.max(
      state.spacer_thick + state.heightmap_max_height,
      reliefMinimumTotalHeight,
    )
    : state.heightmap_max_height;
  const reliefColorHeightMap =
    state.enable_relief && state.autoHeightMode !== "use-heightmap"
      ? clampAbsoluteReliefHeightMap(
        toAbsoluteReliefHeightMap(
          state.color_height_map,
          state.spacer_thick,
        ),
        reliefMinimumTotalHeight,
      )
      : state.enable_relief
        ? clampAbsoluteReliefHeightMap(
          state.color_height_map,
          reliefMinimumTotalHeight,
        )
        : undefined;
  return {
    height_mode: state.enable_relief ? (state.autoHeightMode === "use-heightmap" ? "heightmap" : "color") : undefined,
    color_height_map: reliefColorHeightMap,
    heightmap_max_height: reliefHeightmapMaxHeight,
  } as const;
}
export function buildPreviewParams(
  state: ConversionRequestState,
  settings: ConversionRequestSettings,
  sourceParams: SourceParams,
  previewReplacementRegions: ColorReplacementItem[],
) {
  const shouldReplayGlobalReplacements = previewReplacementRegions.length > 0;
  return {
    ...buildConversionInputParams(state, settings, sourceParams),
    enable_smooth_vector_preview:
      settings.enableSmoothVectorPreview,
    is_dark: settings.theme === "dark",
    large_format_enabled: state.largeFormatEnabled,
    ...(shouldReplayGlobalReplacements
      ? { replacement_regions: previewReplacementRegions }
      : {}),
    ...buildSurfaceParams(state),
  };
}
import { usePresetStore } from "../presetStore";
import { BUILTIN_PROCESS_PRESETS, BUILTIN_PROCESS_PRESET_STANDARD_ID } from "../../project/effectiveExportParams";

function resolveActiveProcessExportPayload(settings: {
  processPresetId?: string | null;
  processSettingsOverrides?: Record<string, string> | null;
}): {
  process_preset_id?: string;
  process_settings_overrides?: Record<string, string>;
} {
  let presetId = settings.processPresetId ?? undefined;
  let overrides = settings.processSettingsOverrides ?? undefined;
  if (presetId === undefined && overrides === undefined) {
    const presetState = usePresetStore.getState();
    const active = presetState.getActiveProcessPreset();
    const isBuiltin = BUILTIN_PROCESS_PRESETS.some((p) => p.id === active.id);
    if (isBuiltin) {
      presetId = active.id;
      if (Object.keys(presetState.activeProcessOverrides).length > 0) {
        overrides = { ...presetState.activeProcessOverrides };
      }
    } else {
      // Custom user process preset: materialize its settings as overrides on top of standard
      // so the backend resolver receives the exact portable settings without needing user DB lookup.
      presetId = BUILTIN_PROCESS_PRESET_STANDARD_ID;
      overrides = {
        ...active.settings,
        ...presetState.activeProcessOverrides,
      };
    }
  }
  const hasExplicitPreset =
    Boolean(presetId) && presetId !== BUILTIN_PROCESS_PRESET_STANDARD_ID;
  const hasOverrides = Boolean(overrides && Object.keys(overrides).length > 0);
  return {
    ...(hasExplicitPreset || hasOverrides
      ? { process_preset_id: presetId || BUILTIN_PROCESS_PRESET_STANDARD_ID }
      : {}),
    ...(hasOverrides ? { process_settings_overrides: { ...overrides } } : {}),
  };
}

export function buildGenerateParams(
  state: ConversionRequestState,
  settings: ConversionRequestSettings,
  sourceParams: SourceParams,
  mergedReplacements: ColorReplacementItem[] | undefined,
  confirmedEditorContentRevision: number | undefined,
) {
  const input = buildConversionInputParams(state, settings, sourceParams);
  return {
    ...input,
    ...buildOutputParams(state, settings),
    ...buildReliefParams(state),
    color_layers: resolveRecipeAwareLayerCount(
      state,
      input.color_layers,
    ),
    is_dark: settings.theme === "dark",
    add_loop: state.add_loop,
    loop_width: state.loop_width,
    loop_length: state.loop_length,
    loop_hole: state.loop_hole,
    loop_angle: state.loop_angle,
    loop_offset_x: state.loop_offset_x,
    loop_offset_y: state.loop_offset_y,
    loop_position_preset: state.loop_position_preset,
    enable_cloisonne: state.enable_cloisonne,
    wire_width_mm: state.wire_width_mm,
    wire_height_mm: state.wire_height_mm,
    enable_fridge_magnet: state.enable_fridge_magnet,
    fridge_magnets:
      state.enable_fridge_magnet && state.fridge_magnets.length > 0
        ? state.fridge_magnets
        : undefined,
    replacement_regions:
      mergedReplacements && mergedReplacements.length > 0
        ? mergedReplacements
        : undefined,
    recipe_overrides:
      state.recipe_overrides.length > 0
        ? state.recipe_overrides
        : undefined,
    free_color_set:
      state.free_color_set.size > 0
        ? Array.from(state.free_color_set).map((h) => `#${h}`)
        : undefined,
    use_cached_matched_rgb: state.regionReplacementCount > 0,
    editor_content_revision: newestEditorContentRevision(
      state.selectionDocument?.editor_content_revision,
      confirmedEditorContentRevision,
    ),
    selection_revision:
      state.selectionDocument?.selection_revision ?? undefined,
    ...resolveActiveProcessExportPayload(
      settings as ConversionRequestSettings & {
        processPresetId?: string | null;
        processSettingsOverrides?: Record<string, string> | null;
      },
    ),
    ...buildSurfaceParams(state),
  } as const;
}
export function buildBatchParams(
  state: ConversionRequestState,
  settings: ConversionRequestSettings,
  sourceParams: SourceParams,
) {
  const relief = buildReliefParams(state);
  return {
    ...buildConversionInputParams(state, settings, sourceParams),
    ...buildOutputParams(state, settings),
    color_mode: state.color_mode,
    ...(state.enable_relief
      ? {
        height_mode: "color",
        color_height_map: relief.color_height_map,
        heightmap_max_height: relief.heightmap_max_height,
      }
      : {}),
  };
}

export function buildMissingAutoReliefHeightMap(
  state: Pick<
    ConverterState,
    | "enable_relief"
    | "autoHeightMode"
    | "color_height_map"
    | "heightmap_max_height"
    | "palette"
    | "lutColors"
  >,
  paletteOverride?: PaletteEntry[],
): Record<string, number> | null {
  if (!state.enable_relief) return null;
  if (state.autoHeightMode === "use-heightmap") return null;
  if (Object.keys(state.color_height_map).length > 0) return null;
  const palette =
    paletteOverride ??
    (state.palette.length > 0
      ? state.palette
      : state.lutColors.map((color: LutColorEntry) => {
        const hex = color.hex.replace(/^#/, "").toLowerCase();
        return {
          quantized_hex: hex,
          matched_hex: hex,
          pixel_count: 0,
          percentage: 0,
        };
      }));
  if (palette.length === 0) return null;
  return computeAutoHeightMap(
    palette,
    state.autoHeightMode,
    state.heightmap_max_height,
  );
}
