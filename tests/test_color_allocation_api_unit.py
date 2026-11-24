"""API and worker unit tests for P06 dual color allocation modes and budget diagnostics."""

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
from api.file_registry import FileRegistry
from api.routers.converter import preview as preview_router
from api.session_store import SessionStore
from api.worker_pool import WorkerPoolManager
from config import LUTMetadata, PaletteEntry
from core.pipeline import s09_export_3mf as s09
from utils.lut_manager import LUTManager


def _write_test_rybw_lut(path: Path) -> str:
    """Create a minimal RYBW LUT with multiple reachable distinct colors."""
    rgb = np.asarray(
        [
            [255, 255, 255],
            [255, 0, 0],
            [255, 255, 0],
            [0, 0, 255],
            [255, 128, 0],
            [0, 180, 70],
            [140, 0, 200],
            [120, 120, 120],
        ],
        dtype=np.uint8,
    )
    stacks = np.asarray(
        [
            [0, 0, 0, 0],
            [1, 1, 1, 1],
            [2, 2, 2, 2],
            [3, 3, 3, 3],
            [1, 2, 1, 2],
            [2, 3, 2, 3],
            [1, 3, 1, 3],
            [0, 1, 2, 3],
        ],
        dtype=np.int32,
    )
    LUTManager.save_npz_with_metadata(
        str(path),
        rgb,
        stacks,
        LUTMetadata(
            color_mode="4-Color (RYBW)",
            palette=[
                PaletteEntry(color=name, material="PLA")
                for name in ("White", "Red", "Yellow", "Blue")
            ],
        ),
    )
    return str(path)


def _make_four_quadrant_png_bytes() -> bytes:
    """Return a 16x16 PNG with 4 distinct chromatic regions."""
    arr = np.zeros((16, 16, 3), dtype=np.uint8)
    arr[:8, :8] = (255, 0, 0)
    arr[:8, 8:] = (255, 255, 0)
    arr[8:, :8] = (0, 0, 255)
    arr[8:, 8:] = (0, 180, 70)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture()
