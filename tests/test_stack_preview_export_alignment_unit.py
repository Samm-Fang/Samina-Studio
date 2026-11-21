"""Cross-layer alignment tests: /region-recipe == /layer-images == exported 3MF.

Covers Step 4 (P09) backend contracts:
- Non-slot optical slice naming & additive metadata on /api/convert/layer-images/{session_id}
- Additive print_recipe_top_to_bottom / actual_layer_count / padding_layer_count /
  backing_channel_idx / attribution fields on /api/convert/region-recipe
- Atomic backend revert on POST /api/convert/clear-recipe-override
- Raster Auto-Z layer_height_mm parity in s06_voxel_building & s09_export_3mf
- Exact per-Z-slice material/extruder equivalence across face-down, face-up,
  double-sided, locked-Z, dynamic material archive (with padding), and non-0.08mm Auto-Z.
"""

from __future__ import annotations

import io
import json
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from api.dependencies import get_file_registry, get_session_store
from api.file_registry import FileRegistry
from api.preview_cache_artifacts import externalize_preview_cache
from api.routers.converter.preview import router as preview_router
from api.routers.converter.replace import router as replace_router
from api.session_store import SessionStore
from config import LUTMetadata, ModelingMode, PaletteEntry
from core.pipeline import s06_voxel_building as s06
from core.pipeline import s07_mesh_generation as s07
from core.pipeline import s09_export_3mf as s09

MODEL_NS = {
    "m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02",
    "p": "http://schemas.microsoft.com/3dmanufacturing/production/2015/06",
}

SLOTS_4C = ["White", "Cyan", "Magenta", "Yellow"]
PREVIEW_COLORS_4C = {
    0: (250, 250, 250, 255),
    1: (0, 183, 235, 255),
    2: (230, 0, 126, 255),
    3: (255, 212, 0, 255),
}
SLOTS_5C = ["White", "Cyan", "Magenta", "Yellow", "Black"]
PREVIEW_COLORS_5C = {
    **PREVIEW_COLORS_4C,
    4: (25, 25, 25, 255),
}


def _make_client() -> tuple[TestClient, SessionStore, FileRegistry]:
    app = FastAPI()
    store = SessionStore(ttl=300)
    registry = FileRegistry()
    app.include_router(preview_router, prefix="/api/convert")
    app.include_router(replace_router, prefix="/api/convert")
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    return TestClient(app), store, registry


def _decode_registered_png(registry: FileRegistry, url: str) -> np.ndarray:
    file_id = url.rsplit("/", 1)[-1]
    resolved = registry.resolve(file_id)
    assert resolved is not None, f"Missing file registry entry for {url}"
    path, _filename = resolved
    data = Path(path).read_bytes()
    return np.asarray(Image.open(io.BytesIO(data)).convert("RGBA"))


