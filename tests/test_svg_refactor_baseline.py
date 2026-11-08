"""Source-to-print baseline for R08/A09 before project-state migration.

These analytic shapes test geometry, not nozzle printability or slicer output.
The native extension is required: a missing engine must not silently pass.
"""
from pathlib import Path

import pytest
from shapely.affinity import scale
from shapely.geometry import box
from shapely.ops import unary_union

from core.native_svg_adapter import NativeSvgGeometry, analyze_native_svg
from core.svg_coordinate_domain import project_print_regions


FIXTURE = Path(__file__).parent / "fixtures/svg_regression/case_001_detail_contract.svg"
EXPECTED = {
    (255, 0, 0): box(2, 2, 18, 18).difference(box(6, 6, 14, 14)),
    (0, 255, 0): box(22, 2, 22.02, 18),
    (0, 0, 255): box(26, 2, 26.1, 2.1),
    (255, 255, 0): box(2, 24, 10, 32),
    (0, 255, 255): box(10, 24, 18, 32),
}


@pytest.mark.parametrize("width_mm", [20.0, 40.0, 100.0])
def test_detail_ownership_survives_native_parse_and_print_projection(width_mm: float) -> None:
    result = analyze_native_svg(str(FIXTURE), width_mm, 0.001)
    assert isinstance(result, NativeSvgGeometry), "Baseline requires native geometry, not fallback"
    ratio = width_mm / 40.0
    source_regions = [shape["geometry"] for shape in result.clipped_shapes]
    grid_mm = 0.0001
    print_regions = project_print_regions(
        source_regions, mm_per_unit=result.scale_factor, grid_mm=grid_mm,
    )
    for stage, regions, mm_per_unit in (
        ("native", source_regions, result.scale_factor),
        ("print", print_regions, grid_mm),
    ):
        by_color = {}
        for shape, geometry in zip(result.clipped_shapes, regions, strict=True):
            by_color.setdefault(tuple(shape["color"]), []).append(
                scale(geometry, xfact=mm_per_unit, yfact=mm_per_unit, origin=(0, 0)),
            )
        assert set(by_color) == set(EXPECTED), stage
        actual = {color: unary_union(parts) for color, parts in by_color.items()}
        for color, expected in EXPECTED.items():
            expected_mm = scale(expected, xfact=ratio, yfact=ratio, origin=(0, 0))
            assert not actual[color].is_empty, (stage, color)
            assert actual[color].symmetric_difference(expected_mm).area < 1e-7, (stage, color)
        hole = scale(box(6, 6, 14, 14), xfact=ratio, yfact=ratio, origin=(0, 0))
        assert unary_union(list(actual.values())).intersection(hole).area < 1e-7, stage
        yellow, cyan = actual[(255, 255, 0)], actual[(0, 255, 255)]
        assert yellow.intersection(cyan).area == 0, stage
        assert yellow.boundary.intersection(cyan.boundary).length == pytest.approx(8 * ratio), stage
