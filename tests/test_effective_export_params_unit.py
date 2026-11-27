"""Unit and 3MF readback parity tests for effective export parameters (P10 / A12)."""

from __future__ import annotations

import json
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
    assert by_key["line_width"].value == "0.22"
    assert by_key["line_width"].source == "device_preset"
    assert by_key["wall_loops"].value == "2"
    assert by_key["wall_loops"].source == "process_preset"
    assert by_key["travel_speed"].value == "125"
    assert by_key["travel_speed"].source == "user_override"
    assert by_key["travel_speed"].overridden_from == "100"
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
        strict=True,
    )
    assert res.is_valid
    assert res.effective_process_settings["brim_type"] == "outer_only"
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
            user_overrides={"wall_loops": "3"},
        )
    )
    assert resolved_resp["status"] == "ok"
    assert resolved_resp["is_valid"] is True
    assert resolved_resp["effective_process_settings"]["wall_loops"] == "3"
    assert resolved_resp["effective_process_settings"]["travel_speed"] == "220"
    assert resolved_resp["effective_process_settings"]["wall_generator"] == "classic"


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

        # Every single resolved display field MUST match the 3MF readback value!
        for entry in resolved.fields:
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

    # Confirm the two presets actually produced different 3MF values on key fields
    assert _scalar(readbacks[0]["wall_loops"]) == "2"
    assert _scalar(readbacks[1]["wall_loops"]) == "1"
    assert _scalar(readbacks[0]["travel_speed"]) == "95"
    assert _scalar(readbacks[1]["travel_speed"]) == "220"
    assert _scalar(readbacks[0]["wall_generator"]) == "arachne"
    assert _scalar(readbacks[1]["wall_generator"]) == "classic"
    assert _scalar(readbacks[0]["brim_type"]) == "outer_only"
    assert _scalar(readbacks[1]["brim_type"]) == "no_brim"
    assert _scalar(readbacks[0]["bottom_shell_layers"]) == "2"
    assert _scalar(readbacks[1]["bottom_shell_layers"]) == "1"
    assert _scalar(readbacks[0]["sparse_infill_pattern"]) == "alignedrectilinear"
    assert _scalar(readbacks[1]["sparse_infill_pattern"]) == "grid"
