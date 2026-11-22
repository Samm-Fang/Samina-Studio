"""P07 Vector Reliability regression tests (Stages 1-8 + 3MF readback).

Tests ``case_002_thin_bridge_hole.svg`` and ``case_002_inkscape_variant.svg``
across [20.0, 40.0, 80.0, 120.0] mm through:
  - Stage 1: native SVG parsing (including DOCTYPE/Inkscape sanitization & default stroke expansion)
  - Stage 2: working domain + StructurePlan (zero backing bloat, 0.16 unit^2 small hole stays open)
  - Stage 3: preview mask_solid sub-pixel thin-feature preservation & render_preview hole transparency
  - Stage 4-6: print-grid projection, run unions, watertight triangulation, localized printability warnings
  - Stage 7-8: 3MF export & readback (exact physical XY, manifoldness, vertical ray-casts)
  - Opacity routing: invisible opacity="0" stays on native SVG path
"""

from __future__ import annotations

import math
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest
import shapely
from shapely import affinity
from shapely.geometry import Point
from shapely.ops import unary_union
import trimesh

from core.machine_process_overlay import resolve_lumina_line_width_mm
from core.pipeline import s09_export_3mf as s09
from core.svg_coordinate_domain import project_print_regions
from core.vector_engine import VectorProcessor, _union_run_group_geometries
from core.vector_layer_geometry import resolve_vector_writer_grid_mm
from core.vector_structure import resolve_structure_plan
from utils.bambu_3mf_writer import export_scene_with_bambu_metadata

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "svg_regression"
CASE_002 = FIXTURE_DIR / "case_002_thin_bridge_hole.svg"
CASE_002_INKSCAPE = FIXTURE_DIR / "case_002_inkscape_variant.svg"
LUT_PATH = Path(__file__).resolve().parents[1] / "lut-preset" / "bambulab" / "bambulab_pla_basic_rybw.npy"
LUT_PRESET_NAME = "bambulab - bambulab_pla_basic_rybw"

CORE_NS = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
PROD_NS = "{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}"

# Probes in SVG viewBox [0, 40] x [0, 40] coordinates: (name, x, y, expected_solid)
PROBES: tuple[tuple[str, float, float, bool], ...] = (
    ("thin_filled_line", 22.02, 10.0, True),
    ("thin_stroked_line", 26.0, 10.0, True),
    ("narrow_bridge", 31.5, 10.0, True),
    ("bridge_top_block", 31.5, 4.5, True),
    ("bridge_bottom_block", 31.5, 15.5, True),
    ("bridge_left_notch", 30.0, 10.0, False),
    ("large_hole", 7.0, 7.0, False),
    ("small_hole", 13.2, 13.2, False),
    ("red_body_solid", 16.0, 10.0, True),
    ("shared_edge_yellow", 8.0, 27.0, True),
    ("shared_edge_cyan", 20.0, 27.0, True),
)


def _parse_3mf_matrix(raw: str | None) -> np.ndarray:
    if not raw or not raw.strip():
        return np.eye(4, dtype=np.float64)
    vals = [float(x) for x in raw.split()]
    mat = np.eye(4, dtype=np.float64)
    mat[0, :3] = vals[0:3]
    mat[1, :3] = vals[3:6]
    mat[2, :3] = vals[6:9]
    mat[3, :3] = vals[9:12]
    return mat


