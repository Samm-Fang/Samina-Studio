"""Portable editor checkpoints preserve editable data without session paths."""

from __future__ import annotations

import gzip
import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image
import pytest

from api.preview_cache_artifacts import externalize_preview_cache
from api.selection_state import pack_applied_region_mask, resolve_recipe_override_masks
from api.session_store import SessionStore
from config import LUTMetadata, PaletteEntry


@pytest.fixture
def source_image(tmp_path: Path) -> Path:
    path = tmp_path / "source.png"
    Image.new("RGB", (6, 4), (210, 20, 30)).save(path)
    return path


def _session(image_path: Path | None = None) -> dict:
    rgb = np.full((4, 6, 3), [210, 20, 30], dtype=np.uint8)
    matrix = np.zeros((4, 6, 3), dtype=np.int16)
    selected = np.zeros((4, 6), dtype=bool)
    selected[1, 1] = selected[2, 4] = True
    return {
        "image_path": str(image_path) if image_path is not None else None,
        "material_source": "lut",
        "lut_source_kind": "legacy_single",
        "lut_name": "example",
        "lut_path": "/tmp/old-source-colours.npy",
        "preview_cache": {
            "matched_rgb": rgb,
            "material_matrix": matrix,
            "original_matched_rgb": rgb.copy(),
            "original_material_matrix": matrix.copy(),
            "mask_solid": np.ones((4, 6), dtype=bool),
            "quantized_image": rgb.copy(),
            "target_w": 6,
            "target_h": 4,
            "target_width_mm": 0.6,
            "pixel_scale": 0.1,
            "modeling_mode": "high-fidelity",
            "lut_metadata": LUTMetadata(palette=[PaletteEntry("Red", "PETG")]),
            "vector_parse_clip_cache_path": "/tmp/old-source-geometry.pkl",
        },
        "editor_selection_mask": selected,
        "editor_selection_revision": 8,
        "editor_selection_content_generation": 3,
        "replacement_regions": [],
        "recipe_overrides": [],
        "free_color_set": set(),
        "region_replacement_count": 0,
    }


@pytest.fixture
def raster_client(tmp_path: Path, monkeypatch):
    from fastapi.testclient import TestClient
    from api.app import app

    monkeypatch.setattr("config.TEMP_DIR", str(tmp_path))
    client = TestClient(app)
    try:
        yield client
    finally:
        client.close()
    assert list(tmp_path.iterdir()) == [], "Raster uploads must be removed on every path"


def test_editor_raster_preserves_hidden_and_partial_alpha(raster_client) -> None:
    pixels = bytes([123, 45, 67, 0, 241, 83, 19, 1, 9, 101, 203, 128, 7, 8, 9, 255])
    image = Image.frombytes("RGBA", (4, 1), pixels)
    encoded = io.BytesIO()
    image.save(encoded, "PNG", icc_profile=b"embedded working profile")
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": ("working.png", encoded.getvalue(), "image/png")})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    assert response.content == struct.pack(">II", 4, 1) + pixels


@pytest.mark.parametrize("mode", ["RGB", "P"])
def test_editor_raster_expands_transparency_without_erasing_rgb(raster_client, mode: str) -> None:
    image = Image.new(mode, (2, 1))
    if mode == "RGB":
        image.putdata([(123, 45, 67), (7, 8, 9)])
        transparency = (123, 45, 67)
        expected = bytes([123, 45, 67, 0, 7, 8, 9, 255])
    else:
        image.putpalette([123, 45, 67, 7, 8, 9] + [0] * 762)
        image.putdata([0, 1])
        transparency = bytes([0, 1])
        expected = bytes([123, 45, 67, 0, 7, 8, 9, 1])
    encoded = io.BytesIO()
    image.save(encoded, "PNG", transparency=transparency)
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": ("working.png", encoded.getvalue())})
    assert response.status_code == 200, response.text
    assert response.content == struct.pack(">II", 2, 1) + expected


def test_editor_raster_applies_exif_orientation_once(raster_client) -> None:
    image = Image.new("RGB", (2, 3))
    image.putdata([(10, 0, 0), (20, 0, 0), (30, 0, 0), (40, 0, 0), (50, 0, 0), (60, 0, 0)])
    exif = Image.Exif()
    exif[274] = 6
    encoded = io.BytesIO()
    image.save(encoded, "PNG", exif=exif)
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": ("oriented.png", encoded.getvalue())})
    assert response.status_code == 200, response.text
    assert response.content == struct.pack(">II", 3, 2) + bytes([
        50, 0, 0, 255, 30, 0, 0, 255, 10, 0, 0, 255,
        60, 0, 0, 255, 40, 0, 0, 255, 20, 0, 0, 255,
    ])


def test_editor_raster_uses_first_animation_frame(raster_client) -> None:
    encoded = io.BytesIO()
    Image.new("RGB", (2, 1), (10, 20, 30)).save(encoded, "GIF", save_all=True, append_images=[Image.new("RGB", (2, 1), (90, 80, 70))])
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": ("animated.gif", encoded.getvalue())})
    assert response.status_code == 200, response.text
    assert response.content == struct.pack(">II", 2, 1) + bytes([10, 20, 30, 255] * 2)


@pytest.mark.parametrize("filename,payload", [("broken.png", b"not an image"), ("empty.png", b""), ("vector.svg", b'<svg xmlns="http://www.w3.org/2000/svg"/>'), ("file.txt", b"text")])
def test_editor_raster_rejects_invalid_uploads(raster_client, filename: str, payload: bytes) -> None:
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": (filename, payload)})
    assert response.status_code == 422, response.text


def test_editor_raster_rejects_excessive_decoded_pixels(raster_client, monkeypatch) -> None:
    monkeypatch.setattr("api.routers.converter.replace.EDITOR_RASTER_MAX_PIXELS", 3)
    encoded = io.BytesIO()
    Image.new("RGB", (2, 2)).save(encoded, "PNG")
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": ("large.png", encoded.getvalue())})
    assert response.status_code == 413, response.text


def test_editor_raster_rejects_excessive_upload_bytes(raster_client, monkeypatch) -> None:
    monkeypatch.setattr("api.routers.converter.replace.EDITOR_RASTER_MAX_UPLOAD_BYTES", 3)
    response = raster_client.post("/api/convert/editor-raster/rgba", files={"image": ("large.png", b"1234")})
    assert response.status_code == 413, response.text


def test_rematch_checkpoint_uses_fresh_arrays_and_committed_recipe_masks(source_image: Path) -> None:
    from api.editor_project import build_editor_project, decode_editor_project_rematch
    from api.editor_project import get_working_source_sha256

    old = _session(source_image)
    applied = old["editor_selection_mask"].copy()
    old["recipe_overrides"] = [{"region_id": "applied", "recipe": [0, 0, 0]}]
    old["recipe_override_applied_masks"] = {"applied": pack_applied_region_mask(applied)}
    old["editor_selection_mask"] = ~applied
    old["preview_cache"]["matched_rgb"][:] = 255
    payload = build_editor_project(old)
    new_path = source_image.with_name("toned.png")
    Image.new("RGB", (6, 4), (20, 80, 40)).save(new_path)
    fresh = _session(new_path)
    fresh["preview_cache"]["matched_rgb"][:] = (20, 80, 40)
    checkpoint = decode_editor_project_rematch(payload, fresh, source_sha256=get_working_source_sha256(old))
    np.testing.assert_array_equal(checkpoint["preview_cache_arrays"]["matched_rgb"], fresh["preview_cache"]["matched_rgb"])
    np.testing.assert_array_equal(checkpoint["session_fields"]["editor_selection_mask"], ~applied)
    masks = resolve_recipe_override_masks(checkpoint["session_fields"], old["recipe_overrides"], applied.shape)
    np.testing.assert_array_equal(masks["applied"], applied)


@pytest.mark.parametrize("problem", ["source", "grid", "footprint", "legacy_color", "global_color"])
def test_rematch_checkpoint_rejects_unproven_constraints(source_image: Path, problem: str) -> None:
    from api.editor_project import build_editor_project, decode_editor_project_rematch
    from api.editor_project import get_working_source_sha256

    old = _session(source_image)
    fresh = _session(source_image)
    digest = get_working_source_sha256(old)
    if problem == "source":
        digest = "0" * 64
    elif problem == "grid":
        fresh["preview_cache"]["pixel_scale"] = 0.2
    elif problem == "footprint":
        fresh["preview_cache"]["mask_solid"][0, 0] = False
    elif problem == "legacy_color":
        old["region_replacement_count"] = 1
    else:
        old["replacement_regions"] = [{"selected_color": "#ff0000", "replacement_color": "#00ff00"}]
    with pytest.raises(ValueError):
        decode_editor_project_rematch(build_editor_project(old), fresh, source_sha256=digest)