def allocation_api_harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isolated TestClient executing preview/generate workers in-process."""
    models_dir = tmp_path / "models"
    output_dir = tmp_path / "output"
    luts_dir = tmp_path / "luts"
    models_dir.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)
    luts_dir.mkdir(parents=True, exist_ok=True)

    lut_file = luts_dir / "test_rybw.npz"
    _write_test_rybw_lut(lut_file)

    monkeypatch.setattr(s09, "MODELS_DIR", str(models_dir))
    monkeypatch.setattr(preview_router, "OUTPUT_DIR", str(output_dir))
    monkeypatch.setattr(preview_router, "generate_segmented_glb", lambda *a, **kw: None)
    monkeypatch.setattr(
        LUTManager,
        "resolve_source_selection",
        staticmethod(lambda **kwargs: (str(lut_file), "test_rybw")),
    )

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
            "recorded_calls": recorded_calls,
            "tmp_path": tmp_path,
        }
    finally:
        store.clear_all()
        registry.clear_all()


def _post_preview(
    client: TestClient,
    *,
    color_allocation_mode: str = "detail_hue_priority",
    color_budget: int | None = None,
    quantize_colors: int = 4,
):
    data: dict[str, str] = {
        "lut_name": "test_rybw",
        "target_width_mm": "40",
        "color_mode": "4-Color (RYBW)",
        "modeling_mode": "high-fidelity",
        "color_layers": "4",
        "layer_height_mm": "0.08",
        "quantize_colors": str(quantize_colors),
        "color_allocation_mode": color_allocation_mode,
    }
    if color_budget is not None:
        data["color_budget"] = str(color_budget)
    return client.post(
        "/api/convert/preview",
        data=data,
        files={"image": ("quad.png", _make_four_quadrant_png_bytes(), "image/png")},
    )


def test_preview_dual_modes_and_tight_budget_diagnostics(allocation_api_harness) -> None:
    client = allocation_api_harness["client"]

    resp_detail = _post_preview(
        client,
        color_allocation_mode="detail_hue_priority",
        color_budget=2,
        quantize_colors=4,
    )
    assert resp_detail.status_code == 200, resp_detail.text
    detail_json = resp_detail.json()

    diag = detail_json["color_allocation_diagnostics"]
    assert diag is not None
    assert diag["mode"] == "detail_hue_priority"
    assert diag["color_budget"] == 2
    assert diag["distinct_output_recipes"] <= 2
    assert diag["budget_shortage"] is True
    assert len(diag["budget_conflict_regions"]) >= 1
    assert len(diag["remediation_hints"]) >= 1

    palette = detail_json["palette"]
    assert len(palette) >= 1
    first_entry = palette[0]
    for field_name in ("source_hex", "target_hex", "predicted_hex", "delta_e00", "recipe_id"):
        assert first_entry.get(field_name) is not None

    resp_grad = _post_preview(
        client,
        color_allocation_mode="gradient_priority",
        color_budget=2,
        quantize_colors=4,
    )
    assert resp_grad.status_code == 200, resp_grad.text
    grad_diag = resp_grad.json()["color_allocation_diagnostics"]
    assert grad_diag is not None
    assert grad_diag["mode"] == "gradient_priority"
    assert grad_diag["color_budget"] == 2
    assert grad_diag["distinct_output_recipes"] <= 2


def test_preview_and_generate_reject_invalid_budget_and_mode_422(allocation_api_harness) -> None:
    client = allocation_api_harness["client"]

    bad_budget = _post_preview(client, color_budget=0)
    assert bad_budget.status_code == 422

    bad_mode = _post_preview(client, color_allocation_mode="unknown_mode")
    assert bad_mode.status_code == 422

    good_preview = _post_preview(client, color_allocation_mode="detail_hue_priority", color_budget=4)
    assert good_preview.status_code == 200, good_preview.text
    sid = good_preview.json()["session_id"]

    gen_bad_budget = client.post(
        "/api/convert/generate",
        json={
            "session_id": sid,
            "params": {
                "lut_name": "test_rybw",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "color_layers": 4,
                "layer_height_mm": 0.08,
                "color_budget": 0,
            },
        },
    )
    assert gen_bad_budget.status_code == 422

    gen_bad_mode = client.post(
        "/api/convert/generate",
        json={
            "session_id": sid,
            "params": {
                "lut_name": "test_rybw",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "color_layers": 4,
                "layer_height_mm": 0.08,
                "color_allocation_mode": "invalid_mode",
            },
        },
    )
    assert gen_bad_mode.status_code == 422


def test_generate_forwards_allocation_settings_and_invalidates_stale_cache(
    allocation_api_harness,
) -> None:
    client = allocation_api_harness["client"]
    recorded_calls = allocation_api_harness["recorded_calls"]

    preview_resp = _post_preview(
        client,
        color_allocation_mode="detail_hue_priority",
        color_budget=2,
        quantize_colors=8,
    )
    assert preview_resp.status_code == 200, preview_resp.text
    sid = preview_resp.json()["session_id"]

    # Omitting color_allocation_mode / color_budget inherits preview settings.
    gen_inherited = client.post(
        "/api/convert/generate",
        json={
            "session_id": sid,
            "params": {
                "lut_name": "test_rybw",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "color_layers": 4,
                "layer_height_mm": 0.08,
                "quantize_colors": 8,
                "use_cached_matched_rgb": True,
            },
        },
    )
    assert gen_inherited.status_code == 200, gen_inherited.text
    dl = client.get(gen_inherited.json()["download_url"])
    assert dl.status_code == 200
    last_worker_params = recorded_calls[-1][1][2]
    assert last_worker_params["color_allocation_mode"] == "detail_hue_priority"
    assert last_worker_params["color_budget"] == 2

    # Changing color_budget with use_cached_matched_rgb=True invalidates stale cache (HTTP 409).
    stale_cache_resp = client.post(
        "/api/convert/generate",
        json={
            "session_id": sid,
            "params": {
                "lut_name": "test_rybw",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "color_layers": 4,
                "layer_height_mm": 0.08,
                "quantize_colors": 8,
                "color_allocation_mode": "gradient_priority",
                "color_budget": 4,
                "use_cached_matched_rgb": True,
            },
        },
    )
    assert stale_cache_resp.status_code == 409

    # Explicit new allocation mode/budget without cache reuse forwards updated params cleanly.
    fresh_gen_resp = client.post(
        "/api/convert/generate",
        json={
            "session_id": sid,
            "params": {
                "lut_name": "test_rybw",
                "target_width_mm": 40.0,
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": "high-fidelity",
                "color_layers": 4,
                "layer_height_mm": 0.08,
                "quantize_colors": 8,
                "color_allocation_mode": "gradient_priority",
                "color_budget": 4,
                "use_cached_matched_rgb": False,
            },
        },
    )
    assert fresh_gen_resp.status_code == 200, fresh_gen_resp.text
    updated_params = recorded_calls[-1][1][2]
    assert updated_params["color_allocation_mode"] == "gradient_priority"
    assert updated_params["color_budget"] == 4
    assert updated_params["matched_rgb_path"] is None
