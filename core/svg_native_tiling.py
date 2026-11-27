"""Native SVG coordinate-domain tiling for Samina Studio (P11 / R18 / A10).

Partitions a source SVG strictly in its authoritative native vector geometry
domain (`parse_svg_geometry` + `VectorTileLayoutPlanner` + `TileGeometrySlicer`)
so every generated tile is a first-class native SVG preserving true holes,
micro-details, and exact seam coordinates without rasterization.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import os
import tempfile
from typing import Any
from xml.sax.saxutils import escape

import shapely
from shapely import affinity
from shapely.geometry import MultiPolygon, Polygon, box

from core.errors import CoreValidationError
from core.vector_engine import parse_svg_geometry
from core.vector_large_format import (
    TileGeometrySlicer,
    VectorTileLayoutPlanner,
    format_large_format_tile_label,
    resolve_large_format_grid_shape,
)


@dataclass(frozen=True)
class NativeSvgTileArtifact:
    row: int
    col: int
    label: str
    filename: str
    x0_mm: float
    y0_mm: float
    width_mm: float
    height_mm: float
    svg_text: str
    shape_count: int
    hole_count: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "row": self.row,
            "col": self.col,
            "label": self.label,
            "filename": self.filename,
            "x0_mm": round(self.x0_mm, 6),
            "y0_mm": round(self.y0_mm, 6),
            "width_mm": round(self.width_mm, 6),
            "height_mm": round(self.height_mm, 6),
            "svg_text": self.svg_text,
            "shape_count": self.shape_count,
            "hole_count": self.hole_count,
        }


def _color_to_hex(color: object) -> str:
    if isinstance(color, str):
        cleaned = color.strip()
        if cleaned.startswith("#") and len(cleaned) in (4, 7):
            return cleaned.upper()
    if isinstance(color, (tuple, list)) and len(color) >= 3:
        r, g, b = (max(0, min(255, int(round(float(c))))) for c in color[:3])
        return f"#{r:02X}{g:02X}{b:02X}"
    return "#000000"


def _ring_to_svg_subpath(coords, *, height_mm: float) -> str:
    pts = list(coords)
    if len(pts) < 3:
        return ""
    if pts[0] == pts[-1]:
        pts = pts[:-1]
    if len(pts) < 3:
        return ""
    # parse_svg_geometry produces Y-up Cartesian geometry; flip Y back to SVG Y-down
    # so reloading the tile SVG through parse_svg_geometry reproduces the exact original orientation.
    parts = [f"M {pts[0][0]:.4f} {height_mm - pts[0][1]:.4f}"]
    for x, y in pts[1:]:
        parts.append(f"L {x:.4f} {height_mm - y:.4f}")
    parts.append("Z")
    return " ".join(parts)


def _polygon_to_svg_path_d(geom, *, height_mm: float) -> tuple[str, int]:
    """Return ``(svg_path_d, interior_hole_count)`` for a Polygon or MultiPolygon."""
    if geom is None or geom.is_empty:
        return "", 0
    if isinstance(geom, Polygon):
        polys = [geom]
    elif isinstance(geom, MultiPolygon):
        polys = list(geom.geoms)
    else:
        polys = [g for g in getattr(geom, "geoms", ()) if isinstance(g, Polygon)]

    subpaths: list[str] = []
    hole_count = 0
    for poly in polys:
        if poly.is_empty or poly.area <= 0.0:
            continue
        ext = _ring_to_svg_subpath(poly.exterior.coords, height_mm=height_mm)
        if not ext:
            continue
        subpaths.append(ext)
        for interior in poly.interiors:
            hole_d = _ring_to_svg_subpath(interior.coords, height_mm=height_mm)
            if hole_d:
                subpaths.append(hole_d)
                hole_count += 1
    return " ".join(subpaths), hole_count


def _build_tile_svg_document(
    *,
    width_mm: float,
    height_mm: float,
    paths: list[tuple[str, str]],
    row: int,
    col: int,
    x0_mm: float,
    y0_mm: float,
) -> str:
    w_str = f"{width_mm:.4f}".rstrip("0").rstrip(".")
    h_str = f"{height_mm:.4f}".rstrip("0").rstrip(".")
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        (
            f'<svg xmlns="http://www.w3.org/2000/svg" '
            f'width="{w_str}mm" height="{h_str}mm" '
            f'viewBox="0 0 {w_str} {h_str}" '
            f'data-samina-tile-row="{row}" data-samina-tile-col="{col}" '
            f'data-samina-tile-x0-mm="{x0_mm:.4f}" data-samina-tile-y0-mm="{y0_mm:.4f}">'
        ),
    ]
    for color_hex, path_d in paths:
        lines.append(
            f'  <path d="{path_d}" fill="{escape(color_hex)}" fill-rule="evenodd" />'
        )
    lines.append("</svg>")
    return "\n".join(lines) + "\n"


def split_svg_into_native_tiles(
    svg_bytes: bytes,
    *,
    total_width_mm: float,
    total_height_mm: float | None = None,
    tile_width_mm: float,
    tile_height_mm: float,
    source_basename: str = "vector",
) -> dict[str, Any]:
    """Slice raw SVG bytes strictly in native vector geometry domain into tile SVGs."""
    if not svg_bytes or not svg_bytes.strip():
        raise CoreValidationError("SVG file is empty.")
    if not math.isfinite(total_width_mm) or total_width_mm <= 0.0:
        raise CoreValidationError("total_width_mm must be positive and finite.")
    if not math.isfinite(tile_width_mm) or tile_width_mm <= 0.0:
        raise CoreValidationError("tile_width_mm must be positive and finite.")
    if not math.isfinite(tile_height_mm) or tile_height_mm <= 0.0:
        raise CoreValidationError("tile_height_mm must be positive and finite.")

    fd, tmp_svg_path = tempfile.mkstemp(suffix=".svg", prefix="samina-svg-tile-")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(svg_bytes)
        try:
            shape_data, scale_factor, bbox = parse_svg_geometry(
                tmp_svg_path,
                target_width_mm=float(total_width_mm),
            )
        except Exception as exc:
            raise CoreValidationError(f"Failed to parse SVG geometry for native tiling: {exc}") from exc
    finally:
        try:
            os.unlink(tmp_svg_path)
        except OSError:
            pass

    if not shape_data:
        raise CoreValidationError("SVG contains no visible vector shapes to tile.")

    min_x, min_y, max_x, max_y = bbox
    src_w = float(max_x - min_x)
    src_h = float(max_y - min_y)
    if src_w <= 0.0 or src_h <= 0.0:
        raise CoreValidationError("SVG has degenerate zero-area bounds.")

    resolved_total_w = float(total_width_mm)
    resolved_total_h = (
        float(total_height_mm)
        if total_height_mm is not None and math.isfinite(total_height_mm) and total_height_mm > 0.0
        else float(resolved_total_w * (src_h / src_w))
    )

    sx = resolved_total_w / src_w
    sy = resolved_total_h / src_h
    snap_grid_mm = 0.0001

    # Transform all parsed polygons into exact [0, resolved_total_w] x [0, resolved_total_h] mm
    # on a shared 0.0001 mm precision grid so adjacent tile seams align identically.
    mm_records: list[dict[str, Any]] = []
    for item in shape_data:
        poly = item.get("poly")
        if poly is None or poly.is_empty:
            continue
        shifted = affinity.translate(poly, xoff=-min_x, yoff=-min_y)
        scaled = affinity.scale(shifted, xfact=sx, yfact=sy, origin=(0.0, 0.0))
        snapped = shapely.set_precision(scaled, snap_grid_mm, mode="pointwise")
        if snapped is None or snapped.is_empty:
            continue
        mm_records.append(
            {
                "geometry": snapped,
                "color_hex": _color_to_hex(item.get("color")),
            }
        )

    if not mm_records:
        raise CoreValidationError("SVG produced no valid polygons after coordinate normalization.")

    cols, rows = resolve_large_format_grid_shape(
        total_width_mm=resolved_total_w,
        total_height_mm=resolved_total_h,
        tile_width_mm=float(tile_width_mm),
        tile_height_mm=float(tile_height_mm),
    )
    planner = VectorTileLayoutPlanner(
        total_width_mm=resolved_total_w,
        total_height_mm=resolved_total_h,
        tile_width_mm=float(tile_width_mm),
        tile_height_mm=float(tile_height_mm),
    )

    tiles: list[NativeSvgTileArtifact] = []
    for spec in planner.iter_tile_specs():
        # Tile specs count row 1 from bottom (y0=0) in Cartesian mm space; clip strictly in mm domain.
        tile_box = shapely.set_precision(
            box(spec.x0_mm, spec.y0_mm, spec.x1_mm, spec.y1_mm),
            snap_grid_mm,
            mode="pointwise",
        )
        slicer = TileGeometrySlicer(tile_box, xoff=-spec.x0_mm, yoff=-spec.y0_mm)
        paths: list[tuple[str, str]] = []
        total_holes = 0
        for rec in mm_records:
            sliced = slicer.slice_geometry(rec["geometry"])
            if sliced is None or sliced.is_empty:
                continue
            path_d, holes = _polygon_to_svg_path_d(sliced, height_mm=spec.height_mm)
            if path_d:
                paths.append((rec["color_hex"], path_d))
                total_holes += holes
        if not paths:
            continue
        svg_text = _build_tile_svg_document(
            width_mm=spec.width_mm,
            height_mm=spec.height_mm,
            paths=paths,
            row=spec.row,
            col=spec.col,
            x0_mm=spec.x0_mm,
            y0_mm=spec.y0_mm,
        )
        tile_label = format_large_format_tile_label(
            source_basename=source_basename,
            tile_label=spec.label,
        )
        tiles.append(
            NativeSvgTileArtifact(
                row=spec.row,
                col=spec.col,
                label=spec.label,
                filename=f"{tile_label}.svg",
                x0_mm=spec.x0_mm,
                y0_mm=spec.y0_mm,
                width_mm=spec.width_mm,
                height_mm=spec.height_mm,
                svg_text=svg_text,
                shape_count=len(paths),
                hole_count=total_holes,
            )
        )

    if not tiles:
        raise CoreValidationError("Native SVG tiling produced 0 non-empty tiles.")

    return {
        "status": "ok",
        "grid_cols": cols,
        "grid_rows": rows,
        "total_width_mm": round(resolved_total_w, 6),
        "total_height_mm": round(resolved_total_h, 6),
        "tile_width_mm": float(tile_width_mm),
        "tile_height_mm": float(tile_height_mm),
        "tiles": [tile.to_dict() for tile in tiles],
    }
