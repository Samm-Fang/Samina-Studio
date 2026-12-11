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
    monkeypatch.setattr(s09, "generate_model_filename", lambda *_args, **_kwargs: filename)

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


@pytest.mark.parametrize("failure", ["local_recolor", "missing_applied_mask"])
def test_clear_recipe_override_rejects_when_it_cannot_restore_content(failure: str) -> None:
    client, store, _registry = _make_client()
    original = np.tile([1, 1, 0, 0, 0], (4, 8, 1)).astype(np.int32)
    rgb = np.tile([0, 183, 235], (4, 8, 1)).astype(np.uint8)
    selected = np.zeros((4, 8), dtype=bool)
    selected[:, :4] = True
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
        material_matrix=original,
        matched_rgb=rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"region-a": selected},
        lut_metadata=lut_meta,
    )

    with (
        patch("api.routers.converter.replace._resolve_recipe_source_metadata", return_value=(lut_meta, None, None)),
        patch("api.routers.converter.replace.predict_recipe_color", side_effect=ValueError("No predictive runtime")),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        if failure == "local_recolor":
            recolor = client.post(
                "/api/convert/region-replace",
                json={"session_id": sid, "replacement_color": "#FFD400"},
            )
            assert recolor.status_code == 200, recolor.text
            recolored_rgb = store.get(sid)["preview_cache"]["matched_rgb"]
            assert not np.array_equal(recolored_rgb, rgb)
            store.put(sid, "selected_region_masks", {"region-a": selected})

        applied = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["region-a"],
                "recipe": [2, 2, 2, 0, 0],
                "layer_order": "Top2Bottom",
                "color_layers": 5,
                "layer_height_mm": 0.08,
            },
        )
        assert applied.status_code == 200, applied.text
        if failure == "local_recolor":
            # Simulate a legacy session created before shadow-baseline tracking.
            legacy_cache = store.get(sid)["preview_cache"]
            for base_key in (
                "recipe_override_base_matched_rgb",
                "recipe_override_base_material_matrix",
                "recipe_override_base_quantized_image",
            ):
                legacy_cache.pop(base_key, None)
        if failure == "missing_applied_mask":
            store.put(sid, "recipe_override_applied_masks", {})
            store.put(sid, "selected_region_masks", {"region-a": ~selected})
        expected_detail = {
            "local_recolor": "existing local color edits",
            "missing_applied_mask": "mask is missing or invalid",
        }[failure]
        before = store.get(sid)
        before_rgb = before["preview_cache"]["matched_rgb"].copy()
        before_matrix = before["preview_cache"]["material_matrix"].copy()
        before_revision = applied.json()["editor_content_revision"]

        refused = client.post(
            "/api/convert/clear-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["region-a"],
                "operation_id": "topaz-clear-local-color-regression",
            },
        )
        assert refused.status_code == 409, refused.text
        assert expected_detail in refused.json()["detail"]
        receipt = client.get(f"/api/convert/editor-commit/{sid}/topaz-clear-local-color-regression")
        assert receipt.status_code == 200, receipt.text
        assert receipt.json()["status"] == "failed"
        current = store.get(sid)
        np.testing.assert_array_equal(current["preview_cache"]["matched_rgb"], before_rgb)
        np.testing.assert_array_equal(current["preview_cache"]["material_matrix"], before_matrix)
        assert current["recipe_override_count"] == 1
        assert current["editor_content_revision"] == before_revision


def test_clear_recipe_override_replays_chained_replace_color_preserves_none_pins_and_prunes_virtuals() -> None:
    """#46 P1 #1 + P2 #10: replay /replace-color chained remaps, avoid pinning None, prune virtuals."""
    client, store, _registry = _make_client()

    orig_a_rgb = np.asarray([200, 10, 10], dtype=np.uint8)  # #C80A0A -> #0A0AC8 -> #10B020
    mid_b_hex = "#0A0AC8"
    final_c_rgb = np.asarray([16, 176, 32], dtype=np.uint8)
    final_c_hex = "#10B020"

    orig_stack = [1, 1, 0, 0, 0]
    synced_stack = [3, 3, 2, 0, 0]
    override_stack = [4, 4, 4, 4, 4]  # uses virtual slot 4

    matrix = np.zeros((4, 4, 5), dtype=np.int32)
    matrix[:, :] = orig_stack
    rgb = np.zeros((4, 4, 3), dtype=np.uint8)
    rgb[:, :] = orig_a_rgb
    mask_all = np.ones((4, 4), dtype=bool)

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
        region_masks={"r-chain": mask_all},
        layer_height_mm=0.08,
        backing_color_id=0,
        lut_metadata=lut_meta,
    )
    # Explicitly leave session_data["color_layers"] & ["layer_height_mm"] unset (None)
    # and seed chained /replace-color records using selected_color/replacement_color.
    store.put(sid, "color_layers", None)
    store.put(sid, "layer_height_mm", None)
    store.put(
        sid,
        "replacement_regions",
        [
            {"selected_color": "#C80A0A", "replacement_color": mid_b_hex},
            {"selected_color": mid_b_hex, "replacement_color": final_c_hex},
        ],
    )

    captured_sync_overrides: list[list[dict]] = []

    def _fake_sync(session_data, cache, prev_rgb, upd_rgb):
        captured_sync_overrides.append(list(session_data.get("recipe_overrides") or []))
        hit = np.all(upd_rgb == final_c_rgb, axis=-1)
        mat = np.asarray(cache["material_matrix"]).copy()
        mat[hit] = synced_stack
        cache["material_matrix"] = mat

    with (
        patch(
            "api.routers.converter.replace._resolve_recipe_source_metadata",
            return_value=(lut_meta, None, None),
        ),
        patch(
            "api.routers.converter.replace.predict_recipe_color",
            side_effect=ValueError("No predictive runtime"),
        ),
        patch(
            "api.routers.converter.replace._sync_material_matrix_after_rgb_change",
            side_effect=_fake_sync,
        ),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        resp_apply = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["r-chain"],
                "recipe": override_stack,
                "layer_order": "Top2Bottom",
                "color_layers": 5,
                "layer_height_mm": 0.08,
                "virtual_materials": [{"name": "Virtual Glow", "hex": "#FF8800"}],
            },
        )
        assert resp_apply.status_code == 200, resp_apply.text
        cache_after_apply = store.get(sid)["preview_cache"]
        assert len(cache_after_apply["slot_names"]) == 5
        # Exercise legacy no-baseline replay path (replacement_regions seeded directly
        # without mutating matched_rgb beforehand).
        for base_key in (
            "recipe_override_base_matched_rgb",
            "recipe_override_base_material_matrix",
            "recipe_override_base_quantized_image",
        ):
            cache_after_apply.pop(base_key, None)

        resp_clear = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid, "region_ids": ["r-chain"]},
        )
        assert resp_clear.status_code == 200, resp_clear.text
        body = resp_clear.json()
        # Must NOT pin previously-None auto/default values.
        assert body["color_layers"] is None
        assert body["layer_height_mm"] is None
        assert body["cleared_count"] == 1
        assert body["override_count"] == 0
        # Sync received post-clear empty recipe_overrides and matched chained A->B->C.
        assert captured_sync_overrides == [[]]
        cache_after_clear = store.get(sid)["preview_cache"]
        np.testing.assert_array_equal(cache_after_clear["matched_rgb"][0, 0], final_c_rgb)
        np.testing.assert_array_equal(cache_after_clear["material_matrix"][0, 0], synced_stack)
        # Orphaned virtual slot 4 pruned from slot_names, preview_colors, and color_conf.
        assert len(cache_after_clear["slot_names"]) == 4
        assert 4 not in cache_after_clear["preview_colors"]
        assert len(cache_after_clear["color_conf"]["slots"]) == 4
        assert 4 not in cache_after_clear["color_conf"]["preview"]