@pytest.mark.parametrize("material_mode", ["lut", "material_archive", "dynamic", "virtual"])
def test_rematch_restore_route_replays_recipes_in_order_and_exports_new_base(source_image: Path, monkeypatch, material_mode: str) -> None:
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store
    from api.file_registry import FileRegistry
    from api.editor_project import build_editor_project, decode_editor_project, get_working_source_sha256
    from api.preview_cache_artifacts import hydrate_preview_cache_for_worker

    old = _session(source_image)
    first = np.zeros((4, 6), dtype=bool)
    first[0, :3] = True
    second = np.zeros((4, 6), dtype=bool)
    second[0, 2:4] = True
    old["recipe_overrides"] = [
        {"region_id": "first", "recipe": [0, 0, 0], "layer_order": "Top2Bottom"},
        {"region_id": "second", "recipe": [1, 1, 1], "layer_order": "Top2Bottom"},
    ]
    old["recipe_override_applied_masks"] = {
        "first": pack_applied_region_mask(first), "second": pack_applied_region_mask(second),
    }
    metadata = LUTMetadata(palette=[PaletteEntry("Red", "PETG"), PaletteEntry("White", "PETG")])
    old["preview_cache"]["lut_metadata"] = metadata
    if material_mode == "virtual":
        old["recipe_overrides"][1].update(recipe=[2, 2, 2], virtual_materials=[{"name": "Clear", "hex": "#f5f5f5"}])
    material_settings = {
        "material_source": "material_archive", "selected_materials": ["red", "white"],
        "material_backing_material_index": 1,
        "material_dynamic_layer_count_enabled": material_mode == "dynamic",
        "material_max_layer_count": 3,
    } if material_mode in {"material_archive", "dynamic"} else {}
    old.update(material_settings)
    payload = build_editor_project(old)
    new_path = source_image.with_name("new-working.png")
    Image.new("RGB", (6, 4), (20, 80, 40)).save(new_path)
    fresh = _session(new_path)
    fresh.update(material_settings)
    fresh["preview_cache"]["matched_rgb"][:] = (20, 80, 40)
    fresh["preview_cache"]["lut_metadata"] = metadata
    if material_mode == "dynamic":
        fresh["preview_cache"]["material_dynamic_layer_info"] = {"colors": []}
    fresh["editor_selection_revision"] = 0
    fresh["editor_selection_mask"] = None
    store, registry = SessionStore(ttl=1800), FileRegistry()
    sid = store.create()
    for key, value in fresh.items():
        store.put(sid, key, value)
    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    monkeypatch.setattr("api.routers.converter.replace._schedule_or_run_overridden_glb_build", lambda *a, **kw: None)
    monkeypatch.setattr("api.routers.converter.replace.predict_recipe_color", lambda metadata, **kw: {"rgb": [220, 30, 40] if kw["recipe"][0] == 0 else [245, 245, 245]})
    monkeypatch.setattr("api.routers.converter.replace._load_session_materials", lambda *a: [object(), object()])
    monkeypatch.setattr("api.routers.converter.replace.predict_material_recipe_srgb", lambda recipe, *a, **kw: np.array([220, 30, 40] if recipe[0] == 0 else [245, 245, 245], dtype=np.uint8))
    client = TestClient(app)
    try:
        response = client.post(f"/api/convert/editor-project/{sid}/restore", files={"file": ("editor.gz", payload)}, data={
            "operation_id": "rematch-ordered", "mode": "rematch", "source_sha256": get_working_source_sha256(old),
        })
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "committed"
        session = store.get(sid)
        cache = hydrate_preview_cache_for_worker(session["preview_cache"], mmap=False)
        np.testing.assert_array_equal(cache["matched_rgb"][0, 0], [220, 30, 40])
        np.testing.assert_array_equal(cache["matched_rgb"][0, 2], [245, 245, 245])
        np.testing.assert_array_equal(cache["matched_rgb"][3, 5], [20, 80, 40])
        np.testing.assert_array_equal(cache["material_matrix"][0, 2], [2, 2, 2] if material_mode == "virtual" else [1, 1, 1])
        if material_mode == "dynamic":
            assert cache["material_dynamic_layer_info"]["benefit_curve_scope"] == "automatic_pixels"
            assert cache["material_dynamic_layer_info"]["benefit_curve_pixel_count"] == 20
        if material_mode == "virtual":
            assert cache["slot_names"][2] == "Clear"
        np.testing.assert_array_equal(cache["recipe_override_base_matched_rgb"], fresh["preview_cache"]["matched_rgb"])
        np.testing.assert_array_equal(session["editor_selection_mask"], old["editor_selection_mask"])
        exported = client.get(f"/api/convert/editor-project/{sid}")
        assert exported.status_code == 200, exported.text
        rebound = decode_editor_project(exported.content, fresh)
        np.testing.assert_array_equal(rebound["preview_cache_arrays"]["matched_rgb"], cache["matched_rgb"])
        if material_mode == "lut":
            cleared = client.post("/api/convert/clear-recipe-override", json={"session_id": sid, "operation_id": "clear-rematched-recipes"})
            assert cleared.status_code == 200, cleared.text
            cleared_cache = hydrate_preview_cache_for_worker(store.get(sid)["preview_cache"], mmap=False)
            np.testing.assert_array_equal(cleared_cache["matched_rgb"], fresh["preview_cache"]["matched_rgb"])
            np.testing.assert_array_equal(cleared_cache["material_matrix"], fresh["preview_cache"]["material_matrix"])
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(sid)
        client.close()


@pytest.mark.parametrize("problem", ["legacy_color", "global_color", "missing_digest", "wrong_digest", "footprint", "mode", "bad_recipe", "recipe_depth"])
def test_rematch_restore_rejection_does_not_mutate_fresh_session(source_image: Path, problem: str) -> None:
    import pickle
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store
    from api.file_registry import FileRegistry
    from api.editor_project import build_editor_project, get_working_source_sha256

    old = _session(source_image)
    fresh = _session(source_image)
    fresh.update(editor_selection_revision=0, editor_selection_mask=None)
    data = {"operation_id": "rejected-rematch", "mode": "rematch", "source_sha256": get_working_source_sha256(old)}
    if problem == "legacy_color":
        old["region_replacement_count"] = 1
    elif problem == "global_color":
        old["replacement_regions"] = [{"selected_color": "#ff0000", "replacement_color": "#00ff00"}]
    elif problem == "missing_digest":
        data.pop("source_sha256")
    elif problem == "wrong_digest":
        data["source_sha256"] = "0" * 64
    elif problem == "footprint":
        fresh["preview_cache"]["mask_solid"][0, 0] = False
    elif problem == "mode":
        data["mode"] = "unknown"
    else:
        old["recipe_overrides"] = [{"region_id": "bad", "recipe": [999, 999, 999]}]
        if problem == "recipe_depth":
            old["recipe_overrides"][0].update(recipe=[0, 0, 0], color_layers=1000000)
        old["recipe_override_applied_masks"] = {"bad": pack_applied_region_mask(old["editor_selection_mask"])}
    store, registry = SessionStore(ttl=1800), FileRegistry()
    sid = store.create()
    for key, value in fresh.items():
        store.put(sid, key, value)
    before = pickle.dumps(store.get(sid))
    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    client = TestClient(app)
    try:
        response = client.post(f"/api/convert/editor-project/{sid}/restore", files={"file": ("editor.gz", build_editor_project(old))}, data=data)
        assert response.status_code == 422, response.text
        if problem in {"legacy_color", "global_color"}:
            assert "masks and cross-tool application order are missing" in response.json()["detail"]
        assert pickle.dumps(store.get(sid)) == before
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(sid)
        client.close()


def test_portable_editor_restores_disjoint_pixels_selection_and_recipe(source_image: Path) -> None:
    from api.editor_project import build_editor_project, decode_editor_project

    source = _session(source_image)
    mask = source["editor_selection_mask"]
    source["preview_cache"]["matched_rgb"][mask] = [20, 210, 40]
    source["preview_cache"]["material_matrix"][mask] = [1, 0, 1]
    source["region_replacement_count"] = 1
    source["recipe_overrides"] = [{"region_id": "region-8", "recipe": [1, 0, 1], "layer_order": "Top2Bottom"}]
    source["recipe_override_applied_masks"] = {"region-8": pack_applied_region_mask(mask)}

    payload = build_editor_project(source)
    fresh = _session(source_image)
    fresh["preview_cache"]["vector_parse_clip_cache_path"] = "/tmp/new-geometry.pkl"
    checkpoint = decode_editor_project(payload, fresh)

    np.testing.assert_array_equal(checkpoint["preview_cache_arrays"]["matched_rgb"], source["preview_cache"]["matched_rgb"])
    np.testing.assert_array_equal(checkpoint["preview_cache_arrays"]["material_matrix"], source["preview_cache"]["material_matrix"])
    np.testing.assert_array_equal(checkpoint["session_fields"]["editor_selection_mask"], mask)
    resolved = resolve_recipe_override_masks(checkpoint["session_fields"], source["recipe_overrides"], mask.shape)
    np.testing.assert_array_equal(resolved["region-8"], mask)
    assert checkpoint["preview_cache_arrays"]["vector_parse_clip_cache_path"] == "/tmp/new-geometry.pkl"
    assert b"/tmp/old-" not in gzip.decompress(payload)


def test_editor_asset_survives_artifact_source_session_cleanup(source_image: Path) -> None:
    from api.editor_project import build_editor_project, decode_editor_project

    source = _session(source_image)
    fresh_source = source_image.with_name("fresh-source.png")
    fresh_source.write_bytes(source_image.read_bytes())
    store = SessionStore(ttl=1800)
    sid = store.create()
    store.register_temp_file(sid, str(source_image))
    source["preview_cache"] = externalize_preview_cache(sid, store, source["preview_cache"])
    try:
        payload = build_editor_project(source)
    finally:
        store.close(sid)
    assert not source_image.exists()
    restored = decode_editor_project(payload, _session(fresh_source))
    np.testing.assert_array_equal(
        restored["session_fields"]["editor_selection_mask"], _session(fresh_source)["editor_selection_mask"],
    )


