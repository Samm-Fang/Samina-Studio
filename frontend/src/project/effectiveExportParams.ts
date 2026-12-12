/**
 * Single-source effective export parameter resolver & pre-export checklist (P10 / A12).
 *
 * Mirrors `core/effective_export_params.py` 1-to-1 so the UI table and backend
 * 3MF writer follow the exact same precedence ladder (`plan.md §14.2`):
 *   hard constraints (validation/blocking) ->
 *   project Z plan & explicit geometry params ->
 *   user overrides ->
 *   process / filament / device preset defaults ->
 *   engine defaults.
 */

import type {
  EffectiveExportParamsResponse,
  EffectiveParamEntry,
  EffectiveParamIssue,
  EffectiveParamSource,
} from "../api/types";
import { inspectLayout } from "./layout";
import type { ObjectDocument, PlatePlan } from "./types";

function validatePlateZBoundariesBasic(
  raw: readonly number[],
): { ok: true; boundariesUm: number[] } | { ok: false; message: string } {
  if (!Array.isArray(raw) || raw.length < 2) {
    return { ok: false, message: "Plate Z boundaries must contain at least two integer micrometre values." };
  }
  const edges: number[] = [];
  for (const value of raw) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      return { ok: false, message: "Plate Z boundaries must be safe non-negative integers in micrometres." };
    }
    edges.push(value);
  }
  if (edges[0] !== 0) {
    return { ok: false, message: "Plate Z boundaries must start at 0 µm." };
  }
  for (let i = 1; i < edges.length; i += 1) {
    if (edges[i] <= edges[i - 1]) {
      return { ok: false, message: "Plate Z boundaries must strictly increase." };
    }
  }
  return { ok: true, boundariesUm: edges };
}

export const BUILTIN_PROCESS_PRESET_STANDARD_ID = "builtin-process-standard";
export const BUILTIN_PROCESS_PRESET_PRECISION_ID = "builtin-process-precision-slow";
export const BUILTIN_PROCESS_PRESET_DRAFT_ID = "builtin-process-draft-fast";

export interface ProcessPresetDefinition {
  id: string;
  version: number;
  name: string;
  nameZh?: string;
  nameEn?: string;
  description?: string;
  descriptionZh?: string;
  descriptionEn?: string;
  readonly: boolean;
  settings: Record<string, string>;
}

export const INNER_AND_INFILL_SPEED_KEYS = [
  "inner_wall_speed",
  "sparse_infill_speed",
  "internal_solid_infill_speed",
] as const;

export const UNIFIED_LINE_WIDTH_KEYS = [
  "line_width",
  "initial_layer_line_width",
  "inner_wall_line_width",
  "top_surface_line_width",
  "sparse_infill_line_width",
  "internal_solid_infill_line_width",
] as const;

export const BACKING_RANGE_PROCESS_KEYS = [
  "backing_outer_wall_speed",
  "backing_infill_speed",
  "backing_infill_density",
  "backing_infill_pattern",
  "backing_ironing_enabled",
  "backing_ironing_speed",
  "backing_ironing_flow",
] as const;

export const BACKING_RANGE_PROCESS_KEY_SET = new Set<string>(BACKING_RANGE_PROCESS_KEYS);