def test_clear_recipe_override_fixed_mode_depth_growth_and_dynamic_mode_sync() -> None:
    """#46 P1 #1: Fixed-mode depth reconciliation avoids 422; Dynamic mode persists updated solver info."""
    client, store, _registry = _make_client()

    # 1) Fixed mode: region-b grew depth to 6; clearing region-a triggers global sync returning depth 4.
    matrix = np.zeros((4, 8, 4), dtype=np.int32)
    matrix[:, :4] = [1, 0, 0, 0]
    matrix[:, 4:] = [2, 0, 0, 0]
    rgb = np.zeros((4, 8, 3), dtype=np.uint8)
    rgb[:, :4] = [200, 10, 10]
    rgb[:, 4:] = [10, 200, 10]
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
    sid_fixed = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"ra": mask_a, "rb": mask_b},
        layer_height_mm=0.08,
        backing_color_id=0,
        lut_metadata=lut_meta,
    )
    store.put(
        sid_fixed,
        "replacement_regions",
        [{"selected_color": "#C80A0A", "replacement_color": "#112233"}],
    )

    def _fixed_sync_shrinks(_session_data, cache, _prev_rgb, upd_rgb):
        # Mimic Fixed-mode material sync resizing matrix back to base 4 layers.
        shrunk = np.asarray(cache["material_matrix"])[:, :, :4].copy()
        hit = np.all(upd_rgb == np.asarray([17, 34, 51], dtype=np.uint8), axis=-1)
        shrunk[hit] = [3, 2, 1, 0]
        cache["material_matrix"] = shrunk

    with (
        patch(
            "api.routers.converter.replace._resolve_recipe_source_metadata",
            return_value=(lut_meta, None, None),
        ),
        patch(
            "api.routers.converter.replace.predict_recipe_color",
            side_effect=ValueError("No predictive runtime"),
        ),
        patch(
            "api.routers.converter.replace._sync_material_matrix_after_rgb_change",
            side_effect=_fixed_sync_shrinks,
        ),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        assert client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid_fixed,
                "region_ids": ["rb"],
                "recipe": [2, 2, 1, 1, 0, 0],
                "layer_order": "Top2Bottom",
                "color_layers": 6,
                "layer_height_mm": 0.08,
            },
        ).status_code == 200
        assert client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid_fixed,
                "region_ids": ["ra"],
                "recipe": [1, 1, 1, 1, 0, 0],
                "layer_order": "Top2Bottom",
                "color_layers": 6,
                "layer_height_mm": 0.08,
            },
        ).status_code == 200
        # Exercise legacy no-baseline replay depth reconciliation path.
        legacy_fixed_cache = store.get(sid_fixed)["preview_cache"]
        for base_key in (
            "recipe_override_base_matched_rgb",
            "recipe_override_base_material_matrix",
            "recipe_override_base_quantized_image",
        ):
            legacy_fixed_cache.pop(base_key, None)
        res_clear = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid_fixed, "region_ids": ["ra"]},
        )
        assert res_clear.status_code == 200, res_clear.text
        final_mat = store.get(sid_fixed)["preview_cache"]["material_matrix"]
        assert final_mat.shape == (4, 8, 6)
        # Cleared region-a got synced 4-layer stack padded with base channel 0 to 6 layers.
        np.testing.assert_array_equal(final_mat[0, 0], [3, 2, 1, 0, 0, 0])
        # Remaining deeper region-b stayed untouched at 6 layers.
        np.testing.assert_array_equal(final_mat[0, 6], [2, 2, 1, 1, 0, 0])

    # 2) Dynamic mode: verify updated material_dynamic_layer_info & material_solver_info persist.
    sid_dyn = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"ra": mask_a},
        layer_height_mm=0.08,
        backing_color_id=0,
        lut_metadata=lut_meta,
    )
    store.put(sid_dyn, "material_dynamic_layer_count_enabled", True)
    store.put(sid_dyn, "material_max_layer_count", 4)
    store.put(
        sid_dyn,
        "replacement_regions",
        [{"selected_color": "#C80A0A", "replacement_color": "#112233"}],
    )
    dyn_cache = store.get(sid_dyn)["preview_cache"]
    dyn_cache["quantized_image"] = rgb.copy()
    dyn_cache["original_quantized_image"] = rgb.copy()
    dyn_cache["material_dynamic_layer_info"] = {"enabled": True, "benefit_curve": [], "colors": []}
    dyn_cache["material_solver_info"] = {"version": "old"}

    seen_dyn_overrides: list[list[dict]] = []

    def _dyn_sync(session_data, cache, _prev_rgb, _upd_rgb):
        seen_dyn_overrides.append(list(session_data.get("recipe_overrides") or []))
        cache["material_dynamic_layer_info"] = {
            "enabled": True,
            "benefit_curve": [
                {
                    "max_effective_layer_count": 5,
                    "weighted_mean_delta_e00": 0.1,
                    "marginal_delta_e00_reduction": 0.0,
                }
            ],
            "colors": [],
            "benefit_curve_scope": "all_printable_pixels",
            "benefit_curve_pixel_count": 32,
        }
        cache["material_solver_info"] = {"version": "updated-after-clear"}

    store.put(
        sid_dyn,
        "recipe_overrides",
        [{"region_id": "ra", "recipe": [1, 1, 0, 0], "layer_order": "Top2Bottom"}],
    )
    store.put(sid_dyn, "recipe_override_count", 1)
    with (
        patch(
            "api.routers.converter.replace._sync_material_matrix_after_rgb_change",
            side_effect=_dyn_sync,
        ),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        res_dyn = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid_dyn, "region_ids": ["ra"]},
        )
        assert res_dyn.status_code == 200, res_dyn.text
        assert seen_dyn_overrides == [[]]
        saved = store.get(sid_dyn)["preview_cache"]
        assert saved["material_solver_info"] == {"version": "updated-after-clear"}
        assert saved["material_dynamic_layer_info"]["benefit_curve_scope"] == "all_printable_pixels"