def test_material_project_binding_uses_source_channels_before_and_after_recipe_edit(source_image: Path) -> None:
    from api.editor_project import build_editor_project, decode_editor_project

    source = _session(source_image)
    source.update({
        "material_source": "material_archive",
        "selected_materials": ["red", "white"],
        "material_backing_material_index": 1,
    })
    source["preview_cache"]["slot_names"] = ["Red PETG", "White PETG", "Virtual Clear"]
    source["preview_cache"]["lut_metadata"] = LUTMetadata(
        palette=[
            PaletteEntry("Red PETG", "red"), PaletteEntry("White PETG", "white"),
            PaletteEntry("Virtual Clear", "virtual"),
        ],
        base_channel_idx=1,
    )
    source["recipe_overrides"] = [{
        "region_id": "virtual", "recipe": [2, 0, 1], "layer_order": "Top2Bottom",
    }]
    source["recipe_override_applied_masks"] = {
        "virtual": pack_applied_region_mask(source["editor_selection_mask"]),
    }
    source["preview_cache"]["material_matrix"][source["editor_selection_mask"]] = [2, 0, 1]
    fresh = _session(source_image)
    fresh.update({key: source[key] for key in (
        "material_source", "selected_materials", "material_backing_material_index",
    )})
    fresh["preview_cache"]["slot_names"] = ["Red PETG", "White PETG"]
    # Material previews acquire LUTMetadata only after a custom recipe is applied.
    fresh["preview_cache"].pop("lut_metadata")

    checkpoint = decode_editor_project(build_editor_project(source), fresh)

    np.testing.assert_array_equal(
        checkpoint["preview_cache_arrays"]["matched_rgb"],
        source["preview_cache"]["matched_rgb"],
    )
    assert checkpoint["session_fields"]["recipe_overrides"] == source["recipe_overrides"]


@pytest.mark.parametrize("suffix", ["png", "svg"])
def test_editor_project_binds_source_content_independently_of_path(
    tmp_path: Path, suffix: str,
) -> None:
    from api.editor_project import build_editor_project, decode_editor_project
    from api.session_value_codec import encode_session_value

    original = tmp_path / f"original.{suffix}"
    renamed = tmp_path / f"renamed.{suffix}"
    different = tmp_path / "elsewhere" / original.name
    different.parent.mkdir()
    if suffix == "png":
        Image.new("RGB", (6, 4), (210, 20, 30)).save(original)
        Image.new("RGB", (6, 4), (10, 40, 220)).save(different)
    else:
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="4">'
            '<path d="M0 0H6V4H0Z" fill="{}"/></svg>'
        )
        original.write_text(svg.format("#d2141e"), encoding="utf-8")
        different.write_text(svg.format("#0a28dc"), encoding="utf-8")
    renamed.write_bytes(original.read_bytes())
    source = _session(original)
    source["preview_cache"]["matched_rgb"][source["editor_selection_mask"]] = [110, 30, 125]
    payload = build_editor_project(source)

    restored = decode_editor_project(payload, _session(renamed))
    np.testing.assert_array_equal(
        restored["preview_cache_arrays"]["matched_rgb"], source["preview_cache"]["matched_rgb"],
    )
    fresh = _session(different)
    before = encode_session_value(fresh)
    with pytest.raises(ValueError, match="source.*match"):
        decode_editor_project(payload, fresh)
    assert encode_session_value(fresh) == before


@pytest.mark.parametrize("transform", ["rotate", "crop"])
def test_editor_project_rejects_changed_working_source_transform(
    source_image: Path, transform: str,
) -> None:
    from api.editor_project import build_editor_project, decode_editor_project

    with Image.open(source_image) as image:
        image.putpixel((0, 0), (10, 40, 220))
        image.save(source_image)
        changed = (
            image.rotate(180) if transform == "rotate"
            else image.crop((1, 0, 6, 4)).resize(image.size)
        )
    payload = build_editor_project(_session(source_image))
    # The name and preview dimensions stay the same; only the working input changes.
    changed.save(source_image)
    with pytest.raises(ValueError, match="source.*match"):
        decode_editor_project(payload, _session(source_image))


@pytest.mark.parametrize("field,value", [
    ("target_width_mm", 0.7), ("pixel_scale", 0.2), ("modeling_mode", "vector"),
])
def test_editor_project_rejects_changed_working_grid(
    source_image: Path, field: str, value: object,
) -> None:
    from api.editor_project import build_editor_project, decode_editor_project

    payload = build_editor_project(_session(source_image))
    fresh = _session(source_image)
    fresh["preview_cache"][field] = value
    with pytest.raises(ValueError, match="coordinates.*match"):
        decode_editor_project(payload, fresh)


@pytest.mark.parametrize("missing", [False, True])
def test_editor_project_requires_available_source_content(source_image: Path, missing: bool) -> None:
    from api.editor_project import build_editor_project

    source = _session(source_image if missing else None)
    if missing:
        source_image.unlink()
    with pytest.raises(ValueError, match="source.*unavailable"):
        build_editor_project(source)


@pytest.mark.parametrize("mismatch", ["shape", "material"])
def test_editor_asset_rejects_an_incompatible_preview_without_mutation(source_image: Path, mismatch: str) -> None:
    from api.editor_project import build_editor_project, decode_editor_project

    payload = build_editor_project(_session(source_image))
    fresh = _session(source_image)
    if mismatch == "shape":
        fresh["preview_cache"]["target_w"] = 7
    else:
        fresh["preview_cache"]["lut_metadata"].palette[0].material = "PLA"
    before = fresh["preview_cache"]["matched_rgb"].copy()
    with pytest.raises(ValueError, match="match|compatible"):
        decode_editor_project(payload, fresh)
    np.testing.assert_array_equal(fresh["preview_cache"]["matched_rgb"], before)


def test_editor_export_rejects_missing_applied_recipe_mask(source_image: Path) -> None:
    from api.editor_project import build_editor_project

    source = _session(source_image)
    source["recipe_overrides"] = [{"region_id": "missing", "recipe": [0, 0, 0], "layer_order": "Top2Bottom"}]
    source["recipe_override_applied_masks"] = {}
    with pytest.raises(ValueError, match="mask"):
        build_editor_project(source)


def test_editor_import_rejects_pickle_and_corrupt_compression() -> None:
    from api.editor_project import decode_editor_project

    unsafe = gzip.compress(json.dumps({"__lumina_session_type__": "pickle", "data": "AA=="}).encode())
    for payload in (unsafe, b"not gzip"):
        with pytest.raises(ValueError):
            decode_editor_project(payload, _session())


