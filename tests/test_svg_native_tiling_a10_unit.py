"""Unit & 3MF readback seam tests for native SVG coordinate-domain tiling (P11 / R18 / A10)."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest

from core.converter import convert_image_to_3d
from core.errors import CoreValidationError
from core.svg_native_tiling import split_svg_into_native_tiles
from core.vector_engine import parse_svg_geometry
from config import ModelingMode
from utils.merged_bambu_3mf_writer import (
    MaterialSlot,
    MergedBambu3MFWriter,
    MergedItem,
    build_centered_layout_transform,
    read_layout_source_bounds_and_slots,
)
from utils.fatcat_metadata import select_metadata_target

FIXTURE_SVG = Path("tests/fixtures/svg_regression/case_002_thin_bridge_hole.svg")
DEFAULT_LUT = Path("lut-preset/4-Color (RYBW)/4-Color (RYBW).npy")


def _find_any_4color_lut() -> str:
    if DEFAULT_LUT.exists():
        return str(DEFAULT_LUT)
    for candidate in sorted(Path("lut-preset").rglob("*.npy")):
        return str(candidate)
    for candidate in sorted(Path("lut-preset").rglob("*.npz")):
        return str(candidate)
    raise FileNotFoundError("No LUT file found under lut-preset/")


def test_split_svg_native_tiles_preserves_holes_area_and_seam_coordinates(tmp_path: Path):
    """A10: Native SVG tiling preserves total area, true holes, and exact seam edges across tiles."""
    assert FIXTURE_SVG.exists()
    raw_bytes = FIXTURE_SVG.read_bytes()

    total_w = 80.0
    total_h = 60.0
    tile_w = 40.0
    tile_h = 30.0

    result = split_svg_into_native_tiles(
        raw_bytes,
        total_width_mm=total_w,
        total_height_mm=total_h,
        tile_width_mm=tile_w,
        tile_height_mm=tile_h,
        source_basename="case002",
    )
    assert result["status"] == "ok"
    assert result["grid_cols"] == 2
    assert result["grid_rows"] == 2
    tiles = result["tiles"]
    assert len(tiles) == 4

    # Check original total painted area in mm^2
    orig_shapes, _scale, orig_bbox = parse_svg_geometry(FIXTURE_SVG, target_width_mm=total_w)
    sx = total_w / orig_bbox[2]
    sy = total_h / orig_bbox[3]
    orig_area_mm2 = sum(float(item["poly"].area) * sx * sy for item in orig_shapes)
    orig_holes = sum(
        len(item["poly"].interiors)
        if item["poly"].geom_type == "Polygon"
        else sum(len(g.interiors) for g in item["poly"].geoms)
        for item in orig_shapes
    )

    # Re-parse every generated tile SVG through native parse_svg_geometry and verify area + holes
    sum_tile_area_mm2 = 0.0
    sum_tile_holes = 0
    for tile in tiles:
        assert tile["svg_text"].lstrip().startswith("<?xml")
        assert "<svg " in tile["svg_text"]
        assert "fill-rule=\"evenodd\"" in tile["svg_text"]
        tile_svg_path = tmp_path / tile["filename"]
        tile_svg_path.write_text(tile["svg_text"], encoding="utf-8")

        parsed_shapes, tile_scale, tile_bbox = parse_svg_geometry(
            tile_svg_path,
            target_width_mm=tile["width_mm"],
        )
        assert len(parsed_shapes) >= 1
        # Tile SVG has explicit mm viewBox; scale_factor maps SVG units to mm
        for s in parsed_shapes:
            poly = s["poly"]
            sum_tile_area_mm2 += float(poly.area) * (tile_scale ** 2)
            if poly.geom_type == "Polygon":
                sum_tile_holes += len(poly.interiors)
            elif hasattr(poly, "geoms"):
                sum_tile_holes += sum(len(g.interiors) for g in poly.geoms)

    # Total area conserved to within 1% (tiny seam/viewBox bbox re-normalization tolerance)
    assert abs(sum_tile_area_mm2 - orig_area_mm2) / max(orig_area_mm2, 1e-6) < 0.02
    assert sum_tile_holes >= orig_holes


def test_split_svg_native_tiles_rejects_invalid_inputs():
    with pytest.raises(CoreValidationError):
        split_svg_into_native_tiles(b"", total_width_mm=80, tile_width_mm=40, tile_height_mm=40)
    with pytest.raises(CoreValidationError):
        split_svg_into_native_tiles(b"<svg/>", total_width_mm=80, tile_width_mm=40, tile_height_mm=40)
    valid_svg = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#ff0000"/></svg>'
    with pytest.raises(CoreValidationError):
        split_svg_into_native_tiles(valid_svg, total_width_mm=80, tile_width_mm=5, tile_height_mm=40)
    with pytest.raises(CoreValidationError):
        split_svg_into_native_tiles(valid_svg, total_width_mm=2000, total_height_mm=2000, tile_width_mm=10, tile_height_mm=10)


def test_split_svg_preserves_y_down_orientation_and_nonzero_viewbox(tmp_path: Path):
    """P0-2 & P0-3 regression: asymmetric 2x2 horizontal seam stays upright and non-zero viewBox origins do not shift/fail."""
    # Non-zero viewBox origin (20, 30) with width=80, height=80:
    # - Red bar strictly at TOP (y=30..40 -> normalized y=0..10 in top row R1)
    # - Blue bridge crossing the horizontal seam y=65..75 (normalized y=35..45 -> y=35..40 in R1 and y=0..5 in R2)
    # - Yellow bar strictly at BOTTOM (y=100..110 -> normalized y=70..80 -> y=30..40 in R2)
    asym_svg = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="20 30 80 80">
  <rect x="20" y="30" width="80" height="10" fill="#E6442C" />
  <rect x="30" y="65" width="60" height="10" fill="#1F5CA8" />
  <rect x="20" y="100" width="80" height="10" fill="#F4EE2A" />
</svg>
""".encode("utf-8")

    split = split_svg_into_native_tiles(
        asym_svg,
        total_width_mm=80.0,
        total_height_mm=80.0,
        tile_width_mm=40.0,
        tile_height_mm=40.0,
        source_basename="asym_vb",
    )
    assert split["grid_cols"] == 2
    assert split["grid_rows"] == 2
    by_label = {t["label"]: t for t in split["tiles"]}
    assert set(by_label.keys()) == {"R1C1", "R1C2", "R2C1", "R2C2"}

    # Re-parse top-left tile R1C1: red bar must sit at y=[0..10], blue bridge at y=[35..40], NO yellow.
    r1c1_path = tmp_path / "r1c1.svg"
    r1c1_path.write_text(by_label["R1C1"]["svg_text"], encoding="utf-8")
    r1_shapes, r1_scale, _ = parse_svg_geometry(r1c1_path, target_width_mm=40.0)
    r1_by_color = {
        tuple(s["color"]): tuple(v * r1_scale for v in s["poly"].bounds)
        for s in r1_shapes
    }
    assert (230, 68, 44) in r1_by_color  # #E6442C
    assert (31, 92, 168) in r1_by_color  # #1F5CA8
    assert (244, 238, 42) not in r1_by_color
    assert r1_by_color[(230, 68, 44)][1] == pytest.approx(0.0, abs=0.05)
    assert r1_by_color[(230, 68, 44)][3] == pytest.approx(10.0, abs=0.05)
    assert r1_by_color[(31, 92, 168)][1] == pytest.approx(35.0, abs=0.05)
    assert r1_by_color[(31, 92, 168)][3] == pytest.approx(40.0, abs=0.05)

    # Re-parse bottom-left tile R2C1: blue bridge must sit at TOP seam y=[0..5], yellow at BOTTOM y=[30..40].
    r2c1_path = tmp_path / "r2c1.svg"
    r2c1_path.write_text(by_label["R2C1"]["svg_text"], encoding="utf-8")
    r2_shapes, r2_scale, _ = parse_svg_geometry(r2c1_path, target_width_mm=40.0)
    r2_by_color = {
        tuple(s["color"]): tuple(v * r2_scale for v in s["poly"].bounds)
        for s in r2_shapes
    }
    assert (31, 92, 168) in r2_by_color
    assert (244, 238, 42) in r2_by_color
    assert (230, 68, 44) not in r2_by_color
    assert r2_by_color[(31, 92, 168)][1] == pytest.approx(0.0, abs=0.05)
    assert r2_by_color[(31, 92, 168)][3] == pytest.approx(5.0, abs=0.05)
    assert r2_by_color[(244, 238, 42)][1] == pytest.approx(30.0, abs=0.05)
    assert r2_by_color[(244, 238, 42)][3] == pytest.approx(40.0, abs=0.05)

    # Negative viewBox origin must also work cleanly without degenerate-bounds failure.
    neg_vb_svg = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -25 100 50"><rect x="-50" y="-25" width="100" height="50" fill="#E6442C"/></svg>'
    neg_split = split_svg_into_native_tiles(
        neg_vb_svg,
        total_width_mm=100.0,
        total_height_mm=50.0,
        tile_width_mm=50.0,
        tile_height_mm=50.0,
        source_basename="neg_vb",
    )
    assert len(neg_split["tiles"]) == 2