def _read_3mf_part_meshes_and_extruders(
    threemf_path: str | Path,
) -> list[dict[str, object]]:
    """Parse part meshes and their 1-based extruder assignments from a real 3MF."""
    with zipfile.ZipFile(threemf_path, "r") as zf:
        settings_root = ET.fromstring(zf.read("Metadata/model_settings.config"))
        part_meta: dict[int, dict[str, object]] = {}
        for part in settings_root.findall(".//part"):
            part_id = int(part.attrib["id"])
            meta = {
                node.attrib["key"]: node.attrib["value"]
                for node in part.findall("./metadata")
                if "key" in node.attrib and "value" in node.attrib
            }
            extruder = int(meta.get("extruder", "1"))
            part_meta[part_id] = {
                "id": part_id,
                "name": meta.get("name", f"part_{part_id}"),
                "extruder": extruder,
            }

        # Collect mesh vertices & triangles indexed by (model_path, object_id).
        model_meshes: dict[tuple[str, int], tuple[np.ndarray, np.ndarray]] = {}
        for member in zf.namelist():
            if not member.endswith(".model"):
                continue
            root = ET.fromstring(zf.read(member))
            norm_path = "/" + member.lstrip("/")
            for obj in root.findall(".//m:resources/m:object", MODEL_NS):
                mesh_el = obj.find("./m:mesh", MODEL_NS)
                if mesh_el is None:
                    continue
                obj_id = int(obj.attrib["id"])
                verts = np.array(
                    [
                        [
                            float(v.attrib["x"]),
                            float(v.attrib["y"]),
                            float(v.attrib["z"]),
                        ]
                        for v in mesh_el.findall("./m:vertices/m:vertex", MODEL_NS)
                    ],
                    dtype=np.float64,
                )
                tris = np.array(
                    [
                        [
                            int(t.attrib["v1"]),
                            int(t.attrib["v2"]),
                            int(t.attrib["v3"]),
                        ]
                        for t in mesh_el.findall("./m:triangles/m:triangle", MODEL_NS)
                    ],
                    dtype=np.int64,
                )
                model_meshes[(norm_path, obj_id)] = (verts, tris)

        # Resolve component references from 3D/3dmodel.model.
        root_model = ET.fromstring(zf.read("3D/3dmodel.model"))
        parts_out: list[dict[str, object]] = []
        for obj in root_model.findall(".//m:resources/m:object", MODEL_NS):
            comp_parent = obj.find("./m:components", MODEL_NS)
            if comp_parent is None:
                continue
            for comp in comp_parent.findall("./m:component", MODEL_NS):
                comp_id = int(comp.attrib["objectid"])
                comp_path = comp.attrib.get(
                    f"{{{MODEL_NS['p']}}}path", "/3D/3dmodel.model"
                )
                mesh_pair = model_meshes.get((comp_path, comp_id))
                if mesh_pair is None:
                    continue
                verts, tris = mesh_pair
                info = part_meta.get(comp_id, {"id": comp_id, "name": str(comp_id), "extruder": 1})
                parts_out.append(
                    {
                        **info,
                        "vertices": verts,
                        "triangles": tris,
                    }
                )

        # Fallback for single-model layout where objects are direct meshes.
        if not parts_out:
            for (_path, obj_id), (verts, tris) in model_meshes.items():
                info = part_meta.get(obj_id, {"id": obj_id, "name": str(obj_id), "extruder": 1})
                parts_out.append({**info, "vertices": verts, "triangles": tris})
        return parts_out


def _ray_hits_mesh_at_point(
    verts: np.ndarray,
    tris: np.ndarray,
    x: float,
    y: float,
    z: float,
) -> bool:
    """Determine if point (x, y, z) lies inside a closed mesh via +Z ray parity."""
    v0 = verts[tris[:, 0]]
    v1 = verts[tris[:, 1]]
    v2 = verts[tris[:, 2]]
    # Reject triangles whose XY bbox does not contain (x, y).
    min_x = np.minimum(np.minimum(v0[:, 0], v1[:, 0]), v2[:, 0])
    max_x = np.maximum(np.maximum(v0[:, 0], v1[:, 0]), v2[:, 0])
    min_y = np.minimum(np.minimum(v0[:, 1], v1[:, 1]), v2[:, 1])
    max_y = np.maximum(np.maximum(v0[:, 1], v1[:, 1]), v2[:, 1])
    cand = (min_x <= x) & (x <= max_x) & (min_y <= y) & (y <= max_y)
    if not np.any(cand):
        return False

    crossings = 0
    for a, b, c in zip(v0[cand], v1[cand], v2[cand]):
        # Barycentric test in XY plane for ray (x, y, z + t), t > 0.
        det = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(det) < 1e-12:
            continue
        u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / det
        v = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / det
        if u >= -1e-9 and v >= -1e-9 and (u + v) <= 1.0 + 1e-9:
            hit_z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2])
            if hit_z > z:
                crossings += 1
    return (crossings % 2) == 1


def _probe_3mf_extruder_sequence(
    threemf_path: str | Path,
    z_mids: list[float],
    probe_xy: tuple[float, float] | None = None,
) -> list[int]:
    """Return the 1-based extruder assigned at each physical Z midpoint."""
    parts = _read_3mf_part_meshes_and_extruders(threemf_path)
    assert parts, "3MF contains no mesh parts"
    all_verts = np.vstack([part["vertices"] for part in parts])
    if probe_xy is None:
        # Slight irrational offset avoids hitting exact grid edges.
        x = float(0.5 * (all_verts[:, 0].min() + all_verts[:, 0].max())) + 0.0137
        y = float(0.5 * (all_verts[:, 1].min() + all_verts[:, 1].max())) + 0.0173
    else:
        x, y = probe_xy

    extruders: list[int] = []
    for z_mid in z_mids:
        hits = [
            int(part["extruder"])
            for part in parts
            if _ray_hits_mesh_at_point(part["vertices"], part["triangles"], x, y, z_mid)
        ]
        assert len(hits) == 1, (
            f"Expected exactly 1 material at ({x:.4f}, {y:.4f}, z={z_mid:.4f}), got {hits}"
        )
        extruders.append(hits[0])
    return extruders