def test_auto_z_non_008_raster_auxiliary_meshes_and_cloisonne_variable_layers() -> None:
    """#46 P1 #2: s08 aux meshes use effective Auto-Z layer_height_mm; cloisonne uses material_matrix.shape[2]."""
    from types import SimpleNamespace
    from core.pipeline import s08_auxiliary_meshes as s08

    layer_h = 0.12
    h, w = 10, 10
    mat = np.zeros((h, w, 4), dtype=np.int32)
    mat[:, :, 0] = 1
    mask_solid = np.ones((h, w), dtype=bool)
    rgb = np.full((h, w, 3), 200, dtype=np.uint8)

    ctx: dict[str, object] = {
        "modeling_mode": ModelingMode.HIGH_FIDELITY,
        "material_matrix": mat,
        "mask_solid": mask_solid,
        "matched_rgb": rgb,
        "spacer_thick": 0.36,  # 3 layers @ 0.12mm
        "structure_mode": "Double-sided",
        "color_mode": "4-Color",
        "backing_color_id": 0,
        "layer_height_mm": layer_h,
        "pixel_scale": 0.5,
        "target_h": h,
        "target_w": w,
        "slot_names": SLOTS_4C,
        "preview_colors": dict(PREVIEW_COLORS_4C),
        "enable_coating": True,
        "coating_height_mm": 0.24,  # 2 layers @ 0.12mm
        "resolved_coating_material": SimpleNamespace(name="Clear PLA", rgb=[200, 200, 200]),
        "enable_outline": True,
        "outline_width": 1.0,
        "add_loop": True,
        "loop_info": {
            "width_mm": 4.0,
            "length_mm": 4.0,
            "hole_dia_mm": 1.5,
            "attach_x_mm": 2.5,
            "attach_y_mm": 5.0,
            "angle_deg": 0.0,
            "color_id": 0,
        },
    }
    s06.run(ctx)
    s07.run(ctx)
    s08.run(ctx)

    total_layers = int(ctx["total_layers"])
    expected_body_h = total_layers * layer_h
    scene = ctx["scene"]

    outline_mesh = scene.geometry["Outline"]
    assert float(outline_mesh.bounds[0][2]) == pytest.approx(0.0, abs=1e-6)
    assert float(outline_mesh.bounds[1][2]) == pytest.approx(expected_body_h, abs=1e-6)

    loop_mesh = scene.geometry["Keychain_Loop"]
    loop_height = float(loop_mesh.bounds[1][2] - loop_mesh.bounds[0][2])
    assert loop_height == pytest.approx(expected_body_h, abs=1e-6)

    coating_mesh = scene.geometry["Coating"]
    assert float(coating_mesh.bounds[0][2]) == pytest.approx(-0.24, abs=1e-6)
    assert float(coating_mesh.bounds[1][2]) == pytest.approx(expected_body_h + 0.24, abs=1e-6)
    # Double-sided top coating must sit strictly above the body, never embedded inside it.
    top_coating_verts_z = coating_mesh.vertices[coating_mesh.vertices[:, 2] > 0.01, 2]
    assert float(top_coating_verts_z.min()) == pytest.approx(expected_body_h, abs=1e-6)

    # Cloisonne must support <5 (3 layers) and >5 (7 layers) without IndexError or truncation.
    wire_mask = np.zeros((4, 4), dtype=bool)
    wire_mask[1:3, 1:3] = True
    for n_opt in (3, 7):
        mm = np.zeros((4, 4, n_opt), dtype=np.int32)
        for idx in range(n_opt):
            mm[:, :, idx] = idx % 4
        full_mat, meta = s06._build_cloisonne_voxel_matrix(
            mm,
            np.ones((4, 4), dtype=bool),
            wire_mask,
            spacer_thick=0.36,
            wire_height_mm=0.24,
            backing_color_id=0,
            layer_height_mm=layer_h,
        )
        # 3 backing + n_opt optical + 2 wire
        assert full_mat.shape[0] == 3 + n_opt + 2
        assert meta["is_cloisonne"] is True