export const BUILTIN_PROCESS_PRESETS: readonly ProcessPresetDefinition[] = [
  {
    id: BUILTIN_PROCESS_PRESET_STANDARD_ID,
    version: 3,
    name: "均衡推荐（内置）",
    nameZh: "均衡推荐（内置）",
    nameEn: "Balanced Recommended (Built-in)",
    description: "兼顾表面质感与打印效率的默认工艺（首层 50/50、外墙 100、内墙与填充 150、顶面 120、空移 500、首层流量 1.1、Arachne 65%/15%）。",
    descriptionZh: "兼顾表面质感与打印效率的默认工艺（首层 50/50、外墙 100、内墙与填充 150、顶面 120、空移 500、首层流量 1.1、Arachne 65%/15%）。",
    descriptionEn: "Balanced default process (first-layer 50/50, outer wall 100, inner/infill 150, top 120, travel 500, flow 1.1, Arachne 65%/15%).",
    readonly: true,
    settings: {
      initial_layer_speed: "50",
      initial_layer_infill_speed: "50",
      outer_wall_speed: "100",
      inner_wall_speed: "150",
      internal_solid_infill_speed: "150",
      sparse_infill_speed: "150",
      top_surface_speed: "120",
      travel_speed: "500",
      initial_layer_flow_ratio: "1.1",
      top_solid_infill_flow_ratio: "0.955",
      wall_generator: "arachne",
      min_bead_width: "65%",
      min_feature_size: "15%",
      elefant_foot_compensation: "0",
      sparse_infill_density: "100%",
      top_shell_layers: "1",
      backing_outer_wall_speed: "200",
      backing_infill_speed: "300",
      backing_infill_density: "96%",
      backing_infill_pattern: "line",
      backing_ironing_enabled: "0",
      backing_ironing_speed: "55",
      backing_ironing_flow: "21%",
    },
  },
  {
    id: BUILTIN_PROCESS_PRESET_PRECISION_ID,
    version: 3,
    name: "精细慢打（内置）",
    nameZh: "精细慢打（内置）",
    nameEn: "Precision Slow (Built-in)",
    description: "低速精细工艺（首层 50/50、外墙 50、内墙与填充及顶面 100、空移 500、首层流量 1.1、Arachne 65%/15%），适合细腻人物、小字与高密矢量稿。",
    descriptionZh: "低速精细工艺（首层 50/50、外墙 50、内墙与填充及顶面 100、空移 500、首层流量 1.1、Arachne 65%/15%），适合细腻人物、小字与高密矢量稿。",
    descriptionEn: "Slow precision process (first-layer 50/50, outer wall 50, inner/infill/top 100, travel 500, flow 1.1, Arachne 65%/15%) for fine detail/SVG.",
    readonly: true,
    settings: {
      initial_layer_speed: "50",
      initial_layer_infill_speed: "50",
      outer_wall_speed: "50",
      inner_wall_speed: "100",
      internal_solid_infill_speed: "100",
      sparse_infill_speed: "100",
      top_surface_speed: "100",
      travel_speed: "500",
      initial_layer_flow_ratio: "1.1",
      top_solid_infill_flow_ratio: "0.955",
      wall_generator: "arachne",
      min_bead_width: "65%",
      min_feature_size: "15%",
      elefant_foot_compensation: "0",
      sparse_infill_density: "100%",
      top_shell_layers: "1",
      backing_outer_wall_speed: "200",
      backing_infill_speed: "300",
      backing_infill_density: "96%",
      backing_infill_pattern: "line",
      backing_ironing_enabled: "0",
      backing_ironing_speed: "55",
      backing_ironing_flow: "21%",
    },
  },
  {
    id: BUILTIN_PROCESS_PRESET_DRAFT_ID,
    version: 3,
    name: "快速打样（内置）",
    nameZh: "快速打样（内置）",
    nameEn: "Fast Draft (Built-in)",
    description: "高效率试色打样工艺（首层 50/50、外墙 150、内墙与填充 220、顶面 200、空移 500、首层流量 1.1、Arachne 75%/25%），保持导出基线不变。",
    descriptionZh: "高效率试色打样工艺（首层 50/50、外墙 150、内墙与填充 220、顶面 200、空移 500、首层流量 1.1、Arachne 75%/25%），保持导出基线不变。",
    descriptionEn: "Higher-speed proofing process (first-layer 50/50, outer wall 150, inner/infill 220, top 200, travel 500, flow 1.1, Arachne 75%/25%).",
    readonly: true,
    settings: {
      initial_layer_speed: "50",
      initial_layer_infill_speed: "50",
      outer_wall_speed: "150",
      inner_wall_speed: "220",
      internal_solid_infill_speed: "220",
      sparse_infill_speed: "220",
      top_surface_speed: "200",
      travel_speed: "500",
      initial_layer_flow_ratio: "1.1",
      top_solid_infill_flow_ratio: "0.955",
      wall_generator: "arachne",
      min_bead_width: "75%",
      min_feature_size: "25%",
      elefant_foot_compensation: "0",
      sparse_infill_density: "100%",
      top_shell_layers: "1",
      backing_outer_wall_speed: "200",
      backing_infill_speed: "300",
      backing_infill_density: "96%",
      backing_infill_pattern: "line",
      backing_ironing_enabled: "0",
      backing_ironing_speed: "55",
      backing_ironing_flow: "21%",
    },
  },
] as const;

export const LUMINA_TUNABLE_PROCESS_KEYS = new Set<string>([
  "initial_layer_speed",
  "initial_layer_infill_speed",
  "outer_wall_speed",
  "inner_wall_speed",
  "internal_solid_infill_speed",
  "sparse_infill_speed",
  "top_surface_speed",
  "travel_speed",
  "line_width",
  "initial_layer_line_width",
  "inner_wall_line_width",
  "outer_wall_line_width",
  "top_surface_line_width",
  "sparse_infill_line_width",
  "internal_solid_infill_line_width",
  "initial_layer_flow_ratio",
  "top_solid_infill_flow_ratio",
  "wall_generator",
  "min_bead_width",
  "min_feature_size",
  "elefant_foot_compensation",
  ...BACKING_RANGE_PROCESS_KEYS,
]);

const SPEED_KEYS = new Set<string>([
  "initial_layer_speed",
  "initial_layer_infill_speed",
  "outer_wall_speed",
  "inner_wall_speed",
  "internal_solid_infill_speed",
  "sparse_infill_speed",
  "top_surface_speed",
  "travel_speed",
  "backing_outer_wall_speed",
  "backing_infill_speed",
  "backing_ironing_speed",
]);

const LINE_WIDTH_TUNABLE_KEYS = [
  ...UNIFIED_LINE_WIDTH_KEYS,
  "outer_wall_line_width",
] as const;

const LINE_WIDTH_KEY_SET = new Set<string>(LINE_WIDTH_TUNABLE_KEYS);

const PRUSA_UNSUPPORTED_PROCESS_KEYS = new Set<string>([
  "initial_layer_infill_speed",
  "initial_layer_flow_ratio",
  "top_solid_infill_flow_ratio",
  "top_shell_thickness",
  "prime_tower_rib_wall",
  "internal_solid_infill_pattern",
  "detect_narrow_internal_solid_infill",
  ...BACKING_RANGE_PROCESS_KEYS,
]);