def test_editor_routes_restore_a_fresh_session_with_committed_selection(source_image: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store
    from api.file_registry import FileRegistry

    store = SessionStore(ttl=1800)
    registry = FileRegistry()
    source = _session(source_image)
    mask = source["editor_selection_mask"]
    source["preview_cache"]["matched_rgb"][mask] = [20, 210, 40]
    source["region_replacement_count"] = 1
    original = store.create()
    fresh = store.create()
    for key, value in source.items():
        store.put(original, key, value)
    for key, value in _session(source_image).items():
        store.put(fresh, key, value)
    store.put(fresh, "editor_selection_revision", 0)
    store.put(fresh, "editor_selection_mask", None)
    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    monkeypatch.setattr("api.routers.converter.replace._schedule_or_run_overridden_glb_build", lambda *args, **kwargs: None)
    client = TestClient(app)
    try:
        exported = client.get(f"/api/convert/editor-project/{original}", params={"selection_revision": 8})
        assert exported.status_code == 200, exported.text
        store.close(original)
        restored = client.post(
            f"/api/convert/editor-project/{fresh}/restore",
            files={"file": ("editor.json.gz", exported.content, "application/gzip")},
            data={"operation_id": "restore-project-1"},
        )
        assert restored.status_code == 200, restored.text
        assert restored.json()["status"] == "committed"
        assert restored.json()["result"]["region_replacement_count"] == 1
        selection = client.get(f"/api/convert/selection/{fresh}")
        assert selection.status_code == 200, selection.text
        assert selection.json()["selected_pixel_count"] == 2
        assert selection.json()["editor_content_revision"] == restored.json()["editor_content_revision"]
        assert selection.json()["editor_content_revision"] > 0
        again = client.post(
            f"/api/convert/editor-project/{fresh}/restore",
            files={"file": ("editor.json.gz", exported.content, "application/gzip")},
            data={"operation_id": "restore-project-2"},
        )
        assert again.status_code == 409
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(fresh)
        client.close()


def test_imported_project_recipe_masks_survive_next_recipe_application(
    source_image: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store
    from api.file_registry import FileRegistry

    store = SessionStore(ttl=1800)
    registry = FileRegistry()
    metadata = LUTMetadata(
        palette=[PaletteEntry("Red", "PETG"), PaletteEntry("White", "PETG")],
        max_color_layers=3,
        layer_height_mm=0.08,
    )
    lut_path = source_image.with_suffix(".msgpack")
    lut_path.write_bytes(b"fixture")
    original, fresh = store.create(), store.create()
    for session_id in (original, fresh):
        session = _session(source_image)
        cache = session["preview_cache"]
        cache["matched_rgb"][:2] = [255, 255, 255]
        cache["quantized_image"] = cache["matched_rgb"].copy()
        cache["lut_metadata"] = metadata
        session.update({
            "lut_path": str(lut_path),
            "editor_selection_mask": None,
            "editor_selection_revision": 0,
            "editor_selection_content_generation": 0,
        })
        for key, value in session.items():
            store.put(session_id, key, value)
    monkeypatch.setattr(
        "api.routers.converter.replace.LUTManager.load_lut_with_metadata",
        lambda _path: (np.zeros((0, 3), dtype=np.uint8), None, metadata),
    )
    monkeypatch.setattr(
        "api.routers.converter.replace.predict_recipe_color",
        lambda *args, **kwargs: {
            "rgb": [20, 210, 40], "lab": [55.0, 2.0, 3.0],
            "source": "stage_model", "runtime_mode_key": "0.08x3",
        },
    )
    monkeypatch.setattr("api.routers.converter.replace.schedule_glb_build", lambda *args, **kwargs: None)
    monkeypatch.setattr("api.routers.converter.replace._schedule_or_run_overridden_glb_build", lambda *args, **kwargs: None)
    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    client = TestClient(app)

    def mutate(operation: str, **fields: object) -> dict:
        document = client.get(f"/api/convert/selection/{original}").json()
        response = client.post("/api/convert/selection/mutate", json={
            "session_id": original, "operation": operation,
            "base_selection_revision": document["selection_revision"],
            "content_revision": document["content_revision"], **fields,
        })
        assert response.status_code == 200, response.text
        return response.json()

    def apply_recipe(session_id: str, region_id: str, channel: int) -> None:
        response = client.post("/api/convert/apply-recipe-override", json={
            "session_id": session_id, "region_ids": [region_id],
            "recipe": [channel] * 3, "layer_order": "Top2Bottom",
            "color_layers": 3, "layer_height_mm": 0.08,
        })
        assert response.status_code == 200, response.text

    try:
        first_region = mutate("point-toggle", x=0, y=0)["region_ids"][0]
        apply_recipe(original, first_region, 1)
        mutate("clear")
        saved_selection = mutate("point-toggle", x=0, y=3)
        exported = client.get(f"/api/convert/editor-project/{original}")
        assert exported.status_code == 200, exported.text
        restored = client.post(
            f"/api/convert/editor-project/{fresh}/restore",
            files={"file": ("editor.json.gz", exported.content, "application/gzip")},
            data={"operation_id": "restore-then-recipe"},
        )
        assert restored.status_code == 200, restored.text
        document = client.get(f"/api/convert/selection/{fresh}").json()
        new_region = document["region_ids"][0]
        apply_recipe(fresh, new_region, 0)

        session = store.get(fresh)
        resolved = resolve_recipe_override_masks(session, session["recipe_overrides"], (4, 6))
        first_mask = np.zeros((4, 6), dtype=bool)
        first_mask[:2] = True
        np.testing.assert_array_equal(resolved[first_region], first_mask)
        np.testing.assert_array_equal(resolved[new_region], ~first_mask)
        assert document["selection_revision"] > saved_selection["selection_revision"]
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(original)
        store.close(fresh)
        client.close()


def test_editor_restore_route_rejects_different_source_before_session_mutation(source_image: Path) -> None:
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_session_store
    from api.editor_project import build_editor_project
    from api.session_value_codec import encode_session_value

    payload = build_editor_project(_session(source_image))
    different = source_image.with_name("different.png")
    Image.new("RGB", (6, 4), (10, 40, 220)).save(different)
    fresh = _session(different)
    fresh["editor_selection_revision"] = 0
    fresh["editor_selection_mask"] = None
    store = SessionStore(ttl=1800)
    sid = store.create()
    for key, value in fresh.items():
        store.put(sid, key, value)
    before = encode_session_value(store.get(sid))
    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    client = TestClient(app)
    try:
        response = client.post(
            f"/api/convert/editor-project/{sid}/restore",
            files={"file": ("editor.json.gz", payload, "application/gzip")},
            data={"operation_id": "wrong-source"},
        )
        assert response.status_code == 422, response.text
        assert "source" in response.json()["detail"]
        assert encode_session_value(store.get(sid)) == before
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(sid)
        client.close()


def _render_transformed_pil_image(
    image: Image.Image,
    *,
    rotation_deg: int,
    crop_x: int,
    crop_y: int,
    crop_w: int,
    crop_h: int,
) -> Image.Image:
    """Apply CW rotation + exact pixel crop matching ``imageEditorProcessor.ts``."""
    if rotation_deg == 90:
        rotated = image.transpose(Image.Transpose.ROTATE_270)
    elif rotation_deg == 180:
        rotated = image.transpose(Image.Transpose.ROTATE_180)
    elif rotation_deg == 270:
        rotated = image.transpose(Image.Transpose.ROTATE_90)
    else:
        rotated = image.copy()
    return rotated.crop((crop_x, crop_y, crop_x + crop_w, crop_y + crop_h))


def _image_to_png_bytes(image: Image.Image) -> bytes:
    from io import BytesIO

    buf = BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _session_from_raster(
    image_path: Path,
    *,
    target_width_mm: float,
    modeling_mode: str = "high-fidelity",
    material_source: str = "lut",
) -> dict:
    from config import PrinterConfig

    with Image.open(image_path) as opened:
        img = opened.convert("RGBA")
        if material_source == "material_archive" or modeling_mode == "high-fidelity":
            target_w = max(1, int(target_width_mm * 10))
            pixel_scale = 0.1
        else:
            target_w = max(1, int(target_width_mm / PrinterConfig.NOZZLE_WIDTH))
            pixel_scale = PrinterConfig.NOZZLE_WIDTH
        target_h = max(1, int(target_w * img.height / img.width))
        resized = img.resize((target_w, target_h), Image.Resampling.NEAREST)
        arr = np.asarray(resized, dtype=np.uint8)
    mask_solid = np.ascontiguousarray(arr[:, :, 3] >= 10, dtype=np.bool_)
    rgb = np.ascontiguousarray(arr[:, :, :3].copy(), dtype=np.uint8)
    rgb[~mask_solid] = 0
    matrix = np.zeros((target_h, target_w, 3), dtype=np.int16)
    matrix[~mask_solid] = -1
    return {
        "image_path": str(image_path),
        "material_source": material_source,
        "lut_source_kind": "legacy_single",
        "lut_name": "example",
        "lut_path": "/tmp/example.npy",
        "preview_cache": {
            "matched_rgb": rgb,
            "material_matrix": matrix,
            "original_matched_rgb": rgb.copy(),
            "original_material_matrix": matrix.copy(),
            "height_identity_rgb": rgb.copy(),
            "mask_solid": mask_solid,
            "quantized_image": rgb.copy(),
            "original_quantized_image": rgb.copy(),
            "target_w": target_w,
            "target_h": target_h,
            "target_width_mm": target_width_mm,
            "pixel_scale": pixel_scale,
            "modeling_mode": modeling_mode,
            "lut_metadata": LUTMetadata(
                palette=[PaletteEntry("Red", "PETG"), PaletteEntry("White", "PETG")],
                max_color_layers=3,
                layer_height_mm=0.08,
            ),
        },
        "editor_selection_mask": None,
        "editor_selection_revision": 0,
        "editor_selection_content_generation": 0,
        "replacement_regions": [],
        "recipe_overrides": [],
        "recipe_override_count": 0,
        "recipe_override_applied_masks": {},
        "free_color_set": set(),
        "region_replacement_count": 0,
    }


@pytest.mark.parametrize("rotation_deg", [90, 180, 270])
def test_transform_editor_project_orthogonal_rotations_preserve_exact_masks_and_pixels(
    tmp_path: Path,
    rotation_deg: int,
) -> None:
    from api.editor_project import build_editor_project, decode_editor_project, transform_editor_project

    # Asymmetric 7x5 RGBA image (pixel_scale=0.1 -> 7x5 preview grid at 0.7mm,
    # rotated 90/270 -> 5x7 at 0.5mm >= MIN_TARGET_WIDTH_MM)
    src_img = Image.new("RGBA", (7, 5), (200, 30, 40, 255))
    src_img.putpixel((0, 0), (10, 20, 30, 255))
    src_path = tmp_path / "asym.png"
    src_img.save(src_path)

    source = _session_from_raster(src_path, target_width_mm=0.7)
    override_mask = np.zeros((5, 7), dtype=bool)
    override_mask[0, 1] = True
    override_mask[1, 0] = True
    selection_mask = np.zeros((5, 7), dtype=bool)
    selection_mask[4, 6] = True

    source["preview_cache"]["matched_rgb"][override_mask] = [20, 210, 40]
    source["preview_cache"]["material_matrix"][override_mask] = [1, 0, 1]
    source["region_replacement_count"] = 1
    source["recipe_overrides"] = [
        {"region_id": "region-rot", "recipe": [1, 0, 1], "layer_order": "Top2Bottom"},
    ]
    source["recipe_override_applied_masks"] = {
        "region-rot": pack_applied_region_mask(override_mask),
    }
    source["editor_selection_mask"] = selection_mask
    source["editor_selection_revision"] = 4
    source["global_replacement_base_matched_rgb"] = source["preview_cache"]["original_matched_rgb"].copy()
    source["global_replacement_base_material_matrix"] = source["preview_cache"]["original_material_matrix"].copy()
    source["gradient_region_id_map"] = np.arange(35, dtype=np.int32).reshape(5, 7)
    source["gradient_groups"] = [{"group_id": 1}]

    exported = build_editor_project(source)

    swapped = rotation_deg in (90, 270)
    geom_w, geom_h = (5, 7) if swapped else (7, 5)
    new_width_mm = 0.5 if swapped else 0.7
    rot_img = _render_transformed_pil_image(
        src_img, rotation_deg=rotation_deg, crop_x=0, crop_y=0, crop_w=geom_w, crop_h=geom_h,
    )
    rot_path = tmp_path / f"asym_rot_{rotation_deg}.png"
    rot_img.save(rot_path)

    result = transform_editor_project(
        exported,
        rot_path.read_bytes(),
        source_width_px=7,
        source_height_px=5,
        rotation_deg=rotation_deg,
        crop_x_px=0,
        crop_y_px=0,
        crop_width_px=geom_w,
        crop_height_px=geom_h,
        new_target_width_mm=new_width_mm,
    )

    assert result.has_surviving_edits is True
    assert result.retained_recipe_overrides == 1
    assert result.clipped_recipe_overrides == 0
    assert result.pruned_recipe_overrides == 0
    assert result.selection_retained is True
    assert (result.width, result.height) == (geom_w, geom_h)

    fresh = _session_from_raster(rot_path, target_width_mm=new_width_mm)
    restored = decode_editor_project(result.payload, fresh)

    # np.rot90 rotates CCW by k*90, so CW rotation_deg maps to k = -(rotation_deg // 90)
    rot_k = -(rotation_deg // 90)
    expected_override_mask = np.rot90(override_mask, k=rot_k)
    expected_selection_mask = np.rot90(selection_mask, k=rot_k)
    expected_rgb = np.rot90(source["preview_cache"]["matched_rgb"], k=rot_k)
    expected_mat = np.rot90(source["preview_cache"]["material_matrix"], k=rot_k)

    np.testing.assert_array_equal(restored["preview_cache_arrays"]["matched_rgb"], expected_rgb)
    np.testing.assert_array_equal(restored["preview_cache_arrays"]["material_matrix"], expected_mat)
    np.testing.assert_array_equal(restored["session_fields"]["editor_selection_mask"], expected_selection_mask)
    resolved = resolve_recipe_override_masks(
        restored["session_fields"],
        restored["session_fields"]["recipe_overrides"],
        (geom_h, geom_w),
    )
    np.testing.assert_array_equal(resolved["region-rot"], expected_override_mask)
    assert restored["session_fields"]["gradient_region_id_map"] is None
    assert restored["session_fields"]["gradient_groups"] is None
    assert restored["session_fields"]["global_replacement_base_matched_rgb"].shape == (geom_h, geom_w, 3)


def test_transform_editor_project_crop_retains_clips_and_prunes_recipe_overrides(tmp_path: Path) -> None:
    from api.editor_project import build_editor_project, decode_editor_project, transform_editor_project

    # 10x10 RGBA -> 10x10 preview grid at 1.0mm
    src_img = Image.new("RGBA", (10, 10), (180, 60, 40, 255))
    src_path = tmp_path / "crop_src.png"
    src_img.save(src_path)

    source = _session_from_raster(src_path, target_width_mm=1.0)
    # Crop will keep x in [4, 10), y in [4, 10) -> 6x6
    mask_keep = np.zeros((10, 10), dtype=bool)
    mask_keep[6:8, 6:8] = True  # fully inside [4..10, 4..10]

    mask_clip = np.zeros((10, 10), dtype=bool)
    mask_clip[3:6, 5:7] = True  # straddles y=4 boundary

    mask_drop = np.zeros((10, 10), dtype=bool)
    mask_drop[0:3, 0:3] = True  # fully outside crop

    sel_drop = np.zeros((10, 10), dtype=bool)
    sel_drop[0, 0] = True  # outside crop

    source["preview_cache"]["matched_rgb"][mask_keep] = [10, 200, 30]
    source["preview_cache"]["material_matrix"][mask_keep] = [1, 1, 0]
    source["preview_cache"]["matched_rgb"][mask_clip] = [30, 40, 220]
    source["preview_cache"]["material_matrix"][mask_clip] = [0, 1, 1]
    source["preview_cache"]["matched_rgb"][mask_drop] = [240, 240, 10]
    source["preview_cache"]["material_matrix"][mask_drop] = [1, 0, 0]

    source["recipe_overrides"] = [
        {"region_id": "keep", "recipe": [1, 1, 0], "layer_order": "Top2Bottom"},
        {"region_id": "clip", "recipe": [0, 1, 1], "layer_order": "Top2Bottom"},
        {"region_id": "drop", "recipe": [1, 0, 0], "layer_order": "Top2Bottom"},
    ]
    source["recipe_override_applied_masks"] = {
        "keep": pack_applied_region_mask(mask_keep),
        "clip": pack_applied_region_mask(mask_clip),
        "drop": pack_applied_region_mask(mask_drop),
    }
    source["editor_selection_mask"] = sel_drop
    source["region_replacement_count"] = 3

    exported = build_editor_project(source)

    cropped_img = _render_transformed_pil_image(
        src_img, rotation_deg=0, crop_x=4, crop_y=4, crop_w=6, crop_h=6,
    )
    cropped_path = tmp_path / "cropped.png"
    cropped_img.save(cropped_path)

    result = transform_editor_project(
        exported,
        cropped_path.read_bytes(),
        source_width_px=10,
        source_height_px=10,
        rotation_deg=0,
        crop_x_px=4,
        crop_y_px=4,
        crop_width_px=6,
        crop_height_px=6,
        new_target_width_mm=0.6,
    )

    assert result.has_surviving_edits is True
    assert result.retained_recipe_overrides == 1
    assert result.clipped_recipe_overrides == 1
    assert result.pruned_recipe_overrides == 1
    assert result.selection_retained is False

    fresh = _session_from_raster(cropped_path, target_width_mm=0.6)
    restored = decode_editor_project(result.payload, fresh)

    fields = restored["session_fields"]
    assert [item["region_id"] for item in fields["recipe_overrides"]] == ["keep", "clip"]
    assert fields["recipe_override_count"] == 2
    assert fields["editor_selection_mask"] is None
    resolved = resolve_recipe_override_masks(fields, fields["recipe_overrides"], (6, 6))
    np.testing.assert_array_equal(resolved["keep"], mask_keep[4:10, 4:10])
    np.testing.assert_array_equal(resolved["clip"], mask_clip[4:10, 4:10])

    # Now crop ONLY the unedited top-right corner [7..10, 0..3] -> all edits pruned!
    empty_crop = _render_transformed_pil_image(
        src_img, rotation_deg=0, crop_x=7, crop_y=0, crop_w=3, crop_h=3,
    )
    empty_path = tmp_path / "cropped_empty.png"
    empty_crop.save(empty_path)
    empty_result = transform_editor_project(
        exported,
        empty_path.read_bytes(),
        source_width_px=10,
        source_height_px=10,
        rotation_deg=0,
        crop_x_px=7,
        crop_y_px=0,
        crop_width_px=3,
        crop_height_px=3,
        new_target_width_mm=0.5,
    )
    assert empty_result.has_surviving_edits is False
    assert empty_result.retained_recipe_overrides == 0
    assert empty_result.clipped_recipe_overrides == 0
    assert empty_result.pruned_recipe_overrides == 3
    assert empty_result.selection_retained is False
    restored_empty = decode_editor_project(
        empty_result.payload,
        _session_from_raster(empty_path, target_width_mm=0.5),
    )
    assert restored_empty["session_fields"]["recipe_overrides"] == []
    assert restored_empty["session_fields"]["region_replacement_count"] == 0


def test_transform_editor_project_handles_non_divisible_truncation_drift_repro5(tmp_path: Path) -> None:
    """Repro 5: 100x33 at 50.3mm (503x165) rotated 90° CW -> 33x100 at 16.599mm (165x500)."""
    from api.editor_project import build_editor_project, decode_editor_project, transform_editor_project

    src_img = Image.new("RGBA", (100, 33), (180, 30, 30, 255))
    src_path = tmp_path / "repro5.png"
    src_img.save(src_path)

    source = _session_from_raster(src_path, target_width_mm=50.3)
    assert (source["preview_cache"]["target_w"], source["preview_cache"]["target_h"]) == (503, 165)

    # Mark top-left quadrant (rows 0..80, cols 0..200) with a recipe override
    mask = np.zeros((165, 503), dtype=bool)
    mask[10:60, 20:120] = True
    source["preview_cache"]["matched_rgb"][mask] = [30, 220, 50]
    source["preview_cache"]["material_matrix"][mask] = [1, 0, 1]
    source["recipe_overrides"] = [
        {"region_id": "tl-block", "recipe": [1, 0, 1], "layer_order": "Top2Bottom"},
    ]
    source["recipe_override_applied_masks"] = {"tl-block": pack_applied_region_mask(mask)}
    source["region_replacement_count"] = 1

    exported = build_editor_project(source)

    rot_img = _render_transformed_pil_image(
        src_img, rotation_deg=90, crop_x=0, crop_y=0, crop_w=33, crop_h=100,
    )
    rot_path = tmp_path / "repro5_rot90.png"
    rot_img.save(rot_path)

    new_width_mm = round(50.3 * 33 / 100, 4)  # 16.599
    fresh = _session_from_raster(rot_path, target_width_mm=new_width_mm)
    # Confirm the 3-pixel truncation drift (503 -> 500) exists!
    assert (fresh["preview_cache"]["target_w"], fresh["preview_cache"]["target_h"]) == (165, 500)

    result = transform_editor_project(
        exported,
        rot_path.read_bytes(),
        source_width_px=100,
        source_height_px=33,
        rotation_deg=90,
        crop_x_px=0,
        crop_y_px=0,
        crop_width_px=33,
        crop_height_px=100,
        new_target_width_mm=new_width_mm,
    )
    assert (result.width, result.height) == (165, 500)
    assert result.retained_recipe_overrides == 1
    assert result.clipped_recipe_overrides == 0
    assert result.pruned_recipe_overrides == 0

    # Must pass strict decode_editor_project against the fresh 165x500 session!
    restored = decode_editor_project(result.payload, fresh)
    resolved = resolve_recipe_override_masks(
        restored["session_fields"],
        restored["session_fields"]["recipe_overrides"],
        (500, 165),
    )
    migrated_mask = resolved["tl-block"]
    # Under 90° CW, old top-left (y in [10..60), x in [20..120)) moves to top-right (y in ~[20..120), x in ~[105..155))
    assert migrated_mask[70, 130] is np.True_
    assert migrated_mask[450, 20] is np.False_
    np.testing.assert_array_equal(
        restored["preview_cache_arrays"]["material_matrix"][70, 130],
        np.array([1, 0, 1], dtype=np.int16),
    )


def test_transform_editor_project_reconciles_alpha_edge_mask_solid_parity(tmp_path: Path) -> None:
    """Alpha silhouette with diagonal edge + hole must keep exact mask_solid parity and no air inside solid."""
    from api.editor_project import build_editor_project, decode_editor_project, transform_editor_project

    # 37x23 RGBA with diagonal alpha edge and central hole (triggers NEAREST boundary jitter when rotated)
    arr = np.zeros((23, 37, 4), dtype=np.uint8)
    for y in range(23):
        for x in range(37):
            if x + y >= 10 and not (8 <= y <= 14 and 14 <= x <= 22):
                arr[y, x] = [210, 40, 50, 255]
    src_img = Image.fromarray(arr, mode="RGBA")
    src_path = tmp_path / "alpha_edge.png"
    src_img.save(src_path)

    source = _session_from_raster(src_path, target_width_mm=11.3)
    h, w = source["preview_cache"]["mask_solid"].shape
    # Apply override on the entire solid mask (tests clipping against exact new_mask_solid)
    override_mask = source["preview_cache"]["mask_solid"].copy()
    source["preview_cache"]["matched_rgb"][override_mask] = [40, 180, 90]
    source["preview_cache"]["material_matrix"][override_mask] = [1, 1, 1]
    source["recipe_overrides"] = [
        {"region_id": "solid-all", "recipe": [1, 1, 1], "layer_order": "Top2Bottom"},
    ]
    source["recipe_override_applied_masks"] = {"solid-all": pack_applied_region_mask(override_mask)}
    source["editor_selection_mask"] = override_mask.copy()

    exported = build_editor_project(source)

    rot_img = _render_transformed_pil_image(
        src_img, rotation_deg=90, crop_x=2, crop_y=3, crop_w=19, crop_h=31,
    )
    rot_path = tmp_path / "alpha_edge_rot_crop.png"
    rot_img.save(rot_path)

    rot_w_mm = 11.3 * 23 / 37
    crop_w_mm = round(rot_w_mm * 19 / 23, 4)
    fresh = _session_from_raster(rot_path, target_width_mm=crop_w_mm)

    result = transform_editor_project(
        exported,
        rot_path.read_bytes(),
        source_width_px=37,
        source_height_px=23,
        rotation_deg=90,
        crop_x_px=2,
        crop_y_px=3,
        crop_width_px=19,
        crop_height_px=31,
        new_target_width_mm=crop_w_mm,
    )
    restored = decode_editor_project(result.payload, fresh)
    new_mask_solid = restored["preview_cache_arrays"]["mask_solid"]
    np.testing.assert_array_equal(new_mask_solid, fresh["preview_cache"]["mask_solid"])

    # Every solid pixel must have non-air material indices (>= 0); every air pixel must be -1
    mat = restored["preview_cache_arrays"]["material_matrix"]
    assert np.all(mat[new_mask_solid] >= 0)
    assert np.all(mat[~new_mask_solid] == -1)

    resolved = resolve_recipe_override_masks(
        restored["session_fields"],
        restored["session_fields"]["recipe_overrides"],
        new_mask_solid.shape,
    )
    # Masks must never include air pixels
    assert not np.any(resolved["solid-all"] & ~new_mask_solid)
    assert not np.any(restored["session_fields"]["editor_selection_mask"] & ~new_mask_solid)


def test_transform_editor_project_route_rejects_invalid_inputs_with_422(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from api.app import app
    from api.editor_project import build_editor_project

    src_img = Image.new("RGBA", (8, 6), (200, 40, 40, 255))
    src_path = tmp_path / "valid.png"
    src_img.save(src_path)
    png_bytes = src_path.read_bytes()

    raster_ckpt = build_editor_project(_session_from_raster(src_path, target_width_mm=0.8))
    vector_session = _session_from_raster(src_path, target_width_mm=0.8, modeling_mode="vector")
    vector_ckpt = build_editor_project(vector_session)

    client = TestClient(app)
    try:
        def post_transform(ckpt: bytes, img_bytes: bytes, **overrides: object):
            data = {
                "source_width_px": "8",
                "source_height_px": "6",
                "rotation_deg": "0",
                "crop_x_px": "0",
                "crop_y_px": "0",
                "crop_width_px": "8",
                "crop_height_px": "6",
                "new_target_width_mm": "0.8",
                **{k: str(v) for k, v in overrides.items()},
            }
            return client.post(
                "/api/convert/editor-project/transform",
                files={
                    "checkpoint_file": ("editor.json.gz", ckpt, "application/gzip"),
                    "new_working_image": ("edited.png", img_bytes, "image/png"),
                },
                data=data,
            )

        # 1. Non-orthogonal rotation (45°)
        res_rot = post_transform(raster_ckpt, png_bytes, rotation_deg=45)
        assert res_rot.status_code == 422, res_rot.text

        # 2. Vector (SVG) checkpoint rejected
        res_vec = post_transform(vector_ckpt, png_bytes)
        assert res_vec.status_code == 422, res_vec.text
        assert "Vector" in res_vec.json()["detail"] or "SVG" in res_vec.json()["detail"]

        # 3. Out-of-bounds crop rectangle
        res_oob = post_transform(raster_ckpt, png_bytes, crop_x_px=5, crop_width_px=6)
        assert res_oob.status_code == 422, res_oob.text

        # 4. Mismatched image pixel size vs crop rect
        small_bytes = _image_to_png_bytes(Image.new("RGBA", (4, 4), (200, 40, 40, 255)))
        res_dim = post_transform(raster_ckpt, small_bytes, crop_width_px=8, crop_height_px=6)
        assert res_dim.status_code == 422, res_dim.text

        # 5. Corrupt checkpoint payload
        res_corrupt = post_transform(b"not-a-gzip", png_bytes)
        assert res_corrupt.status_code == 422, res_corrupt.text

        # 6. Non-positive target width
        res_width = post_transform(raster_ckpt, png_bytes, new_target_width_mm=0)
        assert res_width.status_code == 422, res_width.text
    finally:
        client.close()


def test_end_to_end_edit_export_transform_restore_and_generate(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Full lifecycle: preview -> local recipe override -> export -> transform (90° CW + crop) -> restore -> generate."""
    import base64
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store, get_worker_pool
    from api.file_registry import FileRegistry

    store = SessionStore(ttl=1800)
    registry = FileRegistry()

    # 8x6 two-color source image: left half white, right half red
    src_img = Image.new("RGBA", (8, 6), (210, 20, 30, 255))
    for y in range(6):
        for x in range(4):
            src_img.putpixel((x, y), (255, 255, 255, 255))
    src_path = tmp_path / "e2e_src.png"
    src_img.save(src_path)

    # Rotate 90° CW -> 6x8 (top 4 rows white, bottom 4 rows red), then crop x in [1..5), y in [2..6) -> 4x4
    # In this 4x4 crop: rows [0..2) are white (was left half -> got recipe override!), rows [2..4) are red!
    edited_img = _render_transformed_pil_image(
        src_img, rotation_deg=90, crop_x=1, crop_y=2, crop_w=4, crop_h=4,
    )
    edited_path = tmp_path / "e2e_edited.png"
    edited_img.save(edited_path)

    lut_path = tmp_path / "e2e.msgpack"
    lut_path.write_bytes(b"fixture")
    fake_threemf = tmp_path / "out.3mf"
    fake_threemf.write_bytes(b"PK\x03\x04fake3mf")

    metadata = LUTMetadata(
        palette=[PaletteEntry("Red", "PETG"), PaletteEntry("White", "PETG")],
        max_color_layers=3,
        layer_height_mm=0.08,
    )

    orig_sid = store.create()
    orig_session = _session_from_raster(src_path, target_width_mm=8.0)
    orig_session["lut_path"] = str(lut_path)
    orig_session["preview_cache"]["lut_metadata"] = metadata
    for k, v in orig_session.items():
        store.put(orig_sid, k, v)

    fresh_sid = store.create()
    fresh_session = _session_from_raster(edited_path, target_width_mm=4.0)
    fresh_session["lut_path"] = str(lut_path)
    fresh_session["preview_cache"]["lut_metadata"] = metadata
    for k, v in fresh_session.items():
        store.put(fresh_sid, k, v)

    captured_worker_args: list[tuple] = []

    class _FakePool:
        async def submit_timed(self, fn, *args, **kwargs):
            captured_worker_args.append((fn, args, kwargs))
            return (
                {"threemf_path": str(fake_threemf), "glb_path": None, "status_msg": "OK"},
                {"queue_wait_s": 0.0, "worker_execution_s": 0.01, "result_delivery_s": 0.0, "pool_roundtrip_s": 0.01},
            )

    monkeypatch.setattr(
        "api.routers.converter.replace.LUTManager.load_lut_with_metadata",
        lambda _path: (np.zeros((0, 3), dtype=np.uint8), None, metadata),
    )
    monkeypatch.setattr(
        "api.routers.converter.replace.predict_recipe_color",
        lambda *args, **kwargs: {
            "rgb": [20, 210, 40], "lab": [55.0, 2.0, 3.0],
            "source": "stage_model", "runtime_mode_key": "0.08x3",
        },
    )
    monkeypatch.setattr("api.routers.converter.replace.schedule_glb_build", lambda *args, **kwargs: None)
    monkeypatch.setattr("api.routers.converter.replace._schedule_or_run_overridden_glb_build", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        "api.routers.converter.generate.LUTManager.get_lut_path",
        lambda _name: str(lut_path),
    )

    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    app.dependency_overrides[get_worker_pool] = lambda: _FakePool()
    client = TestClient(app)
    try:
        # 1. Select left white region & apply custom recipe [1, 0, 1]
        sel_doc = client.get(f"/api/convert/selection/{orig_sid}").json()
        mutated = client.post(
            "/api/convert/selection/mutate",
            json={
                "session_id": orig_sid,
                "operation": "point-toggle",
                "x": 1,
                "y": 1,
                "base_selection_revision": sel_doc["selection_revision"],
                "content_revision": sel_doc["content_revision"],
            },
        )
        assert mutated.status_code == 200, mutated.text
        region_id = mutated.json()["region_ids"][0]

        applied = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": orig_sid,
                "region_ids": [region_id],
                "recipe": [1, 0, 1],
                "layer_order": "Top2Bottom",
                "color_layers": 3,
                "layer_height_mm": 0.08,
            },
        )
        assert applied.status_code == 200, applied.text

        # 2. Export portable editor checkpoint
        exported = client.get(f"/api/convert/editor-project/{orig_sid}")
        assert exported.status_code == 200, exported.text

        # 3. Transform checkpoint via HTTP endpoint (90° CW + crop 4x4)
        transformed_resp = client.post(
            "/api/convert/editor-project/transform",
            files={
                "checkpoint_file": ("orig-editor.json.gz", exported.content, "application/gzip"),
                "new_working_image": ("e2e_edited.png", edited_path.read_bytes(), "image/png"),
            },
            data={
                "source_width_px": "8",
                "source_height_px": "6",
                "rotation_deg": "90",
                "crop_x_px": "1",
                "crop_y_px": "2",
                "crop_width_px": "4",
                "crop_height_px": "4",
                "new_target_width_mm": "4.0",
            },
        )
        assert transformed_resp.status_code == 200, transformed_resp.text
        body = transformed_resp.json()
        assert body["filename"] == "orig-editor.json.gz"
        assert body["has_surviving_edits"] is True
        assert body["clipped_recipe_overrides"] == 1
        assert body["retained_recipe_overrides"] == 0
        assert body["pruned_recipe_overrides"] == 0
        assert body["selection_retained"] is True
        assert (body["width"], body["height"]) == (40, 40)
        transformed_bytes = base64.b64decode(body["checkpoint_b64"])

        # 4. Restore transformed checkpoint onto fresh preview session of edited image
        restored = client.post(
            f"/api/convert/editor-project/{fresh_sid}/restore",
            files={"file": (body["filename"], transformed_bytes, "application/gzip")},
            data={"operation_id": "e2e-restore-1"},
        )
        assert restored.status_code == 200, restored.text
        restored_json = restored.json()
        assert restored_json["status"] == "committed"
        assert restored_json["result"]["recipe_override_count"] == 1

        # 5. Generate from the restored session and verify the worker receives exact migrated recipe matrix!
        gen_resp = client.post(
            "/api/convert/generate",
            json={
                "session_id": fresh_sid,
                "params": {
                    "lut_name": "example",
                    "modeling_mode": "high-fidelity",
                    "target_width_mm": 4.0,
                    "color_layers": 3,
                    "layer_height_mm": 0.08,
                    "editor_content_revision": restored_json["editor_content_revision"],
                    "selection_revision": restored_json["selection_revision"],
                },
            },
        )
        assert gen_resp.status_code == 200, gen_resp.text
        assert len(captured_worker_args) == 1
        _fn, args, _kwargs = captured_worker_args[0]
        converter_params = args[2]
        mat_path = converter_params.get("material_matrix_path")
        assert mat_path is not None
        delivered_matrix = np.load(mat_path, allow_pickle=False)
        assert delivered_matrix.shape == (40, 40, 3)
        # Top 20 rows (migrated white region) carry custom recipe [1, 0, 1]; bottom 20 rows (red) keep [0, 0, 0]
        np.testing.assert_array_equal(delivered_matrix[:20, :, :], np.broadcast_to([1, 0, 1], (20, 40, 3)))
        np.testing.assert_array_equal(delivered_matrix[20:, :, :], np.broadcast_to([0, 0, 0], (20, 40, 3)))
        masks_path = converter_params.get("recipe_override_masks_path")
        assert masks_path is not None
        import pickle

        with open(masks_path, "rb") as masks_file:
            loaded_masks = pickle.load(masks_file)
        assert region_id in loaded_masks
        expected_mask = np.zeros((40, 40), dtype=bool)
        expected_mask[:20, :] = True
        np.testing.assert_array_equal(loaded_masks[region_id], expected_mask)
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(orig_sid)
        store.close(fresh_sid)
        client.close()


def test_transform_editor_project_rejects_width_below_min_target_width_mm(tmp_path: Path) -> None:
    """#45 P2 #4: transform_editor_project enforces new_target_width_mm >= MIN_TARGET_WIDTH_MM (0.5)."""
    from api.editor_project import build_editor_project, transform_editor_project
    from api.schemas.converter import MIN_TARGET_WIDTH_MM

    src_img = Image.new("RGBA", (10, 10), (180, 60, 40, 255))
    src_path = tmp_path / "min_width_src.png"
    src_img.save(src_path)

    source = _session_from_raster(src_path, target_width_mm=2.0)
    exported = build_editor_project(source)

    cropped_img = _render_transformed_pil_image(
        src_img, rotation_deg=0, crop_x=0, crop_y=0, crop_w=2, crop_h=2,
    )
    cropped_path = tmp_path / "tiny_crop.png"
    cropped_img.save(cropped_path)

    with pytest.raises(ValueError, match=f">= {MIN_TARGET_WIDTH_MM:g} mm"):
        transform_editor_project(
            exported,
            cropped_path.read_bytes(),
            source_width_px=10,
            source_height_px=10,
            rotation_deg=0,
            crop_x_px=0,
            crop_y_px=0,
            crop_width_px=2,
            crop_height_px=2,
            new_target_width_mm=0.3,
        )

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers.converter.replace import router as replace_router

    app = FastAPI()
    app.include_router(replace_router, prefix="/api/convert")
    client = TestClient(app)
    resp = client.post(
        "/api/convert/editor-project/transform",
        files={
            "checkpoint": ("ckpt.json.gz", exported, "application/gzip"),
            "working_image": ("tiny.png", cropped_path.read_bytes(), "image/png"),
        },
        data={
            "source_width_px": "10",
            "source_height_px": "10",
            "rotation_deg": "0",
            "crop_x_px": "0",
            "crop_y_px": "0",
            "crop_width_px": "2",
            "crop_height_px": "2",
            "new_target_width_mm": "0.3",
        },
    )
    assert resp.status_code == 422, resp.text
    client.close()


def test_editor_project_roundtrip_transform_and_reopen_clear_override_preserves_local_edits(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Export -> 90° CW + crop transform -> restore -> clear-recipe-override preserves transformed local edits."""
    import base64
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store
    from api.editor_project import build_editor_project, decode_editor_project, transform_editor_project
    from api.file_registry import FileRegistry

    store = SessionStore(ttl=1800)
    registry = FileRegistry()

    # 8x6 image: left half white, right half red
    src_img = Image.new("RGBA", (8, 6), (210, 20, 30, 255))
    for y in range(6):
        for x in range(4):
            src_img.putpixel((x, y), (255, 255, 255, 255))
    src_path = tmp_path / "shadow_src.png"
    src_img.save(src_path)

    # Rotate 90° CW -> 6x8 (top 4 rows white, bottom 4 rows red), crop x in [1..5), y in [2..6) -> 4x4
    # In the 4x4 crop: top 2 rows come from left half (local edit + override!), bottom 2 rows from right half.
    edited_img = _render_transformed_pil_image(
        src_img, rotation_deg=90, crop_x=1, crop_y=2, crop_w=4, crop_h=4,
    )
    edited_path = tmp_path / "shadow_edited.png"
    edited_img.save(edited_path)

    # Crop only the bottom-right unedited region (no surviving overrides!)
    pruned_img = _render_transformed_pil_image(
        src_img, rotation_deg=90, crop_x=1, crop_y=5, crop_w=4, crop_h=3,
    )
    pruned_path = tmp_path / "shadow_pruned.png"
    pruned_img.save(pruned_path)

    lut_path = tmp_path / "shadow.msgpack"
    lut_path.write_bytes(b"fixture")
    metadata = LUTMetadata(
        palette=[
            PaletteEntry("White", "PETG"),
            PaletteEntry("Red", "PETG"),
            PaletteEntry("Green", "PETG"),
        ],
        max_color_layers=3,
        layer_height_mm=0.08,
    )

    orig_sid = store.create()
    orig_session = _session_from_raster(src_path, target_width_mm=8.0)
    orig_session["lut_path"] = str(lut_path)
    orig_session["preview_cache"]["lut_metadata"] = metadata
    orig_session["preview_cache"]["color_layers"] = 3
    orig_session["preview_cache"]["layer_height_mm"] = 0.08
    for k, v in orig_session.items():
        store.put(orig_sid, k, v)

    fresh_sid = store.create()
    fresh_session = _session_from_raster(edited_path, target_width_mm=4.0)
    fresh_session["lut_path"] = str(lut_path)
    fresh_session["preview_cache"]["lut_metadata"] = metadata
    fresh_session["preview_cache"]["color_layers"] = 3
    fresh_session["preview_cache"]["layer_height_mm"] = 0.08
    for k, v in fresh_session.items():
        store.put(fresh_sid, k, v)

    local_rgb = np.asarray([30, 140, 220], dtype=np.uint8)  # #1E8CDC
    local_stack = np.asarray([2, 0, 0], dtype=np.int16)

    def _fake_sync(_session_data, cache, prev_rgb, upd_rgb):
        diff = np.any(prev_rgb != upd_rgb, axis=-1) & np.asarray(cache["mask_solid"], dtype=bool)
        mat = np.asarray(cache["material_matrix"]).copy()
        hit = diff & np.all(upd_rgb == local_rgb, axis=-1)
        mat[hit] = local_stack
        cache["material_matrix"] = mat

    monkeypatch.setattr(
        "api.routers.converter.replace.LUTManager.load_lut_with_metadata",
        lambda _path: (np.zeros((0, 3), dtype=np.uint8), None, metadata),
    )
    monkeypatch.setattr(
        "api.routers.converter.replace.predict_recipe_color",
        lambda *args, **kwargs: {
            "rgb": [20, 210, 40], "lab": [55.0, 2.0, 3.0],
            "source": "stage_model", "runtime_mode_key": "0.08x3",
        },
    )
    monkeypatch.setattr(
        "api.routers.converter.replace._sync_material_matrix_after_rgb_change",
        _fake_sync,
    )
    monkeypatch.setattr("api.routers.converter.replace.schedule_glb_build", lambda *args, **kwargs: None)
    monkeypatch.setattr("api.routers.converter.replace._schedule_or_run_overridden_glb_build", lambda *args, **kwargs: None)

    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    client = TestClient(app)
    try:
        # 1. Select left white region, apply local region-replace -> #1E8CDC / [2,0,0]
        sel_doc = client.get(f"/api/convert/selection/{orig_sid}").json()
        mutated = client.post(
            "/api/convert/selection/mutate",
            json={
                "session_id": orig_sid,
                "operation": "point-toggle",
                "x": 1,
                "y": 1,
                "base_selection_revision": sel_doc["selection_revision"],
                "content_revision": sel_doc["content_revision"],
            },
        )
        assert mutated.status_code == 200, mutated.text
        sel_rev = mutated.json()["selection_revision"]
        region_id = mutated.json()["region_ids"][0]

        recolored = client.post(
            "/api/convert/region-replace",
            json={
                "session_id": orig_sid,
                "replacement_color": "#1E8CDC",
                "selection_revision": sel_rev,
            },
        )
        assert recolored.status_code == 200, recolored.text

        # 2. Apply recipe override [1, 2, 1] on the same region -> captures recipe_override_base_*
        applied = client.post(
            "/api/convert/apply-recipe-override",
            json={
                "session_id": orig_sid,
                "region_ids": [region_id],
                "recipe": [1, 2, 1],
                "layer_order": "Top2Bottom",
                "color_layers": 3,
                "layer_height_mm": 0.08,
            },
        )
        assert applied.status_code == 200, applied.text

        # 3. Export & verify direct decode round-trips recipe_override_base_*
        exported = client.get(f"/api/convert/editor-project/{orig_sid}")
        assert exported.status_code == 200, exported.text
        direct_fresh = _session_from_raster(src_path, target_width_mm=8.0)
        direct_fresh["preview_cache"]["lut_metadata"] = metadata
        direct_decoded = decode_editor_project(exported.content, direct_fresh)
        assert "recipe_override_base_matched_rgb" in direct_decoded["preview_cache_arrays"]
        assert "recipe_override_base_material_matrix" in direct_decoded["preview_cache_arrays"]
        assert "recipe_override_base_quantized_image" in direct_decoded["preview_cache_arrays"]
        np.testing.assert_array_equal(
            direct_decoded["preview_cache_arrays"]["recipe_override_base_matched_rgb"][0, 0],
            local_rgb,
        )

        # 4. Transform with crop pruning ALL overrides -> drops recipe_override_base_*!
        pruned_res = transform_editor_project(
            exported.content,
            pruned_path.read_bytes(),
            source_width_px=8,
            source_height_px=6,
            rotation_deg=90,
            crop_x_px=1,
            crop_y_px=5,
            crop_width_px=4,
            crop_height_px=3,
            new_target_width_mm=4.0,
        )
        assert pruned_res.retained_recipe_overrides == 0
        assert pruned_res.clipped_recipe_overrides == 0
        assert pruned_res.pruned_recipe_overrides == 1
        pruned_fresh = _session_from_raster(pruned_path, target_width_mm=4.0)
        pruned_fresh["preview_cache"]["lut_metadata"] = metadata
        pruned_decoded = decode_editor_project(pruned_res.payload, pruned_fresh)
        assert "recipe_override_base_matched_rgb" not in pruned_decoded["preview_cache_arrays"]
        assert "recipe_override_base_material_matrix" not in pruned_decoded["preview_cache_arrays"]
        assert "recipe_override_base_quantized_image" not in pruned_decoded["preview_cache_arrays"]

        # 5. Transform with 90° CW + crop keeping half the overridden region, restore to fresh_sid,
        #    and clear-recipe-override -> preserves exact transformed local edits!
        transformed_resp = client.post(
            "/api/convert/editor-project/transform",
            files={
                "checkpoint_file": ("shadow-editor.json.gz", exported.content, "application/gzip"),
                "new_working_image": ("shadow_edited.png", edited_path.read_bytes(), "image/png"),
            },
            data={
                "source_width_px": "8",
                "source_height_px": "6",
                "rotation_deg": "90",
                "crop_x_px": "1",
                "crop_y_px": "2",
                "crop_width_px": "4",
                "crop_height_px": "4",
                "new_target_width_mm": "4.0",
            },
        )
        assert transformed_resp.status_code == 200, transformed_resp.text
        transformed_bytes = base64.b64decode(transformed_resp.json()["checkpoint_b64"])

        restored = client.post(
            f"/api/convert/editor-project/{fresh_sid}/restore",
            files={"file": ("shadow-editor.json.gz", transformed_bytes, "application/gzip")},
            data={"operation_id": "shadow-restore-1"},
        )
        assert restored.status_code == 200, restored.text
        assert restored.json()["status"] == "committed"

        cleared = client.post(
            "/api/convert/clear-recipe-override",
            json={"session_id": fresh_sid, "region_ids": [region_id]},
        )
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["cleared_count"] == 1
        assert cleared.json()["override_count"] == 0

        final_cache = store.get(fresh_sid)["preview_cache"]
        # Top 20 rows (migrated left half) revert to local_rgb (#1E8CDC) and local_stack ([2, 0, 0])!
        np.testing.assert_array_equal(
            final_cache["matched_rgb"][:20, :, :],
            np.broadcast_to(local_rgb, (20, 40, 3)),
        )
        np.testing.assert_array_equal(
            final_cache["material_matrix"][:20, :, :],
            np.broadcast_to(local_stack, (20, 40, 3)),
        )
        # Bottom 20 rows (unedited red half) stay untouched!
        np.testing.assert_array_equal(
            final_cache["matched_rgb"][20:, :, :],
            np.broadcast_to([210, 20, 30], (20, 40, 3)),
        )
        assert "recipe_override_base_matched_rgb" not in final_cache
        assert "recipe_override_base_material_matrix" not in final_cache
        assert "recipe_override_base_quantized_image" not in final_cache
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(orig_sid)
        store.close(fresh_sid)
        client.close()


def test_restore_editor_project_marks_receipt_failed_on_pre_publish_error(
    source_image: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Post-begin_editor_commit failure before cache publication marks receipt 'failed', not 'pending'."""
    from fastapi.testclient import TestClient
    from api.app import app
    from api.dependencies import get_file_registry, get_session_store
    from api.editor_project import build_editor_project
    from api.file_registry import FileRegistry

    payload = build_editor_project(_session(source_image))
    fresh = _session(source_image)
    fresh["editor_selection_revision"] = 0
    fresh["editor_selection_mask"] = None

    store = SessionStore(ttl=1800)
    registry = FileRegistry()
    sid = store.create()
    for key, value in fresh.items():
        store.put(sid, key, value)

    def _boom(*_args, **_kwargs):
        raise OSError("disk full before publish")

    monkeypatch.setattr(registry, "register_bytes", _boom)

    previous = dict(app.dependency_overrides)
    app.dependency_overrides[get_session_store] = lambda: store
    app.dependency_overrides[get_file_registry] = lambda: registry
    client = TestClient(app, raise_server_exceptions=False)
    try:
        resp = client.post(
            f"/api/convert/editor-project/{sid}/restore",
            files={"file": ("editor.json.gz", payload, "application/gzip")},
            data={"operation_id": "restore-fail-pre-publish"},
        )
        assert resp.status_code == 500
        receipt = client.get(f"/api/convert/editor-commit/{sid}/restore-fail-pre-publish")
        assert receipt.status_code == 200, receipt.text
        assert receipt.json()["status"] == "failed"
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        store.close(sid)
        client.close()


def test_config_lumina_output_dir_env_override(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """LUMINA_OUTPUT_DIR overrides OUTPUT_DIR cleanly with fallback to repo output/."""
    import os
    import config

    custom_dir = tmp_path / "isolated-output"
    monkeypatch.setenv("LUMINA_OUTPUT_DIR", str(custom_dir))
    assert config._resolve_output_dir() == os.path.abspath(str(custom_dir))

    monkeypatch.delenv("LUMINA_OUTPUT_DIR", raising=False)
    assert config._resolve_output_dir() == os.path.join(config._BASE_DIR, "output")