def test_5color_extended_top_air_layer_preserves_print_recipe_depth_and_transparent_layer_image() -> None:
    """#46 P1 #4: 5-Color Extended base-1024 (-1 top air) keeps full print_recipe depth & alpha=0."""
    client, store, registry = _make_client()

    # Base-1024 pixel: top optical layer (index 0) is -1 air, followed by 5 solid layers.
    stack_6 = [-1, 1, 2, 3, 4, 0]
    matrix = np.zeros((4, 4, 6), dtype=np.int32)
    matrix[:, :] = stack_6
    rgb = np.full((4, 4, 3), 120, dtype=np.uint8)
    mask_all = np.ones((4, 4), dtype=bool)

    sid = _seed_session(
        store,
        material_matrix=matrix,
        matched_rgb=rgb,
        slot_names=SLOTS_5C,
        preview_colors=PREVIEW_COLORS_5C,
        region_masks={"r-air": mask_all},
        layer_height_mm=0.08,
        backing_color_id=0,
    )

    rr = client.post(
        "/api/convert/region-recipe",
        json={"session_id": sid, "region_ids": ["r-air"], "layer_order": "Top2Bottom"},
    )
    assert rr.status_code == 200, rr.text
    entry = rr.json()["recipes"][0]
    # Backwards-compatible recipe strips -1 air, while print_recipe_top_to_bottom preserves full depth 6.
    assert entry["recipe"] == [1, 2, 3, 4, 0]
    assert entry["color_layers"] == 5
    assert entry["print_recipe_top_to_bottom"] == stack_6
    assert len(entry["print_recipe_top_to_bottom"]) == 6

    li = client.get(f"/api/convert/layer-images/{sid}")
    assert li.status_code == 200, li.text
    layers = li.json()["layers"]
    assert len(layers) == 6
    # Layer 0 (-1 air on mask_solid) MUST be transparent (alpha == 0), NOT opaque Slot 0 White!
    png_l0 = _decode_registered_png(registry, layers[0]["url"])
    assert int(png_l0[1, 1, 3]) == 0
    # Layer 1 (slot 1 Cyan) MUST be opaque with Cyan RGB.
    png_l1 = _decode_registered_png(registry, layers[1]["url"])
    assert int(png_l1[1, 1, 3]) == 255
    np.testing.assert_array_equal(
        png_l1[1, 1, :3],
        np.asarray(PREVIEW_COLORS_5C[1][:3], dtype=np.uint8),
    )


def test_material_archive_ignores_lingering_5color_extended_in_s06_and_vector_branch() -> None:
    """#46 P1 #6: Material Archive resolves face-down (or double) even with lingering 5-Color Extended."""
    from core.pipeline import vector_branch as vb

    h, w = 4, 4
    mat = np.zeros((h, w, 5), dtype=np.int32)
    mat[:, :, 0] = 1
    mask_solid = np.ones((h, w), dtype=bool)
    rgb = np.full((h, w, 3), 180, dtype=np.uint8)

    for structure_mode, expected_face in (("Single-sided", "down"), ("Double-sided", "double")):
        ctx: dict[str, object] = {
            "material_source": "material_archive",
            "material_matrix": mat,
            "mask_solid": mask_solid,
            "matched_rgb": rgb,
            "spacer_thick": 0.40,
            "structure_mode": structure_mode,
            "color_mode": "5-Color Extended",
            "backing_color_id": 0,
            "layer_height_mm": 0.08,
            "pixel_scale": 0.5,
            "target_h": h,
            "target_w": w,
            "slot_names": SLOTS_4C,
        }
        s06.run(ctx)
        assert ctx["bambu_face_orientation"] == expected_face

        vec_ctx: dict[str, object] = {
            "material_source": "material_archive",
            "color_mode": "5-Color Extended",
            "structure_mode": structure_mode,
        }
        vb._update_bambu_base_layer_ctx_for_vector(
            vec_ctx,
            color_mode="5-Color Extended",
            structure_mode=structure_mode,
            num_layers=5,
            thickness_mm=0.40,
            layer_height_mm=0.08,
        )
        assert vec_ctx["bambu_face_orientation"] == expected_face

    # Locked-Z explicit plan under material_archive + lingering 5-Color Extended must use face="down".
    locked_ctx: dict[str, object] = {
        "material_source": "material_archive",
        "material_matrix": mat,
        "mask_solid": mask_solid,
        "matched_rgb": rgb,
        "spacer_thick": 0.40,
        "structure_mode": "Single-sided",
        "color_mode": "5-Color Extended",
        "backing_color_id": 0,
        "layer_height_mm": 0.08,
        "plate_z_boundaries_um": [0, 80, 160, 240, 320, 400, 600, 800],
        "pixel_scale": 0.5,
        "target_h": h,
        "target_w": w,
        "slot_names": SLOTS_4C,
    }
    s06.run(locked_ctx)
    assert locked_ctx["bambu_face_orientation"] == "down"
    assert locked_ctx["resolved_plate_z_plan"].face == "down"


def _read_cache_field(store: SessionStore, sid: str, field_name: str):
    from api.preview_cache_artifacts import hydrate_preview_cache, is_preview_cache_artifact_ref

    raw = store.get(sid)["preview_cache"]
    if is_preview_cache_artifact_ref(raw):
        return hydrate_preview_cache(raw, fields={field_name}).get(field_name)
    return raw.get(field_name)


def _has_cache_field(store: SessionStore, sid: str, field_name: str) -> bool:
    from api.preview_cache_artifacts import is_preview_cache_artifact_ref

    raw = store.get(sid)["preview_cache"]
    if is_preview_cache_artifact_ref(raw):
        return field_name in raw.get("fields", {})
    return field_name in raw


