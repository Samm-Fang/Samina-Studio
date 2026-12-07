"""Exact gamut, Kubelka-Munk virtual optics, full metadata parity, and read-only TD comparison tests."""

from itertools import product
import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from api.app import create_app
from core.material_color_solver import predict_material_recipe_srgb
from core.material_lut_synthesis import load_multiple_materials
from core.single_stage.material_library import (
    export_saved_stage_a_material_archives,
    import_saved_stage_a_material_archives,
    update_saved_stage_a_material_archive_metadata,
)
from core.single_stage.virtual_material_optics import (
    VIRTUAL_OPTICS_MODEL_KM_V2,
    VIRTUAL_OPTICS_MODEL_NEUTRAL_V1,
    VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3,
    compare_material_with_td_reference,
    derive_virtual_material_optics,
)


@pytest.fixture
def material_client(tmp_path, monkeypatch):
    root = tmp_path / "materials"
    monkeypatch.setattr("core.single_stage.material_files.MATERIALS_DIR", str(root))
    monkeypatch.setattr("core.material_lut_synthesis.MATERIALS_DIR", str(root))
    return TestClient(create_app(), base_url="http://localhost:8000"), root


def _create_palette(client):
    response = client.post("/api/extractor/virtual-materials", json={
        "materials": [
            {
                "hex_color": "#C14317",
                "td_mm": 0.42,
                "brand": "Bambu Lab",
                "material_type": "PLA Basic",
                "notes": "Warm crimson test",
            },
            {
                "hex_color": "2456DE",
                "td_mm": 1.08,
                "material_name": "Blue sample",
                "brand": "Bambu Lab",
                "material_type": "PETG",
            },
        ],
    })
    assert response.status_code == 201, response.text
    return response.json()["materials"]