def _extract_3mf_parts(
    zf: zipfile.ZipFile,
    model_path: str,
    obj_elem: ET.Element,
    local_m: np.ndarray,
    item_m: np.ndarray,
    xml_cache: dict[str, ET.Element],
    out_parts: list[dict[str, object]],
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
        local_pts = pts @ local_m[:3, :3] + local_m[3, :3] if pts.size else pts
        world_pts = local_pts @ item_m[:3, :3] + item_m[3, :3] if local_pts.size else local_pts
        out_parts.append(
            {
                "part_name": obj_elem.attrib.get("name") or obj_elem.attrib.get("id"),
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
                _extract_3mf_parts(zf, target_path, target_obj, next_local_m, item_m, xml_cache, out_parts)


def _vertical_ray_hits(local_verts: np.ndarray, triangles: np.ndarray, lx: float, ly: float) -> list[tuple[float, float]]:
    if triangles.size == 0 or local_verts.size == 0:
        return []
    v_xy = local_verts[triangles, :2]
    v_z = local_verts[triangles, 2]
    horiz = (v_z.max(axis=1) - v_z.min(axis=1)) < 1e-3
    if not np.any(horiz):
        return []
    tri_xy = v_xy[horiz]
    tri_z = v_z[horiz].mean(axis=1)
    px, py = lx + 1.13e-6, ly + 1.73e-6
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
    inside = ~(((d1 < 0) | (d2 < 0) | (d3 < 0)) & ((d1 > 0) | (d2 > 0) | (d3 > 0)))
    hits_z = np.sort(cand_z[inside])
    return [
        (float(hits_z[i]), float(hits_z[i + 1]))
        for i in range(0, hits_z.size - 1, 2)
        if float(hits_z[i + 1]) - float(hits_z[i]) > 1e-4
    ]


def _assert_manifold_closed(vertices: np.ndarray, triangles: np.ndarray, label: str) -> None:
    assert len(vertices) > 0 and len(triangles) > 0, label
    mesh = trimesh.Trimesh(vertices=vertices, faces=triangles, process=False)
    _, counts = np.unique(mesh.edges_sorted, axis=0, return_counts=True)
    assert int(np.count_nonzero(counts == 1)) == 0, f"{label}: open boundary edges found"
    assert int(np.count_nonzero(counts > 2)) == 0, f"{label}: non-manifold edges found"
    assert mesh.is_watertight, f"{label}: mesh not watertight"


def _build_export_scene(analysis, scene: trimesh.Scene):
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


@pytest.mark.parametrize("fixture_path", [CASE_002, CASE_002_INKSCAPE], ids=["plain", "inkscape"])
@pytest.mark.parametrize("width_mm", [20.0, 40.0, 80.0, 120.0])
def test_p07_stages_1_to_8_preserve_details_holes_and_exact_bounds(
    fixture_path: Path,
    width_mm: float,
    tmp_path: Path,
) -> None:
    processor = VectorProcessor(str(LUT_PATH), "4-Color (RYBW)")
    assert processor.expand_stroke_to_fill is True, "VectorProcessor must expand strokes by default"

    # Stage 1: Native parse & clip
    analysis = processor.analyze_svg(str(fixture_path), target_width_mm=width_mm)
    assert analysis.stage_timings.get("geometry_backend") == "native", (
        f"Expected native backend for {fixture_path.name}, got {analysis.stage_timings}"
    )
    ratio = width_mm / 40.0
    clipped_mm = unary_union(
        [
            affinity.scale(item["geometry"], xfact=analysis.scale_factor, yfact=analysis.scale_factor, origin=(0, 0))
            for item in analysis.clipped_shapes
            if item.get("geometry") is not None and not item["geometry"].is_empty
        ]
    )
    for name, sx, sy, expected_solid in PROBES:
        assert bool(clipped_mm.covers(Point(sx * ratio, sy * ratio))) is expected_solid, (
            f"Stage 1 probe failed: {name} @ {width_mm}mm"
        )

    # Shared edge between yellow (#ffff00) and cyan (#00ffff) along x=14, y in [22, 32]
    yellow_parts = [
        affinity.scale(s["geometry"], xfact=analysis.scale_factor, yfact=analysis.scale_factor, origin=(0, 0))
        for s in analysis.clipped_shapes
        if tuple(s["color"]) == (255, 255, 0)
    ]
    cyan_parts = [
        affinity.scale(s["geometry"], xfact=analysis.scale_factor, yfact=analysis.scale_factor, origin=(0, 0))
        for s in analysis.clipped_shapes
        if tuple(s["color"]) == (0, 255, 255)
    ]
    yellow_u = unary_union(yellow_parts)
    cyan_u = unary_union(cyan_parts)
    assert yellow_u.intersection(cyan_u).area == pytest.approx(0.0, abs=1e-7)
    assert yellow_u.boundary.intersection(cyan_u.boundary).length == pytest.approx(10.0 * ratio, abs=1e-4)

    # Stage 2: Working domain & StructurePlan (zero backing bloat, small hole stays open)
    assert analysis.svg_coordinate_domain is not None
    structure = resolve_structure_plan(analysis, outline_width_mm=0.0)
    body_mm = affinity.scale(
        structure.body, xfact=structure.mm_per_unit, yfact=structure.mm_per_unit, origin=(0, 0)
    )
    assert body_mm.bounds == pytest.approx(
        (2.0 * ratio, 2.0 * ratio, 34.0 * ratio, 32.0 * ratio),
        abs=5e-3,
    ), f"Backing bloat detected: {body_mm.bounds}"
    for name, sx, sy, expected_solid in PROBES:
        assert bool(body_mm.covers(Point(sx * ratio, sy * ratio))) is expected_solid, (
            f"Stage 2 backing probe failed: {name} @ {width_mm}mm"
        )
    body_polys = [body_mm] if body_mm.geom_type == "Polygon" else list(body_mm.geoms)
    interior_count = sum(len(p.interiors) for p in body_polys)
    assert interior_count >= 2, f"Expected both large and small holes in backing, found {interior_count}"

    # Stage 3: Preview mask_solid & render_preview
    preview_cache = VectorProcessor.build_preview_cache(analysis, pixels_per_mm=10.0)
    preview_rgba = VectorProcessor.render_preview(analysis, pixels_per_mm=10.0)
    mask_solid = np.asarray(preview_cache["mask_solid"], dtype=bool)
    h_px, w_px = mask_solid.shape
    canvas_w_mm = float(analysis.bbox[2]) * float(analysis.scale_factor)
    canvas_h_mm = float(analysis.bbox[3]) * float(analysis.scale_factor)
    for name, sx, sy, expected_solid in PROBES:
        px = min(w_px - 1, max(0, int(math.floor((sx * ratio) * w_px / canvas_w_mm))))
        py = min(h_px - 1, max(0, int(math.floor((sy * ratio) * h_px / canvas_h_mm))))
        if expected_solid:
            y0, y1 = max(0, py - 1), min(h_px, py + 2)
            x0, x1 = max(0, px - 1), min(w_px, px + 2)
            assert bool(mask_solid[py, px] or np.any(mask_solid[y0:y1, x0:x1])), (
                f"Stage 3 mask_solid dropped {name} @ {width_mm}mm"
            )
        else:
            assert not bool(mask_solid[py, px]), f"Stage 3 mask_solid filled hole/notch {name} @ {width_mm}mm"
            if name in ("large_hole", "small_hole"):
                assert int(preview_rgba[py, px, 3]) == 0, (
                    f"render_preview painted opaque pixel in {name} @ {width_mm}mm"
                )

    # Stage 4-6: print projection, run unions, watertight mesh
    grid_mm = resolve_vector_writer_grid_mm(max(canvas_w_mm, canvas_h_mm))
    projected = project_print_regions(
        [item["geometry"] for item in analysis.matched_shapes],
        mm_per_unit=analysis.scale_factor,
        grid_mm=grid_mm,
    )
    assert all(g is not None and not g.is_empty and g.is_valid for g in projected)

    run_groups: dict[tuple[int, int, int], list] = {}
    for item, pg in zip(analysis.matched_shapes, projected, strict=True):
        runs_by_ch = VectorProcessor._build_channel_runs(
            item["recipe"], min(analysis.num_layers, len(item["recipe"])), analysis.num_channels
        )
        for ch, runs in runs_by_ch.items():
            for r0, r1 in runs:
                run_groups.setdefault((ch, r0, r1), []).append(pg)
    assert run_groups
    for geoms in run_groups.values():
        unioned = _union_run_group_geometries(geoms)
        assert unioned is not None and not unioned.is_empty and unioned.is_valid

    scene = processor.build_mesh(analysis, thickness_mm=0.60, structure_mode="Single-sided")
    assert len(scene.geometry) > 0
    for slot_name, geom in scene.geometry.items():
        _assert_manifold_closed(np.asarray(geom.vertices), np.asarray(geom.faces), f"scene:{slot_name}")

    # Stage 7-8: Export 3MF & readback
    export_scene, active_slots, preview_colors = _build_export_scene(analysis, scene)
    threemf_path = tmp_path / f"{fixture_path.stem}_{int(width_mm)}.3mf"
    lw_str = resolve_lumina_line_width_mm("0.4")
    export_scene_with_bambu_metadata(
        scene=export_scene,
        output_path=str(threemf_path),
        slot_names=active_slots,
        preview_colors=preview_colors,
        project_slot_names=list(analysis.slot_names),
        settings={
            "layer_height": "0.08",
            "initial_layer_height": "0.08",
            "line_width": lw_str,
            "initial_layer_line_width": lw_str,
        },
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        enable_base_layer_height_modifier=False,
        enable_wipe_tower_auto_placement=False,
    )

    with zipfile.ZipFile(threemf_path) as zf:
        main_root = ET.fromstring(zf.read("3D/3dmodel.model"))
        xml_cache = {"3D/3dmodel.model": main_root}
        resources = {obj.attrib["id"]: obj for obj in main_root.findall(f"./{CORE_NS}resources/{CORE_NS}object")}
        parts: list[dict[str, object]] = []
        for item in main_root.findall(f"./{CORE_NS}build/{CORE_NS}item"):
            _extract_3mf_parts(
                zf,
                "3D/3dmodel.model",
                resources[item.attrib["objectid"]],
                np.eye(4, dtype=np.float64),
                _parse_3mf_matrix(item.attrib.get("transform")),
                xml_cache,
                parts,
            )

    assert len(parts) > 0
    world_pts = np.vstack([p["world_vertices"] for p in parts])  # type: ignore[arg-type]
    phys_w = float(world_pts[:, 0].max() - world_pts[:, 0].min())
    phys_h = float(world_pts[:, 1].max() - world_pts[:, 1].min())
    assert phys_w == pytest.approx(32.0 * ratio, abs=0.02), "3MF physical width mismatch (backing bloat?)"
    assert phys_h == pytest.approx(30.0 * ratio, abs=0.02), "3MF physical height mismatch (backing bloat?)"

    for p in parts:
        _assert_manifold_closed(
            p["local_vertices"],  # type: ignore[arg-type]
            p["triangles"],  # type: ignore[arg-type]
            f"3mf:{p['part_name']}",
        )

    for name, sx, sy, expected_solid in PROBES:
        lx, ly = -(sx * ratio), -(sy * ratio)
        hits = []
        for p in parts:
            hits.extend(
                _vertical_ray_hits(
                    p["local_vertices"],  # type: ignore[arg-type]
                    p["triangles"],  # type: ignore[arg-type]
                    lx,
                    ly,
                )
            )
        assert bool(hits) is expected_solid, (
            f"3MF vertical ray-cast mismatch for {name} @ {width_mm}mm: hits={hits}"
        )


def test_p07_localized_printability_warnings_present_for_sub_line_width_features() -> None:
    from core import vector_printability

    processor = VectorProcessor(str(LUT_PATH), "4-Color (RYBW)")
    analysis = processor.analyze_svg(str(CASE_002), target_width_mm=40.0)
    result = vector_printability.analyze_vector_printability(analysis, nozzle_size="0.4")
    diagnostics = result["diagnostics"] if isinstance(result, dict) else result
    assert len(diagnostics) > 0, "Expected localized printability diagnostics for thin features < 0.42mm"
    first = diagnostics[0]
    min_width_mm = first["min_width_mm"] if isinstance(first, dict) else first.min_width_mm
    bbox_mm = first["bbox_mm"] if isinstance(first, dict) else first.bbox_mm
    assert 0.0 < float(min_width_mm) < float(resolve_lumina_line_width_mm("0.4"))
    assert len(bbox_mm) == 4


def test_p07_invisible_opacity_zero_stays_on_native_svg(tmp_path: Path) -> None:
    svg_path = tmp_path / "opacity_zero.svg"
    svg_path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">'
        '<rect x="4" y="4" width="32" height="32" fill="#ff0000"/>'
        '<rect x="8" y="8" width="10" height="10" fill="#00ff00" opacity="0"/>'
        "</svg>",
        encoding="utf-8",
    )
    processor = VectorProcessor(str(LUT_PATH), "4-Color (RYBW)")
    analysis = processor.analyze_svg(str(svg_path), target_width_mm=40.0)
    assert analysis.stage_timings.get("geometry_backend") == "native"


def test_p07_api_preview_and_generate_surface_vector_diagnostics(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.testclient import TestClient

    from api.app import create_app
    from api.dependencies import get_file_registry, get_session_store, get_worker_pool
    from api.file_registry import FileRegistry
    from api.session_store import SessionStore
    from api.worker_pool import WorkerPoolManager

    models_dir = tmp_path / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(s09, "MODELS_DIR", str(models_dir))

    store = SessionStore(ttl=1800)
    registry = FileRegistry()
    pool = MagicMock(spec=WorkerPoolManager)

    async def _run_inprocess_timed(fn, *args, **kwargs):
        return fn(*args, **kwargs), {}

    pool.submit_timed.side_effect = _run_inprocess_timed

    app = create_app()
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    app.dependency_overrides[get_worker_pool] = lambda: pool

    client = TestClient(app, raise_server_exceptions=False)
    try:
        with CASE_002.open("rb") as fh:
            prev = client.post(
                "/api/convert/preview",
                files={"image": ("case_002_thin_bridge_hole.svg", fh, "image/svg+xml")},
                data={
                    "source_kind": "legacy_single",
                    "lut_name": LUT_PRESET_NAME,
                    "target_width_mm": "40.0",
                    "color_mode": "4-Color (RYBW)",
                    "modeling_mode": "vector",
                },
            )
        assert prev.status_code == 200, prev.text
        prev_json = prev.json()
        assert prev_json.get("vector_diagnostics"), f"Expected vector_diagnostics in PreviewResponse: {prev_json}"
        assert prev_json.get("warnings"), f"Expected printability warnings in PreviewResponse: {prev_json}"

        gen = client.post(
            "/api/convert/generate",
            json={
                "session_id": prev_json["session_id"],
                "params": {
                    "lut_name": LUT_PRESET_NAME,
                    "target_width_mm": 40.0,
                    "spacer_thick": 0.60,
                    "structure_mode": "Single-sided",
                    "color_mode": "4-Color (RYBW)",
                    "modeling_mode": "vector",
                    "printer_id": "bambu-h2d",
                    "slicer": "BambuStudio",
                    "nozzle_size": "0.4",
                    "enable_wipe_tower_auto_placement": False,
                },
            },
        )
        assert gen.status_code == 200, gen.text
        gen_json = gen.json()
        assert gen_json.get("vector_diagnostics"), f"Expected vector_diagnostics in GenerateResponse: {gen_json}"
        assert gen_json.get("warnings"), f"Expected printability warnings in GenerateResponse: {gen_json}"
    finally:
        store.clear_all()
        registry.clear_all()
