"""Unit and API tests for Wave 2 P08 backend features:
- KubelkaMunkSecondaryAdapterV2 (`kubelka_munk_secondary_v2`, "2.0.0")
- Strictly read-only `preview_secondary_calibration`
- `promote_virtual_material_to_measured` and rollback/re-activate lifecycle
- FastAPI endpoints for secondary-calibration preview and virtual->measured promotion
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from api.app import create_app
from core.material_lut_provider import clear_memo_caches
from core.material_lut_synthesis import load_material_params
from core.single_stage.material_library import (
    VirtualMaterialEntrySpec,
    save_virtual_materials,
)
from core.single_stage.material_td_adapter import (
    DEFAULT_TD_ADAPTER_ID,
    DEFAULT_TD_ADAPTER_VERSION,
    KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
    KUBELKA_MUNK_SECONDARY_ADAPTER_VERSION,
    KubelkaMunkSecondaryAdapterV2,
    SecondaryCalibrationInput,
    StageABaseOpticalParams,
    apply_secondary_calibration,
    list_secondary_calibration_adapters,
)
from core.single_stage.material_versions import (
    activate_material_version,
    list_material_versions,
    load_material_version_record,
    preview_secondary_calibration,
    promote_virtual_material_to_measured,
)


def _write_measured_stage_a_material(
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


def _build_measured_stage_a_payload(
    *,
    material_name: str = "PLA Cobalt Measured",
    E: tuple[float, float, float] = (0.12, 0.28, 0.72),
    k: tuple[float, float, float] = (6.4, 3.2, 1.5),
    C0_white: tuple[float, float, float] = (0.95, 0.95, 0.95),
    C0_black: tuple[float, float, float] = (0.04, 0.04, 0.04),
    layer_height_mm: float = 0.08,
) -> dict[str, Any]:
    return {
        "param_type": "stage_A",
        "meta": {"material_name": material_name, "layer_height_mm": layer_height_mm},
        "parameters": {
            "channels": [
                {
                    "channel_index": 0,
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


def _api_client() -> TestClient:
    app = create_app()
    return TestClient(app, base_url="http://localhost:8000")


def _luma_k(k_vec: tuple[float, float, float]) -> float:
    return 0.2126 * k_vec[0] + 0.7152 * k_vec[1] + 0.0722 * k_vec[2]


# ---------------------------------------------------------------------------
# 1. KubelkaMunkSecondaryAdapterV2 contract
# ---------------------------------------------------------------------------


def test_km_secondary_v2_registered_alongside_v1() -> None:
    adapters = list_secondary_calibration_adapters()
    assert (DEFAULT_TD_ADAPTER_ID, DEFAULT_TD_ADAPTER_VERSION) in adapters
    assert (
        KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
        KUBELKA_MUNK_SECONDARY_ADAPTER_VERSION,
    ) in adapters
    assert KUBELKA_MUNK_SECONDARY_ADAPTER_ID == "kubelka_munk_secondary_v2"
    assert KUBELKA_MUNK_SECONDARY_ADAPTER_VERSION == "2.0.0"


def test_km_secondary_v2_monotonicity_anisotropy_bounds_and_diagnostics() -> None:
    base = StageABaseOpticalParams(
        E=(0.55, 0.12, 0.10),
        k=(1.2, 4.8, 9.6),
        C0_white=(0.96, 0.96, 0.96),
        C0_black=(0.04, 0.04, 0.04),
        layer_height_mm=0.08,
    )

    opaque_input = SecondaryCalibrationInput(
        calibrated_hex="#D04030",
        td_mm=0.45,
        source_type="instrument",
    )
    mid_input = SecondaryCalibrationInput(
        calibrated_hex="#D04030",
        td_mm=1.8,
        source_type="instrument",
    )
    translucent_input = SecondaryCalibrationInput(
        calibrated_hex="#D04030",
        td_mm=6.5,
        source_type="instrument",
    )

    res_opaque = apply_secondary_calibration(
        base, opaque_input, adapter_id=KUBELKA_MUNK_SECONDARY_ADAPTER_ID
    )
    res_mid = apply_secondary_calibration(
        base, mid_input, adapter_id=KUBELKA_MUNK_SECONDARY_ADAPTER_ID
    )
    res_translucent = apply_secondary_calibration(
        base, translucent_input, adapter_id=KUBELKA_MUNK_SECONDARY_ADAPTER_ID
    )

    # Monotonicity: smaller td_mm -> strictly larger luminance-weighted adapted_k
    assert _luma_k(res_opaque.adapted_k) > _luma_k(res_mid.adapted_k)
    assert _luma_k(res_mid.adapted_k) > _luma_k(res_translucent.adapted_k)

    # Preserves Stage A channel anisotropy (never collapses into k_r == k_g == k_b)
    for res in (res_opaque, res_mid, res_translucent):
        k_r, k_g, k_b = res.adapted_k
        assert not (
            np.isclose(k_r, k_g, rtol=1e-3, atol=1e-4)
            and np.isclose(k_g, k_b, rtol=1e-3, atol=1e-4)
        )
        # Stage A had k_r < k_g < k_b; 75% anisotropy retention keeps channel ordering distinct
        assert k_r < k_g < k_b

    # Bounds on adapted_E, adapted_k, and k_scale_factor (including extreme TD values)
    extreme_opaque = apply_secondary_calibration(
        base,
        SecondaryCalibrationInput(calibrated_hex="#FFFFFF", td_mm=0.05, source_type="vendor"),
        adapter_id=KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
    )
    extreme_translucent = apply_secondary_calibration(
        base,
        SecondaryCalibrationInput(calibrated_hex="#101010", td_mm=50.0, source_type="vendor"),
        adapter_id=KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
    )
    for res in (res_opaque, res_mid, res_translucent, extreme_opaque, extreme_translucent):
        assert all(0.0 <= val <= 1.0 for val in res.adapted_E)
        assert all(1e-4 <= val <= 200.0 for val in res.adapted_k)
        assert (
            KubelkaMunkSecondaryAdapterV2.MIN_K_SCALE
            <= res.k_scale_factor
            <= KubelkaMunkSecondaryAdapterV2.MAX_K_SCALE
        )
        assert 0.20 <= res.k_scale_factor <= 5.00

    # Diagnostics keys
    for key in ("km_scattering_s", "km_target_k", "anisotropy_km_blend"):
        assert key in res_mid.diagnostics
    assert res_mid.diagnostics["km_scattering_s"] > 0.0
    assert len(res_mid.diagnostics["km_target_k"]) == 3
    assert res_mid.diagnostics["anisotropy_km_blend"] == pytest.approx(
        KubelkaMunkSecondaryAdapterV2.ANISOTROPY_KM_BLEND
    )


def test_td_srgb_constrained_v1_backward_compatibility() -> None:
    base = StageABaseOpticalParams(
        E=(0.55, 0.12, 0.10),
        k=(1.2, 4.8, 9.6),
        C0_white=(0.96, 0.96, 0.96),
        C0_black=(0.04, 0.04, 0.04),
        layer_height_mm=0.08,
    )
    cal_input = SecondaryCalibrationInput(
        calibrated_hex="#2040D0",
        td_mm=1.6,
        source_type="instrument",
    )
    v1_res = apply_secondary_calibration(
        base, cal_input, adapter_id="td_srgb_constrained_v1", adapter_version="1.0.0"
    )
    assert v1_res.adapter_id == "td_srgb_constrained_v1"
    assert v1_res.adapter_version == "1.0.0"
    assert v1_res.adapted_k[1] / v1_res.adapted_k[0] == pytest.approx(
        base.k[1] / base.k[0], rel=1e-5
    )
    assert v1_res.adapted_k[2] / v1_res.adapted_k[0] == pytest.approx(
        base.k[2] / base.k[0], rel=1e-5
    )


# ---------------------------------------------------------------------------
# 2. preview_secondary_calibration (strictly read-only)
# ---------------------------------------------------------------------------


def test_preview_secondary_calibration_is_strictly_read_only(tmp_path: Path) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"
    material_dir = _write_measured_stage_a_material(materials_root, "BrandA/pla-red")

    material_json_path = material_dir / "material.json"
    stage_a_json_path = material_dir / "stage_A_parameters.json"
    versions_dir = material_dir / "versions"

    before_material_bytes = material_json_path.read_bytes()
    before_material_mtime = material_json_path.stat().st_mtime_ns
    before_stage_a_bytes = stage_a_json_path.read_bytes()
    assert not versions_dir.exists()

    preview = preview_secondary_calibration(
        "BrandA/pla-red",
        calibrated_hex="#2460D8",
        td_mm=2.1,
        source_type="instrument",
        materials_dir=str(materials_root),
    )

    assert preview["adapter_id"] == KUBELKA_MUNK_SECONDARY_ADAPTER_ID
    assert "mean_delta_e00" in preview
    assert "max_delta_e00" in preview
    assert isinstance(preview["mean_delta_e00"], float)
    assert isinstance(preview["max_delta_e00"], float)
    assert preview["max_delta_e00"] >= preview["mean_delta_e00"] >= 0.0

    layers = preview["layers"]
    assert len(layers) == 10
    expected_layer_keys = {
        "original_white_hex",
        "adapted_white_hex",
        "white_delta_e00",
        "original_black_hex",
        "adapted_black_hex",
        "black_delta_e00",
    }
    for idx, layer in enumerate(layers, start=1):
        assert layer["layer"] == idx
        assert expected_layer_keys.issubset(layer.keys())
        assert str(layer["original_white_hex"]).startswith("#")
        assert str(layer["adapted_white_hex"]).startswith("#")
        assert str(layer["original_black_hex"]).startswith("#")
        assert str(layer["adapted_black_hex"]).startswith("#")
        assert layer["white_delta_e00"] >= 0.0
        assert layer["black_delta_e00"] >= 0.0

    # Zero disk mutations verified
    assert material_json_path.read_bytes() == before_material_bytes
    assert material_json_path.stat().st_mtime_ns == before_material_mtime
    assert stage_a_json_path.read_bytes() == before_stage_a_bytes
    assert not versions_dir.exists()


# ---------------------------------------------------------------------------
# 3. promote_virtual_material_to_measured + rollback/re-activate
# ---------------------------------------------------------------------------


def test_promote_virtual_material_to_measured_and_rollback_lifecycle(
    tmp_path: Path,
) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"

    created_virtual = save_virtual_materials(
        [
            VirtualMaterialEntrySpec(
                hex_color="#2255CC",
                td_mm=2.2,
                material_name="Virtual Cobalt",
                brand="VirtualBrand",
                material_type="PLA",
                notes="Initial virtual filament",
                layer_height_mm=0.08,
            )
        ],
        materials_dir=str(materials_root),
    )
    assert len(created_virtual) == 1
    virtual_item = created_virtual[0]
    dir_name = virtual_item["directory_name"]
    profile_id = virtual_item["profile_id"]
    assert virtual_item["is_virtual"] is True

    virtual_versions_before = list_material_versions(
        dir_name, materials_dir=str(materials_root)
    )
    assert virtual_versions_before["versions"][0]["is_virtual"] is True
    virtual_params_before = load_material_params(
        dir_name, materials_dir=str(materials_root)
    )

    measured_payload = _build_measured_stage_a_payload(
        material_name="Virtual Cobalt",
        E=(0.14, 0.30, 0.74),
        k=(7.1, 3.4, 1.6),
    )
    promoted = promote_virtual_material_to_measured(
        dir_name,
        measured_payload,
        notes="Printed 20-step gradient card",
        materials_dir=str(materials_root),
    )

    assert promoted["profile_id"] == profile_id
    assert promoted["directory_name"] == dir_name
    v1_id = promoted["promoted_from_version_id"]
    v2_id = promoted["active_version_id"]
    assert v1_id != v2_id
    assert v2_id.startswith("ver_0002_")

    created_version = promoted["created_version"]
    assert created_version["version_id"] == v2_id
    assert (
        created_version.get("origin") == "measured_promotion"
        or created_version.get("source") == "measured_promotion"
    )
    assert promoted["material"]["is_virtual"] is False

    # Original virtual v1 remains intact in versions/ and loadable
    material_dir = materials_root / Path(*dir_name.split("/"))
    archive_payload = json.loads(
        (material_dir / "material.json").read_text(encoding="utf-8")
    )
    assert (material_dir / "versions" / f"{v1_id}.json").is_file()
    assert (material_dir / "versions" / f"{v2_id}.json").is_file()

    v1_record = load_material_version_record(
        material_dir,
        archive_payload,
        relative_directory_name=dir_name,
        version_id=v1_id,
    )
    assert v1_record.version_id == v1_id
    assert v1_record.is_virtual is False
    assert v1_record.stage_a_snapshot is not None
    assert v1_record.stage_a_snapshot["meta"]["source"] == "virtual_material"
    np.testing.assert_allclose(v1_record.optical_params["E"], virtual_params_before.E, atol=1e-5)
    np.testing.assert_allclose(v1_record.optical_params["k"], virtual_params_before.k, atol=1e-5)

    # Measured params active after promotion
    measured_active_params = load_material_params(dir_name, materials_dir=str(materials_root))
    np.testing.assert_allclose(measured_active_params.E, [0.14, 0.30, 0.74], atol=1e-5)
    np.testing.assert_allclose(measured_active_params.k, [7.1, 3.4, 1.6], atol=1e-5)

    # Rollback to v1 restores is_virtual == True and original virtual optical params
    rolled_back = activate_material_version(
        dir_name, v1_id, materials_dir=str(materials_root)
    )
    assert rolled_back["active_version_id"] == v1_id
    assert rolled_back["material"]["is_virtual"] is True
    assert rolled_back["active_version"]["is_virtual"] is False
    restored_virtual_params = load_material_params(
        dir_name, materials_dir=str(materials_root)
    )
    np.testing.assert_allclose(restored_virtual_params.E, virtual_params_before.E, atol=1e-5)
    np.testing.assert_allclose(restored_virtual_params.k, virtual_params_before.k, atol=1e-5)

    # Re-activating v2 restores measured params and is_virtual == False
    reactivated = activate_material_version(
        dir_name, v2_id, materials_dir=str(materials_root)
    )
    assert reactivated["active_version_id"] == v2_id
    assert reactivated["material"]["is_virtual"] is False
    restored_measured_params = load_material_params(
        dir_name, materials_dir=str(materials_root)
    )
    np.testing.assert_allclose(restored_measured_params.E, [0.14, 0.30, 0.74], atol=1e-5)
    np.testing.assert_allclose(restored_measured_params.k, [7.1, 3.4, 1.6], atol=1e-5)

    # Promoting an already-measured archive raises ValueError
    _write_measured_stage_a_material(materials_root, "BrandA/already-measured")
    with pytest.raises(ValueError, match="already a measured archive"):
        promote_virtual_material_to_measured(
            "BrandA/already-measured",
            measured_payload,
            materials_dir=str(materials_root),
        )


# ---------------------------------------------------------------------------
# 4. FastAPI endpoint tests (preview & promote-measured)
# ---------------------------------------------------------------------------


def test_single_stage_api_km_preview_and_promote_measured_endpoints(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_memo_caches()
    materials_root = tmp_path / "materials"
    _write_measured_stage_a_material(materials_root, "BrandA/pla-red")
    created_virtual = save_virtual_materials(
        [
            VirtualMaterialEntrySpec(
                hex_color="#CC4422",
                td_mm=1.9,
                material_name="Virtual Terracotta",
                brand="BrandV",
            )
        ],
        materials_dir=str(materials_root),
    )
    virtual_dir = created_virtual[0]["directory_name"]

    monkeypatch.setattr("core.single_stage.material_files.MATERIALS_DIR", str(materials_root))
    monkeypatch.setattr("core.material_lut_synthesis.MATERIALS_DIR", str(materials_root))
    monkeypatch.setattr("core.material_lut_provider.MATERIALS_DIR", str(materials_root))

    client = _api_client()

    # 1. POST .../secondary-calibration/preview -> 200 with 10 layers and kubelka_munk_secondary_v2
    resp_preview = client.post(
        "/api/extractor/gradient-card-materials/BrandA/pla-red/secondary-calibration/preview",
        json={
            "calibrated_hex": "#2860D8",
            "td_mm": 2.4,
            "source_type": "instrument",
            "instrument": "TD-1",
            "max_layers": 10,
        },
    )
    assert resp_preview.status_code == 200, resp_preview.text
    preview_body = resp_preview.json()
    assert preview_body["adapter_id"] == "kubelka_munk_secondary_v2"
    assert len(preview_body["layers"]) == 10

    # 2. POST .../promote-measured -> 200 with active_version_id and promoted_from_version_id
    measured_payload = _build_measured_stage_a_payload(
        material_name="Virtual Terracotta",
        E=(0.62, 0.16, 0.08),
        k=(1.9, 4.4, 7.8),
    )
    resp_promote = client.post(
        f"/api/extractor/gradient-card-materials/{virtual_dir}/promote-measured",
        json={
            "stage_a_params": measured_payload,
            "notes": "API measured promotion",
        },
    )
    assert resp_promote.status_code == 200, resp_promote.text
    promote_body = resp_promote.json()
    assert promote_body["status"] == "ok"
    assert promote_body["active_version_id"]
    assert promote_body["promoted_from_version_id"]
    assert promote_body["active_version_id"] != promote_body["promoted_from_version_id"]