export const SUPPORTED_PROCESS_OVERRIDE_KEYS = new Set<string>([
  "initial_layer_speed",
  "initial_layer_infill_speed",
  "outer_wall_speed",
  "inner_wall_speed",
  "internal_solid_infill_speed",
  "sparse_infill_speed",
  "top_surface_speed",
  "travel_speed",
  "line_width",
  "initial_layer_line_width",
  "inner_wall_line_width",
  "outer_wall_line_width",
  "top_surface_line_width",
  "sparse_infill_line_width",
  "internal_solid_infill_line_width",
  "initial_layer_flow_ratio",
  "top_solid_infill_flow_ratio",
  "wall_generator",
  "min_bead_width",
  "min_feature_size",
  "elefant_foot_compensation",
  ...BACKING_RANGE_PROCESS_KEYS,
  "layer_height",
  "initial_layer_height",
  "wall_loops",
  "sparse_infill_density",
  "sparse_infill_pattern",
  "top_surface_pattern",
  "bottom_surface_pattern",
  "internal_solid_infill_pattern",
  "detect_narrow_internal_solid_infill",
  "top_shell_layers",
  "top_shell_thickness",
  "bottom_shell_layers",
  "resolution",
  "slice_closing_radius",
  "brim_type",
  "brim_width",
  "enable_support",
  "prime_tower_rib_wall",
  "skirt_loops",
]);

const PROTECTED_DEFAULTS: Record<string, string> = {
  initial_layer_speed: "50",
  initial_layer_infill_speed: "50",
  outer_wall_speed: "100",
  inner_wall_speed: "150",
  internal_solid_infill_speed: "150",
  sparse_infill_speed: "150",
  top_surface_speed: "120",
  travel_speed: "500",
  initial_layer_flow_ratio: "1.1",
  top_solid_infill_flow_ratio: "0.955",
  wall_generator: "arachne",
  min_bead_width: "65%",
  min_feature_size: "15%",
  elefant_foot_compensation: "0",
  backing_outer_wall_speed: "200",
  backing_infill_speed: "300",
  backing_infill_density: "96%",
  backing_infill_pattern: "line",
  backing_ironing_enabled: "0",
  backing_ironing_speed: "55",
  backing_ironing_flow: "21%",
  layer_height: "0.08",
  initial_layer_height: "0.08",
  wall_loops: "1",
  sparse_infill_density: "100%",
  sparse_infill_pattern: "zig-zag",
  top_surface_pattern: "monotonicline",
  bottom_surface_pattern: "monotonicline",
  internal_solid_infill_pattern: "monotonicline",
  detect_narrow_internal_solid_infill: "0",
  top_shell_layers: "1",
  top_shell_thickness: "0",
  bottom_shell_layers: "1",
  resolution: "0.0",
  slice_closing_radius: "0.04",
  brim_type: "auto_brim",
  brim_width: "5",
  enable_support: "0",
  prime_tower_rib_wall: "0",
  skirt_loops: "0",
};

const ORDERED_DISPLAY_KEYS = [
  "initial_layer_speed",
  "initial_layer_infill_speed",
  "outer_wall_speed",
  "inner_wall_speed",
  "internal_solid_infill_speed",
  "sparse_infill_speed",
  "top_surface_speed",
  "travel_speed",
  "line_width",
  "initial_layer_line_width",
  "inner_wall_line_width",
  "outer_wall_line_width",
  "top_surface_line_width",
  "sparse_infill_line_width",
  "internal_solid_infill_line_width",
  "initial_layer_flow_ratio",
  "top_solid_infill_flow_ratio",
  "wall_generator",
  "min_bead_width",
  "min_feature_size",
  "elefant_foot_compensation",
  ...BACKING_RANGE_PROCESS_KEYS,
  "layer_height",
  "initial_layer_height",
  "wall_loops",
  "sparse_infill_density",
  "sparse_infill_pattern",
  "top_surface_pattern",
  "bottom_surface_pattern",
  "internal_solid_infill_pattern",
  "detect_narrow_internal_solid_infill",
  "top_shell_layers",
  "top_shell_thickness",
  "bottom_shell_layers",
  "resolution",
  "slice_closing_radius",
  "brim_type",
  "brim_width",
  "skirt_loops",
  "enable_support",
  "prime_tower_rib_wall",
] as const;

const FIELD_UNITS: Record<string, string> = {
  initial_layer_speed: "mm/s",
  initial_layer_infill_speed: "mm/s",
  outer_wall_speed: "mm/s",
  inner_wall_speed: "mm/s",
  internal_solid_infill_speed: "mm/s",
  sparse_infill_speed: "mm/s",
  top_surface_speed: "mm/s",
  travel_speed: "mm/s",
  line_width: "mm",
  initial_layer_line_width: "mm",
  inner_wall_line_width: "mm",
  outer_wall_line_width: "mm",
  top_surface_line_width: "mm",
  sparse_infill_line_width: "mm",
  internal_solid_infill_line_width: "mm",
  initial_layer_flow_ratio: "",
  top_solid_infill_flow_ratio: "",
  min_bead_width: "%",
  min_feature_size: "%",
  elefant_foot_compensation: "mm",
  backing_outer_wall_speed: "mm/s",
  backing_infill_speed: "mm/s",
  backing_infill_density: "%",
  backing_ironing_speed: "mm/s",
  backing_ironing_flow: "%",
  layer_height: "mm",
  initial_layer_height: "mm",
  brim_width: "mm",
  sparse_infill_density: "%",
  top_shell_thickness: "mm",
  resolution: "mm",
  slice_closing_radius: "mm",
};