def _export_voxel_3mf(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    filename: str,
    material_matrix: np.ndarray,
    slot_names: list[str],
    preview_colors: dict[int, tuple[int, int, int, int]],
    color_mode: str = "4-Color",
    structure_mode: str = "Single-sided",
    spacer_thick: float = 0.60,
    backing_color_id: int = 0,
    layer_height_mm: float = 0.08,
    plate_z_boundaries_um: list[int] | None = None,
) -> Path:
    h, w = material_matrix.shape[:2]
    image_path = tmp_path / f"{filename}.png"
    Image.new("RGB", (w, h), (255, 255, 255)).save(image_path)
    monkeypatch.setattr(s09, "MODELS_DIR", str(tmp_path))
    monkeypatch.setattr(s09, "generate_model_filename", lambda *_args: filename)

    ctx: dict[str, object] = {
        "material_matrix": material_matrix,
        "mask_solid": np.ones((h, w), dtype=bool),
        "spacer_thick": spacer_thick,
        "structure_mode": structure_mode,
        "color_mode": color_mode,
        "backing_color_id": backing_color_id,
        "matched_rgb": np.zeros((h, w, 3), dtype=np.uint8),
        "pixel_scale": 1.0,
        "slot_names": list(slot_names),
        "preview_colors": dict(preview_colors),
        "modeling_mode": ModelingMode.HIGH_FIDELITY,
        "target_h": h,
        "target_w": w,
        "layer_height_mm": layer_height_mm,
        "disable_material_dilation": True,
        "image_path": str(image_path),
        "printer_id": "bambu-h2d",
        "slicer": "BambuStudio",
        "nozzle_size": "0.4",
        "center_on_bed": False,
        "enable_wipe_tower_auto_placement": False,
        "enable_base_layer_height_modifier": False,
    }
    if plate_z_boundaries_um is not None:
        ctx["plate_z_boundaries_um"] = plate_z_boundaries_um

    result = s09.run(s07.run(s06.run(ctx)))
    assert "error" not in result, result.get("error")
    return Path(str(result["out_path"]))


def _seed_session(
    store: SessionStore,
    *,
    material_matrix: np.ndarray,
    matched_rgb: np.ndarray,
    slot_names: list[str],
    preview_colors: dict[int, tuple[int, int, int, int]],
    region_masks: dict[str, np.ndarray],
    layer_height_mm: float = 0.08,
    backing_color_id: int = 0,
    lut_metadata: LUTMetadata | None = None,
    externalize_dir: Path | None = None,
) -> str:
    sid = store.create()
    h, w = material_matrix.shape[:2]
    mask_solid = np.ones((h, w), dtype=bool)
    preview_colors_by_name = {
        slot_names[idx]: list(preview_colors[idx]) for idx in range(len(slot_names))
    }
    cache: dict[str, object] = {
        "matched_rgb": matched_rgb.copy(),
        "original_matched_rgb": matched_rgb.copy(),
        "material_matrix": material_matrix.copy(),
        "original_material_matrix": material_matrix.copy(),
        "quantized_image": matched_rgb.copy(),
        "original_quantized_image": matched_rgb.copy(),
        "mask_solid": mask_solid,
        "color_layers": int(material_matrix.shape[2]),
        "layer_height_mm": float(layer_height_mm),
        "backing_color_id": int(backing_color_id),
        "slot_names": list(slot_names),
        "preview_colors": preview_colors_by_name,
        "color_conf": {
            "slots": list(slot_names),
            "preview": {idx: list(preview_colors[idx]) for idx in range(len(slot_names))},
        },
        "lut_metadata": lut_metadata,
        "target_w": w,
        "target_h": h,
        "target_width_mm": float(w),
        "color_mode": "4-Color",
    }
    if externalize_dir is not None:
        cache_ref = externalize_preview_cache(
            sid, store, cache, root_dir=externalize_dir
        )
        store.put(sid, "preview_cache", cache_ref)
    else:
        store.put(sid, "preview_cache", cache)
    store.put(sid, "selected_region_masks", dict(region_masks))
    first_rid = next(iter(region_masks))
    store.put(sid, "selected_region_id", first_rid)
    store.put(sid, "selected_region_mask", region_masks[first_rid])
    return sid


