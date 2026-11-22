#!/usr/bin/env python3
"""8-stage SVG vector pipeline diagnostic & 3MF/slicer audit tool (P07).

Inspects Stages 1-8 across target widths and active nozzle sizes:
  Stage 1: SVG parsing backend (native vs legacy), shape count, probe presence
  Stage 2: Working domain + StructurePlan backing footprint (zero bloat, true holes open)
  Stage 3: Preview build_preview_cache mask_solid & render_preview hole transparency
  Stage 4: project_print_regions integer print-grid projection
  Stage 5: Run-length group unions
  Stage 6: 3D mesh build, watertightness/manifoldness, & printability diagnostics
  Stage 7-8: Exported 3MF readback (vertices/triangles, manifoldness, vertical ray-cast,
             physical X/Y dimensions, material slots)
  Optional --slice: Bambu Studio CLI slice (result.json + G-code layer & extrusion check)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import shapely
from shapely import affinity
from shapely.geometry import Point
from shapely.ops import unary_union
import trimesh

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from core.machine_process_overlay import resolve_lumina_line_width_mm  # noqa: E402
from core.svg_coordinate_domain import project_print_regions  # noqa: E402
from core.vector_engine import VectorProcessor, _union_run_group_geometries  # noqa: E402
from core.vector_layer_geometry import resolve_vector_writer_grid_mm  # noqa: E402
from core.vector_structure import resolve_structure_plan  # noqa: E402
from utils.bambu_3mf_writer import export_scene_with_bambu_metadata  # noqa: E402

CORE_NS = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
PROD_NS = "{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}"
DEFAULT_BAMBU_EXE = r"D:\Bambu Studio\bambu-studio.exe"
DEFAULT_SVG = Path("tests/fixtures/svg_regression/case_002_thin_bridge_hole.svg")
DEFAULT_LUT = Path("lut-preset/bambulab/bambulab_pla_basic_rybw.npy")


@dataclass(frozen=True)
class ProbePoint:
    """Named coordinate probe in SVG user units."""

    name: str
    svg_x: float
    svg_y: float
    expected_solid: bool
    feature_width_svg: float | None = None
    kind: str = "feature"


CASE_002_PROBES: tuple[ProbePoint, ...] = (
    ProbePoint("thin_filled_line", 22.02, 10.0, True, feature_width_svg=0.04, kind="thin_filled"),
    ProbePoint("thin_stroked_line", 26.0, 10.0, True, feature_width_svg=0.12, kind="thin_stroked"),
    ProbePoint("narrow_bridge", 31.5, 10.0, True, feature_width_svg=0.10, kind="narrow_bridge"),
    ProbePoint("bridge_top_block", 31.5, 4.5, True, kind="solid_block"),
    ProbePoint("bridge_bottom_block", 31.5, 15.5, True, kind="solid_block"),
    ProbePoint("bridge_left_notch", 30.0, 10.0, False, kind="exterior_notch"),
    ProbePoint("large_hole", 7.0, 7.0, False, feature_width_svg=6.0, kind="large_hole"),
    ProbePoint("small_hole", 13.2, 13.2, False, feature_width_svg=0.4, kind="small_hole"),
    ProbePoint("red_body_solid", 16.0, 10.0, True, kind="solid_body"),
    ProbePoint("shared_edge_yellow", 8.0, 27.0, True, kind="shared_edge"),
    ProbePoint("shared_edge_cyan", 20.0, 27.0, True, kind="shared_edge"),
)


def _resolve_repo_path(path: Path) -> Path:
    return path if path.is_absolute() else (REPO_ROOT / path).resolve()


def _parse_3mf_matrix(raw: str | None) -> np.ndarray:
    if not raw or not raw.strip():
        return np.eye(4, dtype=np.float64)
    vals = [float(x) for x in raw.split()]
    if len(vals) != 12:
        raise ValueError(f"Expected 12-element 3MF transform, got {len(vals)}: {raw!r}")
    mat = np.eye(4, dtype=np.float64)
    mat[0, :3] = vals[0:3]
    mat[1, :3] = vals[3:6]
    mat[2, :3] = vals[6:9]
    mat[3, :3] = vals[9:12]
    return mat


def _apply_row_transform(pts: np.ndarray, mat: np.ndarray) -> np.ndarray:
    if pts.size == 0:
        return pts.reshape(0, 3)
    return pts @ mat[:3, :3] + mat[3, :3]


def _count_interior_rings(geom: Any) -> tuple[int, list[float]]:
    """Return (hole_count, sorted_hole_areas) for a Shapely Polygon/MultiPolygon."""
    if geom is None or geom.is_empty:
        return 0, []
    polys = (
        [geom]
        if geom.geom_type == "Polygon"
        else [p for p in getattr(geom, "geoms", []) if p.geom_type == "Polygon"]
    )
    areas: list[float] = []
    for poly in polys:
        for ring in poly.interiors:
            areas.append(float(shapely.Polygon(ring).area))
    areas.sort()
    return len(areas), areas


def _probe_geometry_mm(geom_mm: Any, probes_mm: list[tuple[ProbePoint, float, float]]) -> dict[str, dict[str, Any]]:
    results: dict[str, dict[str, Any]] = {}
    for probe, mx, my in probes_mm:
        if geom_mm is None or geom_mm.is_empty:
            hit = False
        else:
            hit = bool(geom_mm.covers(Point(mx, my)))
        results[probe.name] = {
            "expected_solid": probe.expected_solid,
            "actual_solid": hit,
            "passed": hit == probe.expected_solid,
            "mm": [round(mx, 6), round(my, 6)],
        }
    return results


def _check_mesh_manifold(vertices: np.ndarray, triangles: np.ndarray) -> dict[str, Any]:
    if len(triangles) == 0 or len(vertices) == 0:
        return {
            "vertex_count": int(len(vertices)),
            "triangle_count": int(len(triangles)),
            "is_watertight": False,
            "is_winding_consistent": False,
            "boundary_edge_count": 0,
            "non_manifold_edge_count": 0,
            "zero_area_triangle_count": 0,
            "is_manifold_closed": False,
        }
    mesh = trimesh.Trimesh(vertices=vertices, faces=triangles, process=False)
    edges_sorted = mesh.edges_sorted
    _, counts = np.unique(edges_sorted, axis=0, return_counts=True)
    boundary_edges = int(np.count_nonzero(counts == 1))
    non_manifold_edges = int(np.count_nonzero(counts > 2))
    zero_area = int(np.count_nonzero(mesh.area_faces <= 1e-12))
    watertight = bool(mesh.is_watertight)
    winding = bool(mesh.is_winding_consistent)
    return {
        "vertex_count": int(len(vertices)),
        "triangle_count": int(len(triangles)),
        "is_watertight": watertight,
        "is_winding_consistent": winding,
        "boundary_edge_count": boundary_edges,
        "non_manifold_edge_count": non_manifold_edges,
        "zero_area_triangle_count": zero_area,
        "is_manifold_closed": bool(watertight and boundary_edges == 0 and non_manifold_edges == 0),
    }


def _vertical_ray_intervals(vertices_local: np.ndarray, triangles: np.ndarray, lx: float, ly: float) -> list[tuple[float, float]]:
    """Intersect a vertical ray at local (lx, ly) against horizontal cap triangles."""
    if triangles.size == 0 or vertices_local.size == 0:
        return []
    v_xy = vertices_local[triangles, :2]
    v_z = vertices_local[triangles, 2]
    z_span = v_z.max(axis=1) - v_z.min(axis=1)
    horiz_mask = z_span < 1e-3
    if not np.any(horiz_mask):
        return []

    tri_xy = v_xy[horiz_mask]
    tri_z = v_z[horiz_mask].mean(axis=1)
    # Tiny irrational nudge avoids landing exactly on a shared triangle diagonal.
    px = lx + 1.13e-6
    py = ly + 1.73e-6

    x0, y0 = tri_xy[:, 0, 0], tri_xy[:, 0, 1]
    x1, y1 = tri_xy[:, 1, 0], tri_xy[:, 1, 1]
    x2, y2 = tri_xy[:, 2, 0], tri_xy[:, 2, 1]

    in_box = (
        (px >= np.minimum(np.minimum(x0, x1), x2))
        & (px <= np.maximum(np.maximum(x0, x1), x2))
        & (py >= np.minimum(np.minimum(y0, y1), y2))
        & (py <= np.maximum(np.maximum(y0, y1), y2))
    )
    if not np.any(in_box):
        return []

    x0, y0 = x0[in_box], y0[in_box]
    x1, y1 = x1[in_box], y1[in_box]
    x2, y2 = x2[in_box], y2[in_box]
    cand_z = tri_z[in_box]

    d1 = (px - x1) * (y0 - y1) - (x0 - x1) * (py - y1)
    d2 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2)
    d3 = (px - x0) * (y2 - y0) - (x2 - x0) * (py - y0)

    has_neg = (d1 < 0) | (d2 < 0) | (d3 < 0)
    has_pos = (d1 > 0) | (d2 > 0) | (d3 > 0)
    inside = ~(has_neg & has_pos)

    hits_z = np.sort(cand_z[inside])
    if hits_z.size < 2:
        return []
    intervals: list[tuple[float, float]] = []
    for idx in range(0, hits_z.size - 1, 2):
        za, zb = float(hits_z[idx]), float(hits_z[idx + 1])
        if zb - za > 1e-4:
            intervals.append((za, zb))
    return intervals


def _extract_3mf_parts(
    zf: zipfile.ZipFile,
    model_path: str,
    obj_elem: ET.Element,
    local_m: np.ndarray,
    item_m: np.ndarray,
    xml_cache: dict[str, ET.Element],
    out_parts: list[dict[str, Any]],
) -> None:
    mesh_el = obj_elem.find(f"{CORE_NS}mesh")
    if mesh_el is not None:
        verts_el = mesh_el.find(f"{CORE_NS}vertices")
        tris_el = mesh_el.find(f"{CORE_NS}triangles")
        raw_v = (
            [
                [float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"])]
                for v in verts_el.findall(f"{CORE_NS}vertex")
            ]
            if verts_el is not None
            else []
        )
        raw_t = (
            [
                [int(t.attrib["v1"]), int(t.attrib["v2"]), int(t.attrib["v3"])]
                for t in tris_el.findall(f"{CORE_NS}triangle")
            ]
            if tris_el is not None
            else []
        )
        pts = np.asarray(raw_v, dtype=np.float64) if raw_v else np.zeros((0, 3), dtype=np.float64)
        tris = np.asarray(raw_t, dtype=np.int32) if raw_t else np.zeros((0, 3), dtype=np.int32)
        local_pts = _apply_row_transform(pts, local_m)
        world_pts = _apply_row_transform(local_pts, item_m)
        out_parts.append(
            {
                "part_id": str(obj_elem.attrib.get("id", "")),
                "part_name": obj_elem.attrib.get("name"),
                "pindex": obj_elem.attrib.get("pindex"),
                "local_vertices": local_pts,
                "world_vertices": world_pts,
                "triangles": tris,
            }
        )

    comps_el = obj_elem.find(f"{CORE_NS}components")
    if comps_el is not None:
        for comp in comps_el.findall(f"{CORE_NS}component"):
            comp_m = _parse_3mf_matrix(comp.attrib.get("transform"))
            next_local_m = comp_m @ local_m
            target_path = (comp.attrib.get(f"{PROD_NS}path") or model_path).lstrip("/")
            if target_path not in xml_cache:
                xml_cache[target_path] = ET.fromstring(zf.read(target_path))
            target_root = xml_cache[target_path]
            target_id = comp.attrib["objectid"]
            target_obj = target_root.find(f"./{CORE_NS}resources/{CORE_NS}object[@id='{target_id}']")
            if target_obj is not None:
                _extract_3mf_parts(
                    zf, target_path, target_obj, next_local_m, item_m, xml_cache, out_parts
                )


def _readback_3mf(
    threemf_path: Path,
    probes_mm: list[tuple[ProbePoint, float, float]],
) -> dict[str, Any]:
    with zipfile.ZipFile(threemf_path) as zf:
        names = set(zf.namelist())
        main_path = "3D/3dmodel.model"
        main_root = ET.fromstring(zf.read(main_path))
        xml_cache: dict[str, ET.Element] = {main_path: main_root}

        resources = {
            obj.attrib["id"]: obj
            for obj in main_root.findall(f"./{CORE_NS}resources/{CORE_NS}object")
        }
        items = main_root.findall(f"./{CORE_NS}build/{CORE_NS}item")

        parts: list[dict[str, Any]] = []
        for item in items:
            obj_elem = resources[item.attrib["objectid"]]
            item_m = _parse_3mf_matrix(item.attrib.get("transform"))
            _extract_3mf_parts(
                zf, main_path, obj_elem, np.eye(4, dtype=np.float64), item_m, xml_cache, parts
            )

        project_settings: dict[str, Any] = {}
        if "Metadata/project_settings.config" in names:
            project_settings = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))

        part_reports = []
        total_verts = 0
        total_tris = 0
        all_world_pts: list[np.ndarray] = []
        all_manifold_ok = True

        for part in parts:
            manifold = _check_mesh_manifold(part["local_vertices"], part["triangles"])
            total_verts += manifold["vertex_count"]
            total_tris += manifold["triangle_count"]
            if not manifold["is_manifold_closed"]:
                all_manifold_ok = False
            if part["world_vertices"].size > 0:
                all_world_pts.append(part["world_vertices"])
            part_reports.append(
                {
                    "part_id": part["part_id"],
                    "part_name": part["part_name"],
                    **manifold,
                }
            )

        if all_world_pts:
            stacked_world = np.vstack(all_world_pts)
            world_min = stacked_world.min(axis=0)
            world_max = stacked_world.max(axis=0)
            phys_xy = [round(float(world_max[0] - world_min[0]), 4), round(float(world_max[1] - world_min[1]), 4)]
            z_range = [round(float(world_min[2]), 4), round(float(world_max[2]), 4)]
        else:
            phys_xy = [0.0, 0.0]
            z_range = [0.0, 0.0]

        # Vertical ray-cast in 3MF local space (face-down vector build_mesh puts SVG (x, y) at (-x_mm, -y_mm)).
        probe_results: dict[str, dict[str, Any]] = {}
        for probe, mx, my in probes_mm:
            lx = -mx
            ly = -my
            hit_parts: list[str] = []
            hit_intervals: list[list[float]] = []
            for part in parts:
                intervals = _vertical_ray_intervals(part["local_vertices"], part["triangles"], lx, ly)
                if intervals:
                    hit_parts.append(str(part["part_name"] or part["part_id"]))
                    for za, zb in intervals:
                        hit_intervals.append([round(za, 4), round(zb, 4)])
            solid_hit = len(hit_intervals) > 0
            probe_results[probe.name] = {
                "expected_solid": probe.expected_solid,
                "actual_solid": solid_hit,
                "passed": solid_hit == probe.expected_solid,
                "local_xy_mm": [round(lx, 6), round(ly, 6)],
                "hit_parts": hit_parts,
                "intervals_z_mm": hit_intervals,
            }

        filament_colors = list(project_settings.get("filament_colour") or [])
        return {
            "threemf_path": str(threemf_path),
            "size_bytes": threemf_path.stat().st_size,
            "total_vertices": total_verts,
            "total_triangles": total_tris,
            "part_count": len(parts),
            "all_parts_manifold_closed": all_manifold_ok,
            "parts": part_reports,
            "physical_xy_mm": phys_xy,
            "physical_z_range_mm": z_range,
            "material_slots": filament_colors,
            "material_slot_count": len(filament_colors),
            "line_width": project_settings.get("line_width"),
            "probe_raycasts": probe_results,
        }


def _collect_printability_diagnostics(analysis: Any, nozzle_size: str) -> dict[str, Any]:
    """Query core.vector_printability if available, without failing if absent on legacy branch."""
    line_width_mm = float(resolve_lumina_line_width_mm(nozzle_size))
    try:
        from core import vector_printability  # type: ignore[attr-defined]
    except ImportError:
        return {
            "available": False,
            "nozzle_size": nozzle_size,
            "line_width_mm": line_width_mm,
            "count": 0,
            "diagnostics": [],
            "warnings": [],
        }

    # Try canonical function signatures exposed by core.vector_printability.
    raw_diags: list[Any] = []
    raw_warnings: list[str] = []
    for fn_name in (
        "analyze_vector_printability",
        "evaluate_vector_printability",
        "measure_vector_printability",
        "collect_vector_printability_diagnostics",
    ):
        fn = getattr(vector_printability, fn_name, None)
        if callable(fn):
            try:
                res = fn(analysis, nozzle_size=nozzle_size)
            except TypeError:
                res = fn(analysis, line_width_mm)
            if isinstance(res, dict):
                raw_diags = list(res.get("diagnostics") or res.get("vector_diagnostics") or [])
                raw_warnings = list(res.get("warnings") or [])
            elif isinstance(res, tuple) and len(res) == 2:
                raw_diags = list(res[0] or [])
                raw_warnings = list(res[1] or [])
            elif isinstance(res, list):
                raw_diags = list(res)
            break

    normalized_diags = []
    for item in raw_diags:
        if hasattr(item, "__dict__"):
            item_dict = {
                k: v for k, v in vars(item).items() if not k.startswith("_")
            }
        elif isinstance(item, dict):
            item_dict = dict(item)
        else:
            item_dict = {"raw": str(item)}
        normalized_diags.append(item_dict)

    if not raw_warnings:
        for fmt_name in ("format_vector_printability_warnings", "format_printability_warnings"):
            fmt_fn = getattr(vector_printability, fmt_name, None)
            if callable(fmt_fn):
                try:
                    raw_warnings = [str(w) for w in fmt_fn(raw_diags, nozzle_size=nozzle_size)]
                except TypeError:
                    raw_warnings = [str(w) for w in fmt_fn(raw_diags)]
                break
        else:
            raw_warnings = [
                str(d.get("message"))
                for d in normalized_diags
                if isinstance(d, dict) and d.get("message")
            ]

    return {
        "available": True,
        "nozzle_size": nozzle_size,
        "line_width_mm": line_width_mm,
        "count": len(normalized_diags),
        "diagnostics": normalized_diags,
        "warnings": raw_warnings,
    }


def _resolve_bambu_exe(cli_bambu_exe: str | None) -> str | None:
    candidates = [
        cli_bambu_exe,
        os.environ.get("LUMINA_BAMBU_STUDIO_EXE"),
        shutil.which("bambu-studio"),
        DEFAULT_BAMBU_EXE,
    ]
    for cand in candidates:
        if cand and Path(cand).is_file():
            return str(Path(cand))
    return None


def _run_bambu_slice(
    exe_path: str,
    input_3mf: Path,
    slice_dir: Path,
    timeout_s: int,
) -> dict[str, Any]:
    slice_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        exe_path,
        "--slice", "0",
        "--outputdir", str(slice_dir.resolve()),
        "--export-3mf", "sliced_export.3mf",
        "--export-slicedata", "slicedata",
        "--debug", "2",
        str(input_3mf.resolve()),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s)

    result_json_data = None
    rj_path = slice_dir / "result.json"
    if rj_path.is_file():
        rj = json.loads(rj_path.read_text(encoding="utf-8"))
        plate0 = (rj.get("sliced_plates") or [{}])[0]
        filaments = plate0.get("filaments") or []
        result_json_data = {
            "return_code": rj.get("return_code"),
            "error_string": rj.get("error_string"),
            "layer_height": rj.get("layer_height"),
            "used_extruders_1based": sorted(int(f["id"]) for f in filaments if "id" in f),
            "filament_change_times": plate0.get("filament_change_times"),
        }

    gcode_data = None
    gcode_candidates = list(slice_dir.glob("plate_1.gcode")) + list(slice_dir.rglob("plate_1.gcode"))
    if gcode_candidates:
        text = gcode_candidates[0].read_text(encoding="utf-8", errors="replace")
        layer_match = re.search(r";\s*total layer number\s*:\s*(\d+)", text)
        max_z_match = re.search(r";\s*max_z_height\s*:\s*([0-9.]+)", text)
        extrusion_moves = re.findall(r"^G1\b[^\n]*\bE([0-9]+(?:\.[0-9]+)?)", text, flags=re.MULTILINE)
        positive_extrusion = sum(float(v) for v in extrusion_moves if float(v) > 0.0)
        gcode_data = {
            "gcode_path": str(gcode_candidates[0]),
            "total_layer_number": int(layer_match.group(1)) if layer_match else None,
            "max_z_height_mm": float(max_z_match.group(1)) if max_z_match else None,
            "extrusion_move_count": len(extrusion_moves),
            "positive_extrusion_e_sum": round(positive_extrusion, 4),
            "has_extrusion": len(extrusion_moves) > 0 and positive_extrusion > 0.0,
        }

    slice_ok = (
        proc.returncode == 0
        and result_json_data is not None
        and result_json_data.get("return_code") == 0
        and gcode_data is not None
        and (gcode_data.get("total_layer_number") or 0) > 0
        and bool(gcode_data.get("has_extrusion"))
    )
    return {
        "skipped": False,
        "exit_code": proc.returncode,
        "result_json": result_json_data,
        "gcode": gcode_data,
        "passed": slice_ok,
        "stderr_tail": proc.stderr.splitlines()[-15:],
    }


def _build_export_scene(analysis: Any, scene: trimesh.Scene) -> tuple[trimesh.Scene, list[str], dict[Any, list[int]]]:
    """Prepare a VectorProcessor scene for export_scene_with_bambu_metadata (merging Board into slot 0)."""
    export_scene = scene.copy()
    slot_names = list(analysis.slot_names)
    preview_colors = dict(analysis.preview_colors)
    for idx, name in enumerate(slot_names):
        if idx in preview_colors and name not in preview_colors:
            preview_colors[name] = preview_colors[idx]

    if "Board" in export_scene.geometry and slot_names:
        board_geom = export_scene.geometry["Board"]
        target_slot = slot_names[0]
        if target_slot in export_scene.geometry:
            merged = trimesh.util.concatenate([export_scene.geometry[target_slot], board_geom])
            merged.visual.face_colors = export_scene.geometry[target_slot].visual.face_colors
            merged.metadata["name"] = target_slot
            export_scene.geometry[target_slot] = merged
        else:
            board_geom.metadata["name"] = target_slot
            export_scene.geometry[target_slot] = board_geom
        del export_scene.geometry["Board"]

    active_slots = [name for name, geom in export_scene.geometry.items() if len(geom.faces) > 0]
    return export_scene, active_slots, preview_colors


def audit_single_run(
    *,
    svg_path: Path,
    lut_path: Path,
    color_mode: str,
    width_mm: float,
    nozzle_size: str,
    thickness_mm: float,
    layer_height_mm: float,
    out_dir: Path,
    bambu_exe: str | None,
    do_slice: bool,
    require_slice: bool,
    timeout_s: int,
) -> dict[str, Any]:
    """Run Stages 1-8 (and optional Bambu slice) for one (svg, width_mm, nozzle_size)."""
    is_case_002 = "case_002" in svg_path.name
    probes: tuple[ProbePoint, ...] = CASE_002_PROBES if is_case_002 else ()
    ratio = width_mm / 40.0 if is_case_002 else 1.0
    probes_mm = [(p, p.svg_x * ratio, p.svg_y * ratio) for p in probes]

    processor = VectorProcessor(str(lut_path), color_mode)
    processor.layer_height_mm = layer_height_mm

    # ---- Stage 1: Parse & clip ----
    analysis = processor.analyze_svg(str(svg_path), target_width_mm=width_mm)
    timings = dict(getattr(analysis, "stage_timings", {}) or {})
    backend = str(timings.get("geometry_backend", "unknown"))

    clipped_union_mm = unary_union(
        [
            affinity.scale(item["geometry"], xfact=analysis.scale_factor, yfact=analysis.scale_factor, origin=(0, 0))
            for item in analysis.clipped_shapes
            if item.get("geometry") is not None and not item["geometry"].is_empty
        ]
    )
    stage1_probes = _probe_geometry_mm(clipped_union_mm, probes_mm)
    stage1_ok = (
        backend == "native"
        and len(analysis.clipped_shapes) > 0
        and all(p["passed"] for p in stage1_probes.values())
    )
    collapsed_raw = getattr(analysis, "print_projection_collapsed_regions", 0)
    collapsed_count = (
        int(collapsed_raw)
        if isinstance(collapsed_raw, (int, np.integer))
        else len(collapsed_raw or ())
    )
    stage1 = {
        "backend": backend,
        "native_fallback_reason": timings.get("native_fallback_reason", ""),
        "shape_count": len(analysis.shape_data),
        "clipped_shape_count": len(analysis.clipped_shapes),
        "parse_warnings": list(getattr(processor, "parse_warnings", []) or []),
        "unprintable_fragments_count": len(getattr(analysis, "unprintable_fragments", ()) or ()),
        "print_projection_collapsed_count": collapsed_count,
        "probes": stage1_probes,
        "passed": stage1_ok,
    }

    # ---- Stage 2: Working domain + StructurePlan ----
    domain = getattr(analysis, "svg_coordinate_domain", None)
    structure = resolve_structure_plan(analysis, outline_width_mm=0.0)
    body_mm = affinity.scale(
        structure.body,
        xfact=structure.mm_per_unit,
        yfact=structure.mm_per_unit,
        origin=(0, 0),
    )
    sil_mm = (
        affinity.scale(
            analysis.silhouette,
            xfact=analysis.scale_factor,
            yfact=analysis.scale_factor,
            origin=(0, 0),
        )
        if analysis.silhouette is not None and not analysis.silhouette.is_empty
        else clipped_union_mm
    )
    body_bounds = [round(float(v), 6) for v in body_mm.bounds] if not body_mm.is_empty else [0.0] * 4
    sil_bounds = [round(float(v), 6) for v in sil_mm.bounds] if not sil_mm.is_empty else [0.0] * 4
    bloat_deltas = [round(abs(b - s), 6) for b, s in zip(body_bounds, sil_bounds)]
    backing_hole_count, backing_hole_areas = _count_interior_rings(body_mm)
    stage2_probes = _probe_geometry_mm(body_mm, probes_mm)
    stage2_ok = (
        domain is not None
        and all(delta <= 0.01 for delta in bloat_deltas)
        and all(p["passed"] for p in stage2_probes.values())
        and (not is_case_002 or backing_hole_count >= 2)
    )
    stage2 = {
        "has_svg_coordinate_domain": domain is not None,
        "grid_size": getattr(domain, "grid_size", None),
        "mm_per_unit": getattr(domain, "mm_per_unit", None),
        "body_bounds_mm": body_bounds,
        "silhouette_bounds_mm": sil_bounds,
        "bloat_deltas_mm": bloat_deltas,
        "backing_hole_count": backing_hole_count,
        "backing_hole_areas_mm2": [round(a, 6) for a in backing_hole_areas],
        "probes": stage2_probes,
        "passed": stage2_ok,
    }

    # ---- Stage 3: Preview mask_solid & render_preview ----
    preview_cache = VectorProcessor.build_preview_cache(analysis, pixels_per_mm=10.0)
    preview_rgba = VectorProcessor.render_preview(analysis, pixels_per_mm=10.0)
    mask_solid = np.asarray(preview_cache["mask_solid"], dtype=bool)
    h_px, w_px = mask_solid.shape
    canvas_w_mm = float(analysis.bbox[2]) * float(analysis.scale_factor)
    canvas_h_mm = float(analysis.bbox[3]) * float(analysis.scale_factor)

    stage3_probes: dict[str, dict[str, Any]] = {}
    for probe, mx, my in probes_mm:
        px = min(w_px - 1, max(0, int(math.floor(mx * w_px / canvas_w_mm))))
        py = min(h_px - 1, max(0, int(math.floor(my * h_px / canvas_h_mm))))
        mask_val = bool(mask_solid[py, px])
        # For sub-pixel thin lines at 20mm (0.02mm = 0.2px), check 3x3 neighborhood as diagnostic too.
        y0, y1 = max(0, py - 1), min(h_px, py + 2)
        x0, x1 = max(0, px - 1), min(w_px, px + 2)
        nbr_any = bool(np.any(mask_solid[y0:y1, x0:x1]))
        render_alpha = int(preview_rgba[py, px, 3]) if py < preview_rgba.shape[0] and px < preview_rgba.shape[1] else -1
        passed = (mask_val == probe.expected_solid) if probe.expected_solid else (not mask_val)
        stage3_probes[probe.name] = {
            "expected_solid": probe.expected_solid,
            "mask_solid_exact": mask_val,
            "mask_solid_3x3_any": nbr_any,
            "render_preview_alpha": render_alpha,
            "pixel_xy": [px, py],
            "passed": passed,
        }
    stage3_ok = all(p["passed"] for p in stage3_probes.values())
    stage3 = {
        "preview_shape_hw": [h_px, w_px],
        "solid_pixel_count": int(np.count_nonzero(mask_solid)),
        "canvas_bounds_meta": {
            key: preview_cache.get(key)
            for key in (
                "canvas_width_mm",
                "canvas_height_mm",
                "content_min_x_mm",
                "content_max_x_mm",
                "content_min_y_mm",
                "content_max_y_mm",
            )
            if key in preview_cache
        },
        "probes": stage3_probes,
        "passed": stage3_ok,
    }

    # ---- Stage 4: project_print_regions ----
    grid_mm = resolve_vector_writer_grid_mm(max(abs(canvas_w_mm), abs(canvas_h_mm)))
    source_geoms = [item["geometry"] for item in analysis.matched_shapes]
    projected_regions = project_print_regions(
        source_geoms,
        mm_per_unit=analysis.scale_factor,
        grid_mm=grid_mm,
    )
    projected_mm_parts = [
        affinity.scale(g, xfact=grid_mm, yfact=grid_mm, origin=(0, 0))
        for g in projected_regions
        if g is not None and not g.is_empty
    ]
    projected_union_mm = unary_union(projected_mm_parts) if projected_mm_parts else None
    stage4_probes = _probe_geometry_mm(projected_union_mm, probes_mm)
    stage4_ok = (
        len(projected_mm_parts) == len([g for g in source_geoms if g is not None and not g.is_empty])
        and all(g.is_valid for g in projected_mm_parts)
        and all(p["passed"] for p in stage4_probes.values())
    )
    stage4 = {
        "grid_mm": grid_mm,
        "input_region_count": len(source_geoms),
        "projected_non_empty_count": len(projected_mm_parts),
        "total_area_mm2": round(float(projected_union_mm.area) if projected_union_mm else 0.0, 6),
        "probes": stage4_probes,
        "passed": stage4_ok,
    }

    # ---- Stage 5: Run unions ----
    run_groups: dict[tuple[int, int, int], list[Any]] = {}
    for item, proj_geom in zip(analysis.matched_shapes, projected_regions, strict=True):
        if proj_geom is None or proj_geom.is_empty:
            continue
        recipe = item["recipe"]
        runs_by_ch = VectorProcessor._build_channel_runs(
            recipe, min(analysis.num_layers, len(recipe)), analysis.num_channels
        )
        for ch, runs in runs_by_ch.items():
            for r0, r1 in runs:
                run_groups.setdefault((ch, r0, r1), []).append(proj_geom)

    run_union_invalid = 0
    layer0_unions_mm = []
    for (ch, r0, r1), geoms in run_groups.items():
        u = _union_run_group_geometries(geoms)
        if u is None or u.is_empty or not u.is_valid:
            run_union_invalid += 1
        elif r0 == 0:
            layer0_unions_mm.append(affinity.scale(u, xfact=grid_mm, yfact=grid_mm, origin=(0, 0)))
    layer0_union_mm = unary_union(layer0_unions_mm) if layer0_unions_mm else None
    stage5_probes = _probe_geometry_mm(layer0_union_mm, probes_mm)
    stage5_ok = (
        len(run_groups) > 0
        and run_union_invalid == 0
        and all(p["passed"] for p in stage5_probes.values())
    )
    stage5 = {
        "run_group_count": len(run_groups),
        "invalid_union_count": run_union_invalid,
        "layer0_area_mm2": round(float(layer0_union_mm.area) if layer0_union_mm else 0.0, 6),
        "probes": stage5_probes,
        "passed": stage5_ok,
    }

    # ---- Stage 6: build_mesh + triangulation + printability diagnostics ----
    scene = processor.build_mesh(
        analysis,
        thickness_mm=thickness_mm,
        structure_mode="Single-sided",
    )
    scene_parts = {}
    scene_all_watertight = True
    total_scene_faces = 0
    for name, geom in scene.geometry.items():
        info = _check_mesh_manifold(np.asarray(geom.vertices), np.asarray(geom.faces))
        scene_parts[name] = info
        total_scene_faces += info["triangle_count"]
        if not info["is_manifold_closed"]:
            scene_all_watertight = False

    printability = _collect_printability_diagnostics(analysis, nozzle_size)
    stage6 = {
        "scene_part_count": len(scene_parts),
        "total_triangulated_faces": total_scene_faces,
        "all_parts_manifold_closed": scene_all_watertight,
        "parts": scene_parts,
        "printability": printability,
        "passed": len(scene_parts) > 0 and total_scene_faces > 0 and scene_all_watertight,
    }

    # ---- Stage 7-8: Export 3MF & readback ----
    export_scene, active_slots, preview_colors = _build_export_scene(analysis, scene)
    out_dir.mkdir(parents=True, exist_ok=True)
    tag = f"{svg_path.stem}_w{int(round(width_mm))}_n{nozzle_size.replace('.', 'p')}"
    threemf_path = out_dir / f"{tag}.3mf"
    lw_str = resolve_lumina_line_width_mm(nozzle_size)
    export_scene_with_bambu_metadata(
        scene=export_scene,
        output_path=str(threemf_path),
        slot_names=active_slots,
        preview_colors=preview_colors,
        project_slot_names=list(analysis.slot_names),
        settings={
            "layer_height": f"{layer_height_mm:g}",
            "initial_layer_height": f"{layer_height_mm:g}",
            "line_width": lw_str,
            "initial_layer_line_width": lw_str,
        },
        color_mode=color_mode,
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size=nozzle_size,
        enable_base_layer_height_modifier=False,
        enable_wipe_tower_auto_placement=True,
    )
    readback = _readback_3mf(threemf_path, probes_mm)
    expected_xy_mm = (
        [round(32.0 * ratio, 4), round(30.0 * ratio, 4)]
        if is_case_002
        else [round(sil_bounds[2] - sil_bounds[0], 4), round(sil_bounds[3] - sil_bounds[1], 4)]
    )
    xy_err = [
        round(abs(readback["physical_xy_mm"][0] - expected_xy_mm[0]), 4),
        round(abs(readback["physical_xy_mm"][1] - expected_xy_mm[1]), 4),
    ]
    stage7_8_ok = (
        readback["total_triangles"] > 0
        and readback["all_parts_manifold_closed"]
        and all(err <= 0.02 for err in xy_err)
        and all(p["passed"] for p in readback["probe_raycasts"].values())
    )
    stage7_8 = {
        **readback,
        "expected_physical_xy_mm": expected_xy_mm,
        "physical_xy_error_mm": xy_err,
        "passed": stage7_8_ok,
    }

    # ---- Optional Bambu Studio CLI slice ----
    if do_slice:
        if bambu_exe is None:
            if require_slice:
                raise FileNotFoundError(
                    "Bambu Studio CLI not found (--require-slice set). "
                    "Pass --bambu-exe or set LUMINA_BAMBU_STUDIO_EXE."
                )
            slice_info: dict[str, Any] = {
                "skipped": True,
                "reason": "bambu_studio_not_installed",
                "passed": True,
            }
        else:
            slice_info = _run_bambu_slice(
                bambu_exe,
                threemf_path,
                out_dir / f"slice_{tag}",
                timeout_s=timeout_s,
            )
    else:
        slice_info = {"skipped": True, "reason": "slice_not_requested", "passed": True}

    overall_ok = (
        stage1["passed"]
        and stage2["passed"]
        and stage3["passed"]
        and stage4["passed"]
        and stage5["passed"]
        and stage6["passed"]
        and stage7_8["passed"]
        and slice_info["passed"]
    )
    return {
        "svg": str(svg_path),
        "target_width_mm": width_mm,
        "nozzle_size": nozzle_size,
        "overall_passed": overall_ok,
        "stage1_parse": stage1,
        "stage2_structure": stage2,
        "stage3_preview": stage3,
        "stage4_print_projection": stage4,
        "stage5_run_unions": stage5,
        "stage6_mesh_and_printability": stage6,
        "stage7_8_3mf_readback": stage7_8,
        "slice": slice_info,
    }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="8-stage SVG vector & 3MF diagnostic audit.")
    parser.add_argument("--svg", type=Path, default=DEFAULT_SVG, help="Input SVG path.")
    parser.add_argument("--lut", type=Path, default=DEFAULT_LUT, help="LUT path.")
    parser.add_argument("--color-mode", default="4-Color (RYBW)", help="Color mode string.")
    parser.add_argument(
        "--widths",
        nargs="+",
        type=float,
        default=[20.0, 40.0, 80.0, 120.0],
        help="Target widths in mm.",
    )
    parser.add_argument(
        "--nozzles",
        nargs="+",
        default=["0.4", "0.2"],
        help="Nozzle diameters to evaluate.",
    )
    parser.add_argument("--thickness-mm", type=float, default=0.60, help="Backing thickness in mm.")
    parser.add_argument("--layer-height-mm", type=float, default=0.08, help="Optical layer height in mm.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(".scratch/svg-8stage-audit"),
        help="Directory for JSON report, exported 3MFs, and optional slice outputs.",
    )
    parser.add_argument("--slice", action="store_true", help="Run Bambu Studio CLI slicing per 3MF.")
    parser.add_argument("--bambu-exe", default=None, help="Explicit path to bambu-studio.exe.")
    parser.add_argument(
        "--require-slice",
        action="store_true",
        help="Fail if --slice is requested and Bambu Studio CLI is unavailable.",
    )
    parser.add_argument("--timeout-s", type=int, default=180, help="Bambu Studio slice timeout.")
    return parser.parse_args()


def main() -> int:
    args = _parse_args()
    svg_path = _resolve_repo_path(args.svg)
    lut_path = _resolve_repo_path(args.lut)
    out_dir = _resolve_repo_path(args.out_dir)
    if not svg_path.is_file():
        raise FileNotFoundError(f"SVG file not found: {svg_path}")
    if not lut_path.is_file():
        raise FileNotFoundError(f"LUT file not found: {lut_path}")

    bambu_exe = _resolve_bambu_exe(args.bambu_exe) if args.slice else None
    runs: list[dict[str, Any]] = []
    all_passed = True

    for nozzle_size in args.nozzles:
        for width_mm in args.widths:
            run_report = audit_single_run(
                svg_path=svg_path,
                lut_path=lut_path,
                color_mode=str(args.color_mode),
                width_mm=float(width_mm),
                nozzle_size=str(nozzle_size),
                thickness_mm=float(args.thickness_mm),
                layer_height_mm=float(args.layer_height_mm),
                out_dir=out_dir,
                bambu_exe=bambu_exe,
                do_slice=bool(args.slice),
                require_slice=bool(args.require_slice),
                timeout_s=int(args.timeout_s),
            )
            runs.append(run_report)
            all_passed = all_passed and bool(run_report["overall_passed"])
            s78 = run_report["stage7_8_3mf_readback"]
            print(
                f"[width={width_mm:g}mm nozzle={nozzle_size}] "
                f"backend={run_report['stage1_parse']['backend']} "
                f"s1={run_report['stage1_parse']['passed']} "
                f"s2={run_report['stage2_structure']['passed']} "
                f"s3={run_report['stage3_preview']['passed']} "
                f"s4={run_report['stage4_print_projection']['passed']} "
                f"s5={run_report['stage5_run_unions']['passed']} "
                f"s6={run_report['stage6_mesh_and_printability']['passed']} "
                f"s78={s78['passed']} "
                f"xy={s78['physical_xy_mm']} exp={s78['expected_physical_xy_mm']} "
                f"manifold={s78['all_parts_manifold_closed']} "
                f"diag={run_report['stage6_mesh_and_printability']['printability']['count']} "
                f"slice={run_report['slice']['passed']}"
            )

    out_dir.mkdir(parents=True, exist_ok=True)
    report_path = out_dir / "audit_report.json"
    report_payload = {
        "svg": str(svg_path),
        "lut": str(lut_path),
        "bambu_exe": bambu_exe,
        "all_passed": all_passed,
        "runs": runs,
    }
    report_path.write_text(
        json.dumps(report_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Report written: {report_path} (all_passed={all_passed})")
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
