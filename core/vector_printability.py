"""Read-only vector printability diagnostics against active nozzle line width.

只读矢量可打印性诊断模块：基于当前喷嘴线宽检测过细特征、细描边、窄连接桥、
微小孔洞以及原生解析/打印投影折叠碎片；严格保留原始几何，绝不自动改形或删减。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import math
from typing import Any

import numpy as np
from shapely import affinity
from shapely.errors import ShapelyError
from shapely.geometry import MultiPolygon, Polygon

from core.machine_process_overlay import resolve_lumina_line_width_mm


_MAX_POLYGONS_FOR_EROSION_SCAN = 2000
_MAX_WARNING_LINES = 12
_BRIDGE_TOUCH_TOL_MM = 1e-3


@dataclass(frozen=True)
class VectorPrintabilityDiagnostic:
    """One localized non-destructive vector printability finding."""

    region_index: int
    kind: str
    min_width_mm: float
    threshold_mm: float
    bbox_mm: tuple[float, float, float, float]
    centroid_mm: tuple[float, float]
    message: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "region_index": int(self.region_index),
            "kind": str(self.kind),
            "min_width_mm": round(float(self.min_width_mm), 4),
            "threshold_mm": round(float(self.threshold_mm), 4),
            "bbox_mm": [round(float(v), 4) for v in self.bbox_mm],
            "centroid_mm": [round(float(v), 4) for v in self.centroid_mm],
            "message": str(self.message),
        }


def resolve_printability_threshold_mm(nozzle_size: object = "0.4") -> float:
    """Return canonical Lumina minimum printable line width in mm for nozzle_size."""
    try:
        threshold = float(resolve_lumina_line_width_mm(nozzle_size))
    except (TypeError, ValueError):
        threshold = 0.42
    if not math.isfinite(threshold) or threshold <= 0.0:
        return 0.42
    return threshold


def _iter_polygons(geom: Any) -> list[Polygon]:
    if geom is None or getattr(geom, "is_empty", True):
        return []
    geom_type = getattr(geom, "geom_type", "")
    if geom_type == "Polygon":
        return [geom]
    if geom_type == "MultiPolygon":
        return [part for part in geom.geoms if isinstance(part, Polygon) and not part.is_empty]
    if geom_type == "GeometryCollection":
        out: list[Polygon] = []
        for part in geom.geoms:
            out.extend(_iter_polygons(part))
        return out
    return []


def _mrr_short_side_and_fill_ratio(poly: Polygon) -> tuple[float, float]:
    try:
        mrr = poly.minimum_rotated_rectangle
    except (ShapelyError, ValueError):
        x0, y0, x1, y1 = poly.bounds
        return max(0.0, min(x1 - x0, y1 - y0)), 0.0
    if not isinstance(mrr, Polygon) or mrr.is_empty:
        x0, y0, x1, y1 = poly.bounds
        return max(0.0, min(x1 - x0, y1 - y0)), 0.0
    coords = np.asarray(mrr.exterior.coords, dtype=np.float64)
    if len(coords) < 4:
        x0, y0, x1, y1 = poly.bounds
        return max(0.0, min(x1 - x0, y1 - y0)), 0.0
    e0 = float(math.hypot(coords[1, 0] - coords[0, 0], coords[1, 1] - coords[0, 1]))
    e1 = float(math.hypot(coords[2, 0] - coords[1, 0], coords[2, 1] - coords[1, 1]))
    short_side = min(e0, e1)
    mrr_area = float(mrr.area)
    fill_ratio = (float(poly.area) / mrr_area) if mrr_area > 0.0 else 0.0
    return short_side, fill_ratio


def _estimate_inscribed_diameter_mm(poly: Polygon, upper_mm: float) -> float:
    """Estimate maximum inscribed diameter of *poly* bounded above by *upper_mm*."""
    if upper_mm <= 0.0 or poly.is_empty:
        return 0.0
    lo = 0.0
    hi = upper_mm / 2.0
    for _ in range(8):
        mid = (lo + hi) * 0.5
        try:
            eroded = poly.buffer(-mid, quad_segs=2)
        except (ShapelyError, ValueError):
            break
        if eroded is not None and not eroded.is_empty:
            lo = mid
        else:
            hi = mid
    return max(0.0, min(upper_mm, 2.0 * lo))


def _poly_centroid_mm(poly: Polygon) -> tuple[float, float]:
    try:
        point = poly.representative_point()
        return (float(point.x), float(point.y))
    except (ShapelyError, ValueError):
        x0, y0, x1, y1 = poly.bounds
        return ((x0 + x1) * 0.5, (y0 + y1) * 0.5)


def _format_diagnostic_message(
    *,
    kind: str,
    region_index: int,
    min_width_mm: float,
    threshold_mm: float,
    centroid_mm: tuple[float, float],
    nozzle_label: str,
    detail: str | None = None,
) -> str:
    if kind == "unprintable_fragment":
        reason = detail or "non-area fragment"
        return (
            f"Native SVG recorded non-area fragment ({reason}) in draw order #{region_index}; "
            f"valid area-bearing geometry is preserved."
        )
    if kind == "projection_collapsed":
        return (
            f"Print-grid projection collapsed {detail or '1'} sub-grid region(s) "
            f"(below active {threshold_mm:.2f} mm line width for {nozzle_label} mm nozzle)."
        )
    return (
        f"Vector {kind} in region #{region_index} "
        f"({min_width_mm:.3f} mm < {threshold_mm:.2f} mm line width for {nozzle_label} mm nozzle) "
        f"at ({centroid_mm[0]:.2f}, {centroid_mm[1]:.2f}) mm; original geometry preserved."
    )


def _to_canvas_mm(
    poly: Polygon,
    *,
    scale_factor: float,
    origin_x_mm: float,
    origin_y_mm: float,
) -> Polygon:
    scaled = affinity.scale(poly, xfact=scale_factor, yfact=scale_factor, origin=(0.0, 0.0))
    if origin_x_mm != 0.0 or origin_y_mm != 0.0:
        scaled = affinity.translate(scaled, xoff=-origin_x_mm, yoff=-origin_y_mm)
    return scaled


def _detect_narrow_bridges(
    poly_mm: Polygon,
    eroded: MultiPolygon,
    *,
    half_threshold_mm: float,
    threshold_mm: float,
) -> list[tuple[Polygon, float]]:
    """Locate narrow bridges that split *poly_mm* under morphological erosion."""
    try:
        opened = eroded.buffer(half_threshold_mm, quad_segs=2)
        residue = poly_mm.difference(opened)
    except (ShapelyError, ValueError):
        return []

    residue_parts = [
        part for part in _iter_polygons(residue)
        if part.area > 1e-9
    ]
    if not residue_parts:
        return []

    opened_parts = _iter_polygons(opened)
    bridges: list[tuple[Polygon, float]] = []
    for part in residue_parts:
        if len(opened_parts) >= 2:
            probe = part.buffer(_BRIDGE_TOUCH_TOL_MM, quad_segs=1)
            touched = sum(1 for comp in opened_parts if probe.intersects(comp))
            if touched < 2:
                continue
        short_side, fill_ratio = _mrr_short_side_and_fill_ratio(part)
        if fill_ratio >= 0.90 and short_side < threshold_mm:
            width_mm = short_side
        else:
            width_mm = min(
                short_side,
                _estimate_inscribed_diameter_mm(part, min(short_side, threshold_mm)),
            )
        if width_mm < threshold_mm:
            bridges.append((part, width_mm))

    if not bridges and residue_parts:
        largest = max(residue_parts, key=lambda p: p.area)
        short_side, _ = _mrr_short_side_and_fill_ratio(largest)
        width_mm = min(
            short_side,
            _estimate_inscribed_diameter_mm(largest, min(short_side, threshold_mm)),
        )
        if width_mm < threshold_mm:
            bridges.append((largest, width_mm))
    return bridges


def analyze_vector_printability(
    analysis: object,
    *,
    nozzle_size: object = "0.4",
) -> list[dict[str, Any]]:
    """Measure physical feature/stroke/bridge/hole widths against nozzle line width.

    Read-only: never mutates or removes user geometry.
    """
    threshold_mm = resolve_printability_threshold_mm(nozzle_size)
    half_threshold_mm = threshold_mm * 0.5
    nozzle_label = str(nozzle_size or "0.4").strip() or "0.4"

    sf = float(getattr(analysis, "scale_factor", 1.0) or 1.0)
    if not math.isfinite(sf) or sf <= 0.0:
        return []
    bbox = getattr(analysis, "bbox", None)
    if isinstance(bbox, (tuple, list)) and len(bbox) == 4:
        origin_x_mm = float(bbox[0]) * sf
        origin_y_mm = float(bbox[1]) * sf
    else:
        origin_x_mm = 0.0
        origin_y_mm = 0.0

    shapes = getattr(analysis, "matched_shapes", None) or getattr(analysis, "clipped_shapes", None) or []
    diagnostics: list[VectorPrintabilityDiagnostic] = []

    polygon_budget_remaining = _MAX_POLYGONS_FOR_EROSION_SCAN

    for region_index, shape in enumerate(shapes):
        if not isinstance(shape, Mapping):
            continue
        geom = shape.get("geometry")
        if geom is None or getattr(geom, "is_empty", True):
            continue
        source_kind = str(shape.get("source_kind") or "")
        feature_kind = "narrow_stroke" if source_kind == "stroke_only" else "narrow_feature"

        for raw_poly in _iter_polygons(geom):
            if raw_poly.area <= 0.0:
                continue
            poly_mm = _to_canvas_mm(
                raw_poly,
                scale_factor=sf,
                origin_x_mm=origin_x_mm,
                origin_y_mm=origin_y_mm,
            )
            if poly_mm.is_empty or poly_mm.area <= 0.0:
                continue

            short_side_mm, fill_ratio = _mrr_short_side_and_fill_ratio(poly_mm)
            poly_flagged_narrow = False

            if short_side_mm < threshold_mm:
                if fill_ratio >= 0.95:
                    min_w = short_side_mm
                else:
                    min_w = min(
                        short_side_mm,
                        _estimate_inscribed_diameter_mm(poly_mm, short_side_mm),
                    )
                centroid = _poly_centroid_mm(poly_mm)
                diagnostics.append(
                    VectorPrintabilityDiagnostic(
                        region_index=region_index,
                        kind=feature_kind,
                        min_width_mm=min_w,
                        threshold_mm=threshold_mm,
                        bbox_mm=tuple(float(v) for v in poly_mm.bounds),
                        centroid_mm=centroid,
                        message=_format_diagnostic_message(
                            kind=feature_kind,
                            region_index=region_index,
                            min_width_mm=min_w,
                            threshold_mm=threshold_mm,
                            centroid_mm=centroid,
                            nozzle_label=nozzle_label,
                        ),
                    )
                )
                poly_flagged_narrow = True
            elif polygon_budget_remaining > 0:
                polygon_budget_remaining -= 1
                try:
                    eroded = poly_mm.buffer(-half_threshold_mm, quad_segs=2)
                except (ShapelyError, ValueError):
                    eroded = None

                if eroded is not None and eroded.is_empty:
                    min_w = _estimate_inscribed_diameter_mm(poly_mm, threshold_mm)
                    if min_w < threshold_mm:
                        centroid = _poly_centroid_mm(poly_mm)
                        diagnostics.append(
                            VectorPrintabilityDiagnostic(
                                region_index=region_index,
                                kind=feature_kind,
                                min_width_mm=min_w,
                                threshold_mm=threshold_mm,
                                bbox_mm=tuple(float(v) for v in poly_mm.bounds),
                                centroid_mm=centroid,
                                message=_format_diagnostic_message(
                                    kind=feature_kind,
                                    region_index=region_index,
                                    min_width_mm=min_w,
                                    threshold_mm=threshold_mm,
                                    centroid_mm=centroid,
                                    nozzle_label=nozzle_label,
                                ),
                            )
                        )
                        poly_flagged_narrow = True
                elif isinstance(eroded, MultiPolygon) and len(eroded.geoms) > 1:
                    for bridge_poly, bridge_w in _detect_narrow_bridges(
                        poly_mm,
                        eroded,
                        half_threshold_mm=half_threshold_mm,
                        threshold_mm=threshold_mm,
                    ):
                        centroid = _poly_centroid_mm(bridge_poly)
                        diagnostics.append(
                            VectorPrintabilityDiagnostic(
                                region_index=region_index,
                                kind="narrow_bridge",
                                min_width_mm=bridge_w,
                                threshold_mm=threshold_mm,
                                bbox_mm=tuple(float(v) for v in bridge_poly.bounds),
                                centroid_mm=centroid,
                                message=_format_diagnostic_message(
                                    kind="narrow_bridge",
                                    region_index=region_index,
                                    min_width_mm=bridge_w,
                                    threshold_mm=threshold_mm,
                                    centroid_mm=centroid,
                                    nozzle_label=nozzle_label,
                                ),
                            )
                        )

            # Inspect interior holes independently (never skip even when outer shell is wide)
            if not poly_flagged_narrow:
                for interior in poly_mm.interiors:
                    hole_poly = Polygon(interior)
                    if hole_poly.is_empty or hole_poly.area <= 0.0:
                        continue
                    hole_short_mm, hole_fill_ratio = _mrr_short_side_and_fill_ratio(hole_poly)
                    hole_is_narrow = hole_short_mm < threshold_mm
                    if not hole_is_narrow and polygon_budget_remaining > 0:
                        polygon_budget_remaining -= 1
                        try:
                            hole_eroded = hole_poly.buffer(-half_threshold_mm, quad_segs=2)
                            hole_is_narrow = hole_eroded.is_empty
                        except (ShapelyError, ValueError):
                            hole_is_narrow = False
                    if hole_is_narrow:
                        if hole_fill_ratio >= 0.95 and hole_short_mm < threshold_mm:
                            hole_min_w = hole_short_mm
                        else:
                            hole_min_w = min(
                                hole_short_mm,
                                _estimate_inscribed_diameter_mm(
                                    hole_poly, min(hole_short_mm, threshold_mm)
                                ),
                            )
                        centroid = _poly_centroid_mm(hole_poly)
                        diagnostics.append(
                            VectorPrintabilityDiagnostic(
                                region_index=region_index,
                                kind="narrow_hole",
                                min_width_mm=hole_min_w,
                                threshold_mm=threshold_mm,
                                bbox_mm=tuple(float(v) for v in hole_poly.bounds),
                                centroid_mm=centroid,
                                message=_format_diagnostic_message(
                                    kind="narrow_hole",
                                    region_index=region_index,
                                    min_width_mm=hole_min_w,
                                    threshold_mm=threshold_mm,
                                    centroid_mm=centroid,
                                    nozzle_label=nozzle_label,
                                ),
                            )
                        )

    # Propagated native unprintable fragments
    unprintable = getattr(analysis, "unprintable_fragments", ()) or ()
    for fragment in unprintable:
        reason_code = str(getattr(fragment, "reason_code", "unprintable") or "unprintable")
        draw_order = int(getattr(fragment, "native_draw_order", -1))
        diagnostics.append(
            VectorPrintabilityDiagnostic(
                region_index=draw_order,
                kind="unprintable_fragment",
                min_width_mm=0.0,
                threshold_mm=threshold_mm,
                bbox_mm=(0.0, 0.0, 0.0, 0.0),
                centroid_mm=(0.0, 0.0),
                message=_format_diagnostic_message(
                    kind="unprintable_fragment",
                    region_index=draw_order,
                    min_width_mm=0.0,
                    threshold_mm=threshold_mm,
                    centroid_mm=(0.0, 0.0),
                    nozzle_label=nozzle_label,
                    detail=reason_code,
                ),
            )
        )

    collapsed_count = int(getattr(analysis, "print_projection_collapsed_regions", 0) or 0)
    if collapsed_count > 0:
        diagnostics.append(
            VectorPrintabilityDiagnostic(
                region_index=-1,
                kind="projection_collapsed",
                min_width_mm=0.0,
                threshold_mm=threshold_mm,
                bbox_mm=(0.0, 0.0, 0.0, 0.0),
                centroid_mm=(0.0, 0.0),
                message=_format_diagnostic_message(
                    kind="projection_collapsed",
                    region_index=-1,
                    min_width_mm=0.0,
                    threshold_mm=threshold_mm,
                    centroid_mm=(0.0, 0.0),
                    nozzle_label=nozzle_label,
                    detail=str(collapsed_count),
                ),
            )
        )

    return [item.to_dict() for item in diagnostics]


def format_vector_printability_warnings(
    diagnostics: Sequence[Mapping[str, Any]],
    *,
    nozzle_size: object = "0.4",
) -> list[str]:
    """Build concise, readable warning strings from structured printability diagnostics."""
    if not diagnostics:
        return []
    messages: list[str] = []
    for item in diagnostics[:_MAX_WARNING_LINES]:
        msg = str(item.get("message") or "").strip()
        if msg and msg not in messages:
            messages.append(msg)
    overflow = len(diagnostics) - _MAX_WARNING_LINES
    if overflow > 0:
        threshold_mm = resolve_printability_threshold_mm(nozzle_size)
        messages.append(
            f"... and {overflow} additional vector detail(s) narrower than "
            f"{threshold_mm:.2f} mm; original geometry preserved."
        )
    return messages


__all__ = [
    "VectorPrintabilityDiagnostic",
    "analyze_vector_printability",
    "format_vector_printability_warnings",
    "resolve_printability_threshold_mm",
]
