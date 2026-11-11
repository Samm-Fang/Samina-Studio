"""Explicit merged build transforms must also govern tower planning bounds."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import pytest
import trimesh

import utils.merged_bambu_3mf_writer as merged
from utils.fatcat_metadata import read_source_metadata, select_metadata_target
from utils.slicer_3mf_writer import export_scene_with_slicer_metadata


IDENTITY = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]


def _assembly(bounds: tuple[float, float, float, float, float, float]):
    min_x, min_y, min_z, max_x, max_y, max_z = bounds
    return SimpleNamespace(min_x=min_x, min_y=min_y, min_z=min_z,
        max_x=max_x, max_y=max_y, max_z=max_z, source_metadata={})


def _item(index: int, x: float = 0.0, y: float = 0.0) -> merged.MergedItem:
    return merged.MergedItem(f"object-{index}", Path(f"source-{index}.3mf"),
        (merged.MaterialSlot(index, f"Material {index}", "#112233", f"identity-{index}"),), x, y)


def _capture_request(monkeypatch, assemblies, transforms, items=None):
    captured = {}

    def capture(_layout, **kwargs):
        captured.update(kwargs)
        return None

    monkeypatch.setattr(merged, "build_wipe_tower_placement_request", capture)
    result = merged._resolve_merged_wipe_tower_placement(
        items or [_item(index) for index in range(len(assemblies))], assemblies, {},
        enable_wipe_tower_auto_placement=True, printer_id="bambu-h2d", slicer="BambuStudio",
        nozzle_size="0.4", build_transforms=transforms,
    )
    assert result == (None, (0.0, 0.0))
    return captured


@pytest.mark.parametrize("linear,translation,expected_xy,expected_height", [
    ([0, 1, 0, -1, 0, 0, 0, 0, 1], [50, 20, 3], [41, 22, 46, 32], 3),
    # X tilt and nonuniform scaling: x'=2x, y'=-0.5z, z'=3y.
    ([2, 0, 0, 0, 0, 3, 0, -0.5, 0], [10, 30, -4], [14, 28, 34, 29.5], 15),
])
def test_explicit_transform_plans_from_rotated_scaled_xyz_bounds(
    monkeypatch, linear, translation, expected_xy, expected_height,
) -> None:
    captured = _capture_request(monkeypatch, [_assembly((2, 4, 1, 12, 9, 4))], [linear + translation])
    bounds = captured["model_bounds"]
    assert [bounds.left, bounds.bottom, bounds.right, bounds.top] == pytest.approx(expected_xy)
    assert captured["model_height"] == pytest.approx(expected_height)


def test_group_bounds_include_each_objects_transformed_z_translation_and_scale(monkeypatch) -> None:
    assemblies = [_assembly((0, 0, 0, 10, 5, 2)), _assembly((-2, -1, -3, 2, 1, 3))]
    transforms = [IDENTITY + [0, 0, 10], [2, 0, 0, 0, 3, 0, 0, 0, 2, 30, 40, -2]]
    captured = _capture_request(monkeypatch, assemblies, transforms)
    bounds = captured["model_bounds"]
    assert [bounds.left, bounds.bottom, bounds.right, bounds.top] == pytest.approx([0, 0, 34, 43])
    # First object's Z is [10,12]; second object's Z is [-8,4].
    assert captured["model_height"] == pytest.approx(20)
    assert captured["material_count"] == 2


def test_default_write_keeps_bbox_minimum_placement_and_local_height_semantics(monkeypatch) -> None:
    assemblies = [_assembly((2, 4, 10, 12, 9, 12)), _assembly((-2, -1, -3, 2, 1, 3))]
    captured = _capture_request(monkeypatch, assemblies, None, [_item(0, 10, 20), _item(1, 100, 60)])
    bounds = captured["model_bounds"]
    assert [bounds.left, bounds.bottom, bounds.right, bounds.top] == pytest.approx([10, 20, 104, 62])
    assert captured["model_height"] == pytest.approx(6)


@pytest.mark.parametrize("transform", [
    IDENTITY + [0, 0], IDENTITY + [0, 0, 0, 0],
    IDENTITY + [float("nan"), 0, 0], IDENTITY + [0, 0, float("inf")],
])
def test_invalid_explicit_transform_is_rejected_before_tower_request(monkeypatch, transform) -> None:
    def unexpected(*args, **kwargs):
        pytest.fail("Invalid geometry must not reach tower planning")

    monkeypatch.setattr(merged, "build_wipe_tower_placement_request", unexpected)
    with pytest.raises(merged.MergedWriteError, match="[Tt]ransform"):
        merged._resolve_merged_wipe_tower_placement(
            [_item(0)], [_assembly((0, 0, 0, 10, 5, 2))], {},
            enable_wipe_tower_auto_placement=True, printer_id="bambu-h2d", slicer="BambuStudio",
            nozzle_size="0.4", build_transforms=[transform],
        )


def test_real_explicit_writer_keeps_rotated_geometry_and_tower_metadata_consistent(tmp_path: Path) -> None:
    source = tmp_path / "source.3mf"
    destination = tmp_path / "rotated.3mf"
    box = trimesh.creation.box(extents=(10, 5, 3))
    box.apply_translation((7, 6.5, 2.5))  # Local bbox [2,4,1] to [12,9,4].
    box.metadata["bambu_material_name"] = "Bambu PLA Black"
    scene = trimesh.Scene()
    scene.add_geometry(box, geom_name="Bambu PLA Black")
    export_scene_with_slicer_metadata(
        scene=scene, output_path=str(source), slot_names=["Bambu PLA Black"],
        preview_colors={"Bambu PLA Black": (16, 16, 16, 255)}, settings={}, color_mode="4-Color",
        printer_id="bambu-h2d", slicer="BambuStudio", enable_base_layer_height_modifier=False,
        enable_wipe_tower_auto_placement=False,
    )
    target = select_metadata_target(slicer="BambuStudio", printer_id="bambu-h2d", nozzle_size="0.4",
        device_profile_id=None, build_plate_id=None)
    slots = tuple(merged.MaterialSlot(**slot) for slot in read_source_metadata(source, target=target)["slots"])
    transform = [0, 1, 0, -1, 0, 0, 0, 0, 1, 100, 80, 0]
    merged.MergedSlicer3MFWriter().write_puzzle(
        [merged.MergedItem("rotated-object", source, slots, 0, 0)], destination,
        build_transforms=[transform], overview_png_bytes=None, metadata_target=target,
        printer_id="bambu-h2d", nozzle_size="0.4", device_profile_id=None, build_plate_id=None,
        enable_wipe_tower_auto_placement=True,
    )
    with zipfile.ZipFile(destination) as package:
        placement = json.loads(package.read("Metadata/lumina_wipe_tower_placement.json"))
        root = ET.fromstring(package.read("3D/3dmodel.model"))
        ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
        items = root.findall("m:build/m:item", ns)
        assert len(items) == 1
        actual = np.asarray([float(value) for value in items[0].get("transform").split()])
        np.testing.assert_allclose(actual[:9], transform[:9], rtol=0, atol=1e-9)
        corners = np.asarray([(x, y, z) for x in (2, 12) for y in (4, 9) for z in (1, 4)])
        transformed = corners @ actual[:9].reshape(3, 3) + actual[9:12]
        expected_xy = [transformed[:, 0].min(), transformed[:, 1].min(),
            transformed[:, 0].max(), transformed[:, 1].max()]
        assert placement["available"] is True
        assert placement["model_bounds_mm"] == pytest.approx(expected_xy)
        assert expected_xy[2] - expected_xy[0] == pytest.approx(5)
        assert expected_xy[3] - expected_xy[1] == pytest.approx(10)