const ALLOWED_ENUMS: Record<string, Set<string>> = {
  wall_generator: new Set(["arachne", "classic"]),
  sparse_infill_pattern: new Set(["zig-zag", "rectilinear", "alignedrectilinear", "line", "grid", "gyroid", "concentric", "cubic", "honeycomb"]),
  backing_infill_pattern: new Set(["line", "rectilinear", "alignedrectilinear", "concentric", "zig-zag", "monotonic", "monotonicline"]),
  backing_ironing_enabled: new Set(["0", "1"]),
  brim_type: new Set(["auto_brim", "outer_only", "no_brim", "outer_and_inner"]),
  enable_support: new Set(["0", "1"]),
  prime_tower_rib_wall: new Set(["0", "1"]),
  detect_narrow_internal_solid_infill: new Set(["0", "1"]),
  top_surface_pattern: new Set(["monotonicline", "monotonic", "concentric", "alignedrectilinear"]),
  bottom_surface_pattern: new Set(["monotonicline", "monotonic", "concentric", "alignedrectilinear"]),
  internal_solid_infill_pattern: new Set(["monotonicline", "monotonic", "concentric", "alignedrectilinear"]),
};

function formatFloat(value: number): string {
  return value.toFixed(4).replace(/\.?0+$/, "");
}

export function formatLineWidth(nozzleMm: number): string {
  if (Math.abs(nozzleMm - 0.4) < 1e-6) {
    return "0.45";
  }
  const scaled = Math.floor(nozzleMm * 1.125 * 100 + 0.5) / 100;
  return scaled.toFixed(2).replace(/\.?0+$/, "");
}