def test_layer_images_uses_optical_slice_names_not_slot_names_and_returns_metadata() -> None:
    """Layer image names must NEVER index material slot names by Z-layer index."""
    client, store, registry = _make_client()
    recipe_t2b = [1, 2, 3, 0, 2]  # 5 layers, 4 material slots
    matrix = np.zeros((4, 4, 5), dtype=np.int32)
    matrix[:, :] = recipe_t2b
    rgb = np.full((4, 4, 3), 120, dtype=np.uint8)
    sid = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"r1": np.ones((4, 4), dtype=bool)},
        layer_height_mm=0.10,
    )

    first = client.get(f"/api/convert/layer-images/{sid}")
    assert first.status_code == 200, first.text
    body1 = first.json()

    # Fresh build (cache miss): descriptive optical slice labels, never slot names.
    assert [layer["name"] for layer in body1["layers"]] == [
        "Layer 1",
        "Layer 2",
        "Layer 3",
        "Layer 4",
        "Layer 5",
    ]
    assert all(layer["name"] not in SLOTS_4C for layer in body1["layers"])
    assert body1["layer_order"] == "Top2Bottom"
    assert body1["total_layers"] == 5
    assert body1["layer_height_mm"] == pytest.approx(0.10)
    assert body1["editor_content_revision"] == 0
    assert body1["content_version"] == 0
    assert [entry["name"] for entry in body1["palette"]] == SLOTS_4C
    assert body1["preview_colors"]["Cyan"][:3] == [0, 183, 235]

    # Every layer PNG pixel matches the Top2Bottom material_matrix channel color.
    for z_idx, expected_ch in enumerate(recipe_t2b):
        png = _decode_registered_png(registry, body1["layers"][z_idx]["url"])
        np.testing.assert_array_equal(
            png[1, 1, :3],
            np.asarray(PREVIEW_COLORS_4C[expected_ch][:3], dtype=np.uint8),
        )

    # Second call (cache hit): identical labels and metadata without drift.
    second = client.get(f"/api/convert/layer-images/{sid}")
    assert second.status_code == 200, second.text
    body2 = second.json()
    assert [layer["name"] for layer in body2["layers"]] == [
        "Layer 1",
        "Layer 2",
        "Layer 3",
        "Layer 4",
        "Layer 5",
    ]
    assert body2["layer_order"] == "Top2Bottom"
    assert body2["total_layers"] == 5
    assert body2["layer_height_mm"] == pytest.approx(0.10)
    assert body2["palette"] == body1["palette"]


