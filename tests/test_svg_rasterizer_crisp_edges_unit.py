"""Regression tests for anti-alias-free SVG rasterization in color matching paths."""

from __future__ import annotations

import numpy as np
import pytest

from core.pipeline.processing_ops.svg_rasterizer import HAS_SVG, rasterize_svg

_DIAGONAL_TWO_COLOR_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    '<rect x="0" y="0" width="100" height="100" fill="#ff0000"/>'
    '<polygon points="10,10 90,30 70,90 20,70" fill="#0000ff"/>'
    "</svg>"
)


@pytest.mark.skipif(not HAS_SVG, reason="resvg-py not installed")
def test_rasterize_svg_crisp_edges_produces_no_antialiased_boundary_colors(tmp_path):
    svg_file = tmp_path / "diagonal_two_color.svg"
    svg_file.write_text(_DIAGONAL_TWO_COLOR_SVG, encoding="utf-8")

    aa_rgba = rasterize_svg(
        str(svg_file),
        target_width_mm=20.0,
        pixels_per_mm=10.0,
        crop_to_content=False,
        scale_to_target=True,
        anti_alias=True,
        _cache_result=False,
    )
    crisp_rgba = rasterize_svg(
        str(svg_file),
        target_width_mm=20.0,
        pixels_per_mm=10.0,
        crop_to_content=False,
        scale_to_target=True,
        anti_alias=False,
        _cache_result=False,
    )

    assert crisp_rgba.shape == (200, 200, 4)
    crisp_colors = {tuple(int(c) for c in row) for row in np.unique(crisp_rgba[:, :, :3].reshape(-1, 3), axis=0)}
    aa_colors = {tuple(int(c) for c in row) for row in np.unique(aa_rgba[:, :, :3].reshape(-1, 3), axis=0)}

    assert crisp_colors == {(255, 0, 0), (0, 0, 255)}
    assert len(aa_colors) > 2