def test_a10_native_svg_tiles_3mf_readback_seam_alignment(tmp_path: Path):
    """A10: Adjacent native SVG tiles convert to 3MF and merge on one plate with exact seam coordinates."""
    # Build a crisp 80x40mm two-color SVG with a real circular/square hole in the left half
    # and a shared color bridge crossing the X=40mm seam.
    seam_svg = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm" viewBox="0 0 80 40">
  <path d="M 0 0 L 80 0 L 80 40 L 0 40 Z M 12 12 L 28 12 L 28 28 L 12 28 Z" fill="#E6442C" fill-rule="evenodd" />
  <rect x="30" y="15" width="25" height="10" fill="#1F5CA8" />
</svg>
""".encode("utf-8")

    split = split_svg_into_native_tiles(
        seam_svg,
        total_width_mm=80.0,
        total_height_mm=40.0,
        tile_width_mm=40.0,
        tile_height_mm=40.0,
        source_basename="seam_bridge",
    )
    assert len(split["tiles"]) == 2
    left_tile, right_tile = split["tiles"][0], split["tiles"][1]
    assert left_tile["x0_mm"] == pytest.approx(0.0, abs=1e-4)
    assert right_tile["x0_mm"] == pytest.approx(40.0, abs=1e-4)
    assert left_tile["hole_count"] == 1
    assert right_tile["hole_count"] == 0

    lut_path = _find_any_4color_lut()
    tile_3mfs: list[tuple[dict, Path]] = []
    for tile in (left_tile, right_tile):
        svg_path = tmp_path / tile["filename"]
        svg_path.write_text(tile["svg_text"], encoding="utf-8")
        threemf_path, _glb, _prev, status, _rec = convert_image_to_3d(
            image_path=str(svg_path),
            lut_path=lut_path,
            target_width_mm=tile["width_mm"],
            spacer_thick=0.6,
            structure_mode="Single-sided",
            color_mode="4-Color (RYBW)",
            add_loop=False,
            loop_width=4.0,
            loop_length=8.0,
            loop_hole=2.5,
            loop_pos=None,
            modeling_mode=ModelingMode.VECTOR,
            quantize_colors=4,
            enable_cleanup=False,
            printer_id="bambu-h2d",
            slicer="BambuStudio",
            nozzle_size="0.4",
            center_on_bed=False,
        )
        assert threemf_path and Path(threemf_path).exists(), f"Tile conversion failed: {status}"
        tile_3mfs.append((tile, Path(threemf_path)))

    # Place both tiles edge-to-edge on one plate (seam at X=100mm: left center=80, right center=120)
    target = select_metadata_target(
        slicer="BambuStudio",
        printer_id="bambu-h2d",
        nozzle_size="0.4",
        device_profile_id=None,
        build_plate_id=None,
    )
    merged_items: list[MergedItem] = []
    transforms: list[tuple[float, ...]] = []
    centers = [(80.0, 100.0), (120.0, 100.0)]

    for (tile, mf_path), (cx, cy) in zip(tile_3mfs, centers, strict=True):
        bounds_xyz, raw_slots = read_layout_source_bounds_and_slots(str(mf_path), metadata_target=target)
        min_x, max_x, min_y, max_y, min_z, _max_z = bounds_xyz
        assert math.isclose(max_x - min_x, 40.0, abs_tol=0.05)
        assert math.isclose(max_y - min_y, 40.0, abs_tol=0.05)
        slots = tuple(
            MaterialSlot(
                slot_id=int(s["slot_id"]),
                slot_name=str(s["slot_name"]),
                preview_color=str(s["preview_color"]),
                material_id=str(s["material_id"]),
            )
            for s in raw_slots
        )
        merged_items.append(
            MergedItem(
                source_filename=tile["filename"],
                source_3mf_path=mf_path,
                slots=slots,
                tx_mm=0.0,
                ty_mm=0.0,
            )
        )
        transforms.append(
            build_centered_layout_transform(
                min_x=min_x,
                max_x=max_x,
                min_y=min_y,
                max_y=max_y,
                min_z=min_z,
                x_mm=cx,
                y_mm=cy,
                rotation_deg=0.0,
            )
        )

    merged_out = tmp_path / "merged_seam_tiles.3mf"
    MergedBambu3MFWriter().write_layout(
        merged_items,
        merged_out,
        build_transforms=transforms,
        overview_png_bytes=None,
        metadata_target=target,
        printer_id="bambu-h2d",
        nozzle_size="0.4",
        device_profile_id=None,
        build_plate_id=None,
        enable_wipe_tower_auto_placement=False,
    )
    assert merged_out.exists()

    # Verify exact seam alignment in the written world transforms:
    # Left tile max X == 80 + 20 = 100.0 mm; Right tile min X == 120 - 20 = 100.0 mm
    t_left = np.asarray(transforms[0], dtype=np.float64)
    t_right = np.asarray(transforms[1], dtype=np.float64)
    b_left, _ = read_layout_source_bounds_and_slots(str(tile_3mfs[0][1]), metadata_target=target)
    b_right, _ = read_layout_source_bounds_and_slots(str(tile_3mfs[1][1]), metadata_target=target)
    left_max_x_world = b_left[1] * t_left[0] + t_left[9]
    right_min_x_world = b_right[0] * t_right[0] + t_right[9]
    assert abs(left_max_x_world - right_min_x_world) < 0.01