@pytest.mark.parametrize(
    ("case_name", "color_mode", "structure_mode", "slots", "colors", "recipe_t2b", "backing_id", "layer_h", "spacer_thick", "boundaries_um"),
    [
        (
            "face-down-default",
            "4-Color",
            "Single-sided",
            SLOTS_4C,
            PREVIEW_COLORS_4C,
            [1, 2, 3, 0, 1],
            0,
            0.08,
            0.60,
            None,
        ),
        (
            "face-up-5color",
            "5-Color Extended",
            "Single-sided",
            SLOTS_5C,
            PREVIEW_COLORS_5C,
            [1, 2, 3, 4, 0],
            0,
            0.08,
            0.60,
            None,
        ),
        (
            "double-sided",
            "4-Color",
            "Double-sided",
            SLOTS_4C,
            PREVIEW_COLORS_4C,
            [1, 2, 3, 0, 2],
            0,
            0.08,
            0.60,
            None,
        ),
        (
            "locked-z-custom-backing",
            "4-Color",
            "Single-sided",
            SLOTS_4C,
            PREVIEW_COLORS_4C,
            [1, 2, 3, 0, 1],
            0,
            0.08,
            0.60,
            [0, 80, 160, 240, 320, 400, 600, 800, 1000],
        ),
        (
            "auto-z-non-008-layer-height",
            "4-Color",
            "Single-sided",
            SLOTS_4C,
            PREVIEW_COLORS_4C,
            [2, 1, 3, 0, 2],
            0,
            0.10,
            0.60,
            None,
        ),
    ],
)
def test_cross_layer_equivalence_region_recipe_layer_images_and_3mf(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    case_name: str,
    color_mode: str,
    structure_mode: str,
    slots: list[str],
    colors: dict[int, tuple[int, int, int, int]],
    recipe_t2b: list[int],
    backing_id: int,
    layer_h: float,
    spacer_thick: float,
    boundaries_um: list[int] | None,
) -> None:
    """Assert exact per-Z-slice material equivalence across /region-recipe, /layer-images, and 3MF."""
    client, store, registry = _make_client()
    n_layers = len(recipe_t2b)
    matrix = np.zeros((4, 4, n_layers), dtype=np.int32)
    matrix[:, :] = recipe_t2b
    rgb = np.full((4, 4, 3), 100, dtype=np.uint8)
    sid = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=slots,
        preview_colors=colors,
        region_masks={"r1": np.ones((4, 4), dtype=bool)},
        layer_height_mm=layer_h,
        backing_color_id=backing_id,
    )

    # 1. /region-recipe contract
    rr_resp = client.post(
        "/api/convert/region-recipe",
        json={"session_id": sid, "region_ids": ["r1"], "layer_order": "Top2Bottom"},
    )
    assert rr_resp.status_code == 200, rr_resp.text
    rr_body = rr_resp.json()
    assert rr_body["session_id"] == sid
    assert rr_body["editor_content_revision"] == 0
    assert rr_body["content_version"] == 0
    entry = rr_body["recipes"][0]
    assert entry["recipe"] == recipe_t2b
    assert entry["print_recipe_top_to_bottom"] == recipe_t2b
    assert entry["actual_layer_count"] == n_layers
    assert entry["padding_layer_count"] == 0
    assert entry["backing_channel_idx"] == backing_id
    assert entry["layer_height_mm"] == pytest.approx(layer_h)

    # 2. /layer-images contract (every slice PNG matches print_recipe_top_to_bottom)
    li_resp = client.get(f"/api/convert/layer-images/{sid}")
    assert li_resp.status_code == 200, li_resp.text
    li_body = li_resp.json()
    assert li_body["total_layers"] == n_layers
    assert li_body["layer_height_mm"] == pytest.approx(layer_h)
    for z_idx, ch in enumerate(entry["print_recipe_top_to_bottom"]):
        png = _decode_registered_png(registry, li_body["layers"][z_idx]["url"])
        np.testing.assert_array_equal(
            png[2, 2, :3], np.asarray(colors[ch][:3], dtype=np.uint8)
        )

    # 3. Export real 3MF and probe every physical Z slice's 1-based extruder
    threemf_path = _export_voxel_3mf(
        tmp_path,
        monkeypatch,
        filename=f"{case_name}.3mf",
        material_matrix=matrix,
        slot_names=slots,
        preview_colors=colors,
        color_mode=color_mode,
        structure_mode=structure_mode,
        spacer_thick=spacer_thick,
        backing_color_id=backing_id,
        layer_height_mm=layer_h,
        plate_z_boundaries_um=boundaries_um,
    )

    with zipfile.ZipFile(threemf_path, "r") as zf:
        proj = json.loads(zf.read("Metadata/project_settings.config"))
        assert float(proj["layer_height"]) == pytest.approx(layer_h)
        if boundaries_um is not None:
            ranges_root = ET.fromstring(zf.read("Metadata/layer_config_ranges.xml"))
            ranges = [
                (
                    float(r.attrib["min_z"]),
                    float(r.attrib["max_z"]),
                    float(r.find("./option[@opt_key='layer_height']").text),
                )
                for r in ranges_root.findall("./object/range")
            ]
            assert ranges == [
                (pytest.approx(0.0), pytest.approx(0.40), pytest.approx(0.08)),
                (pytest.approx(0.40), pytest.approx(1.00), pytest.approx(0.20)),
            ]

    backing_layers = max(1, int(round(spacer_thick / layer_h)))
    backing_h = backing_layers * layer_h
    if color_mode == "5-Color Extended":
        # Face-up: backing at bottom [0..backing_h], optical Bottom2Top above.
        z_mids = [backing_h * 0.5] + [
            backing_h + (i + 0.5) * layer_h for i in range(n_layers)
        ]
        expected_channels = [backing_id] + list(reversed(recipe_t2b))
    elif structure_mode == "Double-sided":
        # Bottom optical Top2Bottom, middle backing, top optical Bottom2Top.
        z_mids = (
            [(i + 0.5) * layer_h for i in range(n_layers)]
            + [n_layers * layer_h + backing_h * 0.5]
            + [n_layers * layer_h + backing_h + (i + 0.5) * layer_h for i in range(n_layers)]
        )
        expected_channels = list(recipe_t2b) + [backing_id] + list(reversed(recipe_t2b))
    else:
        # Face-down: optical Top2Bottom at Z=0..N*h, backing on top.
        z_mids = [(i + 0.5) * layer_h for i in range(n_layers)] + [
            n_layers * layer_h + backing_h * 0.5
        ]
        expected_channels = list(recipe_t2b) + [backing_id]

    actual_extruders = _probe_3mf_extruder_sequence(threemf_path, z_mids)
    expected_extruders = [ch + 1 for ch in expected_channels]
    assert actual_extruders == expected_extruders, (
        f"[{case_name}] 3MF extruders {actual_extruders} != expected {expected_extruders}"
    )


