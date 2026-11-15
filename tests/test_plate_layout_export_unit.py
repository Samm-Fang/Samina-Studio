"""Layout export preserves absolute build transforms through real native 3MFs."""

from dataclasses import replace
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import pytest
import trimesh

from core import wipe_tower_placement as tower
from utils import merged_bambu_3mf_writer as merged
from utils.bambu_3mf_writer import read_wipe_tower_placement_warnings
from utils.fatcat_metadata import read_source_metadata, select_metadata_target
from utils.slicer_3mf_writer import export_scene_with_slicer_metadata


# First source bbox: [2,4,1]..[12,10,5], local XY centre [7,7].
# Layout centre [75,60] => translation [68,53], Z translation -1 grounds it.
# Second bbox: [-8,3,2]..[-2,7,4], local centre [-5,5]. Its scaled 90-degree
# rotation sends that centre to [-2.5,-10]; [182.5,150] puts it at [180,140].
LAYOUT_TRANSFORMS = (
    (1, 0, 0, 0, 1, 0, 0, 0, 1, 68, 53, -1),
    (0, 2, 0, -.5, 0, 0, 0, 0, 1, 182.5, 150, -2),
)


def _make_sources(directory: Path, printer_id: str):
    target = select_metadata_target(
        slicer="BambuStudio", printer_id=printer_id, nozzle_size="0.4",
        device_profile_id=None, build_plate_id=None,
    )
    sources = [
        ((10, 6, 4), (7, 7, 3), "Bambu PLA Black", (16, 16, 16, 255)),
        ((6, 4, 2), (-5, 5, 3), "Bambu PLA White", (245, 245, 245, 255)),
    ]
    items = []
    for index, (extents, centre, name, color) in enumerate(sources):
        mesh = trimesh.creation.box(extents=extents)
        mesh.apply_translation(centre)
        mesh.metadata["bambu_material_name"] = name
        scene = trimesh.Scene()
        scene.add_geometry(mesh, geom_name=name)
        path = directory / f"source-{index}.3mf"
        export_scene_with_slicer_metadata(
            scene=scene, output_path=str(path), slot_names=[name], preview_colors={name: color},
            settings={}, color_mode="4-Color", printer_id=printer_id, slicer="BambuStudio",
            enable_base_layer_height_modifier=False, enable_wipe_tower_auto_placement=False,
        )
        source_slots = read_source_metadata(path, target=target)["slots"]
        assert len(source_slots) == 1
        slots = (replace(merged.MaterialSlot(**source_slots[0]), slot_id=index, source_slot_index=0),)
        # These batch minima deliberately differ from layout's absolute transform.
        items.append(merged.MergedItem(f"layout-object-{index}", path, slots, 2, 3))
    return items, target, printer_id


@pytest.fixture(scope="module")
def real_layout_sources(tmp_path_factory):
    return _make_sources(tmp_path_factory.mktemp("layout-sources"), "bambu-h2d")


def _write_layout(sources, output_path: Path, transforms, *, enabled: bool) -> None:
    items, target, printer_id = sources
    merged.MergedSlicer3MFWriter().write_layout(
        items, output_path, build_transforms=transforms, overview_png_bytes=None,
        metadata_target=target, printer_id=printer_id, nozzle_size="0.4",
        device_profile_id=None, build_plate_id=None, enable_wipe_tower_auto_placement=enabled,
    )


def _read_build_transforms(path: Path) -> np.ndarray:
    with zipfile.ZipFile(path) as package:
        root = ET.fromstring(package.read("3D/3dmodel.model"))
    namespace = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
    items = root.findall("./m:build/m:item", namespace)
    assert len(items) == 2
    assert all(item.attrib.get("printable") == "1" for item in items)
    return np.array([[float(value) for value in item.attrib["transform"].split()] for item in items])


