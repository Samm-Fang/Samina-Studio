"""Physical plate-Z contracts on real, continuous native SVG solids."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import pytest
import trimesh
from shapely import affinity
from shapely.geometry import GeometryCollection, Polygon, box

from core.mesh_export_parts import get_mesh_export_part_ranges
from core.svg_coordinate_domain import SvgCoordinateDomain
from core.vector_engine import VectorAnalysis, VectorProcessor
from core.vector_structure import VectorStructurePlan


PLANS = {
    "up": [0, 200, 400, 600, 680, 760],
    "down": [0, 80, 160, 360, 560, 760],
    "double": [0, 80, 160, 360, 560, 760, 840, 920],
}


@pytest.fixture
def native_analysis() -> VectorAnalysis:
    """Use an asymmetric sloped contour, a through-hole and touching regions."""
    footprint = Polygon(
        [(0, 0), (12, 0), (12, 8), (3, 8), (0, 5)],
        holes=[[(6, 2), (9, 2), (9, 5), (6, 5)]],
    )
    domain = SvgCoordinateDomain(1 / 1024, 1.0, (0, 0, 12, 8))
    footprint = domain.restore_precision(footprint)
    left = domain.restore_precision(footprint.intersection(box(-1, -1, 4, 9)))
    right = domain.restore_precision(footprint.intersection(box(4, -1, 13, 9)))
    matched = [
        {"geometry": left, "recipe": [0, 1], "matched_rgb": (255, 0, 0)},
        {"geometry": right, "recipe": [1, 1], "matched_rgb": (255, 255, 255)},
    ]
    return VectorAnalysis(
        shape_data=[{"poly": item["geometry"]} for item in matched],
        clipped_shapes=[{"geometry": item["geometry"]} for item in matched],
        matched_shapes=matched,
        silhouette=footprint,
        scale_factor=1.0,
        bbox=(0.0, 0.0, 12.0, 8.0),
        color_conf={},
        slot_names=["Red", "White"],
        num_channels=2,
        num_layers=2,
        preview_colors={0: [255, 0, 0, 255], 1: [255, 255, 255, 255]},
        svg_coordinate_domain=domain,
        # A precomputed structure is a supported analysis input. Keep this
        # fixture's exact sloped boundary and hole without contour cleanup.
        structure_plan=VectorStructurePlan(
            footprint, footprint, GeometryCollection(), 0.0, 1.0, domain.grid_size,
        ),
    )


def _processor(face: str, *, merge_backing: bool = False) -> VectorProcessor:
    processor = VectorProcessor.__new__(VectorProcessor)
    processor.color_mode = "5-Color Extended" if face == "up" else "4-Color (RYBW)"
    processor.layer_height_mm = 0.08
    processor.enable_fridge_magnet = False
    processor.enable_coating = False
    processor.enable_outline = False
    processor._merge_backing_into_material = merge_backing
    return processor


def _build(
    processor: VectorProcessor,
    analysis: VectorAnalysis,
    face: str,
    boundaries: Sequence[int],
    **kwargs,
) -> trimesh.Scene:
    return processor.build_mesh(
        analysis=analysis,
        thickness_mm=kwargs.pop("thickness_mm", 0.6),
        structure_mode="Double-sided" if face == "double" else "Single-sided",
        backing_color_id=kwargs.pop("backing_color_id", 1),
        plate_z_boundaries_um=boundaries,
        **kwargs,
    )


def _output_xy(geometry, face: str):
    return affinity.scale(
        geometry, xfact=-1 if face == "down" else 1, yfact=-1, origin=(0, 0),
    )


def _section(mesh: trimesh.Trimesh, z: float):
    """Union real closed-shell sections; internal shell contacts are not air."""
    result = GeometryCollection()
    for component in mesh.split(only_watertight=False):
        section = component.section(plane_origin=(0, 0, z), plane_normal=(0, 0, 1))
        if section is None:
            continue
        component_section = GeometryCollection()
        for loop in section.discrete:
            np.testing.assert_allclose(loop[0], loop[-1], atol=1e-8)
            component_section = component_section.symmetric_difference(Polygon(loop[:, :2]))
        result = result.union(component_section)
    return result


def _assert_closed(mesh: trimesh.Trimesh) -> None:
    assert mesh.is_watertight
    assert mesh.is_winding_consistent
    assert mesh.volume > 0
    edges = np.sort(np.asarray(mesh.edges, dtype=np.int64), axis=1)
    _unique, incidence = np.unique(edges, axis=0, return_counts=True)
    assert np.all(incidence == 2)
    assert get_mesh_export_part_ranges(mesh) == ()


def test_selectable_face_up_keeps_svg_unmirrored_and_backing_on_bed(native_analysis):
    processor = _processor("down")
    scene = processor.build_mesh(
        analysis=native_analysis, thickness_mm=0.60, structure_mode="Single-sided face-up",
        backing_color_id=1, plate_z_boundaries_um=PLANS["up"],
    )
    np.testing.assert_allclose(scene.geometry["Board"].bounds[:, 2], [0.0, 0.60], atol=1e-8)
    np.testing.assert_allclose(scene.geometry["Red"].bounds[:, 2], [0.68, 0.76], atol=1e-8)
    expected_red = _output_xy(native_analysis.matched_shapes[0]["geometry"], "up")
    assert _section(scene.geometry["Red"], 0.72).symmetric_difference(expected_red).area < 1e-7


@pytest.mark.parametrize("face", PLANS)
@pytest.mark.parametrize("boundary_type", [list, tuple])
def test_native_plate_plan_keeps_exact_intervals_volumes_holes_and_orientation(
    native_analysis: VectorAnalysis, face: str, boundary_type,
) -> None:
    edges = PLANS[face]
    scene = _build(_processor(face), native_analysis, face, boundary_type(edges))
    assert scene.metadata["plate_z_boundaries_um"] == tuple(edges)
    assert set(scene.geometry) == {"Red", "White", "Board"}
    footprint = _output_xy(native_analysis.silhouette, face)
    left = _output_xy(native_analysis.matched_shapes[0]["geometry"], face)
    right = _output_xy(native_analysis.matched_shapes[1]["geometry"], face)
    board_interval = (0.0, 0.6) if face == "up" else (0.16, 0.76)
    np.testing.assert_allclose(scene.geometry["Board"].bounds[:, 2], board_interval, atol=1e-9)
    assert scene.bounds[0, 2] == pytest.approx(0.0, abs=1e-9)
    assert scene.bounds[1, 2] == pytest.approx(edges[-1] / 1000, abs=1e-9)
    copies = 2 if face == "double" else 1
    assert scene.geometry["Board"].volume == pytest.approx(footprint.area * 0.6)
    assert scene.geometry["Red"].volume == pytest.approx(left.area * 0.08 * copies)
    assert scene.geometry["White"].volume == pytest.approx((footprint.area + right.area) * 0.08 * copies)
    assert np.unique(scene.geometry["Board"].visual.face_colors, axis=0).tolist() == [[255, 255, 255, 255]]
    expected_red = {
        "up": {4}, "down": {0}, "double": {0, 6},
    }[face]
    for mesh in scene.geometry.values():
        _assert_closed(mesh)
        assert all(np.min(np.abs(np.asarray(edges) / 1000 - z)) < 1e-9 for z in np.unique(mesh.vertices[:, 2]))
    for index, (low, high) in enumerate(zip(edges, edges[1:])):
        z = (low + high) / 2000
        is_board = board_interval[0] < z < board_interval[1]
        red = left if index in expected_red else GeometryCollection()
        white = right if index in expected_red else footprint
        expected = {
            "Board": footprint if is_board else GeometryCollection(),
            "Red": GeometryCollection() if is_board else red,
            "White": GeometryCollection() if is_board else white,
        }
        for name, geometry in expected.items():
            actual = _section(scene.geometry[name], z)
            assert actual.symmetric_difference(geometry).area < 1e-7, (face, index, name)
    assert len(_section(scene.geometry["Board"], sum(board_interval) / 2).interiors) == 1


@pytest.mark.parametrize("face", PLANS)
def test_native_plate_backing_merges_into_nonzero_material_without_contact_gap(
    native_analysis: VectorAnalysis, face: str,
) -> None:
    scene = _build(_processor(face, merge_backing=True), native_analysis, face, PLANS[face])
    assert set(scene.geometry) == {"Red", "White"}
    white = scene.geometry["White"]
    _assert_closed(white)
    # Native meshing retains independent closed slabs for different XY
    # footprints. Physical contact does not require welding their indices.
    for shell in white.split(only_watertight=False):
        _assert_closed(shell)
    footprint_area = native_analysis.silhouette.area
    right_area = native_analysis.matched_shapes[1]["geometry"].area
    copies = 2 if face == "double" else 1
    assert white.volume == pytest.approx(footprint_area * 0.6 + (footprint_area + right_area) * 0.08 * copies)
    contacts = (0.6,) if face == "up" else ((0.16, 0.76) if face == "double" else (0.16,))
    expected = _output_xy(native_analysis.silhouette, face)
    for contact in contacts:
        for z in (contact - 1e-5, contact + 1e-5):
            assert _section(white, z).symmetric_difference(expected).area < 1e-7


@pytest.mark.parametrize("face", PLANS)
def test_omitting_plate_plan_preserves_historical_rounded_backing(
    native_analysis: VectorAnalysis, face: str,
) -> None:
    processor = _processor(face)
    args = dict(analysis=native_analysis, thickness_mm=0.6,
                structure_mode="Double-sided" if face == "double" else "Single-sided", backing_color_id=1)
    omitted = processor.build_mesh(**args)
    explicit_none = processor.build_mesh(**args, plate_z_boundaries_um=None)
    assert omitted.geometry.keys() == explicit_none.geometry.keys()
    for name, mesh in omitted.geometry.items():
        np.testing.assert_array_equal(mesh.vertices, explicit_none.geometry[name].vertices)
        np.testing.assert_array_equal(mesh.faces, explicit_none.geometry[name].faces)
    board = omitted.geometry["Board"]
    assert board.bounds[1, 2] - board.bounds[0, 2] == pytest.approx(0.64)
    assert board.bounds[0, 2] == pytest.approx(0 if face == "up" else 0.165)


@pytest.mark.parametrize("face", PLANS)
def test_native_plate_rejects_backing_thickness_conflict(native_analysis, face):
    with pytest.raises(ValueError, match="[Bb]acking thickness"):
        _build(_processor(face), native_analysis, face, PLANS[face], thickness_mm=0.64)


@pytest.mark.parametrize("face", PLANS)
def test_native_plate_rejects_optical_height_conflict(native_analysis, face):
    processor = _processor(face)
    processor.layer_height_mm = 0.1
    with pytest.raises(ValueError, match="[Oo]ptical.*layer"):
        _build(processor, native_analysis, face, PLANS[face])


@pytest.mark.parametrize("face", PLANS)
@pytest.mark.parametrize("recipe", [[0], [0, 1, 1]])
def test_native_plate_rejects_recipe_depth_mismatch(native_analysis, face, recipe):
    native_analysis.matched_shapes[0]["recipe"] = recipe
    with pytest.raises(ValueError, match="[Rr]ecipe|[Ll]ayer"):
        _build(_processor(face), native_analysis, face, PLANS[face])


@pytest.mark.parametrize("feature", ["relief", "magnet", "coating", "outline"])
@pytest.mark.parametrize("face", PLANS)
def test_native_plate_rejects_unplanned_auxiliary_geometry(native_analysis, feature, face):
    processor = _processor(face)
    kwargs = {}
    if feature == "relief":
        kwargs["enable_relief"] = True
    else:
        setattr(processor, {"magnet": "enable_fridge_magnet", "coating": "enable_coating", "outline": "enable_outline"}[feature], True)
    with pytest.raises(ValueError, match="[Pp]late|[Aa]uxiliary|[Uu]nsupported"):
        _build(processor, native_analysis, face, PLANS[face], **kwargs)


@pytest.mark.parametrize("recipe", [[-2, 1], [2, 1], [0.5, 1], [True, False]])
def test_native_plate_rejects_material_indices_outside_palette(native_analysis, recipe):
    native_analysis.matched_shapes[0]["recipe"] = recipe
    with pytest.raises(ValueError, match="material.*palette"):
        _build(_processor("down"), native_analysis, "down", PLANS["down"])


@pytest.mark.parametrize("backing_id", [-1, 2, True, 1.0])
def test_native_plate_rejects_invalid_backing_material_index(native_analysis, backing_id):
    with pytest.raises(ValueError, match="backing material.*palette"):
        _build(_processor("down"), native_analysis, "down", PLANS["down"], backing_color_id=backing_id)