@pytest.mark.parametrize("substrate", ["white", "black"])
def test_gamut_matches_each_canonical_ordered_recipe(material_client, substrate):
    client, _ = material_client
    saved = _create_palette(client)
    names = [item["directory_name"] for item in saved]
    materials = load_multiple_materials(names)
    expected_colors = {
        tuple(predict_material_recipe_srgb(np.asarray(recipe), materials, 0.1, substrate))
        for recipe in product(range(2), repeat=4)
    }
    response = client.post("/api/extractor/material-gamut", json={
        "directory_names": names,
        "layer_count": 4,
        "layer_height_mm": 0.1,
        "substrate": substrate,
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["recipe_count"] == 16
    assert result["coverage_stats"]["entry_count"] == len(expected_colors)
    assert result["hue_coverage_pct"] >= 0.0
    assert result["chroma_max"] >= 0.0
    for projection in ("lab_points", "lab_points_3d", "rgb_points"):
        assert {tuple(color["rgb"]) for color in result[projection]} == expected_colors

    # Second identical call hits the optical-parameter LRU cache cleanly.
    cached_resp = client.post("/api/extractor/material-gamut", json={
        "directory_names": names,
        "layer_count": 4,
        "layer_height_mm": 0.1,
        "substrate": substrate,
    })
    assert cached_resp.status_code == 200
    assert cached_resp.json()["cached"] is True
    assert cached_resp.json()["coverage_stats"]["entry_count"] == len(expected_colors)


def test_virtual_archive_full_metadata_parity_edit_and_zip_round_trip(material_client, tmp_path):
    client, _ = material_client
    archived = _create_palette(client)
    first = archived[0]
    name = first["directory_name"]
    assert name.startswith("Bambu Lab/")
    assert first["brand"] == "Bambu Lab"
    assert first["material_type"] == "PLA BASIC"
    assert first["notes"] == "Warm crimson test"
    assert first["virtual_material"]["hex_color"] == "#C14317"
    assert first["virtual_material"]["td_mm"] == 0.42
    assert first["virtual_material"]["model"] == VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3
    assert first["virtual_material"]["scattering_s"] > 0
    assert first["verification_count"] == 0
    assert first["verification_history"] == []
    assert "archive_path" not in first
    original = load_multiple_materials([name])[0]
    assert original.profile_version_id
    # Chromatic red-orange filament must exhibit spectral channel anisotropy (k_B > k_R).
    assert float(original.k[2]) > float(original.k[0]) * 2.0

    # Edit via HTTP PATCH including material_type, brand, notes, display_rgb
    patch_resp = client.patch(f"/api/extractor/gradient-card-materials/{name}", json={
        "material_name": "Renamed",
        "brand": "PolyMaker",
        "material_type": "PLA Matte",
        "notes": "Updated note",
        "display_rgb": [1, 2, 3],
    })
    assert patch_resp.status_code == 200, patch_resp.text
    rows = client.get("/api/extractor/gradient-card-materials").json()["materials"]
    edited = next(item for item in rows if item["directory_name"] == name)
    assert edited["virtual_material"] == first["virtual_material"]
    assert edited["verification_count"] == 0
    assert edited["material_name"] == "Renamed"
    assert edited["brand"] == "PolyMaker"
    assert edited["material_type"] == "PLA MATTE"
    assert edited["notes"] == "Updated note"
    assert edited["estimated_rgb"] == [1, 2, 3]

    zip_path = tmp_path / "profile.zip"
    export_saved_stage_a_material_archives(directory_names=[name], output_path=str(zip_path))
    imported_root = tmp_path / "imported"
    result = import_saved_stage_a_material_archives(
        archive_path=str(zip_path), materials_dir=str(imported_root),
    )
    imported_name = result.imported_materials[0]["directory_name"]
    assert result.imported_materials[0]["virtual_material"] == first["virtual_material"]
    imported = load_multiple_materials([imported_name], materials_dir=str(imported_root))[0]
    np.testing.assert_allclose(imported.E, original.E)
    np.testing.assert_allclose(imported.k, original.k)
    assert imported.profile_id == original.profile_id


def test_kubelka_munk_virtual_optics_physics_invariants():
    # Monotonicity: smaller TD must produce higher attenuation on all channels.
    opaque_red = derive_virtual_material_optics("#FE3D36", 1.5)
    translucent_red = derive_virtual_material_optics("#FE3D36", 5.0)
    assert all(ko > kt for ko, kt in zip(opaque_red.k, translucent_red.k))
    # Spectral anisotropy: red reflects R (low k_R) and absorbs G/B (high k_G, k_B).
    assert translucent_red.k[1] > translucent_red.k[0] * 3.0
    assert translucent_red.k[2] > translucent_red.k[0] * 3.0
    # Extreme pure white and pure black remain finite and well-conditioned.
    pure_white = derive_virtual_material_optics("#FFFFFF", 5.0)
    pure_black = derive_virtual_material_optics("#000000", 0.6)
    assert all(np.isfinite(pure_white.k)) and all(v > 0 for v in pure_white.k)
    assert all(np.isfinite(pure_black.k)) and all(v > 0 for v in pure_black.k)
    # Legacy kubelka_munk_td_v2 and neutral_attenuation_v1 remain selectable when requested.
    km_v2 = derive_virtual_material_optics("#FE3D36", 4.0, model=VIRTUAL_OPTICS_MODEL_KM_V2)
    assert km_v2.model == VIRTUAL_OPTICS_MODEL_KM_V2
    assert km_v2.k[1] > km_v2.k[0] * 3.0
    neutral = derive_virtual_material_optics("#FE3D36", 4.0, model=VIRTUAL_OPTICS_MODEL_NEUTRAL_V1)
    assert neutral.k[0] == neutral.k[1] == neutral.k[2]

    # Saunderson-KM v3 prevents severe under-opacity on dark/chromatic filaments
    # compared with legacy bare KM v2 (calibrated against real Bambu PLA Basic archives).
    blue_v3 = derive_virtual_material_optics("#0A2989", 4.0)
    blue_v2 = derive_virtual_material_optics("#0A2989", 4.0, model=VIRTUAL_OPTICS_MODEL_KM_V2)
    black_v3 = derive_virtual_material_optics("#000000", 0.6)
    black_v2 = derive_virtual_material_optics("#000000", 0.6, model=VIRTUAL_OPTICS_MODEL_KM_V2)
    assert blue_v3.k[2] > blue_v2.k[2] * 2.0
    assert black_v3.k[0] > black_v2.k[0] * 2.0
    red_cmp_v3 = compare_material_with_td_reference(
        E_real=[0.9919, 0.0467, 0.0375],
        k_real=[2.316, 19.656, 29.46],
        reference_hex="#C12E1F",
        reference_td_mm=4.0,
    )
    red_cmp_v2 = compare_material_with_td_reference(
        E_real=[0.9919, 0.0467, 0.0375],
        k_real=[2.316, 19.656, 29.46],
        reference_hex="#C12E1F",
        reference_td_mm=4.0,
        model=VIRTUAL_OPTICS_MODEL_KM_V2,
    )
    assert red_cmp_v3["mean_delta_e00"] < red_cmp_v2["mean_delta_e00"]
    # Polychromatic passband soft saturation prevents fluorescent/overexposed L1 over white.
    green_cmp_v3 = compare_material_with_td_reference(
        E_real=[0.0049, 0.4071, 0.1026],
        k_real=[14.234, 3.126, 18.305],
        reference_hex="#0FAB5A",
        reference_td_mm=4.0,
    )
    assert green_cmp_v3["white_layers"][0]["delta_e00"] < 4.5
    cyan_v3 = derive_virtual_material_optics("#0086D6", 1.3)
    assert cyan_v3.k[0] < 35.0


def test_read_only_td_fit_comparison_never_modifies_real_archive(material_client):
    client, root = material_client
    # Create a real-like Stage A material archive (Bambu PLA Basic Red fitted optics).
    mat_dir = root / "拓竹" / "Bambu PLA Basic 红色"
    mat_dir.mkdir(parents=True)
    stage_a_payload = {
        "param_type": "stage_A",
        "meta": {"schema_version": "1.0", "layer_height_mm": 0.08},
        "parameters": {
            "channels": [{
                "channel_index": 0,
                "color_name": "Basic 红色",
                "E": [0.9919, 0.0467, 0.0375],
                "k": [2.316, 19.656, 29.46],
            }],
            "substrates": [
                {"substrate_id": "white", "C0": [1.0, 1.0, 1.0]},
                {"substrate_id": "black", "C0": [0.0, 0.0, 0.0]},
            ],
        },
    }
    archive_payload = {
        "schema_version": "1.1",
        "kind": "lumina_stage_a_material",
        "material_profile_id": "profile_real_red",
        "material_name": "Basic 红色",
        "brand": "拓竹",
        "material_type": "PLA Basic",
        "display_rgb": [254, 61, 54],
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
        "stage_a_params_file": "stage_A_parameters.json",
        "material_summary": {"estimated_rgb": [254, 61, 54], "layer_height_mm": 0.08},
        "verification_count": 1,
        "verification_runs": [],
    }
    stage_path = mat_dir / "stage_A_parameters.json"
    archive_path = mat_dir / "material.json"
    stage_path.write_text(json.dumps(stage_a_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    archive_path.write_text(json.dumps(archive_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    before_stage_bytes = stage_path.read_bytes()
    before_archive_bytes = archive_path.read_bytes()

    resp = client.post(
        "/api/extractor/gradient-card-materials/拓竹/Bambu PLA Basic 红色/compare-td-fit",
        json={"hex_color": "#FE3D36", "td_mm": 4.0, "max_layers": 8},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["read_only"] is True
    assert data["is_virtual"] is False
    assert data["fit_grade"] in ("excellent", "good")
    assert data["mean_delta_e00"] < 3.0
    assert data["equilibrium_delta_e00"] < 0.5
    assert len(data["white_layers"]) == 8
    assert len(data["black_layers"]) == 8
    assert data["estimated_td_mm"] > 1.0

    # Strict non-mutation guarantee: zero bytes touched, no versions dir created.
    assert stage_path.read_bytes() == before_stage_bytes
    assert archive_path.read_bytes() == before_archive_bytes
    assert not (mat_dir / "versions").exists()

    # Stateless endpoint also works for unsaved extractions.
    raw_resp = client.post("/api/extractor/compare-td-fit", json={
        "e_values": [0.9919, 0.0467, 0.0375],
        "k_values": [2.316, 19.656, 29.46],
        "hex_color": "#FE3D36",
        "td_mm": 4.0,
        "max_layers": 6,
    })
    assert raw_resp.status_code == 200, raw_resp.text
    assert len(raw_resp.json()["white_layers"]) == 6


def test_gamut_target_color_match_returns_verified_recipe(material_client):
    client, _ = material_client
    saved = _create_palette(client)
    names = [item["directory_name"] for item in saved]
    materials = load_multiple_materials(names)
    # Pick a guaranteed achievable color from a known recipe [0, 1, 0, 1]
    known_rgb = predict_material_recipe_srgb(np.asarray([0, 1, 0, 1]), materials, 0.08, "white")
    target_hex = "#{:02X}{:02X}{:02X}".format(*[int(v) for v in known_rgb])

    resp = client.post("/api/extractor/material-gamut/match", json={
        "directory_names": names,
        "target_hex": target_hex,
        "layer_count": 4,
        "layer_height_mm": 0.08,
        "substrate": "white",
        "top_k": 3,
    })
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["reachable"] is True
    assert payload["best_delta_e00"] == 0.0
    top = payload["matches"][0]
    repredicted = predict_material_recipe_srgb(np.asarray(top["recipe_indices"]), materials, 0.08, "white")
    assert [int(v) for v in repredicted] == top["rgb"]


def test_gamut_counts_duplicate_srgb_only_once(material_client):
    client, _ = material_client
    same_optics = {"hex_color": "#AAAAAA", "td_mm": 1}
    created = client.post("/api/extractor/virtual-materials", json={
        "materials": [same_optics, same_optics],
    })
    assert created.status_code == 201, created.text
    names = [item["directory_name"] for item in created.json()["materials"]]
    assert len(set(names)) == 2
    response = client.post("/api/extractor/material-gamut", json={"directory_names": names})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["recipe_count"] == 32
    assert result["coverage_stats"]["entry_count"] == 1


def test_ten_layer_gamut_accepts_four_materials(material_client):
    client, _ = material_client
    created = client.post("/api/extractor/virtual-materials", json={
        "materials": [
            {"hex_color": "#DD311A", "td_mm": 4.0},
            {"hex_color": "#2B56DB", "td_mm": 4.0},
            {"hex_color": "#FFDD33", "td_mm": 6.0},
            {"hex_color": "#FEFEFE", "td_mm": 5.0},
        ],
    })
    assert created.status_code == 201, created.text
    response = client.post("/api/extractor/material-gamut", json={
        "directory_names": [item["directory_name"] for item in created.json()["materials"]],
        "layer_count": 10,
    })
    assert response.status_code == 200, response.text
    gamut = response.json()
    assert gamut["recipe_count"] == 4 ** 10
    assert gamut["coverage_stats"]["entry_count"] > gamut["coverage_stats"]["plotted_point_count"]
    assert len(gamut["lab_points_3d"]) == 4_000


def test_invalid_virtual_batch_writes_no_partial_archive(material_client):
    client, root = material_client
    response = client.post("/api/extractor/virtual-materials", json={
        "materials": [
            {"hex_color": "#C14317", "td_mm": 0.42},
            {"hex_color": "#2456DE", "td_mm": 1e20},
        ],
    })
    assert response.status_code == 422
    assert not list(root.rglob("material.json"))


@pytest.mark.parametrize("names,layers", [(["same", "same"], 1), (list("abcdef"), 10)])
def test_gamut_rejects_invalid_palette_before_loading(material_client, names, layers):
    client, _ = material_client
    response = client.post("/api/extractor/material-gamut", json={
        "directory_names": names, "layer_count": layers,
    })
    assert response.status_code == 422