@pytest.mark.parametrize("use_artifact_cache", [False, True])
def test_clear_recipe_override_preserves_local_edits_same_overlapping_non_overlapping_and_undo_redo(
    tmp_path: Path,
    use_artifact_cache: bool,
) -> None:
    """Fixed LUT: local color edit -> recipe override (same/overlapping/non-overlapping) -> clear -> Undo/Redo."""
    client, store, _registry = _make_client()

    orig_rgb = np.tile([0, 183, 235], (4, 8, 1)).astype(np.uint8)
    orig_mat = np.tile([1, 1, 0, 0, 0], (4, 8, 1)).astype(np.int32)

    mask_local = np.zeros((4, 8), dtype=bool)
    mask_local[:, :4] = True  # cols 0..3
    mask_overlap = np.zeros((4, 8), dtype=bool)
    mask_overlap[:, 2:6] = True  # overlaps local [2..3] and unedited [4..5]
    mask_disjoint = np.zeros((4, 8), dtype=bool)
    mask_disjoint[:, 6:] = True  # cols 6..7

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
        material_matrix=orig_mat,
        matched_rgb=orig_rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={
            "r-local": mask_local,
            "r-overlap": mask_overlap,
            "r-disjoint": mask_disjoint,
        },
        lut_metadata=lut_meta,
        externalize_dir=(tmp_path / f"art-lut-{use_artifact_cache}") if use_artifact_cache else None,
    )

    local_rgb = np.asarray([255, 212, 0], dtype=np.uint8)  # #FFD400
    local_stack = np.asarray([3, 3, 0, 0, 0], dtype=np.int32)

    def _lut_sync(_session_data, cache, prev_rgb, upd_rgb):
        diff = np.any(prev_rgb != upd_rgb, axis=-1) & np.asarray(cache["mask_solid"], dtype=bool)
        mat = np.asarray(cache["material_matrix"]).copy()
        hit_local = diff & np.all(upd_rgb == local_rgb, axis=-1)
        mat[hit_local] = local_stack
        cache["material_matrix"] = mat

    with (
        patch("api.routers.converter.replace._resolve_recipe_source_metadata", return_value=(lut_meta, None, None)),
        patch("api.routers.converter.replace.predict_recipe_color", side_effect=ValueError("No predictive runtime")),
        patch("api.routers.converter.replace._sync_material_matrix_after_rgb_change", side_effect=_lut_sync),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        # 1. Local region-replace on r-local (cols 0..3) -> #FFD400 / [3,3,0,0,0]
        store.put(sid, "selected_region_id", "r-local")
        store.put(sid, "selected_region_mask", mask_local)
        resp_local = client.post(
            "/api/convert/region-replace",
            json={"session_id": sid, "replacement_color": "#FFD400"},
        )
        assert resp_local.status_code == 200, resp_local.text
        expected_pre_override_rgb = _read_cache_field(store, sid, "matched_rgb").copy()
        expected_pre_override_mat = _read_cache_field(store, sid, "material_matrix").copy()
        np.testing.assert_array_equal(expected_pre_override_rgb[1, 1], local_rgb)
        np.testing.assert_array_equal(expected_pre_override_mat[1, 1], local_stack)

        # Restore region mask lookup map (click region-replace clears one-shot selection)
        store.put(
            sid,
            "selected_region_masks",
            {"r-local": mask_local, "r-overlap": mask_overlap, "r-disjoint": mask_disjoint},
        )

        # 2. Apply recipe overrides on: same (r-local), overlapping (r-overlap), non-overlapping (r-disjoint)
        override_same = [2, 2, 2, 0, 0]
        override_overlap = [1, 2, 3, 0, 0]
        override_disjoint = [3, 1, 2, 0, 0]
        for rid, rec in (
            ("r-local", override_same),
            ("r-overlap", override_overlap),
            ("r-disjoint", override_disjoint),
        ):
            r = client.post(
                "/api/convert/apply-recipe-override",
                json={
                    "session_id": sid,
                    "region_ids": [rid],
                    "recipe": rec,
                    "layer_order": "Top2Bottom",
                    "color_layers": 5,
                    "layer_height_mm": 0.08,
                },
            )
            assert r.status_code == 200, r.text

        assert _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        assert _has_cache_field(store, sid, "recipe_override_base_material_matrix")

        # 3. Clear r-local (same as local edit): cols 0..1 restore local edit; cols 2..3 keep r-overlap!
        c1 = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid, "region_ids": ["r-local"]},
        )
        assert c1.status_code == 200, c1.text
        assert c1.json()["cleared_count"] == 1
        assert c1.json()["override_count"] == 2
        rgb_c1 = _read_cache_field(store, sid, "matched_rgb")
        mat_c1 = _read_cache_field(store, sid, "material_matrix")
        np.testing.assert_array_equal(rgb_c1[1, 0], local_rgb)
        np.testing.assert_array_equal(mat_c1[1, 0], local_stack)
        np.testing.assert_array_equal(mat_c1[1, 3], override_overlap)
        np.testing.assert_array_equal(mat_c1[1, 7], override_disjoint)
        assert _has_cache_field(store, sid, "recipe_override_base_matched_rgb")

        # 4. Clear remaining overrides (r-overlap, r-disjoint): exact pre-override local edit restored & base dropped!
        c2 = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid},
        )
        assert c2.status_code == 200, c2.text
        assert c2.json()["cleared_count"] == 2
        assert c2.json()["override_count"] == 0
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb"), expected_pre_override_rgb)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "material_matrix"), expected_pre_override_mat)
        assert not _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        assert not _has_cache_field(store, sid, "recipe_override_base_material_matrix")
        assert not _has_cache_field(store, sid, "recipe_override_base_quantized_image")

        # 5. Undo -> restores r-overlap + r-disjoint AND shadow baseline!
        u1 = client.post("/api/convert/replacement-history", json={"session_id": sid, "action": "undo"})
        assert u1.status_code == 200, u1.text
        assert store.get(sid)["recipe_override_count"] == 2
        assert _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        np.testing.assert_array_equal(_read_cache_field(store, sid, "material_matrix")[1, 3], override_overlap)

        # Redo -> re-clears cleanly
        r1 = client.post("/api/convert/replacement-history", json={"session_id": sid, "action": "redo"})
        assert r1.status_code == 200, r1.text
        assert store.get(sid)["recipe_override_count"] == 0
        assert not _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb"), expected_pre_override_rgb)

        # Undo again, then clear again -> still preserves exact local edits!
        assert client.post("/api/convert/replacement-history", json={"session_id": sid, "action": "undo"}).status_code == 200
        c3 = client.post("/api/convert/clear-recipe-override", json={"session_id": sid})
        assert c3.status_code == 200, c3.text
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb"), expected_pre_override_rgb)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "material_matrix"), expected_pre_override_mat)