function parsePositiveFloat(raw: unknown): number | null {
  const num = Number(String(raw ?? "").trim());
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseNonNegativeFloat(raw: unknown): number | null {
  const num = Number(String(raw ?? "").trim());
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function parseIntInRange(raw: unknown, low: number, high: number): number | null {
  const text = String(raw ?? "").trim();
  if (!/^-?\d+$/.test(text)) return null;
  const num = Number(text);
  return Number.isInteger(num) && num >= low && num <= high ? num : null;
}

function validateAndNormalizeField(
  key: string,
  rawValue: unknown,
  nozzleMm: number,
): { value: string | null; error: string | null } {
  if (!SUPPORTED_PROCESS_OVERRIDE_KEYS.has(key)) {
    return { value: null, error: `Unsupported process setting key '${key}'.` };
  }
  if (rawValue === null || rawValue === undefined || typeof rawValue === "object" || typeof rawValue === "boolean") {
    return { value: null, error: `Invalid value type for process setting '${key}'.` };
  }
  const text = String(rawValue).trim();
  if (!text) return { value: null, error: `Empty value for process setting '${key}'.` };

  if (key in ALLOWED_ENUMS) {
    if (!ALLOWED_ENUMS[key].has(text)) {
      return {
        value: null,
        error: `Invalid value '${text}' for '${key}'; allowed: ${Array.from(ALLOWED_ENUMS[key]).sort().join(", ")}.`,
      };
    }
    return { value: text, error: null };
  }

  if (key === "layer_height" || key === "initial_layer_height") {
    const val = parsePositiveFloat(text);
    const maxH = Number((nozzleMm * 0.75).toFixed(4));
    if (val === null || val < 0.04 - 1e-9 || val > maxH + 1e-9) {
      return {
        value: null,
        error: `'${key}'=${text} mm is outside the valid range [0.04, ${maxH}] mm for a ${nozzleMm} mm nozzle.`,
      };
    }
    return { value: formatFloat(val), error: null };
  }

  if (LINE_WIDTH_KEY_SET.has(key)) {
    const val = parsePositiveFloat(text);
    const minW = Number((nozzleMm * 0.5).toFixed(4));
    const maxW = Number((nozzleMm * 2.0).toFixed(4));
    if (val === null || val < minW - 1e-9 || val > maxW + 1e-9) {
      return {
        value: null,
        error: `'${key}'=${text} mm is outside [${minW}, ${maxW}] mm for a ${nozzleMm} mm nozzle.`,
      };
    }
    return { value: formatFloat(val), error: null };
  }

  if (key === "wall_loops") {
    const val = parseIntInRange(text, 1, 10);
    return val === null
      ? { value: null, error: `'wall_loops' must be an integer between 1 and 10 (got '${text}').` }
      : { value: String(val), error: null };
  }

  if (key === "skirt_loops" || key === "top_shell_layers" || key === "bottom_shell_layers") {
    const val = parseIntInRange(text, 0, 10);
    return val === null
      ? { value: null, error: `'${key}' must be an integer between 0 and 10 (got '${text}').` }
      : { value: String(val), error: null };
  }

  if (SPEED_KEYS.has(key)) {
    const val = parsePositiveFloat(text);
    const minS = key === "travel_speed" ? 20 : 5;
    const maxS = key === "backing_ironing_speed" ? 300 : 600;
    return val === null || val < minS || val > maxS
      ? { value: null, error: `'${key}' must be between ${minS} and ${maxS} mm/s (got '${text}').` }
      : { value: formatFloat(val), error: null };
  }

  if (key === "backing_ironing_flow") {
    const cleaned = text.endsWith("%") ? text.slice(0, -1).trim() : text;
    const val = parseNonNegativeFloat(cleaned);
    if (val === null || val < 0 || val > 100) {
      return { value: null, error: `'backing_ironing_flow' must be between 0% and 100% (got '${text}').` };
    }
    const normalized = Math.abs(val - Math.round(val)) < 1e-6 ? `${Math.round(val)}%` : `${formatFloat(val)}%`;
    return { value: normalized, error: null };
  }

  if (key === "initial_layer_flow_ratio" || key === "top_solid_infill_flow_ratio") {
    const val = parsePositiveFloat(text);
    return val === null || val < 0.5 || val > 1.5
      ? { value: null, error: `'${key}' must be between 0.5 and 1.5 (got '${text}').` }
      : { value: formatFloat(val), error: null };
  }

  if (key === "min_bead_width" || key === "min_feature_size") {
    const cleaned = text.endsWith("%") ? text.slice(0, -1).trim() : text;
    const val = parsePositiveFloat(cleaned);
    const minP = key === "min_bead_width" ? 20 : 5;
    if (val === null || val < minP || val > 100) {
      return { value: null, error: `'${key}' must be between ${minP}% and 100% (got '${text}').` };
    }
    const normalized = Math.abs(val - Math.round(val)) < 1e-6 ? `${Math.round(val)}%` : `${formatFloat(val)}%`;
    return { value: normalized, error: null };
  }

  if (key === "brim_width") {
    const val = parseNonNegativeFloat(text);
    return val === null || val > 30
      ? { value: null, error: `'brim_width' must be between 0 and 30 mm (got '${text}').` }
      : { value: formatFloat(val), error: null };
  }

  if (key === "elefant_foot_compensation") {
    const val = parseNonNegativeFloat(text);
    return val === null || val > 1.0
      ? { value: null, error: `'elefant_foot_compensation' must be between 0 and 1.0 mm (got '${text}').` }
      : { value: formatFloat(val), error: null };
  }

  if (key === "top_shell_thickness") {
    const val = parseNonNegativeFloat(text);
    return val === null || val > 10.0
      ? { value: null, error: `'top_shell_thickness' must be between 0 and 10 mm (got '${text}').` }
      : { value: formatFloat(val), error: null };
  }

  if (key === "resolution" || key === "slice_closing_radius") {
    const val = parseNonNegativeFloat(text);
    const maxV = key === "resolution" ? 1.0 : 2.0;
    if (val === null || val > maxV) {
      return { value: null, error: `'${key}' must be between 0 and ${maxV} mm (got '${text}').` };
    }
    return { value: key === "resolution" && val === 0 ? "0.0" : formatFloat(val), error: null };
  }

  if (key === "sparse_infill_density" || key === "backing_infill_density") {
    const cleaned = text.endsWith("%") ? text.slice(0, -1).trim() : text;
    const val = parsePositiveFloat(cleaned);
    if (val === null || val < 5 || val > 100) {
      return { value: null, error: `'${key}' must be between 5% and 100% (got '${text}').` };
    }
    const normalized = Math.abs(val - Math.round(val)) < 1e-6 ? `${Math.round(val)}%` : `${formatFloat(val)}%`;
    return { value: normalized, error: null };
  }

  return { value: text, error: null };
}

export interface ResolveEffectiveExportParamsInput {
  printerId?: string;
  slicerId?: string;
  nozzleSize?: string;
  processPresetId?: string | null;
  processPresetName?: string | null;
  processPresetSettings?: Record<string, string> | null;
  userOverrides?: Record<string, string> | null;
  calibratedLayerHeightMm?: number | null;
  plateZBoundariesUm?: readonly number[] | null;
  enableRelief?: boolean;
  backingInfillDensityPercent?: number;
}

export function resolveEffectiveExportParams(
  input: ResolveEffectiveExportParamsInput,
): EffectiveExportParamsResponse {
  const printerId = input.printerId || "bambu-h2d";
  const slicerId = input.slicerId || "BambuStudio";
  const rawNozzle = (input.nozzleSize || "0.4").trim().replace(/mm$/i, "").trim() || "0.4";
  const parsedNozzle = Number(rawNozzle);
  const nozzleMm = Number.isFinite(parsedNozzle) && parsedNozzle > 0 ? parsedNozzle : 0.4;
  const nozzleStr = formatFloat(nozzleMm);

  const blockingIssues: EffectiveParamIssue[] = [];
  const warnings: EffectiveParamIssue[] = [];

  const resolvedPresetId = (input.processPresetId || "").trim() || BUILTIN_PROCESS_PRESET_STANDARD_ID;
  const builtin = BUILTIN_PROCESS_PRESETS.find((preset) => preset.id === resolvedPresetId) ?? null;
  const presetLabel = input.processPresetName || builtin?.name || resolvedPresetId;

  let presetSettings: Record<string, string> = {};
  if (builtin) {
    presetSettings = builtin.settings;
  } else if (input.processPresetSettings) {
    presetSettings = input.processPresetSettings;
  } else if (input.processPresetId && input.processPresetId.trim()) {
    blockingIssues.push({
      code: "unknown_process_preset",
      field: "process_preset_id",
      severity: "error",
      message: `Unknown process preset '${resolvedPresetId}' without explicit settings payload.`,
    });
  } else {
    presetSettings = BUILTIN_PROCESS_PRESETS[0].settings;
  }

  const values: Record<string, string> = {};
  const sources: Record<string, EffectiveParamSource> = {};
  const sourceLabels: Record<string, string> = {};
  const overriddenFrom: Record<string, string | null> = {};

  const apply = (
    key: string,
    value: string,
    source: EffectiveParamSource,
    label: string,
    recordOverride = true,
  ) => {
    const prev = values[key];
    if (recordOverride && prev !== undefined && prev !== value) {
      overriddenFrom[key] = prev;
    } else if (!(key in overriddenFrom)) {
      overriddenFrom[key] = null;
    }
    values[key] = value;
    sources[key] = source;
    sourceLabels[key] = label;
  };

  // 1. Engine defaults
  for (const key of ORDERED_DISPLAY_KEYS) {
    if (LINE_WIDTH_KEY_SET.has(key)) continue;
    const def = PROTECTED_DEFAULTS[key];
    if (def !== undefined) {
      apply(key, def, "engine_default", "Engine default", false);
    }
  }

  // 2. Device preset defaults
  const defaultLineWidth = formatLineWidth(nozzleMm);
  for (const lwKey of LINE_WIDTH_TUNABLE_KEYS) {
    apply(lwKey, defaultLineWidth, "device_preset", `Nozzle ${nozzleStr} mm`, false);
  }
  if (slicerId === "PrusaSlicer") {
    apply("brim_type", "outer_only", "device_preset", "PrusaSlicer", true);
  }

  // 3. Filament / calibration defaults
  if (input.calibratedLayerHeightMm !== undefined && input.calibratedLayerHeightMm !== null) {
    const cal = parsePositiveFloat(input.calibratedLayerHeightMm);
    if (cal !== null) {
      const calStr = formatFloat(cal);
      apply("layer_height", calStr, "filament_preset", "Calibrated filament/LUT", true);
      apply("initial_layer_height", calStr, "filament_preset", "Calibrated filament/LUT", true);
    }
  }

  // 4. Process preset
  const presetLayerReqs: Record<string, string> = {};
  for (const [key, rawVal] of Object.entries(presetSettings)) {
    if (rawVal === undefined || rawVal === null) continue;
    const { value: norm, error } = validateAndNormalizeField(key, rawVal, nozzleMm);
    if (error || norm === null) {
      blockingIssues.push({
        code: "invalid_process_setting_value",
        field: key,
        severity: "error",
        message: error || `Invalid value for '${key}'.`,
      });
      continue;
    }
    if (key === "layer_height" || key === "initial_layer_height") {
      presetLayerReqs[key] = norm;
    }
    let finalVal = norm;
    if (key === "brim_type" && slicerId === "PrusaSlicer" && finalVal === "auto_brim") {
      finalVal = "outer_only";
      warnings.push({
        code: "slicer_brim_normalized",
        field: "brim_type",
        severity: "warning",
        message: "PrusaSlicer does not support 'auto_brim'; normalized to 'outer_only'.",
      });
    }
    if (values[key] !== finalVal || resolvedPresetId !== BUILTIN_PROCESS_PRESET_STANDARD_ID) {
      apply(key, finalVal, "process_preset", presetLabel, true);
      if (key === "line_width") {
        for (const subLw of UNIFIED_LINE_WIDTH_KEYS) {
          if (subLw !== "line_width" && !(subLw in presetSettings)) {
            apply(subLw, finalVal, "process_preset", presetLabel, true);
          }
        }
      }
    }
  }

  // 5. Explicit user overrides
  const overrideLayerReqs: Record<string, string> = {};
  for (const [key, rawVal] of Object.entries(input.userOverrides ?? {})) {
    if (rawVal === undefined || rawVal === null) continue;
    const { value: norm, error } = validateAndNormalizeField(key, rawVal, nozzleMm);
    if (error || norm === null) {
      blockingIssues.push({
        code: SUPPORTED_PROCESS_OVERRIDE_KEYS.has(key)
          ? "invalid_process_setting_value"
          : "unsupported_process_setting_key",
        field: key,
        severity: "error",
        message: error || `Invalid override for '${key}'.`,
      });
      continue;
    }
    if (key === "layer_height" || key === "initial_layer_height") {
      overrideLayerReqs[key] = norm;
    }
    let finalVal = norm;
    if (key === "brim_type" && slicerId === "PrusaSlicer" && finalVal === "auto_brim") {
      finalVal = "outer_only";
      warnings.push({
        code: "slicer_brim_normalized",
        field: "brim_type",
        severity: "warning",
        message: "PrusaSlicer does not support 'auto_brim'; normalized to 'outer_only'.",
      });
    }
    apply(key, finalVal, "user_override", "User override", true);
    if (key === "line_width") {
      for (const subLw of UNIFIED_LINE_WIDTH_KEYS) {
        if (subLw !== "line_width" && !(subLw in (input.userOverrides ?? {}))) {
          apply(subLw, finalVal, "user_override", "User override", true);
        }
      }
    }
  }

  // 6. Locked project Z plan
  let zPlanLocked = false;
  let zLayerHeightStr = "";
  let zInitialLayerHeightStr = "";
  if (input.plateZBoundariesUm && input.plateZBoundariesUm.length > 0) {
    const zValidation = validatePlateZBoundariesBasic(input.plateZBoundariesUm);
    if (!zValidation.ok) {
      blockingIssues.push({
        code: "invalid_plate_z_plan",
        field: "layer_height",
        severity: "error",
        message: zValidation.message,
      });
    } else {
      zPlanLocked = true;
      const heights: number[] = [];
      for (let i = 1; i < zValidation.boundariesUm.length; i += 1) {
        heights.push(zValidation.boundariesUm[i] - zValidation.boundariesUm[i - 1]);
      }
      zLayerHeightStr = formatFloat(Math.min(...heights) / 1000);
      zInitialLayerHeightStr = formatFloat(heights[0] / 1000);
    }
  }

  if (zPlanLocked) {
    const zMap: Record<string, string> = {
      layer_height: zLayerHeightStr,
      initial_layer_height: zInitialLayerHeightStr,
    };
    for (const zKey of ["layer_height", "initial_layer_height"] as const) {
      const zVal = zMap[zKey];
      const zFloat = parsePositiveFloat(zVal);
      const hasOverrideReq = zKey in overrideLayerReqs;
      const checkOrigin = hasOverrideReq
        ? "user override"
        : zKey in presetLayerReqs
          ? "process preset"
          : null;
      const checkVal = hasOverrideReq ? overrideLayerReqs[zKey] : presetLayerReqs[zKey];
      if (checkOrigin !== null && checkVal !== undefined) {
        const reqFloat = parsePositiveFloat(checkVal);
        if (zFloat !== null && reqFloat !== null && Math.abs(zFloat - reqFloat) > 1e-6) {
          blockingIssues.push({
            code: "process_layer_height_z_plan_conflict",
            field: zKey,
            severity: "error",
            message: `The ${checkOrigin} requests ${zKey}=${checkVal} mm, which conflicts with the locked plate Z plan (${zVal} mm). Rebuild the plate Z plan or remove the conflicting layer-height override.`,
          });
        }
      }
      apply(zKey, zVal, "project_z_plan", "Locked plate Z plan", true);
    }
  }

  // 6.5 Backing infill density is applied per-object on the 0.2mm coarse backing
  // height-range modifier rather than overriding global sparse_infill_density (100%).
  const backingInfillPct = input.backingInfillDensityPercent ?? 96;
  const hasExplicitBackingOverride =
    input.userOverrides !== undefined &&
    input.userOverrides !== null &&
    input.userOverrides.backing_infill_density !== undefined &&
    input.userOverrides.backing_infill_density !== null;
  if (!hasExplicitBackingOverride && input.enableRelief && backingInfillPct === 96) {
    apply(
      "backing_infill_density",
      "100%",
      "hard_constraint",
      "Relief mode requires 100% backing infill",
      true,
    );
  } else if (!hasExplicitBackingOverride && backingInfillPct !== 96) {
    const clamped = Math.max(5, Math.min(100, Math.round(backingInfillPct)));
    apply(
      "backing_infill_density",
      `${clamped}%`,
      input.enableRelief && clamped === 100 ? "hard_constraint" : "user_override",
      input.enableRelief && clamped === 100
        ? "Relief mode requires 100% backing infill"
        : "Backing infill setting",
      true,
    );
  }
  const resolvedInfillPct = Number.parseInt(String(values.sparse_infill_density ?? "100").replace("%", ""), 10);
  const resolvedBackingInfillPct = Number.parseInt(String(values.backing_infill_density ?? "96").replace("%", ""), 10);
  const effectiveBackingInfillPct = Number.isFinite(resolvedBackingInfillPct) ? resolvedBackingInfillPct : backingInfillPct;
  if ((Number.isFinite(resolvedInfillPct) && resolvedInfillPct < 100) || effectiveBackingInfillPct < 100) {
    const curTop = Number.parseInt(String(values.top_shell_layers ?? "1"), 10);
    if (!Number.isFinite(curTop) || curTop < 1) {
      apply("top_shell_layers", "1", "hard_constraint", "Sparse infill requires >= 1 top shell layer", true);
    }
  }

  // 7. Cross-field hard constraints
  if (input.enableRelief && (effectiveBackingInfillPct < 100 || (Number.isFinite(resolvedInfillPct) && resolvedInfillPct < 100))) {
    blockingIssues.push({
      code: "relief_requires_full_infill",
      field: effectiveBackingInfillPct < 100 ? "backing_infill_density" : "sparse_infill_density",
      severity: "error",
      message: "Relief mode requires 100% backing infill density.",
    });
  }
  if (values.brim_type === "no_brim" && values.brim_width !== "0") {
    warnings.push({
      code: "brim_width_ignored_when_no_brim",
      field: "brim_width",
      severity: "warning",
      message: "Brim width has no effect while brim_type is set to 'no_brim'.",
    });
  }

  const effectiveProcessSettings: Record<string, string> = {};
  for (const key of ORDERED_DISPLAY_KEYS) {
    if (slicerId === "PrusaSlicer" && PRUSA_UNSUPPORTED_PROCESS_KEYS.has(key)) {
      continue;
    }
    effectiveProcessSettings[key] = values[key];
  }
  effectiveProcessSettings.support_line_width = values.line_width;

  const fields: EffectiveParamEntry[] = ORDERED_DISPLAY_KEYS.map((key) => ({
    key,
    value: values[key],
    unit: FIELD_UNITS[key] ?? "",
    source: sources[key],
    source_label: sourceLabels[key],
    overridden_from: overriddenFrom[key] ?? null,
    locked_by_z_plan: zPlanLocked && (key === "layer_height" || key === "initial_layer_height"),
    is_3mf_written: !(slicerId === "PrusaSlicer" && PRUSA_UNSUPPORTED_PROCESS_KEYS.has(key)),
  }));

  return {
    process_preset_id: resolvedPresetId,
    slicer_id: slicerId,
    printer_id: printerId,
    nozzle_size: nozzleStr,
    z_plan_locked: zPlanLocked,
    is_valid: blockingIssues.length === 0,
    fields,
    effective_process_settings: effectiveProcessSettings,
    blocking_issues: blockingIssues,
    warnings,
  };
}

export interface PreExportChecklistItem {
  id: string;
  status: "pass" | "warning" | "error";
  titleKey: string;
  detail: string;
}

export interface PreExportChecklistInput {
  objects: readonly ObjectDocument[];
  plate: PlatePlan;
  effectiveParams: EffectiveExportParamsResponse;
  sourceReady: boolean;
  contentCommitStatus: "idle" | "pending" | "committed" | "unknown" | string;
  plateExportStale: boolean;
  hasFailedObjects?: boolean;
  hasStaleDerivedObjects?: boolean;
}

export function buildPreExportChecklist(input: PreExportChecklistInput): PreExportChecklistItem[] {
  const items: PreExportChecklistItem[] = [];
  const placed = input.objects.filter((obj) => obj.placement === "plate");

  // 1. Placed objects count
  if (placed.length === 0) {
    items.push({
      id: "placed-objects",
      status: "error",
      titleKey: "pre_export_check_objects",
      detail: "0 objects placed on the active build plate.",
    });
  } else {
    items.push({
      id: "placed-objects",
      status: "pass",
      titleKey: "pre_export_check_objects",
      detail: `${placed.length} object(s) ready on plate.`,
    });
  }

  // 2. Plate bounds & overlaps
  const layout = inspectLayout({
    format: "samina-project",
    schemaVersion: 1,
    id: "check",
    name: "check",
    sources: [],
    objects: [...input.objects],
    plate: input.plate,
  });
  if (layout.outsidePlate.length > 0) {
    items.push({
      id: "plate-bounds",
      status: "error",
      titleKey: "pre_export_check_bounds",
      detail: `${layout.outsidePlate.length} object(s) extend outside the build plate.`,
    });
  } else if (layout.overlappingBounds.length > 0) {
    items.push({
      id: "plate-bounds",
      status: "warning",
      titleKey: "pre_export_check_bounds",
      detail: `${layout.overlappingBounds.length} overlapping bounding-box pair(s) detected.`,
    });
  } else {
    items.push({
      id: "plate-bounds",
      status: "pass",
      titleKey: "pre_export_check_bounds",
      detail: `${input.plate.widthMm} × ${input.plate.heightMm} mm`,
    });
  }

  // 3. Material & source readiness
  items.push({
    id: "material-source",
    status: input.sourceReady ? "pass" : "error",
    titleKey: "pre_export_check_materials",
    detail: input.sourceReady
      ? `${input.plate.materialSlots.length || "Configured"} material source ready.`
      : "Select a valid LUT or filament material source before exporting.",
  });

  // 4. Unified Z plan
  if (input.plate.zBoundariesUm.length > 0) {
    const zVal = validatePlateZBoundariesBasic(input.plate.zBoundariesUm);
    items.push({
      id: "z-plan",
      status: zVal.ok ? "pass" : "error",
      titleKey: "pre_export_check_z_plan",
      detail: zVal.ok
        ? `Locked (${zVal.boundariesUm.length - 1} layers, ${(zVal.boundariesUm[zVal.boundariesUm.length - 1] / 1000).toFixed(2)} mm)`
        : zVal.message,
    });
  } else {
    items.push({
      id: "z-plan",
      status: "pass",
      titleKey: "pre_export_check_z_plan",
      detail: "Auto Z plan (shared layer height)",
    });
  }

  // 5. Process preset & hard constraints
  if (input.effectiveParams.blocking_issues.length > 0) {
    items.push({
      id: "process-preset",
      status: "error",
      titleKey: "pre_export_check_preset",
      detail: input.effectiveParams.blocking_issues.map((i) => i.message).join(" "),
    });
  } else if (input.effectiveParams.warnings.length > 0) {
    items.push({
      id: "process-preset",
      status: "warning",
      titleKey: "pre_export_check_preset",
      detail: input.effectiveParams.warnings.map((w) => w.message).join(" "),
    });
  } else {
    items.push({
      id: "process-preset",
      status: "pass",
      titleKey: "pre_export_check_preset",
      detail: `${input.effectiveParams.slicer_id} · ${input.effectiveParams.nozzle_size} mm`,
    });
  }

  // 6. Editor commit barrier & stale cache
  if (input.contentCommitStatus === "unknown" || input.contentCommitStatus === "pending") {
    items.push({
      id: "editor-sync",
      status: "error",
      titleKey: "pre_export_check_editor_sync",
      detail: "Pending or unknown editor commit must be reconciled before export.",
    });
  } else if (input.hasFailedObjects) {
    items.push({
      id: "editor-sync",
      status: "error",
      titleKey: "pre_export_check_editor_sync",
      detail: "One or more placed objects have failed derived results.",
    });
  } else if (input.plateExportStale || input.hasStaleDerivedObjects) {
    items.push({
      id: "editor-sync",
      status: "warning",
      titleKey: "pre_export_check_editor_sync",
      detail: "Project changed since last export; a fresh snapshot will be generated.",
    });
  } else {
    items.push({
      id: "editor-sync",
      status: "pass",
      titleKey: "pre_export_check_editor_sync",
      detail: "All edits confirmed.",
    });
  }

  return items;
}
