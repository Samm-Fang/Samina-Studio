"""Unit and API tests for Step 3 P08: Material secondary calibration (TD + sRGB),
immutable MaterialProfileVersion binding, pluggable TD adapter, and cache decoupling.
"""

from __future__ import annotations

import json
import math
import zipfile
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from api.app import create_app
from core.material_cache import (
    build_material_solver_cache,
    describe_material,
    describe_palette,
    load_material_solver_cache,
    save_material_solver_cache,
)
from core.material_color_solver import (
    MaterialParams,
    forward_model,
    predict_material_recipe_srgb,
    solve_image_colors,
)
from core.material_dynamic_catalog_cache import (
    build_dynamic_catalog_cache_key,
    load_dynamic_candidate_catalog,
    save_dynamic_candidate_catalog,
)
from core.material_dynamic_solver import build_dynamic_candidate_catalog
from core.material_lut_provider import clear_memo_caches, load_materials
from core.material_lut_synthesis import load_material_params, load_multiple_materials
from core.pipeline._input_validation_common import _apply_material_archive_branch
from core.single_stage import (
    export_saved_stage_a_material_archives,
    import_saved_stage_a_material_archives,
    list_saved_stage_a_material_archives,
    update_saved_stage_a_material_archive_metadata,
    validate_material_bundle_archive,
)
from core.single_stage.material_td_adapter import (
    DEFAULT_TD_ADAPTER_ID,
    DEFAULT_TD_ADAPTER_VERSION,
    DEFAULT_TD_CONFIDENCE_LEVEL,
    ConstrainedTdSrgbAdapterV1,
    SecondaryCalibrationAdapterResult,
    SecondaryCalibrationInput,
    StageABaseOpticalParams,
    apply_secondary_calibration,
    get_secondary_calibration_adapter,
    list_secondary_calibration_adapters,
    register_secondary_calibration_adapter,
)
from core.single_stage.material_versions import (
    activate_material_version,
    compute_optical_version_sha256,
    create_secondary_calibration_version,
    list_material_versions,
)


