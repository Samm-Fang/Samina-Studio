"""Exact gamut and virtual archive contracts through the local API."""

from itertools import product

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


@pytest.fixture
def material_client(tmp_path, monkeypatch):
    root = tmp_path / "materials"
    monkeypatch.setattr("core.single_stage.material_files.MATERIALS_DIR", str(root))
    monkeypatch.setattr("core.material_lut_synthesis.MATERIALS_DIR", str(root))
    return TestClient(create_app(), base_url="http://localhost:8000"), root


def _create_palette(client):
    response = client.post("/api/extractor/virtual-materials", json={
        "materials": [
            {"hex_color": "#C14317", "td_mm": 0.42},
            {"hex_color": "2456DE", "td_mm": 1.08, "material_name": "Blue sample"},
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
    for projection in ("lab_points", "lab_points_3d", "rgb_points"):
        assert {tuple(color["rgb"]) for color in result[projection]} == expected_colors


def test_virtual_archive_survives_library_edit_and_zip_round_trip(material_client, tmp_path):
    client, _ = material_client
    archived = _create_palette(client)
    first = archived[0]
    name = first["directory_name"]
    assert first["virtual_material"] == {
        "hex_color": "#C14317", "td_mm": 0.42, "model": "neutral_attenuation_v1",
    }
    assert first["verification_count"] == 0
    assert first["verification_history"] == []
    assert "archive_path" not in first
    original = load_multiple_materials([name])[0]
    assert original.profile_version_id

    update_saved_stage_a_material_archive_metadata(
        directory_name=name, material_name="Renamed", display_rgb=[1, 2, 3],
    )
    rows = client.get("/api/extractor/gradient-card-materials").json()["materials"]
    edited = next(item for item in rows if item["directory_name"] == name)
    assert edited["virtual_material"] == first["virtual_material"]
    assert edited["verification_count"] == 0
    assert edited["material_name"] == "Renamed"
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
            {"hex_color": "#DD311A", "td_mm": 0.42},
            {"hex_color": "#2B56DB", "td_mm": 0.83},
            {"hex_color": "#FFDD33", "td_mm": 1.08},
            {"hex_color": "#FEFEFE", "td_mm": 0.61},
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