@pytest.mark.parametrize("enabled", [True, False])
def test_real_layout_export_preserves_all_twelve_absolute_transform_values(
    real_layout_sources, tmp_path, monkeypatch, enabled,
) -> None:
    requests = []
    solve = tower.solve_wipe_tower_placement

    def record_request(request):
        requests.append(request)
        return solve(request)

    monkeypatch.setattr(tower, "solve_wipe_tower_placement", record_request)
    transforms = [list(transform) for transform in LAYOUT_TRANSFORMS]
    output = tmp_path / "layout.3mf"
    _write_layout(real_layout_sources, output, transforms, enabled=enabled)

    np.testing.assert_allclose(_read_build_transforms(output), LAYOUT_TRANSFORMS, rtol=0, atol=1e-9)
    assert transforms == [list(transform) for transform in LAYOUT_TRANSFORMS]
    if enabled:
        assert len(requests) == 1
        assert requests[0].model_translation_locked is True
        # Hand-calculated bounds: first [70,57]..[80,63], second [179,134]..[181,146].
        bounds = requests[0].model_bounds
        assert (bounds.left, bounds.bottom, bounds.right, bounds.top) == pytest.approx((70, 57, 181, 146))
        assert requests[0].model_height == pytest.approx(4)
        assert requests[0].material_count == 2
    else:
        assert requests == []


def test_layout_rejects_a_tower_result_that_would_translate_objects(
    real_layout_sources, tmp_path, monkeypatch,
) -> None:
    solve = tower.solve_wipe_tower_placement

    def move_group(request):
        return replace(
            solve(request), model_translation=(3.0, -4.0),
            requires_manual_adjustment=False, model_brim_requires_review=False,
        )

    monkeypatch.setattr(tower, "solve_wipe_tower_placement", move_group)
    output = tmp_path / "must-not-move.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)(translat|locked|layout)"):
        _write_layout(real_layout_sources, output, LAYOUT_TRANSFORMS, enabled=True)
    assert not output.exists()


def test_real_no_room_for_tower_keeps_layout_and_manual_warning(tmp_path) -> None:
    sources = _make_sources(tmp_path, "bambu-a1-mini")
    # Union bbox [.5,.5]..[179.5,179.5] leaves no tower strip on the 180 mm bed.
    transforms = [
        [1, 0, 0, 0, 1, 0, 0, 0, 1, -1.5, -3.5, -1],
        [0, 2, 0, -.5, 0, 0, 0, 0, 1, 181, 183.5, -2],
    ]
    output = tmp_path / "manual-tower-layout.3mf"
    _write_layout(sources, output, transforms, enabled=True)

    np.testing.assert_allclose(_read_build_transforms(output), transforms, rtol=0, atol=1e-9)
    assert read_wipe_tower_placement_warnings(output) == [tower.WIPE_TOWER_MANUAL_WARNING_CODE]
    with zipfile.ZipFile(output) as package:
        placement = json.loads(package.read("Metadata/lumina_wipe_tower_placement.json"))
    assert placement["requires_manual_adjustment"] is True
    assert placement["placement_applied"] is False
    assert placement["adapted"] is False


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("index", range(12))
def test_every_transform_component_must_be_finite_even_when_tower_is_disabled(
    real_layout_sources, tmp_path, enabled, index,
) -> None:
    transforms = [list(transform) for transform in LAYOUT_TRANSFORMS]
    transforms[1][index] = float("nan")
    output = tmp_path / "invalid-transform.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)transform"):
        _write_layout(real_layout_sources, output, transforms, enabled=enabled)
    assert not output.exists()


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("invalid", [
    list(LAYOUT_TRANSFORMS[0])[:-1], list(LAYOUT_TRANSFORMS[0]) + [0],
    [float("inf"), *LAYOUT_TRANSFORMS[0][1:]],
    [*LAYOUT_TRANSFORMS[0][:-1], float("-inf")],
])
def test_wrong_shape_or_infinite_transform_never_writes_a_package(
    real_layout_sources, tmp_path, enabled, invalid,
) -> None:
    output = tmp_path / "invalid-shape.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)transform"):
        _write_layout(real_layout_sources, output, [invalid, LAYOUT_TRANSFORMS[1]], enabled=enabled)
    assert not output.exists()


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("count", [0, 1, 3])
def test_transform_count_must_match_the_object_count(real_layout_sources, tmp_path, enabled, count) -> None:
    output = tmp_path / "wrong-count.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)(transform|count|length)"):
        _write_layout(real_layout_sources, output, [LAYOUT_TRANSFORMS[0]] * count, enabled=enabled)
    assert not output.exists()
