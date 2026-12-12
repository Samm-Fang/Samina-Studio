"""Unit and 3MF readback parity tests for effective export parameters (P10 / A12)."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import pytest
import trimesh

from api.routers.converter.presets import (
    EffectiveExportParamsRequest,
    get_builtin_process_presets,
    post_effective_export_params,
)
from api.schemas.converter import ConvertGenerateRequest, PlateGenerateRequest, PlateObjectPlacement
from core.effective_export_params import (
    BACKING_RANGE_PROCESS_KEY_SET,
    BUILTIN_PROCESS_PRESET_DRAFT_ID,
    BUILTIN_PROCESS_PRESET_PRECISION_ID,
    BUILTIN_PROCESS_PRESET_STANDARD_ID,
    EffectiveExportParamsError,
    resolve_effective_export_params,
)
from utils.slicer_3mf_writer import export_scene_with_slicer_metadata


def _read_project_settings_from_3mf(path: Path) -> dict[str, object]:
    with zipfile.ZipFile(path, "r") as zf:
        raw = zf.read("Metadata/project_settings.config")
    return json.loads(raw.decode("utf-8"))


def _read_layer_config_ranges_from_3mf(path: Path) -> list[dict[str, str]] | None:
    with zipfile.ZipFile(path, "r") as zf:
        if "Metadata/layer_config_ranges.xml" not in zf.namelist():
            return None
        root = ET.fromstring(zf.read("Metadata/layer_config_ranges.xml"))
    return [
        {opt.attrib["opt_key"]: (opt.text or "") for opt in rng.findall("option")}
        for rng in root.findall("./object/range")
    ]


def _make_tiny_scene() -> trimesh.Scene:
    box = trimesh.creation.box(extents=(20.0, 20.0, 0.4))
    box.apply_translation((10.0, 10.0, 0.2))
    scene = trimesh.Scene()
    scene.add_geometry(box, node_name="White", geom_name="White")
    return scene


def test_precedence_and_provenance_layers():
    """Verify engine_default -> device -> filament -> process -> user_override -> project_z_plan."""
    res = resolve_effective_export_params(
        printer_id="bambu-h2d",
        slicer_id="BambuStudio",
        nozzle_size="0.2",
        process_preset_id=BUILTIN_PROCESS_PRESET_PRECISION_ID,
        user_overrides={"travel_speed": "125"},
        calibrated_layer_height_mm=0.08,
        plate_z_boundaries_um=[0, 80, 160, 240, 320, 480],
        strict=True,
    )
    assert res.is_valid
    by_key = {entry.key: entry for entry in res.fields}
    assert by_key["line_width"].value == "0.23"
    assert by_key["line_width"].source == "device_preset"
    assert by_key["outer_wall_line_width"].value == "0.23"
    assert by_key["initial_layer_speed"].value == "50"
    assert by_key["initial_layer_speed"].source == "process_preset"
    assert by_key["outer_wall_speed"].value == "50"
    assert by_key["outer_wall_speed"].source == "process_preset"
    assert by_key["min_bead_width"].value == "65%"
    assert by_key["min_bead_width"].source == "process_preset"
    assert by_key["min_feature_size"].value == "15%"
    assert by_key["initial_layer_flow_ratio"].value == "1.1"
    assert by_key["initial_layer_flow_ratio"].source == "process_preset"
    # Fixed Lumina invariants stay owned by engine_default
    assert by_key["wall_loops"].value == "1"
    assert by_key["wall_loops"].source == "engine_default"
    assert by_key["sparse_infill_pattern"].value == "zig-zag"
    assert by_key["top_surface_pattern"].value == "monotonicline"
    assert by_key["bottom_surface_pattern"].value == "monotonicline"
    assert by_key["internal_solid_infill_pattern"].value == "monotonicline"
    assert by_key["detect_narrow_internal_solid_infill"].value == "0"
    assert by_key["top_shell_thickness"].value == "0"
    assert by_key["top_shell_thickness"].source == "engine_default"
    assert by_key["prime_tower_rib_wall"].value == "0"
    assert by_key["prime_tower_rib_wall"].source == "engine_default"
    assert by_key["resolution"].value == "0.0"
    assert by_key["slice_closing_radius"].value == "0.04"
    assert by_key["travel_speed"].value == "125"
    assert by_key["travel_speed"].source == "user_override"
    assert by_key["travel_speed"].overridden_from == "500"
    assert by_key["layer_height"].value == "0.08"
    assert by_key["layer_height"].source == "project_z_plan"
    assert by_key["layer_height"].locked_by_z_plan is True
    assert by_key["initial_layer_height"].value == "0.08"
    assert by_key["initial_layer_height"].locked_by_z_plan is True


def test_locked_z_plan_blocks_conflicting_process_layer_height():
    """A process preset or user override must NEVER silently overwrite a locked plate Z plan."""
    res = resolve_effective_export_params(
        nozzle_size="0.4",
        process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
        user_overrides={"layer_height": "0.16"},
        plate_z_boundaries_um=[0, 80, 160, 240, 440, 640],
        strict=False,
    )
    assert not res.is_valid
    codes = [issue.code for issue in res.blocking_issues]
    assert "process_layer_height_z_plan_conflict" in codes
    # Effective value still preserves locked Z plan, never silently replaced by 0.16
    assert res.effective_process_settings["layer_height"] == "0.08"

    with pytest.raises(EffectiveExportParamsError):
        resolve_effective_export_params(
            nozzle_size="0.4",
            user_overrides={"layer_height": "0.16"},
            plate_z_boundaries_um=[0, 80, 160, 240, 440, 640],
            strict=True,
        )


def test_invalid_keys_and_out_of_range_values_are_blocked():
    res = resolve_effective_export_params(
        nozzle_size="0.4",
        user_overrides={"unknown_slicer_hack": "999", "wall_loops": "0", "travel_speed": "-10"},
        strict=False,
    )
    assert not res.is_valid
    codes = {issue.code for issue in res.blocking_issues}
    assert "unsupported_process_setting_key" in codes
    assert "invalid_process_setting_value" in codes


def test_prusa_slicer_normalizes_auto_brim_with_warning():
    res = resolve_effective_export_params(
        printer_id="prusa-mk4",
        slicer_id="PrusaSlicer",
        nozzle_size="0.4",
        process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
        user_overrides={"brim_type": "auto_brim"},
        strict=True,
    )
    assert res.is_valid
    assert res.effective_process_settings["brim_type"] == "outer_only"
    assert "initial_layer_infill_speed" not in res.effective_process_settings
    assert "initial_layer_flow_ratio" not in res.effective_process_settings
    assert any(w.code == "slicer_brim_normalized" for w in res.warnings)


def test_schema_validation_blocks_conflicting_process_override():
    with pytest.raises(ValueError, match="conflicts with the locked plate Z plan"):
        ConvertGenerateRequest(
            lut_name="test.npy",
            target_width_mm=40.0,
            plate_z_boundaries_um=(0, 80, 160, 240, 440),
            process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
            process_settings_overrides={"layer_height": "0.2"},
        )


def test_api_endpoints_return_builtin_presets_and_effective_params():
    presets_resp = get_builtin_process_presets()
    assert presets_resp["status"] == "ok"
    ids = {p["id"] for p in presets_resp["presets"]}
    assert {
        BUILTIN_PROCESS_PRESET_STANDARD_ID,
        BUILTIN_PROCESS_PRESET_PRECISION_ID,
        BUILTIN_PROCESS_PRESET_DRAFT_ID,
    }.issubset(ids)

    resolved_resp = post_effective_export_params(
        EffectiveExportParamsRequest(
            printer_id="bambu-h2d",
            slicer="BambuStudio",
            nozzle_size="0.4",
            process_preset_id=BUILTIN_PROCESS_PRESET_DRAFT_ID,
            user_overrides={"initial_layer_speed": "35", "min_bead_width": "70"},
        )
    )
    assert resolved_resp["status"] == "ok"
    assert resolved_resp["is_valid"] is True
    assert resolved_resp["effective_process_settings"]["initial_layer_speed"] == "35"
    assert resolved_resp["effective_process_settings"]["min_bead_width"] == "70%"
    assert resolved_resp["effective_process_settings"]["travel_speed"] == "500"
    assert resolved_resp["effective_process_settings"]["outer_wall_speed"] == "150"
    assert resolved_resp["effective_process_settings"]["inner_wall_speed"] == "220"
    assert resolved_resp["effective_process_settings"]["top_surface_speed"] == "200"
    assert resolved_resp["effective_process_settings"]["wall_generator"] == "arachne"


def test_a12_two_distinct_process_presets_3mf_readback_parity(tmp_path: Path):
    """A12: Two distinct process presets produce visibly distinct 3MF project_settings matching the resolver 1:1."""
    scene = _make_tiny_scene()
    presets_to_test = [
        (BUILTIN_PROCESS_PRESET_PRECISION_ID, {"travel_speed": "95"}),
        (BUILTIN_PROCESS_PRESET_DRAFT_ID, None),
    ]
    readbacks: list[dict[str, object]] = []
    resolved_list = []

    for idx, (preset_id, overrides) in enumerate(presets_to_test):
        resolved = resolve_effective_export_params(
            printer_id="bambu-h2d",
            slicer_id="BambuStudio",
            nozzle_size="0.4",
            process_preset_id=preset_id,
            user_overrides=overrides,
            calibrated_layer_height_mm=0.08,
            strict=True,
        )
        out_path = tmp_path / f"a12_preset_{idx}.3mf"
        export_scene_with_slicer_metadata(
            scene=scene,
            output_path=str(out_path),
            slot_names=["White"],
            preview_colors={"White": (255, 255, 255)},
            settings=resolved.effective_process_settings,
            color_mode="4-Color (RYBW)",
            printer_id="bambu-h2d",
            slicer="BambuStudio",
            nozzle_size="0.4",
            enable_base_layer_height_modifier=False,
        )
        assert out_path.exists()
        cfg = _read_project_settings_from_3mf(out_path)
        readbacks.append(cfg)
        resolved_list.append(resolved)

        # Every single global resolved display field MUST match the 3MF project_settings readback value!
        # Backing height-range keys live in Metadata/layer_config_ranges.xml rather than global project_settings.config.
        for entry in resolved.fields:
            if entry.key in BACKING_RANGE_PROCESS_KEY_SET:
                assert entry.key not in cfg
                continue
            if entry.key == "initial_layer_height":
                actual = cfg.get("initial_layer_print_height", cfg.get("initial_layer_height"))
            else:
                actual = cfg.get(entry.key)
            if isinstance(actual, list):
                assert actual and all(str(v) == entry.value for v in actual), (
                    f"3MF list field mismatch for {preset_id}.{entry.key}: "
                    f"table={entry.value!r} vs 3mf={actual!r}"
                )
            else:
                assert str(actual) == entry.value, (
                    f"3MF field mismatch for {preset_id}.{entry.key}: "
                    f"table={entry.value!r} vs 3mf={actual!r}"
                )

    def _scalar(val: object) -> str:
        if isinstance(val, list):
            return str(val[0])
        return str(val)

    # Confirm the two presets actually produced different 3MF values on Lumina tunable fields
    assert _scalar(readbacks[0]["initial_layer_speed"]) == "50"
    assert _scalar(readbacks[1]["initial_layer_speed"]) == "50"
    assert _scalar(readbacks[0]["initial_layer_infill_speed"]) == "50"
    assert _scalar(readbacks[1]["initial_layer_infill_speed"]) == "50"
    assert _scalar(readbacks[0]["outer_wall_speed"]) == "50"
    assert _scalar(readbacks[1]["outer_wall_speed"]) == "150"
    assert _scalar(readbacks[0]["inner_wall_speed"]) == "100"
    assert _scalar(readbacks[1]["inner_wall_speed"]) == "220"
    assert _scalar(readbacks[0]["internal_solid_infill_speed"]) == "100"
    assert _scalar(readbacks[1]["internal_solid_infill_speed"]) == "220"
    assert _scalar(readbacks[0]["sparse_infill_speed"]) == "100"
    assert _scalar(readbacks[1]["sparse_infill_speed"]) == "220"
    assert _scalar(readbacks[0]["top_surface_speed"]) == "100"
    assert _scalar(readbacks[1]["top_surface_speed"]) == "200"
    assert _scalar(readbacks[0]["travel_speed"]) == "95"
    assert _scalar(readbacks[1]["travel_speed"]) == "500"
    assert _scalar(readbacks[0]["initial_layer_flow_ratio"]) == "1.1"
    assert _scalar(readbacks[1]["initial_layer_flow_ratio"]) == "1.1"
    assert _scalar(readbacks[0]["min_bead_width"]) == "65%"
    assert _scalar(readbacks[1]["min_bead_width"]) == "75%"
    assert _scalar(readbacks[0]["min_feature_size"]) == "15%"
    assert _scalar(readbacks[1]["min_feature_size"]) == "25%"
    assert _scalar(readbacks[0]["line_width"]) == "0.45"
    assert _scalar(readbacks[0]["outer_wall_line_width"]) == "0.45"
    # Fixed Lumina geometry invariants remain constant across process presets
    assert _scalar(readbacks[0]["wall_loops"]) == "1"
    assert _scalar(readbacks[1]["wall_loops"]) == "1"
    assert _scalar(readbacks[0]["bottom_shell_layers"]) == "1"
    assert _scalar(readbacks[1]["bottom_shell_layers"]) == "1"
    assert _scalar(readbacks[0]["top_shell_layers"]) == "1"
    assert _scalar(readbacks[0]["top_shell_thickness"]) == "0"
    assert _scalar(readbacks[1]["top_shell_thickness"]) == "0"
    assert _scalar(readbacks[0]["prime_tower_rib_wall"]) == "0"
    assert _scalar(readbacks[1]["prime_tower_rib_wall"]) == "0"
    assert _scalar(readbacks[0]["top_solid_infill_flow_ratio"]) == "0.955"
    assert _scalar(readbacks[0]["sparse_infill_density"]) == "100%"
    assert _scalar(readbacks[0]["sparse_infill_pattern"]) == "zig-zag"
    assert _scalar(readbacks[0]["top_surface_pattern"]) == "monotonicline"
    assert _scalar(readbacks[0]["bottom_surface_pattern"]) == "monotonicline"
    assert _scalar(readbacks[0]["internal_solid_infill_pattern"]) == "monotonicline"
    assert _scalar(readbacks[0]["detect_narrow_internal_solid_infill"]) == "0"
    assert _scalar(readbacks[0]["resolution"]) == "0.0"
    assert _scalar(readbacks[0]["slice_closing_radius"]) == "0.04"


def test_p15_nozzle_line_width_scaling_and_independent_outer_wall(tmp_path: Path):
    """P15/A21: 0.4mm -> 0.45mm, other nozzles scale by 1.125; outer_wall_line_width stays independent."""
    expected_by_nozzle = {
        "0.2": "0.23",
        "0.25": "0.28",
        "0.4": "0.45",
        "0.6": "0.68",
        "0.8": "0.9",
    }
    for nozzle, expected_lw in expected_by_nozzle.items():
        res = resolve_effective_export_params(
            printer_id="bambu-h2d",
            slicer_id="BambuStudio",
            nozzle_size=nozzle,
            process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
            strict=True,
        )
        assert res.effective_process_settings["line_width"] == expected_lw
        assert res.effective_process_settings["outer_wall_line_width"] == expected_lw
        assert res.effective_process_settings["initial_layer_line_width"] == expected_lw

    # Unified 6-key line width override keeps outer_wall_line_width independent in 3MF readback
    res_split = resolve_effective_export_params(
        printer_id="bambu-h2d",
        slicer_id="BambuStudio",
        nozzle_size="0.4",
        process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
        user_overrides={
            "line_width": "0.48",
            "outer_wall_line_width": "0.42",
            "inner_wall_speed": "140",
            "sparse_infill_speed": "160",
            "internal_solid_infill_speed": "155",
            "top_surface_speed": "115",
            "min_feature_size": "18%",
        },
        strict=True,
    )
    assert res_split.effective_process_settings["line_width"] == "0.48"
    assert res_split.effective_process_settings["initial_layer_line_width"] == "0.48"
    assert res_split.effective_process_settings["inner_wall_line_width"] == "0.48"
    assert res_split.effective_process_settings["top_surface_line_width"] == "0.48"
    assert res_split.effective_process_settings["sparse_infill_line_width"] == "0.48"
    assert res_split.effective_process_settings["internal_solid_infill_line_width"] == "0.48"
    assert res_split.effective_process_settings["outer_wall_line_width"] == "0.42"

    out_path = tmp_path / "p15_split_overrides.3mf"
    export_scene_with_slicer_metadata(
        scene=_make_tiny_scene(),
        output_path=str(out_path),
        slot_names=["White"],
        preview_colors={"White": (255, 255, 255)},
        settings=res_split.effective_process_settings,
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        enable_base_layer_height_modifier=False,
    )
    cfg = _read_project_settings_from_3mf(out_path)
    assert str(cfg["line_width"]) == "0.48"
    assert str(cfg["initial_layer_line_width"]) == "0.48"
    assert str(cfg["outer_wall_line_width"]) == "0.42"
    assert str(cfg["min_feature_size"]) == "18%"
    assert str(cfg["sparse_infill_pattern"]) == "zig-zag"
    assert str(cfg["internal_solid_infill_pattern"]) == "monotonicline"
    assert str(cfg["detect_narrow_internal_solid_infill"]) == "0"
    assert str(cfg["top_shell_thickness"]) == "0"
    assert str(cfg["prime_tower_rib_wall"]) == "0"
    assert str(cfg["resolution"]) == "0.0"
    assert str(cfg["slice_closing_radius"]) == "0.04"


def test_backing_process_defaults_and_3mf_layer_config_ranges_readback(tmp_path: Path):
    """Backing process preset defaults and height-range XML readback across face orientations."""
    res_default = resolve_effective_export_params(
        printer_id="bambu-h2d",
        slicer_id="BambuStudio",
        nozzle_size="0.4",
        process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
        strict=True,
    )
    eff = res_default.effective_process_settings
    assert eff["backing_outer_wall_speed"] == "200"
    assert eff["backing_infill_speed"] == "300"
    assert eff["backing_infill_density"] == "96%"
    assert eff["backing_infill_pattern"] == "line"
    assert eff["backing_ironing_enabled"] == "0"
    assert eff["backing_ironing_speed"] == "55"
    assert eff["backing_ironing_flow"] == "21%"

    # Out-of-range backing overrides & non-100%-capable infill patterns (e.g. gyroid/grid) are blocked
    res_bad = resolve_effective_export_params(
        nozzle_size="0.4",
        user_overrides={
            "backing_outer_wall_speed": "9999",
            "backing_infill_density": "2%",
            "backing_infill_pattern": "gyroid",
            "backing_ironing_flow": "150%",
        },
        strict=False,
    )
    assert not res_bad.is_valid
    bad_fields = {issue.field for issue in res_bad.blocking_issues}
    assert {
        "backing_outer_wall_speed",
        "backing_infill_density",
        "backing_infill_pattern",
        "backing_ironing_flow",
    }.issubset(bad_fields)

    tall_box = trimesh.creation.box(extents=(20.0, 20.0, 4.4))
    tall_box.apply_translation((10.0, 10.0, 2.2))
    tall_scene = trimesh.Scene()
    tall_scene.add_geometry(tall_box, node_name="White", geom_name="White")

    # 1. Single-sided face-down with defaults (ironing OFF)
    out_default = tmp_path / "backing_default_down.3mf"
    export_scene_with_slicer_metadata(
        scene=tall_scene,
        output_path=str(out_default),
        slot_names=["White"],
        preview_colors={"White": (255, 255, 255)},
        settings=res_default.effective_process_settings,
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        enable_base_layer_height_modifier=True,
        base_height_mm=4.0,
        color_height_mm=0.4,
        face_orientation="down",
        backing_infill_density_percent=96,
    )
    ranges_default = _read_layer_config_ranges_from_3mf(out_default)
    assert ranges_default is not None and len(ranges_default) == 1
    assert ranges_default[0]["outer_wall_speed"] == "200"
    assert ranges_default[0]["sparse_infill_speed"] == "300"
    assert ranges_default[0]["internal_solid_infill_speed"] == "300"
    assert ranges_default[0]["sparse_infill_density"] == "96%"
    assert ranges_default[0]["sparse_infill_pattern"] == "line"
    assert "ironing_type" not in ranges_default[0]

    # 2. Single-sided face-down with custom overrides + ironing ON
    res_iron = resolve_effective_export_params(
        printer_id="bambu-h2d",
        slicer_id="BambuStudio",
        nozzle_size="0.4",
        process_preset_id=BUILTIN_PROCESS_PRESET_STANDARD_ID,
        user_overrides={
            "backing_outer_wall_speed": "180",
            "backing_infill_speed": "260",
            "backing_infill_density": "80%",
            "backing_infill_pattern": "concentric",
            "backing_ironing_enabled": "1",
            "backing_ironing_speed": "60",
            "backing_ironing_flow": "24%",
        },
        strict=True,
    )
    out_iron_down = tmp_path / "backing_iron_down.3mf"
    export_scene_with_slicer_metadata(
        scene=tall_scene,
        output_path=str(out_iron_down),
        slot_names=["White"],
        preview_colors={"White": (255, 255, 255)},
        settings=res_iron.effective_process_settings,
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        enable_base_layer_height_modifier=True,
        base_height_mm=4.0,
        color_height_mm=0.4,
        face_orientation="down",
        backing_infill_density_percent=80,
    )
    ranges_iron_down = _read_layer_config_ranges_from_3mf(out_iron_down)
    assert ranges_iron_down is not None and len(ranges_iron_down) == 1
    assert ranges_iron_down[0]["outer_wall_speed"] == "180"
    assert ranges_iron_down[0]["sparse_infill_speed"] == "260"
    assert ranges_iron_down[0]["internal_solid_infill_speed"] == "260"
    assert ranges_iron_down[0]["sparse_infill_density"] == "80%"
    assert ranges_iron_down[0]["sparse_infill_pattern"] == "concentric"
    assert ranges_iron_down[0]["ironing_type"] == "topmost"
    assert ranges_iron_down[0]["ironing_speed"] == "60"
    assert ranges_iron_down[0]["ironing_flow"] == "24%"

    # 3. Single-sided face-up MUST NOT emit ironing even when requested in settings
    out_iron_up = tmp_path / "backing_iron_up.3mf"
    export_scene_with_slicer_metadata(
        scene=tall_scene,
        output_path=str(out_iron_up),
        slot_names=["White"],
        preview_colors={"White": (255, 255, 255)},
        settings=res_iron.effective_process_settings,
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        enable_base_layer_height_modifier=True,
        base_height_mm=4.0,
        color_height_mm=0.4,
        face_orientation="up",
        backing_infill_density_percent=80,
    )
    ranges_iron_up = _read_layer_config_ranges_from_3mf(out_iron_up)
    assert ranges_iron_up is not None and len(ranges_iron_up) == 1
    assert ranges_iron_up[0]["outer_wall_speed"] == "180"
    assert "ironing_type" not in ranges_iron_up[0]
    assert "ironing_speed" not in ranges_iron_up[0]
    assert "ironing_flow" not in ranges_iron_up[0]

    # 4. Double-sided emits no height-range modifier XML at all
    out_double = tmp_path / "backing_iron_double.3mf"
    export_scene_with_slicer_metadata(
        scene=tall_scene,
        output_path=str(out_double),
        slot_names=["White"],
        preview_colors={"White": (255, 255, 255)},
        settings=res_iron.effective_process_settings,
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        enable_base_layer_height_modifier=True,
        base_height_mm=4.0,
        color_height_mm=0.4,
        face_orientation="double",
        backing_infill_density_percent=80,
    )
    assert _read_layer_config_ranges_from_3mf(out_double) is None


def test_builtin_exports_use_system_008_high_quality_preset_with_inline_diffs(tmp_path: Path):
    """Built-in exports must reference built-in system presets with inline diffs instead of an inline 'Lumina' preset."""
    from core.machine_process_overlay import resolve_system_print_preset_name
    from utils.slicer_3mf_writer import MergedSlicer3MFWriter

    assert (
        resolve_system_print_preset_name("0.20mm Standard @BBL X1C", slicer_id="BambuStudio")
        == "0.08mm High Quality @BBL X1C"
    )
    assert (
        resolve_system_print_preset_name("0.10mm Standard @BBL X1C 0.2 nozzle", slicer_id="BambuStudio")
        == "0.08mm High Quality @BBL X1C 0.2 nozzle"
    )
    assert (
        resolve_system_print_preset_name("0.20mm Standard @BBL A1", slicer_id="OrcaSlicer")
        == "0.08mm High Quality @BBL A1"
    )
    assert (
        resolve_system_print_preset_name("0.20mm Standard @BBL H2D", slicer_id="BambuStudio")
        == "0.08mm Extra Fine @BBL H2D"
    )
    assert (
        resolve_system_print_preset_name("0.10mm Standard @BBL H2DP 0.2 nozzle", slicer_id="BambuStudio")
        == "0.08mm Extra Fine @BBL H2DP 0.2 nozzle"
    )
    assert (
        resolve_system_print_preset_name("0.30mm Strength @BBL A1 0.6 nozzle", slicer_id="BambuStudio")
        == "0.30mm Strength @BBL A1 0.6 nozzle"
    )
    assert (
        resolve_system_print_preset_name(
            "0.20mm Standard @Anycubic Kobra 3 0.4 nozzle",
            slicer_id="AnycubicSlicerNext",
        )
        == "0.20mm Standard @Anycubic Kobra 3 0.4 nozzle"
    )

    p1s_a = tmp_path / "p1s_a.3mf"
    p1s_b = tmp_path / "p1s_b.3mf"
    for target_path in (p1s_a, p1s_b):
        export_scene_with_slicer_metadata(
            scene=_make_tiny_scene(),
            output_path=str(target_path),
            slot_names=["White"],
            preview_colors={"White": (255, 255, 255)},
            settings={},
            color_mode="4-Color (RYBW)",
            printer_id="bambu-p1s",
            slicer="BambuStudio",
            nozzle_size="0.4",
            enable_base_layer_height_modifier=False,
        )

    cfg = _read_project_settings_from_3mf(p1s_a)
    assert cfg["print_settings_id"] == "0.08mm High Quality @BBL X1C"
    assert cfg["print_settings_id"] != "Lumina"
    diffs = set((cfg.get("different_settings_to_system") or [""])[0].split(";"))
    for key in (
        "layer_height",
        "top_shell_layers",
        "top_shell_thickness",
        "prime_tower_rib_wall",
        "initial_layer_flow_ratio",
        "top_solid_infill_flow_ratio",
        "min_bead_width",
        "min_feature_size",
        "resolution",
        "slice_closing_radius",
        "internal_solid_infill_pattern",
        "detect_narrow_internal_solid_infill",
    ):
        assert key in diffs, f"Missing {key} in different_settings_to_system[0]"

    # Merged plate export preserves the system preset rather than renaming to "Lumina".
    from utils.fatcat_metadata import select_metadata_target
    from utils.merged_bambu_3mf_writer import (
        MaterialSlot,
        MergedItem,
        read_layout_source_bounds_and_slots,
    )

    target = select_metadata_target(
        slicer="BambuStudio",
        printer_id="bambu-p1s",
        nozzle_size="0.4",
        device_profile_id=None,
        build_plate_id=None,
    )
    _, raw_slots_a = read_layout_source_bounds_and_slots(p1s_a, metadata_target=target)
    _, raw_slots_b = read_layout_source_bounds_and_slots(p1s_b, metadata_target=target)
    slots_a = tuple(MaterialSlot(**slot) for slot in raw_slots_a)
    slots_b = tuple(MaterialSlot(**slot) for slot in raw_slots_b)
    merged_path = tmp_path / "p1s_merged.3mf"
    MergedSlicer3MFWriter().write(
        items=[
            MergedItem("p1s_a.3mf", p1s_a, slots_a, 40.0, 40.0),
            MergedItem("p1s_b.3mf", p1s_b, slots_b, 80.0, 40.0),
        ],
        output_path=merged_path,
        plate_width_mm=256.0,
        plate_depth_mm=256.0,
        metadata_target=target,
        printer_id="bambu-p1s",
        nozzle_size="0.4",
    )
    merged_cfg = _read_project_settings_from_3mf(merged_path)
    assert merged_cfg["print_settings_id"] == "0.08mm High Quality @BBL X1C"
    assert merged_cfg["print_settings_id"] != "Lumina"
