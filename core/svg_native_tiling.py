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
from shapely.errors import GEOSException
from shapely.geometry import MultiPolygon, Polygon, box

from core.errors import CoreValidationError
from core.vector_engine import parse_svg_geometry
from core.vector_large_format import (
    TileGeometrySlicer,
    VectorTileLayoutPlanner,
    format_large_format_tile_label,
    resolve_large_format_grid_shape,
)

MAX_SVG_TILE_INPUT_BYTES = 50 * 1024 * 1024
MIN_SVG_TILE_MM = 10.0
MAX_SVG_TILE_COUNT = 100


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


def _ring_to_svg_subpath(coords) -> str:
    pts = list(coords)
    if len(pts) < 3:
        return ""
    if pts[0] == pts[-1]:
        pts = pts[:-1]
    if len(pts) < 3:
        return ""
    # parse_svg_geometry preserves SVG Y-down coordinates (Y=0 at top, increasing downward),
    # so emit (x, y) directly without flipping Y.
    parts = [f"M {pts[0][0]:.4f} {pts[0][1]:.4f}"]
    for x, y in pts[1:]:
        parts.append(f"L {x:.4f} {y:.4f}")
    parts.append("Z")
    return " ".join(parts)


def _polygon_to_svg_path_d(geom) -> tuple[str, int]:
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
        ext = _ring_to_svg_subpath(poly.exterior.coords)
        if not ext:
            continue
        subpaths.append(ext)
        for interior in poly.interiors:
            hole_d = _ring_to_svg_subpath(interior.coords)
            if hole_d:
                subpaths.append(hole_d)
                hole_count += 1
    return " ".join(subpaths), hole_count


def _format_svg_dim(value: float) -> str:
    formatted = f"{value:.4f}".rstrip("0").rstrip(".")
    return formatted if formatted and formatted != "-0" else "0.0001"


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
    w_str = _format_svg_dim(width_mm)
    h_str = _format_svg_dim(height_mm)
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
    if len(svg_bytes) > MAX_SVG_TILE_INPUT_BYTES:
        raise CoreValidationError(
            f"SVG file exceeds the {MAX_SVG_TILE_INPUT_BYTES // (1024 * 1024)} MiB native tiling limit."
        )
    if not math.isfinite(total_width_mm) or total_width_mm <= 0.0:
        raise CoreValidationError("total_width_mm must be positive and finite.")
    if not math.isfinite(tile_width_mm) or tile_width_mm < MIN_SVG_TILE_MM:
        raise CoreValidationError(f"tile_width_mm must be at least {MIN_SVG_TILE_MM:g} mm.")
    if not math.isfinite(tile_height_mm) or tile_height_mm < MIN_SVG_TILE_MM:
        raise CoreValidationError(f"tile_height_mm must be at least {MIN_SVG_TILE_MM:g} mm.")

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

    # parse_svg_geometry returns bbox as (origin_x, origin_y, src_w, src_h) and
    # already translates polygon coordinates into [0, src_w] x [0, src_h] SVG Y-down space.
    _origin_x, _origin_y, raw_w, raw_h = bbox
    src_w = float(raw_w)
    src_h = float(raw_h)
    if not math.isfinite(src_w) or not math.isfinite(src_h) or src_w <= 0.0 or src_h <= 0.0:
        raise CoreValidationError("SVG has degenerate zero-area bounds.")

    resolved_total_w = float(total_width_mm)
    resolved_total_h = (
        float(total_height_mm)
        if total_height_mm is not None and math.isfinite(total_height_mm) and total_height_mm > 0.0
        else float(resolved_total_w * (src_h / src_w))
    )

    cols, rows = resolve_large_format_grid_shape(
        total_width_mm=resolved_total_w,
        total_height_mm=resolved_total_h,
        tile_width_mm=float(tile_width_mm),
        tile_height_mm=float(tile_height_mm),
    )
    if cols * rows > MAX_SVG_TILE_COUNT:
        raise CoreValidationError(
            f"Requested tiling grid ({cols}x{rows}={cols * rows} tiles) exceeds maximum {MAX_SVG_TILE_COUNT} tiles."
        )

    sx = resolved_total_w / src_w
    sy = resolved_total_h / src_h
    snap_grid_mm = 0.0001

    # Scale parsed polygons into exact [0, resolved_total_w] x [0, resolved_total_h] mm
    # on a shared 0.0001 mm precision grid so adjacent tile seams align identically.
    mm_records: list[dict[str, Any]] = []
    for item in shape_data:
        poly = item.get("poly")
        if poly is None or poly.is_empty:
            continue
        try:
            scaled = affinity.scale(poly, xfact=sx, yfact=sy, origin=(0.0, 0.0))
            snapped = shapely.set_precision(scaled, snap_grid_mm, mode="pointwise")
            if snapped is not None and not snapped.is_empty and not snapped.is_valid:
                snapped = shapely.make_valid(snapped)
        except (GEOSException, ValueError) as exc:
            raise CoreValidationError(f"Failed to normalize SVG geometry for tiling: {exc}") from exc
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

    planner = VectorTileLayoutPlanner(
        total_width_mm=resolved_total_w,
        total_height_mm=resolved_total_h,
        tile_width_mm=float(tile_width_mm),
        tile_height_mm=float(tile_height_mm),
    )

    tiles: list[NativeSvgTileArtifact] = []
    for spec in planner.iter_tile_specs():
        # In SVG Y-down space, spec.y0_mm=0 starts at the top edge (R1 = top row).
        tile_box = shapely.set_precision(
            box(spec.x0_mm, spec.y0_mm, spec.x1_mm, spec.y1_mm),
            snap_grid_mm,
            mode="pointwise",
        )
        slicer = TileGeometrySlicer(tile_box, xoff=-spec.x0_mm, yoff=-spec.y0_mm)
        paths: list[tuple[str, str]] = []
        total_holes = 0
        for rec in mm_records:
            try:
                sliced = slicer.slice_geometry(rec["geometry"])
            except (GEOSException, ValueError) as exc:
                raise CoreValidationError(
                    f"Failed to slice SVG tile {spec.label}: {exc}"
                ) from exc
            if sliced is None or sliced.is_empty:
                continue
            path_d, holes = _polygon_to_svg_path_d(sliced)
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
