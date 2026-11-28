"""Single-source effective export parameter resolver for Samina Studio (P10 / A12).

Implements the strict precedence order defined in ``plan.md §14.2``:
    hard constraints (validation/blocking) ->
    project Z plan & explicit geometry params ->
    user overrides ->
    process / filament / device preset defaults ->
    engine defaults.

Both the UI "Effective Parameters & Sources" table and the 3MF export pipeline
consume this exact resolver so the displayed values match the 3MF-written
``project_settings`` fields 1-to-1.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Mapping, Sequence

from config import PrinterConfig, format_native_nozzle_size, normalize_slicer_software_id
from core.errors import CoreValidationError
from core.machine_process_overlay import (
    PROTECTED_LUMINA_PROCESS_SETTINGS,
    _PROTECTED_LINE_WIDTH_KEYS,
    resolve_lumina_line_width_mm,
)
from core.plate_z_plan import PlateZPlanError, plate_z_process_settings, validate_plate_z_boundaries

ParamSourceKind = Literal[
    "engine_default",
    "device_preset",
    "filament_preset",
    "process_preset",
    "user_override",
    "project_z_plan",
    "hard_constraint",
]

BUILTIN_PROCESS_PRESET_STANDARD_ID = "builtin-process-standard"
BUILTIN_PROCESS_PRESET_PRECISION_ID = "builtin-process-precision-slow"
BUILTIN_PROCESS_PRESET_DRAFT_ID = "builtin-process-draft-fast"


@dataclass(frozen=True)
class BuiltinProcessPreset:
    id: str
    version: int
    name_zh: str
    name_en: str
    description_zh: str
    description_en: str
    readonly: bool
    settings: Mapping[str, str]


BUILTIN_PROCESS_PRESETS: tuple[BuiltinProcessPreset, ...] = (
    BuiltinProcessPreset(
        id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
        version=2,
        name_zh="Lumina 标准工艺（内置）",
        name_en="Lumina Standard (Built-in)",
        description_zh="Lumina 推荐的默认速度、首层流量与 Arachne 线宽配置，适合绝大多数全彩平面作品。",
        description_en="Lumina default speed, first-layer flow ratio, and Arachne bead width for everyday full-color prints.",
        readonly=True,
        settings={
            "initial_layer_speed": "50",
            "initial_layer_infill_speed": "105",
            "outer_wall_speed": "200",
            "inner_wall_speed": "300",
            "internal_solid_infill_speed": "250",
            "sparse_infill_speed": "300",
            "travel_speed": "150",
            "initial_layer_flow_ratio": "1",
            "wall_generator": "arachne",
            "min_bead_width": "85%",
            "min_feature_size": "25%",
            "elefant_foot_compensation": "0",
        },
    ),
    BuiltinProcessPreset(
        id=BUILTIN_PROCESS_PRESET_PRECISION_ID,
        version=2,
        name_zh="精细慢打（内置）",
        name_en="Precision Slow (Built-in)",
        description_zh="降低首层与各层打印速度、微增首层流量并收紧 Arachne 最小线宽，适合细腻人物、小字与高密矢量稿。",
        description_en="Reduced first-layer and print speeds, slight first-layer flow boost, and tighter Arachne min bead width for fine detail/SVG.",
        readonly=True,
        settings={
            "initial_layer_speed": "30",
            "initial_layer_infill_speed": "60",
            "outer_wall_speed": "100",
            "inner_wall_speed": "150",
            "internal_solid_infill_speed": "120",
            "sparse_infill_speed": "150",
            "travel_speed": "100",
            "initial_layer_flow_ratio": "1.02",
            "wall_generator": "arachne",
            "min_bead_width": "65%",
            "min_feature_size": "15%",
            "elefant_foot_compensation": "0.08",
        },
    ),
    BuiltinProcessPreset(
        id=BUILTIN_PROCESS_PRESET_DRAFT_ID,
        version=2,
        name_zh="快速打样（内置）",
        name_en="Fast Draft (Built-in)",
        description_zh="提升打印与空驶速度，保持 Lumina 固定层高与壳体基准不变，用于快速试色打样。",
        description_en="Higher print and travel speeds while keeping Lumina fixed layer/shell invariants for rapid color proof prints.",
        readonly=True,
        settings={
            "initial_layer_speed": "60",
            "initial_layer_infill_speed": "120",
            "outer_wall_speed": "260",
            "inner_wall_speed": "360",
            "internal_solid_infill_speed": "300",
            "sparse_infill_speed": "360",
            "travel_speed": "220",
            "initial_layer_flow_ratio": "1",
            "wall_generator": "arachne",
            "min_bead_width": "85%",
            "min_feature_size": "25%",
            "elefant_foot_compensation": "0",
        },
    ),
)

BUILTIN_PROCESS_PRESET_MAP: dict[str, BuiltinProcessPreset] = {
    preset.id: preset for preset in BUILTIN_PROCESS_PRESETS
}

# Primary Lumina process defaults for speed, first-layer flow, and Arachne width.
_LUMINA_TUNABLE_DEFAULTS: dict[str, str] = {
    "initial_layer_speed": "50",
    "initial_layer_infill_speed": "105",
    "outer_wall_speed": "200",
    "inner_wall_speed": "300",
    "internal_solid_infill_speed": "250",
    "sparse_infill_speed": "300",
    "travel_speed": "150",
    "initial_layer_flow_ratio": "1",
    "wall_generator": "arachne",
    "min_bead_width": "85%",
    "min_feature_size": "25%",
    "elefant_foot_compensation": "0",
}

_PRUSA_UNSUPPORTED_PROCESS_KEYS: frozenset[str] = frozenset(
    {"initial_layer_infill_speed", "initial_layer_flow_ratio"}
)

_SPEED_KEYS: frozenset[str] = frozenset(
    {
        "initial_layer_speed",
        "initial_layer_infill_speed",
        "outer_wall_speed",
        "inner_wall_speed",
        "internal_solid_infill_speed",
        "sparse_infill_speed",
        "travel_speed",
    }
)

SUPPORTED_PROCESS_OVERRIDE_KEYS: frozenset[str] = frozenset(
    {
        # Primary Lumina process preset parameters (speeds, flow ratio, Arachne)
        "initial_layer_speed",
        "initial_layer_infill_speed",
        "outer_wall_speed",
        "inner_wall_speed",
        "internal_solid_infill_speed",
        "sparse_infill_speed",
        "travel_speed",
        "initial_layer_flow_ratio",
        "wall_generator",
        "min_bead_width",
        "min_feature_size",
        "elefant_foot_compensation",
        # Lumina baseline invariants (still validated if explicitly supplied by legacy presets/tests)
        "layer_height",
        "initial_layer_height",
        "line_width",
        "wall_loops",
        "sparse_infill_density",
        "sparse_infill_pattern",
        "brim_type",
        "brim_width",
        "enable_support",
        "skirt_loops",
        "top_shell_layers",
        "bottom_shell_layers",
        "bottom_surface_pattern",
    }
)

_ALLOWED_ENUMS: dict[str, frozenset[str]] = {
    "wall_generator": frozenset({"arachne", "classic"}),
    "sparse_infill_pattern": frozenset(
        {"zig-zag", "alignedrectilinear", "line", "grid", "gyroid", "concentric", "cubic", "honeycomb"}
    ),
    "brim_type": frozenset({"auto_brim", "outer_only", "no_brim", "outer_and_inner"}),
    "enable_support": frozenset({"0", "1"}),
    "bottom_surface_pattern": frozenset({"monotonicline", "monotonic", "concentric", "alignedrectilinear"}),
}

_FIELD_UNITS: dict[str, str] = {
    "initial_layer_speed": "mm/s",
    "initial_layer_infill_speed": "mm/s",
    "outer_wall_speed": "mm/s",
    "inner_wall_speed": "mm/s",
    "internal_solid_infill_speed": "mm/s",
    "sparse_infill_speed": "mm/s",
    "travel_speed": "mm/s",
    "initial_layer_flow_ratio": "",
    "min_bead_width": "%",
    "min_feature_size": "%",
    "elefant_foot_compensation": "mm",
    "layer_height": "mm",
    "initial_layer_height": "mm",
    "line_width": "mm",
    "brim_width": "mm",
    "sparse_infill_density": "%",
}

_ORDERED_DISPLAY_KEYS: tuple[str, ...] = (
    # Lumina tunable process parameters first
    "initial_layer_speed",
    "initial_layer_infill_speed",
    "outer_wall_speed",
    "inner_wall_speed",
    "internal_solid_infill_speed",
    "sparse_infill_speed",
    "travel_speed",
    "initial_layer_flow_ratio",
    "wall_generator",
    "min_bead_width",
    "min_feature_size",
    "elefant_foot_compensation",
    # Lumina fixed baseline invariants (read-only reference in UI)
    "layer_height",
    "initial_layer_height",
    "line_width",
    "wall_loops",
    "sparse_infill_density",
    "sparse_infill_pattern",
    "brim_type",
    "brim_width",
    "skirt_loops",
    "top_shell_layers",
    "bottom_shell_layers",
    "bottom_surface_pattern",
    "enable_support",
)


@dataclass(frozen=True)
class EffectiveParamIssue:
    code: str
    field: str | None
    severity: Literal["error", "warning"]
    message: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "field": self.field,
            "severity": self.severity,
            "message": self.message,
        }


@dataclass(frozen=True)
class EffectiveParamEntry:
    key: str
    value: str
    unit: str
    source: ParamSourceKind
    source_label: str
    overridden_from: str | None = None
    locked_by_z_plan: bool = False
    is_3mf_written: bool = True

    def to_dict(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "value": self.value,
            "unit": self.unit,
            "source": self.source,
            "source_label": self.source_label,
            "overridden_from": self.overridden_from,
            "locked_by_z_plan": self.locked_by_z_plan,
            "is_3mf_written": self.is_3mf_written,
        }


@dataclass(frozen=True)
class EffectiveExportParamsResult:
    process_preset_id: str
    slicer_id: str
    printer_id: str
    nozzle_size: str
    z_plan_locked: bool
    fields: tuple[EffectiveParamEntry, ...]
    effective_process_settings: dict[str, str]
    blocking_issues: tuple[EffectiveParamIssue, ...] = field(default_factory=tuple)
    warnings: tuple[EffectiveParamIssue, ...] = field(default_factory=tuple)

    @property
    def is_valid(self) -> bool:
        return len(self.blocking_issues) == 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "process_preset_id": self.process_preset_id,
            "slicer_id": self.slicer_id,
            "printer_id": self.printer_id,
            "nozzle_size": self.nozzle_size,
            "z_plan_locked": self.z_plan_locked,
            "is_valid": self.is_valid,
            "fields": [entry.to_dict() for entry in self.fields],
            "effective_process_settings": dict(self.effective_process_settings),
            "blocking_issues": [issue.to_dict() for issue in self.blocking_issues],
            "warnings": [issue.to_dict() for issue in self.warnings],
        }


class EffectiveExportParamsError(CoreValidationError, ValueError):
    """Raised when resolved export parameters violate a hard constraint."""

    def __init__(self, detail: str, issues: Sequence[EffectiveParamIssue] = ()):
        CoreValidationError.__init__(self, detail)
        self.error_type = "effective_export_params_error"
        self.issues = tuple(issues)


def _format_float(value: float) -> str:
    return f"{value:.4f}".rstrip("0").rstrip(".")


def _parse_positive_float(raw: object) -> float | None:
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if not (value > 0.0) or value != value or value == float("inf"):
        return None
    return value


def _parse_non_negative_float(raw: object) -> float | None:
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if value < 0.0 or value != value or value == float("inf"):
        return None
    return value


def _parse_int_in_range(raw: object, low: int, high: int) -> int | None:
    text = str(raw).strip()
    if not text or (text[0] == "-" and not text[1:].isdigit()) or (text[0] != "-" and not text.isdigit()):
        return None
    val = int(text)
    if val < low or val > high:
        return None
    return val


def _normalize_infill_density(raw: object) -> str | None:
    text = str(raw).strip()
    if text.endswith("%"):
        text = text[:-1].strip()
    val = _parse_positive_float(text)
    if val is None or val < 5.0 or val > 100.0:
        return None
    return f"{int(round(val))}%" if abs(val - round(val)) < 1e-6 else f"{_format_float(val)}%"


def _validate_and_normalize_field(
    key: str,
    raw_value: object,
    *,
    nozzle_mm: float,
) -> tuple[str | None, str | None]:
    """Return ``(normalized_value, error_message)`` for one process setting."""
    if key not in SUPPORTED_PROCESS_OVERRIDE_KEYS:
        return None, f"Unsupported process setting key '{key}'."
    if raw_value is None or isinstance(raw_value, (dict, list, tuple, bool)):
        return None, f"Invalid value type for process setting '{key}'."
    text = str(raw_value).strip()
    if not text:
        return None, f"Empty value for process setting '{key}'."

    if key in _ALLOWED_ENUMS:
        if text not in _ALLOWED_ENUMS[key]:
            allowed = ", ".join(sorted(_ALLOWED_ENUMS[key]))
            return None, f"Invalid value '{text}' for '{key}'; allowed: {allowed}."
        return text, None

    if key in ("layer_height", "initial_layer_height"):
        val = _parse_positive_float(text)
        max_h = round(nozzle_mm * 0.75, 4)
        if val is None or val < 0.04 - 1e-9 or val > max_h + 1e-9:
            return (
                None,
                f"'{key}'={text} mm is outside the valid range [0.04, {max_h:g}] mm for a {nozzle_mm:g} mm nozzle.",
            )
        return _format_float(val), None

    if key == "line_width":
        val = _parse_positive_float(text)
        min_w = round(nozzle_mm * 0.5, 4)
        max_w = round(nozzle_mm * 2.0, 4)
        if val is None or val < min_w - 1e-9 or val > max_w + 1e-9:
            return (
                None,
                f"'line_width'={text} mm is outside [{min_w:g}, {max_w:g}] mm for a {nozzle_mm:g} mm nozzle.",
            )
        return _format_float(val), None

    if key == "wall_loops":
        val = _parse_int_in_range(text, 1, 10)
        if val is None:
            return None, f"'wall_loops' must be an integer between 1 and 10 (got '{text}')."
        return str(val), None

    if key in ("skirt_loops", "top_shell_layers", "bottom_shell_layers"):
        val = _parse_int_in_range(text, 0, 10)
        if val is None:
            return None, f"'{key}' must be an integer between 0 and 10 (got '{text}')."
        return str(val), None

    if key in _SPEED_KEYS:
        val = _parse_positive_float(text)
        min_s, max_s = (20.0, 600.0) if key == "travel_speed" else (5.0, 600.0)
        if val is None or val < min_s or val > max_s:
            return None, f"'{key}' must be between {int(min_s)} and {int(max_s)} mm/s (got '{text}')."
        return _format_float(val), None

    if key == "initial_layer_flow_ratio":
        val = _parse_positive_float(text)
        if val is None or val < 0.5 or val > 1.5:
            return None, f"'initial_layer_flow_ratio' must be between 0.5 and 1.5 (got '{text}')."
        return _format_float(val), None

    if key in ("min_bead_width", "min_feature_size"):
        cleaned = text[:-1].strip() if text.endswith("%") else text
        val = _parse_positive_float(cleaned)
        min_p = 20.0 if key == "min_bead_width" else 5.0
        if val is None or val < min_p or val > 100.0:
            return None, f"'{key}' must be between {int(min_p)}% and 100% (got '{text}')."
        return (
            f"{int(round(val))}%" if abs(val - round(val)) < 1e-6 else f"{_format_float(val)}%"
        ), None

    if key == "brim_width":
        val = _parse_non_negative_float(text)
        if val is None or val > 30.0:
            return None, f"'brim_width' must be between 0 and 30 mm (got '{text}')."
        return _format_float(val), None

    if key == "elefant_foot_compensation":
        val = _parse_non_negative_float(text)
        if val is None or val > 1.0:
            return None, f"'elefant_foot_compensation' must be between 0 and 1.0 mm (got '{text}')."
        return _format_float(val), None

    if key == "sparse_infill_density":
        normalized = _normalize_infill_density(text)
        if normalized is None:
            return None, f"'sparse_infill_density' must be between 5% and 100% (got '{text}')."
        return normalized, None

    return text, None


def list_builtin_process_presets() -> list[dict[str, Any]]:
    """Return serializable metadata for all built-in read-only process presets."""
    return [
        {
            "id": preset.id,
            "version": preset.version,
            "name_zh": preset.name_zh,
            "name_en": preset.name_en,
            "description_zh": preset.description_zh,
            "description_en": preset.description_en,
            "readonly": preset.readonly,
            "settings": dict(preset.settings),
        }
        for preset in BUILTIN_PROCESS_PRESETS
    ]


def resolve_effective_export_params(
    *,
    printer_id: str = "bambu-h2d",
    slicer_id: str = "BambuStudio",
    nozzle_size: object = "0.4",
    process_preset_id: str | None = None,
    process_preset_settings: Mapping[str, object] | None = None,
    process_preset_name: str | None = None,
    user_overrides: Mapping[str, object] | None = None,
    calibrated_layer_height_mm: float | None = None,
    plate_z_boundaries_um: Sequence[int] | None = None,
    enable_relief: bool = False,
    backing_infill_density_percent: int = 100,
    strict: bool = False,
) -> EffectiveExportParamsResult:
    """Resolve effective export parameters and per-field provenance.

    Precedence (lowest -> highest):
      1. Engine defaults (``PROTECTED_LUMINA_PROCESS_SETTINGS``)
      2. Device preset defaults (nozzle-derived line width, slicer brim compatibility)
      3. Filament / calibration defaults (calibrated optical layer height)
      4. Selected process preset (built-in or user custom preset)
      5. Explicit user overrides
      6. Locked project Z plan (``plate_z_boundaries_um``) — conflicts with
         preset/override layer heights are surfaced as blocking hard constraints
         rather than silently overriding the Z plan.
    """
    slicer_id = normalize_slicer_software_id(slicer_id)
    nozzle_str = format_native_nozzle_size(nozzle_size) or "0.4"
    try:
        nozzle_mm = float(nozzle_str)
    except (TypeError, ValueError):
        nozzle_mm = 0.4
    if nozzle_mm <= 0.0:
        nozzle_mm = 0.4

    blocking_issues: list[EffectiveParamIssue] = []
    warnings: list[EffectiveParamIssue] = []

    resolved_preset_id = (process_preset_id or "").strip() or BUILTIN_PROCESS_PRESET_STANDARD_ID
    builtin_preset = BUILTIN_PROCESS_PRESET_MAP.get(resolved_preset_id)
    effective_preset_label = process_preset_name or (
        builtin_preset.name_zh if builtin_preset is not None else resolved_preset_id
    )

    if builtin_preset is not None:
        preset_map: Mapping[str, object] = builtin_preset.settings
    elif process_preset_settings is not None:
        preset_map = process_preset_settings
    elif process_preset_id and process_preset_id.strip():
        blocking_issues.append(
            EffectiveParamIssue(
                code="unknown_process_preset",
                field="process_preset_id",
                severity="error",
                message=f"Unknown process preset '{resolved_preset_id}' without explicit settings payload.",
            )
        )
        preset_map = {}
    else:
        preset_map = BUILTIN_PROCESS_PRESET_MAP[BUILTIN_PROCESS_PRESET_STANDARD_ID].settings

    # Track (value, source, source_label, previous_value_if_overridden)
    values: dict[str, str] = {}
    sources: dict[str, ParamSourceKind] = {}
    source_labels: dict[str, str] = {}
    overridden_from: dict[str, str | None] = {}

    def _apply(
        key: str,
        value: str,
        source: ParamSourceKind,
        label: str,
        *,
        record_override: bool = True,
    ) -> None:
        prev = values.get(key)
        if record_override and prev is not None and prev != value:
            overridden_from[key] = prev
        elif key not in overridden_from:
            overridden_from[key] = None
        values[key] = value
        sources[key] = source
        source_labels[key] = label

    # 1. Engine defaults
    default_layer_h = _format_float(float(PrinterConfig.LAYER_HEIGHT))
    for key in _ORDERED_DISPLAY_KEYS:
        if key == "line_width":
            continue
        raw_default = PROTECTED_LUMINA_PROCESS_SETTINGS.get(key)
        if raw_default is None:
            raw_default = _LUMINA_TUNABLE_DEFAULTS.get(key)
        if raw_default is not None:
            _apply(key, str(raw_default), "engine_default", "Engine default", record_override=False)
    _apply("layer_height", default_layer_h, "engine_default", "Engine default", record_override=False)
    _apply("initial_layer_height", default_layer_h, "engine_default", "Engine default", record_override=False)

    # 2. Device preset defaults (nozzle line width + slicer-compatible brim default)
    device_line_width = resolve_lumina_line_width_mm(nozzle_str)
    _apply("line_width", device_line_width, "device_preset", f"Nozzle {nozzle_str} mm", record_override=False)
    if slicer_id == "PrusaSlicer":
        _apply("brim_type", "outer_only", "device_preset", "PrusaSlicer", record_override=True)

    # 3. Filament / calibration defaults
    if calibrated_layer_height_mm is not None:
        cal_val = _parse_positive_float(calibrated_layer_height_mm)
        if cal_val is not None:
            cal_str = _format_float(cal_val)
            _apply("layer_height", cal_str, "filament_preset", "Calibrated filament/LUT", record_override=True)
            _apply("initial_layer_height", cal_str, "filament_preset", "Calibrated filament/LUT", record_override=True)

    # 4. Process preset
    preset_requested_layer_fields: dict[str, str] = {}
    for key, raw_val in preset_map.items():
        if raw_val is None:
            continue
        norm, err = _validate_and_normalize_field(key, raw_val, nozzle_mm=nozzle_mm)
        if err is not None or norm is None:
            blocking_issues.append(
                EffectiveParamIssue(
                    code="invalid_process_setting_value",
                    field=key,
                    severity="error",
                    message=err or f"Invalid value for '{key}'.",
                )
            )
            continue
        if key in ("layer_height", "initial_layer_height"):
            preset_requested_layer_fields[key] = norm
        if key == "brim_type" and slicer_id == "PrusaSlicer" and norm == "auto_brim":
            norm = "outer_only"
            warnings.append(
                EffectiveParamIssue(
                    code="slicer_brim_normalized",
                    field="brim_type",
                    severity="warning",
                    message="PrusaSlicer does not support 'auto_brim'; normalized to 'outer_only'.",
                )
            )
        if values.get(key) != norm or resolved_preset_id != BUILTIN_PROCESS_PRESET_STANDARD_ID:
            _apply(key, norm, "process_preset", effective_preset_label, record_override=True)

    # 5. Explicit user overrides
    override_requested_layer_fields: dict[str, str] = {}
    for key, raw_val in (user_overrides or {}).items():
        if raw_val is None:
            continue
        norm, err = _validate_and_normalize_field(key, raw_val, nozzle_mm=nozzle_mm)
        if err is not None or norm is None:
            blocking_issues.append(
                EffectiveParamIssue(
                    code=(
                        "unsupported_process_setting_key"
                        if key not in SUPPORTED_PROCESS_OVERRIDE_KEYS
                        else "invalid_process_setting_value"
                    ),
                    field=key,
                    severity="error",
                    message=err or f"Invalid override for '{key}'.",
                )
            )
            continue
        if key in ("layer_height", "initial_layer_height"):
            override_requested_layer_fields[key] = norm
        if key == "brim_type" and slicer_id == "PrusaSlicer" and norm == "auto_brim":
            norm = "outer_only"
            warnings.append(
                EffectiveParamIssue(
                    code="slicer_brim_normalized",
                    field="brim_type",
                    severity="warning",
                    message="PrusaSlicer does not support 'auto_brim'; normalized to 'outer_only'.",
                )
            )
        _apply(key, norm, "user_override", "User override", record_override=True)

    # 6. Locked project Z plan (highest priority; NEVER silently overridden by process preset)
    z_plan_locked = False
    z_plan_settings: dict[str, str] = {}
    if plate_z_boundaries_um is not None and len(plate_z_boundaries_um) > 0:
        try:
            validated_z = validate_plate_z_boundaries(plate_z_boundaries_um)
            z_plan_settings = plate_z_process_settings(validated_z)
            z_plan_locked = True
        except PlateZPlanError as exc:
            blocking_issues.append(
                EffectiveParamIssue(
                    code="invalid_plate_z_plan",
                    field="layer_height",
                    severity="error",
                    message=str(exc),
                )
            )

    if z_plan_locked:
        for z_key in ("layer_height", "initial_layer_height"):
            z_val = z_plan_settings[z_key]
            z_float = _parse_positive_float(z_val)
            # Check post-override effective request against locked Z plan:
            # if user_overrides explicitly resolved z_key, evaluate user_overrides;
            # otherwise evaluate the process preset's request.
            if z_key in override_requested_layer_fields:
                check_origin, check_val = "user override", override_requested_layer_fields[z_key]
            elif z_key in preset_requested_layer_fields:
                check_origin, check_val = "process preset", preset_requested_layer_fields[z_key]
            else:
                check_origin, check_val = None, None
            if check_origin is not None and check_val is not None:
                req_float = _parse_positive_float(check_val)
                if (
                    z_float is not None
                    and req_float is not None
                    and abs(z_float - req_float) > 1e-6
                ):
                    blocking_issues.append(
                        EffectiveParamIssue(
                            code="process_layer_height_z_plan_conflict",
                            field=z_key,
                            severity="error",
                            message=(
                                f"The {check_origin} requests {z_key}={check_val} mm, "
                                f"which conflicts with the locked plate Z plan ({z_val} mm). "
                                "Rebuild the plate Z plan or remove the conflicting layer-height override."
                            ),
                        )
                    )
            _apply(z_key, z_val, "project_z_plan", "Locked plate Z plan", record_override=True)

    # 6.5 Dedicated backing infill density (< 100%) owns sparse_infill_density and requires >= 1 top shell
    if backing_infill_density_percent < 100:
        _apply(
            "sparse_infill_density",
            f"{int(backing_infill_density_percent)}%",
            "user_override",
            "Backing infill density",
            record_override=True,
        )
    try:
        resolved_infill_num: int | None = int(
            round(float(values.get("sparse_infill_density", "100%").strip().rstrip("%")))
        )
    except (TypeError, ValueError):
        resolved_infill_num = None
    if resolved_infill_num is not None and resolved_infill_num < 100:
        try:
            cur_top = int(values.get("top_shell_layers", "0"))
        except ValueError:
            cur_top = 0
        if cur_top < 1:
            _apply(
                "top_shell_layers",
                "1",
                "hard_constraint",
                "Sparse infill requires >= 1 top shell layer",
                record_override=True,
            )

    # 7. Cross-field hard constraints
    if enable_relief and (
        backing_infill_density_percent < 100
        or (resolved_infill_num is not None and resolved_infill_num < 100)
    ):
        blocking_issues.append(
            EffectiveParamIssue(
                code="relief_requires_full_infill",
                field="sparse_infill_density",
                severity="error",
                message="Relief mode requires 100% backing infill density.",
            )
        )

    if values.get("brim_type") == "no_brim" and values.get("brim_width", "0") != "0":
        warnings.append(
            EffectiveParamIssue(
                code="brim_width_ignored_when_no_brim",
                field="brim_width",
                severity="warning",
                message="Brim width has no effect while brim_type is set to 'no_brim'.",
            )
        )

    # Build the exact process settings dictionary consumed by Slicer3MFWriter / FatCat.
    effective_process_settings: dict[str, str] = {}
    for key in _ORDERED_DISPLAY_KEYS:
        if slicer_id == "PrusaSlicer" and key in _PRUSA_UNSUPPORTED_PROCESS_KEYS:
            continue
        if key == "line_width":
            lw = values["line_width"]
            for lw_key in _PROTECTED_LINE_WIDTH_KEYS:
                effective_process_settings[lw_key] = lw
            effective_process_settings["initial_layer_line_width"] = lw
        else:
            effective_process_settings[key] = values[key]

    entries = tuple(
        EffectiveParamEntry(
            key=key,
            value=values[key],
            unit=_FIELD_UNITS.get(key, ""),
            source=sources[key],
            source_label=source_labels[key],
            overridden_from=overridden_from.get(key),
            locked_by_z_plan=z_plan_locked and key in ("layer_height", "initial_layer_height"),
            is_3mf_written=not (slicer_id == "PrusaSlicer" and key in _PRUSA_UNSUPPORTED_PROCESS_KEYS),
        )
        for key in _ORDERED_DISPLAY_KEYS
    )

    result = EffectiveExportParamsResult(
        process_preset_id=resolved_preset_id,
        slicer_id=slicer_id,
        printer_id=printer_id,
        nozzle_size=nozzle_str,
        z_plan_locked=z_plan_locked,
        fields=entries,
        effective_process_settings=effective_process_settings,
        blocking_issues=tuple(blocking_issues),
        warnings=tuple(warnings),
    )

    if strict and not result.is_valid:
        raise EffectiveExportParamsError(
            "; ".join(issue.message for issue in result.blocking_issues),
            issues=result.blocking_issues,
        )

    return result