@pytest.mark.parametrize("use_artifact_cache", [False, True])
def test_clear_recipe_override_fixed_material_depth_grow_shrink_and_edit_while_active(
    tmp_path: Path,
    use_artifact_cache: bool,
) -> None:
    """Fixed material archive: depth 5->7->6->5 shrink restores non-override RGB drift & preserves edits made while override active."""
    client, store, _registry = _make_client()

    orig_rgb = np.zeros((4, 8, 3), dtype=np.uint8)
    orig_rgb[:, :4] = [0, 183, 235]
    orig_rgb[:, 4:] = [255, 212, 0]
    orig_mat = np.zeros((4, 8, 5), dtype=np.int32)
    orig_mat[:, :4] = [1, 1, 0, 0, 0]
    orig_mat[:, 4:] = [3, 3, 0, 0, 0]

    mask_a = np.zeros((4, 8), dtype=bool)
    mask_a[:, :2] = True  # local edit before override
    mask_c = np.zeros((4, 8), dtype=bool)
    mask_c[:, 2:4] = True  # local edit WHILE override active
    mask_d = np.zeros((4, 8), dtype=bool)
    mask_d[:, 4:6] = True  # 6-layer override
    mask_b = np.zeros((4, 8), dtype=bool)
    mask_b[:, 6:] = True  # 7-layer override

    sid = _seed_session(
        store,
        material_matrix=orig_mat,
        matched_rgb=orig_rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"ra": mask_a, "rc": mask_c, "rd": mask_d, "rb": mask_b},
        externalize_dir=(tmp_path / f"art-mat-{use_artifact_cache}") if use_artifact_cache else None,
    )
    store.put(sid, "material_source", "material_archive")
    store.put(sid, "selected_materials", ["m0", "m1", "m2", "m3"])
    store.put(sid, "material_layer_count", 5)
    store.put(sid, "material_backing_material_index", 0)

    local_a_rgb = np.asarray([220, 40, 60], dtype=np.uint8)  # #DC283C
    local_a_stack = np.asarray([2, 1, 0, 0, 0], dtype=np.int32)
    local_c_rgb = np.asarray([40, 200, 90], dtype=np.uint8)  # #28C85A
    local_c_stack = np.asarray([1, 3, 0, 0, 0], dtype=np.int32)
    drift_7_rgb = np.asarray([190, 90, 90], dtype=np.uint8)
    drift_6_rgb = np.asarray([205, 65, 75], dtype=np.uint8)

    def _mat_sync(_session_data, cache, prev_rgb, upd_rgb):
        diff = np.any(prev_rgb != upd_rgb, axis=-1) & np.asarray(cache["mask_solid"], dtype=bool)
        mat = np.asarray(cache["material_matrix"]).copy()
        hit_a = diff & np.all(upd_rgb == local_a_rgb, axis=-1)
        hit_c = diff & np.all(upd_rgb == local_c_rgb, axis=-1)
        if np.any(hit_a):
            if mat.shape[2] == 5:
                mat[hit_a] = local_a_stack
            else:
                mat[hit_a, :5] = local_a_stack
        if np.any(hit_c):
            if mat.shape[2] == 5:
                mat[hit_c] = local_c_stack
            else:
                mat[hit_c, :5] = local_c_stack
        cache["material_matrix"] = mat

    def _fake_recalc_padded(*, updated_rgb, material_matrix, non_override_mask, **_kwargs):
        depth = int(material_matrix.shape[2])
        if depth == 7:
            updated_rgb[non_override_mask] = drift_7_rgb
        elif depth == 6:
            updated_rgb[non_override_mask] = drift_6_rgb

    with (
        patch("api.routers.converter.replace._sync_material_matrix_after_rgb_change", side_effect=_mat_sync),
        patch("api.routers.converter.replace._recalc_matched_rgb_for_padded_pixels", side_effect=_fake_recalc_padded),
        patch("api.routers.converter.replace.load_multiple_materials", side_effect=FileNotFoundError("use fallback")),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        # 1. Local edit on ra at 5 layers
        store.put(sid, "selected_region_id", "ra")
        store.put(sid, "selected_region_mask", mask_a)
        assert client.post(
            "/api/convert/region-replace",
            json={"session_id": sid, "replacement_color": "#DC283C"},
        ).status_code == 200
        store.put(sid, "selected_region_masks", {"ra": mask_a, "rc": mask_c, "rd": mask_d, "rb": mask_b})

        # 2. Apply 6-layer override on rd, then 7-layer override on rb (grows depth 5->6->7 and drifts non-override RGB!)
        assert client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["rd"],
                "recipe": [2, 2, 1, 1, 0, 0],
                "layer_order": "Top2Bottom",
                "color_layers": 6,
                "layer_height_mm": 0.08,
            },
        ).status_code == 200
        assert client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["rb"],
                "recipe": [1, 2, 3, 2, 1, 0, 0],
                "layer_order": "Top2Bottom",
                "color_layers": 7,
                "layer_height_mm": 0.08,
            },
        ).status_code == 200

        # Non-override pixel in ra experienced 7-layer optical RGB drift on live canvas,
        # while shadow baseline preserved exact 5-layer local_a_rgb and 5-layer matrix!
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb")[0, 0], drift_7_rgb)
        assert _read_cache_field(store, sid, "material_matrix").shape == (4, 8, 7)
        assert _read_cache_field(store, sid, "recipe_override_base_material_matrix").shape == (4, 8, 5)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "recipe_override_base_matched_rgb")[0, 0], local_a_rgb)

        # 3. Edit rc WHILE overrides are active!
        store.put(sid, "selected_region_id", "rc")
        store.put(sid, "selected_region_mask", mask_c)
        assert client.post(
            "/api/convert/region-replace",
            json={"session_id": sid, "replacement_color": "#28C85A"},
        ).status_code == 200
        np.testing.assert_array_equal(_read_cache_field(store, sid, "recipe_override_base_matched_rgb")[0, 2], local_c_rgb)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "recipe_override_base_material_matrix")[0, 2], local_c_stack)

        # 4. Clear 7-layer rb -> shrinks 7->6 layers, recalculates non-override pixels at 6 layers!
        res_clear_b = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid, "region_ids": ["rb"]},
        )
        assert res_clear_b.status_code == 200, res_clear_b.text
        assert _read_cache_field(store, sid, "material_matrix").shape == (4, 8, 6)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb")[0, 0], drift_6_rgb)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb")[0, 7], drift_6_rgb)

        # 5. Clear remaining 6-layer rd -> shrinks 6->5 layers!
        # ALL non-override pixels restore exact 5-layer shadow baseline (ZERO drift!) and BOTH local edits survive!
        res_clear_d = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid, "region_ids": ["rd"]},
        )
        assert res_clear_d.status_code == 200, res_clear_d.text
        final_rgb = _read_cache_field(store, sid, "matched_rgb")
        final_mat = _read_cache_field(store, sid, "material_matrix")
        assert final_mat.shape == (4, 8, 5)
        np.testing.assert_array_equal(final_rgb[0, 0], local_a_rgb)
        np.testing.assert_array_equal(final_mat[0, 0], local_a_stack)
        np.testing.assert_array_equal(final_rgb[0, 2], local_c_rgb)
        np.testing.assert_array_equal(final_mat[0, 2], local_c_stack)
        np.testing.assert_array_equal(final_rgb[0, 4], [255, 212, 0])
        np.testing.assert_array_equal(final_mat[0, 4], [3, 3, 0, 0, 0])
        np.testing.assert_array_equal(final_rgb[0, 7], [255, 212, 0])
        np.testing.assert_array_equal(final_mat[0, 7], [3, 3, 0, 0, 0])
        assert not _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        assert not _has_cache_field(store, sid, "recipe_override_base_material_matrix")


