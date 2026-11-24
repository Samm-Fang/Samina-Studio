"""API, plate, and editor-project tests for P08 material version binding."""

from __future__ import annotations

import io
import json
from pathlib import Path
from unittest.mock import MagicMock

from fastapi.testclient import TestClient
import numpy as np
from PIL import Image
import pytest

from api.app import create_app
from api.dependencies import get_file_registry, get_session_store, get_worker_pool
from api.editor_project import (
    _read_checkpoint_document,
    _serialize_checkpoint_document,
    build_editor_project,
    decode_editor_project,
)
from api.file_registry import FileRegistry
from api.routers.converter import preview as preview_router
from api.session_store import SessionStore
from api.worker_pool import WorkerPoolManager
from core import material_lut_provider as mlp
from core import material_lut_synthesis as mls
from core.pipeline import s09_export_3mf as s09
from core.single_stage import material_files as mf
from core.single_stage.material_versions import (
    create_secondary_calibration_version,
    list_material_versions,
)


def _write_stage_a_material(
    materials_dir: Path,
    directory_name: str,
    *,
    name: str,
    display_rgb: list[int],
    E: list[float],
    k: list[float],
    C0_white: list[float],
) -> Path:
    mat_dir = materials_dir / directory_name
    mat_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema_version": 1,
        "name": name,
        "brand": "BrandA",
        "material_type": "PLA",
        "display_rgb": list(display_rgb),
        "optical_params": {
            "E": list(E),
            "k": list(k),
            "C0_white": list(C0_white),
            "C0_black": [0.0, 0.0, 0.0],
        },
        "color_hex": "#{:02X}{:02X}{:02X}".format(*display_rgb),
    }
    (mat_dir / "material.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    stage_a_payload = {
        "schema_version": 1,
        "parameters": {
            "channels": [{"E": list(E), "k": list(k)}],
            "substrates": [{"substrate_id": "white", "C0": list(C0_white)}],
        },
        "fitted_substrates": {"white": {"C0": list(C0_white)}},
        "layer_height_mm": 0.08,
    }
    (mat_dir / "stage_A_parameters.json").write_text(
        json.dumps(stage_a_payload, indent=2),
        encoding="utf-8",
    )
    return mat_dir