def _write_legacy_stage_a_material(
    materials_root: Path,
    directory_name: str = "BrandA/pla-red",
    *,
    material_name: str = "PLA Red",
    brand: str = "BrandA",
    E: tuple[float, float, float] = (0.55, 0.12, 0.10),
    k: tuple[float, float, float] = (1.8, 3.6, 5.4),
    C0_white: tuple[float, float, float] = (0.96, 0.96, 0.96),
    C0_black: tuple[float, float, float] = (0.04, 0.04, 0.04),
    estimated_rgb: tuple[int, int, int] = (195, 95, 88),
    layer_height_mm: float = 0.08,
) -> Path:
    material_dir = materials_root / Path(*directory_name.split("/"))
    material_dir.mkdir(parents=True, exist_ok=True)
    archive_payload = {
        "schema_version": "1.1",
        "kind": "lumina_stage_a_material",
        "material_name": material_name,
        "brand": brand,
        "created_at": "2026-11-01T00:00:00+00:00",
        "updated_at": "2026-11-01T00:00:00+00:00",
        "stage_a_params_file": "stage_A_parameters.json",
        "material_summary": {
            "estimated_rgb": list(estimated_rgb),
            "layer_height_mm": layer_height_mm,
        },
        "fit_summary": {
            "colors": [material_name],
            "overall_validation": {"mean_delta_e": 0.9},
        },
    }
    stage_a_payload = {
        "meta": {"material_name": material_name, "layer_height_mm": layer_height_mm},
        "parameters": {
            "channels": [
                {
                    "color_name": material_name,
                    "E": list(E),
                    "k": list(k),
                }
            ],
            "substrates": [
                {"substrate_id": "white", "C0": list(C0_white)},
                {"substrate_id": "black", "C0": list(C0_black)},
            ],
        },
    }
    (material_dir / "material.json").write_text(
        json.dumps(archive_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    (material_dir / "stage_A_parameters.json").write_text(
        json.dumps(stage_a_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return material_dir


def _api_client() -> TestClient:
    app = create_app()
    return TestClient(app, base_url="http://localhost:8000")


# ---------------------------------------------------------------------------
# 1. Secondary calibration input validation & TD adapter contract
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_td", [0, 0.0, -2.0, -0.001, float("nan"), float("inf"), float("-inf"), True, False, "2.5", None])
def test_secondary_calibration_input_rejects_invalid_td(bad_td: Any) -> None:
    with pytest.raises(ValueError, match="TD must be a finite positive number in mm"):
        SecondaryCalibrationInput(
            calibrated_hex="#CC3322",
            td_mm=bad_td,  # type: ignore[arg-type]
            source_type="vendor",
        )


@pytest.mark.parametrize("bad_hex", ["", "#GGG000", "#12345", "#1234567", "red", "123"])
def test_secondary_calibration_input_rejects_invalid_hex(bad_hex: str) -> None:
    with pytest.raises(ValueError, match="calibrated_hex"):
        SecondaryCalibrationInput(
            calibrated_hex=bad_hex,
            td_mm=2.5,
            source_type="vendor",
        )


@pytest.mark.parametrize("bad_source", ["", "manual_guess", "ai", "eyeball"])
def test_secondary_calibration_input_rejects_invalid_source_type(bad_source: str) -> None:
    with pytest.raises(ValueError, match="source_type"):
        SecondaryCalibrationInput(
            calibrated_hex="#CC3322",
            td_mm=2.5,
            source_type=bad_source,  # type: ignore[arg-type]
        )


def test_secondary_calibration_input_rejects_mismatched_hex_and_srgb() -> None:
    with pytest.raises(ValueError, match="does not match"):
        SecondaryCalibrationInput(
            calibrated_srgb=(255, 0, 0),
            calibrated_hex="#00FF00",
            td_mm=2.0,
            source_type="instrument",
        )


def test_default_td_adapter_preserves_k_channel_ratios_and_is_invertible() -> None:
    base = StageABaseOpticalParams(
        E=(0.55, 0.12, 0.10),
        k=(1.8, 3.6, 5.4),
        C0_white=(0.96, 0.96, 0.96),
        C0_black=(0.04, 0.04, 0.04),
        layer_height_mm=0.08,
    )
    cal_input = SecondaryCalibrationInput(
        calibrated_hex="#2040D0",
        td_mm=1.6,
        source_type="instrument",
        instrument="TD-1",
        batch_code="B-2026-11",
        notes="Measured with TD-1",
    )
    result = apply_secondary_calibration(base, cal_input)

    assert result.adapter_id == DEFAULT_TD_ADAPTER_ID
    assert result.adapter_version == DEFAULT_TD_ADAPTER_VERSION
    assert result.confidence_level == DEFAULT_TD_CONFIDENCE_LEVEL
    assert "multi-thickness gradient samples" in result.approximation_disclosure
    assert all(0.0 <= c <= 1.0 for c in result.adapted_E)
    assert all(c > 0.0 for c in result.adapted_k)

    # Exact preservation of Stage A channel ratios k_r : k_g : k_b
    ratio_g_base = base.k[1] / base.k[0]
    ratio_b_base = base.k[2] / base.k[0]
    assert result.adapted_k[1] / result.adapted_k[0] == pytest.approx(ratio_g_base, rel=1e-5)
    assert result.adapted_k[2] / result.adapted_k[0] == pytest.approx(ratio_b_base, rel=1e-5)

    # Interior k_scale_factor is invertible back to td_mm
    adapter = ConstrainedTdSrgbAdapterV1()
    recovered_td = adapter.invert_k_scale_to_td_mm(result.k_scale_factor, result.reference_td_mm)
    assert recovered_td == pytest.approx(cal_input.td_mm, rel=1e-4)


def test_pluggable_adapter_registry_supports_custom_adapter() -> None:
    class _CustomAdapter:
        adapter_id = "test_custom_td_adapter"
        adapter_version = "0.1.0-test"
        confidence_level = "experimental_test"

        def adapt(
            self,
            base: StageABaseOpticalParams,
            calibration_input: SecondaryCalibrationInput,
        ) -> SecondaryCalibrationAdapterResult:
            return SecondaryCalibrationAdapterResult(
                adapter_id=self.adapter_id,
                adapter_version=self.adapter_version,
                confidence_level=self.confidence_level,
                approximation_disclosure="test custom adapter",
                adapted_E=(0.2, 0.5, 0.8),
                adapted_k=tuple(v * 1.25 for v in base.k),  # type: ignore[arg-type]
                C0_white=tuple(base.C0_white),  # type: ignore[arg-type]
                C0_black=tuple(base.C0_black),  # type: ignore[arg-type]
                layer_height_mm=base.layer_height_mm,
                k_scale_factor=1.25,
                e_blend_weight=1.0,
                reference_td_mm=2.0,
            )

    register_secondary_calibration_adapter(_CustomAdapter())
    assert ("test_custom_td_adapter", "0.1.0-test") in list_secondary_calibration_adapters()
    resolved = get_secondary_calibration_adapter("test_custom_td_adapter", "0.1.0-test")
    assert resolved.adapter_version == "0.1.0-test"


# ---------------------------------------------------------------------------
# 2. Secondary calibration creates v2, retains raw TD, changes predictions & solver
# ---------------------------------------------------------------------------


def test_secondary_calibration_creates_v2_retains_metadata_and_changes_predictions(
    tmp_path: Path,
) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"
    _write_legacy_stage_a_material(materials_root, "BrandA/pla-red")
    _write_legacy_stage_a_material(
        materials_root,
        "BrandA/pla-white",
        material_name="PLA White",
        E=(0.95, 0.95, 0.95),
        k=(0.8, 0.8, 0.8),
        estimated_rgb=(245, 245, 245),
    )

    before_params = load_material_params("BrandA/pla-red", materials_dir=str(materials_root))
    white_params = load_material_params("BrandA/pla-white", materials_dir=str(materials_root))
    recipe = np.asarray([0, 0, 0, 0, 0], dtype=np.int32)
    before_linear = forward_model(recipe, [before_params], 0.08)
    before_srgb = predict_material_recipe_srgb(recipe, [before_params], 0.08, substrate="white")
    before_solved_rgb, _, _ = solve_image_colors(
        np.asarray([[20, 70, 210]], dtype=np.uint8),
        [before_params, white_params],
        layer_count=5,
        layer_height_mm=0.08,
    )

    created = create_secondary_calibration_version(
        "BrandA/pla-red",
        calibrated_hex="#1848D8",
        td_mm=2.8,
        source_type="instrument",
        vendor_name="BrandA",
        instrument="TD-1 Pro",
        batch_code="LOT-99",
        notes="Second spool check",
        materials_dir=str(materials_root),
    )

    assert len(created["versions"]) == 2
    v1 = created["versions"][0]
    v2 = created["versions"][1]
    assert v1["version_id"].startswith("ver_0001_")
    assert v2["version_id"].startswith("ver_0002_")
    assert created["active_version_id"] == v2["version_id"]
    assert v2["parent_version_id"] == v1["version_id"]

    # Retains raw TD and source metadata
    sec = v2["secondary_calibration"]
    assert sec["td_mm"] == pytest.approx(2.8)
    assert sec["calibrated_hex"] == "#1848D8"
    assert sec["calibrated_srgb"] == [24, 72, 216]
    assert sec["source_type"] == "instrument"
    assert sec["vendor_name"] == "BrandA"
    assert sec["instrument"] == "TD-1 Pro"
    assert sec["batch_code"] == "LOT-99"
    assert sec["notes"] == "Second spool check"
    assert sec["adapter_id"] == DEFAULT_TD_ADAPTER_ID
    assert sec["adapter_version"] == DEFAULT_TD_ADAPTER_VERSION
    assert sec["confidence_level"] == DEFAULT_TD_CONFIDENCE_LEVEL

    # Immutable files exist on disk under versions/
    versions_dir = materials_root / "BrandA" / "pla-red" / "versions"
    assert (versions_dir / f"{v1['version_id']}.json").is_file()
    assert (versions_dir / f"{v2['version_id']}.json").is_file()

    # Predictions and solver output visibly change
    after_params = load_material_params("BrandA/pla-red", materials_dir=str(materials_root))
    assert after_params.profile_version_id == v2["version_id"]
    assert after_params.td_mm == pytest.approx(2.8)
    assert after_params.adapter_version == DEFAULT_TD_ADAPTER_VERSION

    after_linear = forward_model(recipe, [after_params], 0.08)
    after_srgb = predict_material_recipe_srgb(recipe, [after_params], 0.08, substrate="white")
    after_solved_rgb, _, _ = solve_image_colors(
        np.asarray([[20, 70, 210]], dtype=np.uint8),
        [after_params, white_params],
        layer_count=5,
        layer_height_mm=0.08,
    )

    assert not np.allclose(before_linear, after_linear)
    assert not np.array_equal(before_srgb, after_srgb)
    assert not np.array_equal(before_solved_rgb, after_solved_rgb)


# ---------------------------------------------------------------------------
# 3. Mutable metadata edits do NOT bump version or invalidate optical caches
# ---------------------------------------------------------------------------


def test_metadata_rename_notes_display_rgb_preserve_version_and_caches(
    tmp_path: Path,
) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"
    cache_root = tmp_path / "cache"
    _write_legacy_stage_a_material(materials_root, "BrandA/pla-red")
    _write_legacy_stage_a_material(
        materials_root,
        "BrandA/pla-blue",
        material_name="PLA Blue",
        E=(0.08, 0.14, 0.72),
        k=(2.2, 2.8, 3.2),
        estimated_rgb=(40, 80, 220),
    )

    created = create_secondary_calibration_version(
        "BrandA/pla-red",
        calibrated_hex="#CC2828",
        td_mm=1.9,
        source_type="vendor",
        vendor_name="BrandA",
        materials_dir=str(materials_root),
    )
    active_before = created["active_version_id"]

    palette_before = load_multiple_materials(
        ["BrandA/pla-red", "BrandA/pla-blue"],
        materials_dir=str(materials_root),
    )
    # Persist both MaterialSolverCache and DynamicCatalogCache
    solver_cache = build_material_solver_cache(palette_before, 5, 0.08, "white")
    solver_path = save_material_solver_cache(solver_cache, cache_root=cache_root)
    dyn_key_before = build_dynamic_catalog_cache_key(
        palette_before,
        backing_material_index=0,
        layer_height_mm=0.08,
        substrate="white",
        min_layer_count=5,
        max_layer_count=6,
        candidate_budget=2048,
    )
    dyn_catalog = build_dynamic_candidate_catalog(
        np.asarray([[12, 34, 56], [78, 90, 123]], dtype=np.uint8),
        np.asarray([[0, 1, 1, 0, 1, 0], [1, 0, 1, 0, 0, 1]], dtype=np.int32),
        np.asarray([5, 6], dtype=np.int16),
        6,
    )
    save_dynamic_candidate_catalog(
        dyn_catalog,
        materials=palette_before,
        key=dyn_key_before,
        candidate_count_before_dedup=3,
        cache_root=cache_root,
    )

    # Rename material, edit brand, edit notes, and override UI display swatch RGB
    updated = update_saved_stage_a_material_archive_metadata(
        directory_name="BrandA/pla-red",
        material_name="Crimson Matte Renamed",
        brand="NewBrand",
        notes="Spool stored in drybox #2",
        display_rgb=[10, 200, 30],
        materials_dir=str(materials_root),
    )
    assert updated.material_summary["active_version_id"] == active_before
    assert updated.material_summary["display_rgb"] == [10, 200, 30]
    assert updated.material_summary["notes"] == "Spool stored in drybox #2"

    palette_after = load_multiple_materials(
        ["BrandA/pla-red", "BrandA/pla-blue"],
        materials_dir=str(materials_root),
    )
    assert palette_after[0].name == "Crimson Matte Renamed"
    assert palette_after[0].profile_version_id == active_before
    assert palette_after[0].display_rgb.tolist() == [10, 200, 30]
    np.testing.assert_allclose(palette_after[0].E, palette_before[0].E)
    np.testing.assert_allclose(palette_after[0].k, palette_before[0].k)

    # Optical descriptors & keys must remain identical -> cache hit!
    assert describe_material(palette_after[0]) == describe_material(palette_before[0])
    assert describe_material(palette_after[0]).get("name") != palette_after[0].name
    assert "display_rgb" not in describe_material(palette_after[0])
    assert describe_palette(palette_after) == describe_palette(palette_before)

    loaded_solver = load_material_solver_cache(
        palette_after, 5, 0.08, "white", grid_resolution=0, cache_root=cache_root
    )
    assert loaded_solver is not None
    assert loaded_solver.cache_id == solver_cache.cache_id

    dyn_key_after = build_dynamic_catalog_cache_key(
        palette_after,
        backing_material_index=0,
        layer_height_mm=0.08,
        substrate="white",
        min_layer_count=5,
        max_layer_count=6,
        candidate_budget=2048,
    )
    assert dyn_key_after == dyn_key_before
    loaded_dyn = load_dynamic_candidate_catalog(
        materials=palette_after,
        key=dyn_key_after,
        cache_root=cache_root,
    )
    assert loaded_dyn is not None

    # Backward-compatible legacy .meta.json reading (legacy meta contains "name")
    meta_path = solver_path.with_suffix(".meta.json")
    legacy_meta = json.loads(meta_path.read_text(encoding="utf-8"))
    for entry in legacy_meta["canonical_materials"]:
        entry["name"] = "Legacy Stored Name"
    meta_path.write_text(json.dumps(legacy_meta), encoding="utf-8")
    loaded_legacy = load_material_solver_cache(
        palette_after, 5, 0.08, "white", grid_resolution=0, cache_root=cache_root
    )
    assert loaded_legacy is not None
    assert loaded_legacy.cache_id == solver_cache.cache_id


# ---------------------------------------------------------------------------
# 4. Rollback, version-aware loading without memo collision, and pinned snapshot fallback
# ---------------------------------------------------------------------------


def test_rollback_and_version_aware_loading_avoid_memo_collision(
    tmp_path: Path,
) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"
    _write_legacy_stage_a_material(materials_root, "BrandA/pla-red")

    baseline_params = load_material_params("BrandA/pla-red", materials_dir=str(materials_root))
    recipe = np.asarray([0, 0, 0, 0, 0], dtype=np.int32)
    baseline_pred = predict_material_recipe_srgb(recipe, [baseline_params], 0.08)

    created = create_secondary_calibration_version(
        "BrandA/pla-red",
        calibrated_hex="#20D080",
        td_mm=3.2,
        source_type="vendor",
        materials_dir=str(materials_root),
    )
    v1_id = created["versions"][0]["version_id"]
    v2_id = created["versions"][1]["version_id"]

    # Simultaneous version-pinned loads via load_multiple_materials & memoized load_materials
    loaded_v1 = load_multiple_materials(
        ["BrandA/pla-red"],
        materials_dir=str(materials_root),
        material_versions={"BrandA/pla-red": v1_id},
    )
    loaded_v2 = load_multiple_materials(
        ["BrandA/pla-red"],
        materials_dir=str(materials_root),
        material_versions={"BrandA/pla-red": v2_id},
    )
    assert loaded_v1[0].profile_version_id == v1_id
    assert loaded_v2[0].profile_version_id == v2_id
    assert not np.allclose(loaded_v1[0].E, loaded_v2[0].E)
    np.testing.assert_allclose(loaded_v1[0].E, baseline_params.E)
    np.testing.assert_allclose(loaded_v1[0].k, baseline_params.k)

    # Provider memo must never collide between v1 and v2 of the same material directory
    memo_v1 = load_materials(
        ["BrandA/pla-red"],
        materials_dir=str(materials_root),
        material_versions={"BrandA/pla-red": v1_id},
    )
    memo_v2 = load_materials(
        ["BrandA/pla-red"],
        materials_dir=str(materials_root),
        material_versions={"BrandA/pla-red": v2_id},
    )
    assert memo_v1[0].profile_version_id == v1_id
    assert memo_v2[0].profile_version_id == v2_id
    assert not np.allclose(memo_v1[0].E, memo_v2[0].E)

    # Rollback to v1 restores exact Stage A E/k and predictions
    activated = activate_material_version(
        "BrandA/pla-red",
        v1_id,
        materials_dir=str(materials_root),
    )
    assert activated["active_version_id"] == v1_id
    rolled_back = load_material_params("BrandA/pla-red", materials_dir=str(materials_root))
    assert rolled_back.profile_version_id == v1_id
    assert rolled_back.td_mm is None
    np.testing.assert_allclose(rolled_back.E, baseline_params.E)
    np.testing.assert_allclose(rolled_back.k, baseline_params.k)
    np.testing.assert_array_equal(
        predict_material_recipe_srgb(recipe, [rolled_back], 0.08),
        baseline_pred,
    )

    # Pinned optical snapshot fallback when a pinned version file is absent locally
    snapshot_params = load_multiple_materials(
        ["BrandA/pla-red"],
        materials_dir=str(materials_root),
        material_versions={"BrandA/pla-red": "ver_0099_deadbeef0000"},
        pinned_optical_snapshots={
            "BrandA/pla-red": {
                "version_id": "ver_0099_deadbeef0000",
                "optical_params": {
                    "E": [0.22, 0.44, 0.66],
                    "k": [2.0, 2.5, 3.0],
                    "C0_white": [0.95, 0.95, 0.95],
                },
                "td_mm": 4.2,
                "adapter_version": "1.0.0",
            }
        },
    )
    assert snapshot_params[0].profile_version_id == "ver_0099_deadbeef0000"
    assert snapshot_params[0].td_mm == pytest.approx(4.2)
    np.testing.assert_allclose(snapshot_params[0].E, [0.22, 0.44, 0.66])


def test_pipeline_input_validation_forwards_material_versions(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import logging

    clear_memo_caches()
    materials_root = tmp_path / "materials"
    _write_legacy_stage_a_material(materials_root, "BrandA/pla-red")
    created = create_secondary_calibration_version(
        "BrandA/pla-red",
        calibrated_hex="#2040D0",
        td_mm=2.5,
        source_type="vendor",
        materials_dir=str(materials_root),
    )
    v1_id = created["versions"][0]["version_id"]

    monkeypatch.setattr("core.material_lut_provider.MATERIALS_DIR", str(materials_root))
    monkeypatch.setattr("core.material_lut_synthesis.MATERIALS_DIR", str(materials_root))

    ctx: dict[str, Any] = {
        "selected_materials": ["BrandA/pla-red"],
        "material_versions": {"BrandA/pla-red": v1_id},
    }
    outcome = _apply_material_archive_branch(
        ctx,
        log=logging.getLogger("test.p08"),
        event_prefix="p01",
    )
    assert outcome == "validated"
    assert ctx["resolved_material_versions"] == {"BrandA/pla-red": v1_id}
    assert ctx["_material_params"][0].profile_version_id == v1_id


# ---------------------------------------------------------------------------
# 5. Legacy archive non-mutation + ZIP export/import preserves version history
# ---------------------------------------------------------------------------


def test_legacy_archive_synthesizes_virtual_version_without_disk_mutation(
    tmp_path: Path,
) -> None:
    materials_root = tmp_path / "materials"
    material_dir = _write_legacy_stage_a_material(materials_root, "BrandA/legacy-pla")
    versions_dir = material_dir / "versions"
    assert not versions_dir.exists()

    before_material_json = (material_dir / "material.json").read_bytes()
    before_stage_a_json = (material_dir / "stage_A_parameters.json").read_bytes()

    listed = list_material_versions("BrandA/legacy-pla", materials_dir=str(materials_root))
    assert not versions_dir.exists()
    assert (material_dir / "material.json").read_bytes() == before_material_json
    assert (material_dir / "stage_A_parameters.json").read_bytes() == before_stage_a_json
    assert listed["active_version_id"].startswith("legacy_")
    assert len(listed["versions"]) == 1
    assert listed["versions"][0]["is_virtual"] is True
    assert listed["versions"][0]["secondary_calibration"] is None

    # Library listing also exposes version metadata cleanly without touching disk
    library_items = list_saved_stage_a_material_archives(materials_dir=str(materials_root))
    assert len(library_items) == 1
    item = library_items[0]
    assert item["active_version_id"] == listed["active_version_id"]
    assert item["version_count"] == 1
    assert item["has_secondary_calibration"] is False
    assert item["profile_id"] == listed["profile_id"]
    assert not versions_dir.exists()


def test_zip_export_import_preserves_version_history(tmp_path: Path) -> None:
    src_root = tmp_path / "src_materials"
    dst_root = tmp_path / "dst_materials"
    _write_legacy_stage_a_material(src_root, "BrandA/pla-red")

    created = create_secondary_calibration_version(
        "BrandA/pla-red",
        calibrated_hex="#B03050",
        td_mm=2.2,
        source_type="vendor",
        vendor_name="BrandA",
        materials_dir=str(src_root),
    )
    v1_id = created["versions"][0]["version_id"]
    v2_id = created["versions"][1]["version_id"]

    zip_path = tmp_path / "exported_with_versions.zip"
    export_saved_stage_a_material_archives(
        directory_names=["BrandA/pla-red"],
        materials_dir=str(src_root),
        output_path=str(zip_path),
    )
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        assert f"materials/BrandA/pla-red/versions/{v1_id}.json" in names
        assert f"materials/BrandA/pla-red/versions/{v2_id}.json" in names

    manifest = validate_material_bundle_archive(archive_path=str(zip_path))
    roles = {f["role"] for f in manifest["packages"][0]["files"]}
    assert "material_version" in roles

    import_result = import_saved_stage_a_material_archives(
        archive_path=str(zip_path),
        materials_dir=str(dst_root),
    )
    assert len(import_result.imported_materials) == 1
    imported_summary = import_result.imported_materials[0]
    assert imported_summary["active_version_id"] == v2_id
    assert imported_summary["version_count"] == 2
    assert imported_summary["has_secondary_calibration"] is True

    dst_versions = list_material_versions("BrandA/pla-red", materials_dir=str(dst_root))
    assert dst_versions["active_version_id"] == v2_id
    assert [v["version_id"] for v in dst_versions["versions"]] == [v1_id, v2_id]


# ---------------------------------------------------------------------------
# 6. Single-stage API endpoints (versions, secondary-calibration, activate)
# ---------------------------------------------------------------------------


def test_single_stage_api_version_and_secondary_calibration_endpoints(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"
    _write_legacy_stage_a_material(materials_root, "BrandA/pla-red")
    monkeypatch.setattr("core.single_stage.material_files.MATERIALS_DIR", str(materials_root))
    monkeypatch.setattr("core.material_lut_synthesis.MATERIALS_DIR", str(materials_root))
    monkeypatch.setattr("core.material_lut_provider.MATERIALS_DIR", str(materials_root))

    client = _api_client()

    # 1. GET versions on legacy archive
    resp_list = client.get("/api/extractor/gradient-card-materials/BrandA/pla-red/versions")
    assert resp_list.status_code == 200
    body_list = resp_list.json()
    assert body_list["active_version_id"].startswith("legacy_")
    assert len(body_list["versions"]) == 1

    # 2. POST secondary-calibration invalid inputs -> 422
    for bad_payload in (
        {"calibrated_hex": "#CC3322", "td_mm": 0, "source_type": "vendor"},
        {"calibrated_hex": "#CC3322", "td_mm": -2.0, "source_type": "vendor"},
        {"calibrated_hex": "not-a-hex", "td_mm": 2.0, "source_type": "vendor"},
        {"calibrated_hex": "#CC3322", "td_mm": 2.0, "source_type": "invalid_src"},
    ):
        resp_bad = client.post(
            "/api/extractor/gradient-card-materials/BrandA/pla-red/secondary-calibration",
            json=bad_payload,
        )
        assert resp_bad.status_code == 422, bad_payload

    # 3. POST secondary-calibration valid -> 200 creates v2
    resp_create = client.post(
        "/api/extractor/gradient-card-materials/BrandA/pla-red/secondary-calibration",
        json={
            "calibrated_hex": "#2860D8",
            "td_mm": 2.4,
            "source_type": "instrument",
            "instrument": "TD-1",
            "batch_code": "B01",
            "notes": "API test",
        },
    )
    assert resp_create.status_code == 200
    body_create = resp_create.json()
    assert len(body_create["versions"]) == 2
    v1_id = body_create["versions"][0]["version_id"]
    v2_id = body_create["versions"][1]["version_id"]
    assert body_create["active_version_id"] == v2_id
    assert body_create["created_version"]["secondary_calibration"]["td_mm"] == pytest.approx(2.4)

    # 4. POST activate v1 -> 200 rollback
    resp_activate = client.post(
        f"/api/extractor/gradient-card-materials/BrandA/pla-red/versions/{v1_id}/activate"
    )
    assert resp_activate.status_code == 200
    body_activate = resp_activate.json()
    assert body_activate["active_version_id"] == v1_id

    # 5. Missing material or missing version -> 404
    resp_404_mat = client.get("/api/extractor/gradient-card-materials/BrandA/missing-mat/versions")
    assert resp_404_mat.status_code == 404
    resp_404_ver = client.post(
        "/api/extractor/gradient-card-materials/BrandA/pla-red/versions/ver_9999_000000000000/activate"
    )
    assert resp_404_ver.status_code == 404