@pytest.mark.parametrize("use_artifact_cache", [False, True])
def test_clear_recipe_override_dynamic_material_preserves_local_edits_and_rebuilds(
    tmp_path: Path,
    use_artifact_cache: bool,
) -> None:
    """Dynamic material mode: local edit -> override -> edit while active -> clear rebuilds exact dynamic state."""
    client, store, _registry = _make_client()

    init_rgb = np.tile([0, 183, 235], (4, 8, 1)).astype(np.uint8)
    init_mat = np.tile([1, 1, 0, 0, 0, 0, 0], (4, 8, 1)).astype(np.int32)

    mask_a = np.zeros((4, 8), dtype=bool)
    mask_a[:, :4] = True  # local edit + override on same/overlapping region
    mask_c = np.zeros((4, 8), dtype=bool)
    mask_c[:, 4:] = True  # local edit while override active

    sid = _seed_session(
        store,
        material_matrix=init_mat,
        matched_rgb=init_rgb,
        slot_names=SLOTS_4C,
        preview_colors=PREVIEW_COLORS_4C,
        region_masks={"ra": mask_a, "rc": mask_c},
        externalize_dir=(tmp_path / f"art-dyn-{use_artifact_cache}") if use_artifact_cache else None,
    )
    store.put(sid, "material_source", "material_archive")
    store.put(sid, "material_dynamic_layer_count_enabled", True)
    store.put(sid, "material_min_layer_count", 5)
    store.put(sid, "material_max_layer_count", 7)
    store.put(sid, "selected_materials", ["m0", "m1", "m2", "m3"])
    store.put(sid, "material_backing_material_index", 0)

    local_a_target = (255, 212, 0)  # #FFD400
    local_a_matched = [250, 208, 10]
    local_a_print = [3, 3, 0, 0, 0, 0, 0]

    local_c_target = (230, 0, 126)  # #E6007E
    local_c_matched = [225, 10, 120]
    local_c_print = [2, 2, 0, 0, 0, 0, 0]

    default_matched = [0, 183, 235]
    default_print = [1, 1, 0, 0, 0, 0, 0]

    def _fake_dynamic_solver(
        *,
        unique_colors: np.ndarray,
        pixel_counts: np.ndarray,
        **_kwargs,
    ):
        colors_meta = []
        matched_rows = []
        print_rows = []
        for rgb_row in unique_colors:
            tup = tuple(int(v) for v in rgb_row)
            if tup == local_a_target:
                m_rgb, p_rec = local_a_matched, local_a_print
            elif tup == local_c_target:
                m_rgb, p_rec = local_c_matched, local_c_print
            else:
                m_rgb, p_rec = default_matched, default_print
            matched_rows.append(m_rgb)
            print_rows.append(p_rec)
            actual_rec = list(p_rec[:5])
            colors_meta.append(
                {
                    "target_srgb": list(tup),
                    "matched_srgb": list(m_rgb),
                    "actual_layer_count": 5,
                    "padding_layer_count": 2,
                    "actual_recipe_top_to_bottom": actual_rec,
                    "print_recipe_top_to_bottom": list(p_rec),
                    "selected_delta_e00": 0.2,
                    "best_range_delta_e00": 0.2,
                    "fixed_max_delta_e00": 0.2,
                    "delta_e00_sacrifice": 0.0,
                    "layer_cap_options": [
                        {
                            "max_effective_layer_count": cap,
                            "actual_layer_count": 5,
                            "matched_srgb": list(m_rgb),
                            "actual_recipe_top_to_bottom": actual_rec,
                            "print_recipe_top_to_bottom": list(p_rec),
                            "delta_e00": 0.2,
                        }
                        for cap in (5, 6, 7)
                    ],
                }
            )
        info = {
            "enabled": True,
            "min_layer_count": 5,
            "max_layer_count": 7,
            "colors": colors_meta,
            "benefit_curve": [],
        }
        return (
            np.asarray(matched_rows, dtype=np.uint8),
            np.asarray(print_rows, dtype=np.int32),
            np.zeros(len(unique_colors), dtype=np.float64),
            info,
            {"solver": "fake-dynamic"},
        )

    with (
        patch("api.routers.converter.replace.load_multiple_materials", return_value=[object()] * 4),
        patch("api.routers.converter.replace._solve_dynamic_material_targets", side_effect=_fake_dynamic_solver),
        patch(
            "api.routers.converter.replace.predict_material_recipe_srgb",
            return_value=np.asarray([90, 90, 90], dtype=np.uint8),
        ),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        # 1. Local region-replace on ra -> #FFD400
        store.put(sid, "selected_region_id", "ra")
        store.put(sid, "selected_region_mask", mask_a)
        r_loc_a = client.post(
            "/api/convert/region-replace",
            json={"session_id": sid, "replacement_color": "#FFD400"},
        )
        assert r_loc_a.status_code == 200, r_loc_a.text
        np.testing.assert_array_equal(_read_cache_field(store, sid, "matched_rgb")[0, 0], local_a_matched)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "quantized_image")[0, 0], local_a_target)

        # 2. Apply dynamic manual override on ra (5 actual layers -> padded to 7)
        store.put(sid, "selected_region_masks", {"ra": mask_a, "rc": mask_c})
        r_ov = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["ra"],
                "recipe": [2, 1, 3, 1, 2],
                "layer_order": "Top2Bottom",
                "color_layers": 5,
                "layer_height_mm": 0.08,
            },
        )
        assert r_ov.status_code == 200, r_ov.text
        assert _has_cache_field(store, sid, "recipe_override_base_quantized_image")
        np.testing.assert_array_equal(_read_cache_field(store, sid, "recipe_override_base_quantized_image")[0, 0], local_a_target)

        # 3. Local region-replace on rc WHILE override on ra is active!
        store.put(sid, "selected_region_id", "rc")
        store.put(sid, "selected_region_mask", mask_c)
        assert client.post(
            "/api/convert/region-replace",
            json={"session_id": sid, "replacement_color": "#E6007E"},
        ).status_code == 200
        np.testing.assert_array_equal(_read_cache_field(store, sid, "recipe_override_base_quantized_image")[0, 5], local_c_target)
        np.testing.assert_array_equal(_read_cache_field(store, sid, "recipe_override_base_matched_rgb")[0, 5], local_c_matched)

        # 4. Clear override on ra -> restores ra's local_a_target AND keeps rc's local_c_target!
        r_clr = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": sid, "region_ids": ["ra"]},
        )
        assert r_clr.status_code == 200, r_clr.text
        clr_body = r_clr.json()
        assert clr_body["material_layer_benefit_scope"] == "all_printable_pixels"
        assert clr_body["material_layer_benefit_pixel_count"] == 32
        final_rgb = _read_cache_field(store, sid, "matched_rgb")
        final_mat = _read_cache_field(store, sid, "material_matrix")
        final_quant = _read_cache_field(store, sid, "quantized_image")
        np.testing.assert_array_equal(final_quant[0, 0], local_a_target)
        np.testing.assert_array_equal(final_rgb[0, 0], local_a_matched)
        np.testing.assert_array_equal(final_mat[0, 0], local_a_print)
        np.testing.assert_array_equal(final_quant[0, 5], local_c_target)
        np.testing.assert_array_equal(final_rgb[0, 5], local_c_matched)
        np.testing.assert_array_equal(final_mat[0, 5], local_c_print)
        assert not _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        assert not _has_cache_field(store, sid, "recipe_override_base_material_matrix")
        assert not _has_cache_field(store, sid, "recipe_override_base_quantized_image")