def _make_solid_png_bytes(rgb: tuple[int, int, int]) -> bytes:
    arr = np.full((12, 12, 3), rgb, dtype=np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture()
def version_api_harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isolated TestClient + temporary material archive directory with v1 & v2."""
    materials_dir = tmp_path / "materials"
    models_dir = tmp_path / "models"
    output_dir = tmp_path / "output"
    materials_dir.mkdir(parents=True, exist_ok=True)
    models_dir.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)

    _write_stage_a_material(
        materials_dir,
        "BrandA/white",
        name="White",
        display_rgb=[245, 245, 245],
        E=[0.02, 0.02, 0.02],
        k=[0.01, 0.01, 0.01],
        C0_white=[0.96, 0.96, 0.96],
    )
    _write_stage_a_material(
        materials_dir,
        "BrandA/red",
        name="Red",
        display_rgb=[230, 30, 30],
        E=[0.45, 0.02, 0.02],
        k=[0.05, 1.80, 1.80],
        C0_white=[0.90, 0.08, 0.08],
    )

    monkeypatch.setattr(mf, "MATERIALS_DIR", materials_dir)
    monkeypatch.setattr(mls, "MATERIALS_DIR", materials_dir)
    monkeypatch.setattr(mlp, "MATERIALS_DIR", materials_dir)
    monkeypatch.setattr(s09, "MODELS_DIR", str(models_dir))
    monkeypatch.setattr(preview_router, "OUTPUT_DIR", str(output_dir))
    monkeypatch.setattr(preview_router, "generate_segmented_glb", lambda *a, **kw: None)
    mlp.clear_memo_caches()

    white_versions = list_material_versions(
        "BrandA/white",
        materials_dir=str(materials_dir),
    )
    white_v1_id = str(white_versions.get("active_version_id") or "v1")

    v2_meta = create_secondary_calibration_version(
        "BrandA/red",
        calibrated_srgb=[20, 180, 210],
        td_mm=1.2,
        source_type="vendor",
        vendor_name="BrandA",
        materials_dir=str(materials_dir),
    )
    v2_id = str(v2_meta["active_version_id"])
    v1_id = str(v2_meta["created_version"]["parent_version_id"])
    assert v2_id != v1_id

    store = SessionStore(ttl=1800)
    registry = FileRegistry()
    pool = MagicMock(spec=WorkerPoolManager)

    recorded_calls: list[tuple[str, tuple, dict]] = []

    async def _run_inprocess_timed(fn, *args, **kwargs):
        recorded_calls.append((getattr(fn, "__name__", str(fn)), args, kwargs))
        return fn(*args, **kwargs), {}

    async def _run_inprocess(fn, *args, **kwargs):
        recorded_calls.append((getattr(fn, "__name__", str(fn)), args, kwargs))
        return fn(*args, **kwargs)

    pool.submit_timed.side_effect = _run_inprocess_timed
    pool.submit.side_effect = _run_inprocess

    test_app = create_app()
    test_app.dependency_overrides[get_session_store] = lambda: store
    test_app.dependency_overrides[get_file_registry] = lambda: registry
    test_app.dependency_overrides[get_worker_pool] = lambda: pool

    client = TestClient(test_app, raise_server_exceptions=False)
    try:
        yield {
            "client": client,
            "store": store,
            "registry": registry,
            "materials_dir": materials_dir,
            "recorded_calls": recorded_calls,
            "white_v1_id": white_v1_id,
            "v1_id": v1_id,
            "v2_id": v2_id,
            "v2_meta": v2_meta,
            "tmp_path": tmp_path,
        }
    finally:
        mlp.clear_memo_caches()
        store.clear_all()
        registry.clear_all()


def _preview_archive(
    client: TestClient,
    *,
    versions: dict[str, str] | None = None,
    snapshots: dict[str, dict] | None = None,
    color_allocation_mode: str = "detail_hue_priority",
    color_budget: int | None = None,
    rgb: tuple[int, int, int] = (200, 70, 70),
):
    data: dict[str, str] = {
        "material_source": "material_archive",
        "selected_materials": json.dumps(["BrandA/white", "BrandA/red"]),
        "material_layer_count": "2",
        "material_layer_height_mm": "0.08",
        "target_width_mm": "40",
        "color_mode": "4-Color (RYBW)",
        "modeling_mode": "high-fidelity",
        "quantize_colors": "8",
        "color_allocation_mode": color_allocation_mode,
    }
    if color_budget is not None:
        data["color_budget"] = str(color_budget)
    if versions is not None:
        data["selected_material_versions"] = json.dumps(versions)
    if snapshots is not None:
        data["pinned_material_snapshots"] = json.dumps(snapshots)
    return client.post(
        "/api/convert/preview",
        data=data,
        files={"image": ("sample.png", _make_solid_png_bytes(rgb), "image/png")},
    )


def test_preview_and_generate_distinct_material_versions_and_cache_invalidation(
    version_api_harness,
) -> None:
    client = version_api_harness["client"]
    white_v1_id = version_api_harness["white_v1_id"]
    v1_id = version_api_harness["v1_id"]
    v2_id = version_api_harness["v2_id"]

    versions_v1 = {"BrandA/white": white_v1_id, "BrandA/red": v1_id}
    versions_v2 = {"BrandA/white": white_v1_id, "BrandA/red": v2_id}

    prev_v1 = _preview_archive(client, versions=versions_v1, rgb=(160, 120, 120))
    assert prev_v1.status_code == 200, prev_v1.text
    p1 = prev_v1.json()
    assert p1["resolved_material_versions"] == versions_v1

    prev_v2 = _preview_archive(client, versions=versions_v2, rgb=(160, 120, 120))
    assert prev_v2.status_code == 200, prev_v2.text
    p2 = prev_v2.json()
    assert p2["resolved_material_versions"] == versions_v2

    hexes_v1 = [entry.get("predicted_hex") or entry.get("color") for entry in p1["palette"]]
    hexes_v2 = [entry.get("predicted_hex") or entry.get("color") for entry in p2["palette"]]
    assert hexes_v1 != hexes_v2

    # Generating against the v1 session while requesting v2 must reject stale cache reuse.
    stale_gen = client.post(
        "/api/convert/generate",
        json={
            "session_id": p1["session_id"],
            "params": {
                "lut_name": "material_archive",
                "material_source": "material_archive",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "material_layer_count": 2,
                "material_layer_height_mm": 0.08,
                "selected_material_versions": versions_v2,
                "use_cached_matched_rgb": True,
            },
        },
    )
    assert stale_gen.status_code == 409

    # Without cache reuse, generate re-solves cleanly under v2.
    fresh_gen = client.post(
        "/api/convert/generate",
        json={
            "session_id": p1["session_id"],
            "params": {
                "lut_name": "material_archive",
                "material_source": "material_archive",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "material_layer_count": 2,
                "material_layer_height_mm": 0.08,
                "selected_material_versions": versions_v2,
                "use_cached_matched_rgb": False,
            },
        },
    )
    assert fresh_gen.status_code == 200, fresh_gen.text
    dl = client.get(fresh_gen.json()["download_url"])
    assert dl.status_code == 200


def test_generate_plate_allows_per_object_allocation_and_rejects_mixed_versions(
    version_api_harness,
) -> None:
    client = version_api_harness["client"]
    white_v1_id = version_api_harness["white_v1_id"]
    v1_id = version_api_harness["v1_id"]
    v2_id = version_api_harness["v2_id"]

    versions_v1 = {"BrandA/white": white_v1_id, "BrandA/red": v1_id}
    versions_v2 = {"BrandA/white": white_v1_id, "BrandA/red": v2_id}

    prev_a_v1 = _preview_archive(
        client,
        versions=versions_v1,
        color_allocation_mode="detail_hue_priority",
        color_budget=2,
    )
    prev_b_v1 = _preview_archive(
        client,
        versions=versions_v1,
        color_allocation_mode="gradient_priority",
        color_budget=4,
    )
    prev_b_v2 = _preview_archive(
        client,
        versions=versions_v2,
        color_allocation_mode="gradient_priority",
        color_budget=4,
    )
    assert prev_a_v1.status_code == 200, prev_a_v1.text
    assert prev_b_v1.status_code == 200, prev_b_v1.text
    assert prev_b_v2.status_code == 200, prev_b_v2.text

    def _plate_object(name: str, sid: str, x_mm: float, **param_overrides):
        params = {
            "lut_name": "material_archive",
            "material_source": "material_archive",
            "target_width_mm": 40.0,
            "spacer_thick": 0.6,
            "structure_mode": "Single-sided",
            "color_mode": "4-Color (RYBW)",
            "modeling_mode": "high-fidelity",
            "material_layer_count": 2,
            "material_layer_height_mm": 0.08,
            "printer_id": "bambu-h2d",
            "slicer": "BambuStudio",
            "nozzle_size": "0.4",
            "enable_wipe_tower_auto_placement": False,
        }
        params.update(param_overrides)
        return {
            "object_id": name,
            "name": name,
            "session_id": sid,
            "x_mm": x_mm,
            "y_mm": 80.0,
            "width_mm": 40.0,
            "height_mm": 40.0,
            "params": params,
        }

    # Uniform v1 with distinct per-object color_allocation_mode & color_budget succeeds.
    uniform_v1_resp = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                _plate_object(
                    "obj-a",
                    prev_a_v1.json()["session_id"],
                    80.0,
                    color_allocation_mode="detail_hue_priority",
                    color_budget=2,
                    selected_material_versions=versions_v1,
                ),
                _plate_object(
                    "obj-b",
                    prev_b_v1.json()["session_id"],
                    180.0,
                    color_allocation_mode="gradient_priority",
                    color_budget=4,
                    selected_material_versions=versions_v1,
                ),
            ],
        },
    )
    assert uniform_v1_resp.status_code == 200, uniform_v1_resp.text
    assert client.get(uniform_v1_resp.json()["download_url"]).status_code == 200

    # Mixed explicit versions (v1 + v2) on the same plate must return HTTP 422.
    mixed_explicit_resp = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                _plate_object(
                    "obj-a",
                    prev_a_v1.json()["session_id"],
                    80.0,
                    selected_material_versions=versions_v1,
                ),
                _plate_object(
                    "obj-b",
                    prev_b_v2.json()["session_id"],
                    180.0,
                    selected_material_versions=versions_v2,
                ),
            ],
        },
    )
    assert mixed_explicit_resp.status_code == 422

    # Mixed session-inherited versions (omitted on request) must also return HTTP 422.
    mixed_inherited_resp = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                _plate_object("obj-a", prev_a_v1.json()["session_id"], 80.0),
                _plate_object("obj-b", prev_b_v2.json()["session_id"], 180.0),
            ],
        },
    )
    assert mixed_inherited_resp.status_code == 422


def test_pinned_material_snapshot_fallback_when_version_missing_on_disk(
    version_api_harness,
) -> None:
    client = version_api_harness["client"]
    materials_dir = version_api_harness["materials_dir"]
    white_v1_id = version_api_harness["white_v1_id"]
    v2_id = version_api_harness["v2_id"]

    v2_file = materials_dir / "BrandA/red" / "versions" / f"{v2_id}.json"
    v2_record = json.loads(v2_file.read_text(encoding="utf-8"))
    pinned_snapshot = {
        "BrandA/red": {
            "optical_params": dict(v2_record["optical_params"]),
            "display_rgb": list(v2_record.get("display_rgb") or [20, 180, 210]),
        }
    }

    # Remove v2 JSON on disk and clear memo caches so only the pinned snapshot supplies v2.
    v2_file.unlink()
    mlp.clear_memo_caches()

    versions_v2 = {"BrandA/white": white_v1_id, "BrandA/red": v2_id}

    without_snap = _preview_archive(client, versions=versions_v2)
    assert without_snap.status_code in (422, 500)

    with_snap = _preview_archive(client, versions=versions_v2, snapshots=pinned_snapshot)
    assert with_snap.status_code == 200, with_snap.text
    snap_json = with_snap.json()
    assert snap_json["resolved_material_versions"] == versions_v2

    gen_with_snap = client.post(
        "/api/convert/generate",
        json={
            "session_id": snap_json["session_id"],
            "params": {
                "lut_name": "material_archive",
                "material_source": "material_archive",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "material_layer_count": 2,
                "material_layer_height_mm": 0.08,
                "quantize_colors": 8,
                "selected_material_versions": versions_v2,
                "pinned_material_snapshots": pinned_snapshot,
                "use_cached_matched_rgb": True,
            },
        },
    )
    assert gen_with_snap.status_code == 200, gen_with_snap.text
    assert client.get(gen_with_snap.json()["download_url"]).status_code == 200

    gen_fresh_snap = client.post(
        "/api/convert/generate",
        json={
            "session_id": snap_json["session_id"],
            "params": {
                "lut_name": "material_archive",
                "material_source": "material_archive",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "material_layer_count": 2,
                "material_layer_height_mm": 0.08,
                "quantize_colors": 8,
                "selected_material_versions": versions_v2,
                "pinned_material_snapshots": pinned_snapshot,
                "use_cached_matched_rgb": False,
            },
        },
    )
    assert gen_fresh_snap.status_code == 200, gen_fresh_snap.text
    assert client.get(gen_fresh_snap.json()["download_url"]).status_code == 200


def test_editor_project_binding_persists_allocation_and_version_fields(
    tmp_path: Path,
) -> None:
    img_path = tmp_path / "sample.png"
    img_path.write_bytes(_make_solid_png_bytes((200, 70, 70)))

    matched_rgb = np.full((12, 12, 3), (200, 70, 70), dtype=np.uint8)
    quantized_image = matched_rgb.copy()
    mask_solid = np.ones((12, 12), dtype=bool)
    material_matrix = np.zeros((12, 12, 2), dtype=np.int32)

    session_data = {
        "image_path": str(img_path),
        "source_basename": "sample",
        "lut_path": "__material_archive__",
        "material_source": "material_archive",
        "selected_materials": ["BrandA/white", "BrandA/red"],
        "color_allocation_mode": "gradient_priority",
        "color_budget": 3,
        "selected_material_versions": {"BrandA/white": "v1", "BrandA/red": "v2"},
        "resolved_material_versions": {"BrandA/white": "v1", "BrandA/red": "v2"},
        "preview_cache": {
            "color_mode": "4-Color (RYBW)",
            "modeling_mode": "high-fidelity",
            "quantize_colors": 16,
            "color_layers": 2,
            "layer_height_mm": 0.08,
            "target_width_mm": 40.0,
            "target_w": 12,
            "target_h": 12,
            "matched_rgb": matched_rgb,
            "quantized_image": quantized_image,
            "mask_solid": mask_solid,
            "material_matrix": material_matrix,
        },
    }
    blob = build_editor_project(session_data)
    doc = _read_checkpoint_document(blob)
    assert doc["binding"]["color_allocation_mode"] == "gradient_priority"
    assert doc["binding"]["color_budget"] == 3
    assert doc["binding"]["selected_material_versions"] == {
        "BrandA/white": "v1",
        "BrandA/red": "v2",
    }
    assert doc["binding"]["resolved_material_versions"] == {
        "BrandA/white": "v1",
        "BrandA/red": "v2",
    }

    restored = decode_editor_project(blob, session_data)
    assert restored["preview_cache_arrays"]["matched_rgb"].shape == (12, 12, 3)

    mismatched_session = {
        **session_data,
        "selected_material_versions": {"BrandA/white": "v1", "BrandA/red": "v1"},
        "resolved_material_versions": {"BrandA/white": "v1", "BrandA/red": "v1"},
    }
    with pytest.raises(ValueError):
        decode_editor_project(blob, mismatched_session)

    import gzip

    legacy_doc = json.loads(gzip.decompress(blob).decode("utf-8"))
    for key in (
        "color_allocation_mode",
        "color_budget",
        "selected_material_versions",
        "resolved_material_versions",
    ):
        legacy_doc["binding"].pop(key, None)
    legacy_blob = gzip.compress(
        json.dumps(legacy_doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        mtime=0,
    )
    legacy_default_session = {
        k: v
        for k, v in session_data.items()
        if k
        not in {
            "color_allocation_mode",
            "color_budget",
            "selected_material_versions",
            "resolved_material_versions",
        }
    }
    legacy_restored = decode_editor_project(legacy_blob, legacy_default_session)
    assert legacy_restored["preview_cache_arrays"]["matched_rgb"].shape == (12, 12, 3)