def test_dynamic_material_archive_padding_layers_align_across_recipe_layers_and_3mf(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Dynamic material archive padding slices must appear identically in print_recipe, layer-images, and 3MF."""
    client, store, registry = _make_client()
    actual_t2b = [2, 1, 0]
    print_t2b = [2, 1, 0, 3, 3]  # backing_channel_idx = 3, 2 padding slices
    backing_idx = 3
    matrix = np.zeros((4, 4, 5), dtype=np.int32)
    matrix[:, :] = print_t2b
    rgb = np.full((4, 4, 3), 80, dtype=np.uint8)
    sid = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"dyn-r1": np.ones((4, 4), dtype=bool)},
        layer_height_mm=0.08,
        backing_color_id=backing_idx,
    )
    store.put(sid, "material_source", "material_archive")
    store.put(sid, "material_dynamic_layer_count_enabled", True)
    store.put(sid, "material_min_layer_count", 3)
    store.put(sid, "material_max_layer_count", 5)
    store.put(sid, "selected_materials", ["mat-0", "mat-1", "mat-2", "mat-3"])
    store.put(sid, "material_backing_material_index", backing_idx)
    store.get(sid)["preview_cache"]["material_dynamic_layer_info"] = {
        "enabled": True,
        "min_layer_count": 3,
        "max_layer_count": 5,
        "colors": [
            {
                "target_srgb": [80, 80, 80],
                "matched_srgb": [80, 80, 80],
                "actual_layer_count": 3,
                "padding_layer_count": 2,
                "actual_recipe_top_to_bottom": actual_t2b,
                "print_recipe_top_to_bottom": print_t2b,
            }
        ],
    }

    rr_resp = client.post(
        "/api/convert/region-recipe",
        json={"session_id": sid, "region_ids": ["dyn-r1"], "layer_order": "Top2Bottom"},
    )
    assert rr_resp.status_code == 200, rr_resp.text
    entry = rr_resp.json()["recipes"][0]
    assert entry["recipe"] == actual_t2b
    assert entry["color_layers"] == 3
    assert entry["print_recipe_top_to_bottom"] == print_t2b
    assert entry["actual_layer_count"] == 3
    assert entry["padding_layer_count"] == 2
    assert entry["backing_channel_idx"] == backing_idx

    li_resp = client.get(f"/api/convert/layer-images/{sid}")
    assert li_resp.status_code == 200, li_resp.text
    li_body = li_resp.json()
    assert li_body["total_layers"] == 5
    for z_idx, expected_ch in enumerate(print_t2b):
        png = _decode_registered_png(registry, li_body["layers"][z_idx]["url"])
        np.testing.assert_array_equal(
            png[1, 1, :3],
            np.asarray(PREVIEW_COLORS_4C[expected_ch][:3], dtype=np.uint8),
        )

    threemf_path = _export_voxel_3mf(
        tmp_path,
        monkeypatch,
        filename="dynamic-padding.3mf",
        material_matrix=matrix,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        spacer_thick=0.40,
        backing_color_id=backing_idx,
        layer_height_mm=0.08,
    )
    z_mids = [(i + 0.5) * 0.08 for i in range(5)] + [5 * 0.08 + 0.20]
    actual_extruders = _probe_3mf_extruder_sequence(threemf_path, z_mids)
    assert actual_extruders == [ch + 1 for ch in (*print_t2b, backing_idx)]


@pytest.mark.parametrize("use_artifact_cache", [False, True])
def test_clear_recipe_override_atomically_reverts_recipe_layer_images_and_3mf(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    use_artifact_cache: bool,
) -> None:
    """Clearing one or all manual overrides must atomically revert /region-recipe, /layer-images, and 3MF."""
    client, store, registry = _make_client()

    # 4x8 image split into left region-a (cols 0..3) and right region-b (cols 4..7).
    orig_a = [1, 1, 0, 0, 0]
    orig_b = [3, 3, 0, 0, 0]
    override_a = [2, 2, 2, 0, 0]
    override_b = [1, 3, 2, 0, 0]

    matrix = np.zeros((4, 8, 5), dtype=np.int32)
    matrix[:, :4] = orig_a
    matrix[:, 4:] = orig_b
    rgb = np.zeros((4, 8, 3), dtype=np.uint8)
    rgb[:, :4] = [0, 183, 235]
    rgb[:, 4:] = [255, 212, 0]

    mask_a = np.zeros((4, 8), dtype=bool)
    mask_a[:, :4] = True
    mask_b = np.zeros((4, 8), dtype=bool)
    mask_b[:, 4:] = True

    lut_meta = LUTMetadata(
        color_mode="4-Color",
        layer_order="Top2Bottom",
        base_channel_idx=0,
        layer_height_mm=0.08,
        palette=[
            PaletteEntry(color="White", material="PLA", hex_color="#FAFAFA"),
            PaletteEntry(color="Cyan", material="PLA", hex_color="#00B7EB"),
            PaletteEntry(color="Magenta", material="PLA", hex_color="#E6007E"),
            PaletteEntry(color="Yellow", material="PLA", hex_color="#FFD400"),
        ],
    )

    sid = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"region-a": mask_a, "region-b": mask_b},
        layer_height_mm=0.08,
        backing_color_id=0,
        lut_metadata=lut_meta,
        externalize_dir=(tmp_path / "artifacts") if use_artifact_cache else None,
    )

    with (
        patch(
            "api.routers.converter.replace._resolve_recipe_source_metadata",
            return_value=(lut_meta, None, None),
        ),
        patch(
            "api.routers.converter.replace.predict_recipe_color",
            side_effect=ValueError("No predictive runtime"),
        ),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        # Apply override on region-a and region-b.
        resp_a = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["region-a"],
                "recipe": override_a,
                "layer_order": "Top2Bottom",
                "color_layers": 5,
                "layer_height_mm": 0.08,
            },
        )
        assert resp_a.status_code == 200, resp_a.text
        resp_b = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["region-b"],
                "recipe": override_b,
                "layer_order": "Top2Bottom",
                "color_layers": 5,
                "layer_height_mm": 0.08,
            },
        )
        assert resp_b.status_code == 200, resp_b.text
        rev_after_apply = resp_b.json()["editor_content_revision"]

        # Prime layer-images cache before clearing so we also verify cache invalidation.
        li_before = client.get(f"/api/convert/layer-images/{sid}")
        assert li_before.status_code == 200
        png_l0_before = _decode_registered_png(registry, li_before.json()["layers"][0]["url"])
        np.testing.assert_array_equal(
            png_l0_before[1, 1, :3],
            np.asarray(PREVIEW_COLORS_4C[override_a[0]][:3], dtype=np.uint8),
        )

        # Partial clear: clear ONLY region-a.
        clear_a = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid, "region_ids": ["region-a"]},
        )
        assert clear_a.status_code == 200, clear_a.text
        clear_a_body = clear_a.json()
        assert clear_a_body["cleared_count"] == 1
        assert clear_a_body["override_count"] == 1
        assert [item["region_id"] for item in clear_a_body["recipe_overrides"]] == ["region-b"]
        assert clear_a_body["editor_content_revision"] > rev_after_apply

        # Verify /region-recipe: region-a reverted, region-b kept override.
        rr_after_a = client.post(
            "/api/convert/region-recipe",
            json={
                "session_id": sid,
                "region_ids": ["region-a", "region-b"],
                "layer_order": "Top2Bottom",
            },
        )
        assert rr_after_a.status_code == 200
        by_id = {r["region_id"]: r for r in rr_after_a.json()["recipes"]}
        assert by_id["region-a"]["print_recipe_top_to_bottom"] == orig_a
        assert by_id["region-b"]["print_recipe_top_to_bottom"] == override_b
        assert rr_after_a.json()["editor_content_revision"] == clear_a_body["editor_content_revision"]

        # Verify /layer-images reflects revert on region-a and keeps override on region-b.
        li_after_a = client.get(f"/api/convert/layer-images/{sid}")
        assert li_after_a.status_code == 200
        for z_idx in range(5):
            png = _decode_registered_png(registry, li_after_a.json()["layers"][z_idx]["url"])
            np.testing.assert_array_equal(
                png[1, 1, :3],
                np.asarray(PREVIEW_COLORS_4C[orig_a[z_idx]][:3], dtype=np.uint8),
            )
            np.testing.assert_array_equal(
                png[1, 6, :3],
                np.asarray(PREVIEW_COLORS_4C[override_b[z_idx]][:3], dtype=np.uint8),
            )

        # Export 3MF from the current session material_matrix and verify both regions!
        from api.routers.converter.replace import _require_preview_cache_fields

        hydrated_after_a = _require_preview_cache_fields(
            store.get(sid), fields={"material_matrix"}
        )
        threemf_partial = _export_voxel_3mf(
            tmp_path,
            monkeypatch,
            filename=f"clear-partial-{use_artifact_cache}.3mf",
            material_matrix=np.asarray(hydrated_after_a["material_matrix"]),
            slot_names=SLOTS_4C,
            preview_colors=PREVIEW_COLORS_4C,
            spacer_thick=0.40,
            backing_color_id=0,
            layer_height_mm=0.08,
        )
        z_mids = [(i + 0.5) * 0.08 for i in range(5)] + [5 * 0.08 + 0.20]
        # Face-down single-sided mirrors X around span W=8:
        # region-a (cols 0..3 -> raw x in [0,4]) maps to mirrored x in [4, 8] -> probe x=6.0137
        # region-b (cols 4..7 -> raw x in [4,8]) maps to mirrored x in [0, 4] -> probe x=2.0137
        assert _probe_3mf_extruder_sequence(threemf_partial, z_mids, probe_xy=(6.0137, 2.0173)) == [
            ch + 1 for ch in (*orig_a, 0)
        ]
        assert _probe_3mf_extruder_sequence(threemf_partial, z_mids, probe_xy=(2.0137, 2.0173)) == [
            ch + 1 for ch in (*override_b, 0)
        ]

        # Full clear (region_ids omitted): clears remaining region-b.
        clear_all = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid},
        )
        assert clear_all.status_code == 200, clear_all.text
        clear_all_body = clear_all.json()
        assert clear_all_body["cleared_count"] == 1
        assert clear_all_body["override_count"] == 0
        assert clear_all_body["recipe_overrides"] == []

        rr_final = client.post(
            "/api/convert/region-recipe",
            json={
                "session_id": sid,
                "region_ids": ["region-a", "region-b"],
                "layer_order": "Top2Bottom",
            },
        )
        assert rr_final.status_code == 200
        by_id_final = {r["region_id"]: r for r in rr_final.json()["recipes"]}
        assert by_id_final["region-a"]["print_recipe_top_to_bottom"] == orig_a
        assert by_id_final["region-b"]["print_recipe_top_to_bottom"] == orig_b

        # Idempotent clear when no overrides remain.
        clear_noop = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid},
        )
        assert clear_noop.status_code == 200
        assert clear_noop.json()["cleared_count"] == 0
        assert clear_noop.json()["override_count"] == 0