@pytest.mark.parametrize("use_artifact_cache", [False, True])
def test_reset_replacements_and_transaction_clear_fields_drop_shadow_baseline(
    tmp_path: Path,
    use_artifact_cache: bool,
) -> None:
    """reset-replacements and preview_cache_transaction.commit(clear_fields=...) drop optional arrays & enforce CAS."""
    from api.preview_cache_artifacts import (
        PreviewCacheRevisionConflict,
        preview_cache_transaction,
    )

    client, store, _registry = _make_client()
    matrix = np.tile([1, 1, 0, 0, 0], (4, 4, 1)).astype(np.int32)
    rgb = np.tile([0, 183, 235], (4, 4, 1)).astype(np.uint8)
    mask = np.ones((4, 4), dtype=bool)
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
        region_masks={"r1": mask},
        lut_metadata=lut_meta,
        externalize_dir=(tmp_path / f"art-reset-{use_artifact_cache}") if use_artifact_cache else None,
    )

    with (
        patch("api.routers.converter.replace._resolve_recipe_source_metadata", return_value=(lut_meta, None, None)),
        patch("api.routers.converter.replace.predict_recipe_color", side_effect=ValueError("No predictive runtime")),
        patch("api.routers.converter.replace._schedule_glb_build_best_effort"),
    ):
        assert client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": sid,
                "region_ids": ["r1"],
                "recipe": [2, 2, 2, 0, 0],
                "layer_order": "Top2Bottom",
                "color_layers": 5,
                "layer_height_mm": 0.08,
            },
        ).status_code == 200
        assert _has_cache_field(store, sid, "recipe_override_base_matched_rgb")

        # Verify CAS conflict if another writer updates a field we attempt to clear.
        if use_artifact_cache:
            snap_a = dict(store.get(sid))
            snap_b = dict(store.get(sid))
            with preview_cache_transaction(
                sid, store, snap_a, fields={"recipe_override_base_matched_rgb"}
            ) as tx_a:
                with preview_cache_transaction(
                    sid, store, snap_b, fields={"recipe_override_base_matched_rgb"}
                ) as tx_b:
                    tx_b["recipe_override_base_matched_rgb"] = rgb.copy()
                    tx_b.commit({"recipe_override_base_matched_rgb"})
                with pytest.raises(PreviewCacheRevisionConflict):
                    tx_a.commit(set(), clear_fields={"recipe_override_base_matched_rgb"})

        # reset-replacements clears recipe_override_base_* cleanly.
        res_reset = client.post("/api/convert/reset-replacements", json={"session_id": sid})
        assert res_reset.status_code == 200, res_reset.text
        assert not _has_cache_field(store, sid, "recipe_override_base_matched_rgb")
        assert not _has_cache_field(store, sid, "recipe_override_base_material_matrix")
        assert not _has_cache_field(store, sid, "recipe_override_base_quantized_image")
