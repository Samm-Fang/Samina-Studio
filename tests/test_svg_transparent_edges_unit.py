"""Unified Transparent-Edge Dimension Contract tests (SVG + PNG).

Verifies ``case_003_margin_2pct.svg``, ``case_003_margin_15pct.svg``,
``case_004_asymmetric_margin.svg``, plus synthetic PNGs with 2%, 15%, and
asymmetric transparent borders through BOTH:
  - Single ``/api/convert/generate`` -> 3MF readback
  - Whole-plate ``/api/convert/generate-plate`` -> 3MF readback

Asserts:
  1. Zero ``<= 3%`` stretch (2% margin stays 98x98 mm on 100mm canvas)
  2. Zero ``3%`` cliff (2% and 15% scale identically relative to declared canvas)
  3. Zero Y 2x distortion on asymmetric margins (70x60 mm preserved in vector & high-fidelity)
  4. Exact canvas-centered placement on asymmetric borders in generate-plate
"""

from __future__ import annotations

import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest
from PIL import Image

from core.pipeline import s09_export_3mf as s09

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "svg_regression"
CASE_003_2PCT = FIXTURE_DIR / "case_003_margin_2pct.svg"
CASE_003_15PCT = FIXTURE_DIR / "case_003_margin_15pct.svg"
CASE_004_ASYM = FIXTURE_DIR / "case_004_asymmetric_margin.svg"
LUT_PRESET_NAME = "bambulab - bambulab_pla_basic_rybw"

CORE_NS = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
PROD_NS = "{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}"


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


def _extract_world_aabbs(threemf_path: Path) -> list[dict[str, object]]:
    with zipfile.ZipFile(threemf_path) as zf:
        main_root = ET.fromstring(zf.read("3D/3dmodel.model"))
        xml_cache = {"3D/3dmodel.model": main_root}
        resources = {obj.attrib["id"]: obj for obj in main_root.findall(f"./{CORE_NS}resources/{CORE_NS}object")}
        results: list[dict[str, object]] = []

        def collect(model_path: str, obj_elem: ET.Element, local_m: np.ndarray, item_m: np.ndarray, pts_out: list[np.ndarray]) -> None:
            mesh_el = obj_elem.find(f"{CORE_NS}mesh")
            if mesh_el is not None:
                verts_el = mesh_el.find(f"{CORE_NS}vertices")
                if verts_el is not None:
                    raw = [
                        [float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"])]
                        for v in verts_el.findall(f"{CORE_NS}vertex")
                    ]
                    if raw:
                        pts = np.asarray(raw, dtype=np.float64)
                        local_pts = pts @ local_m[:3, :3] + local_m[3, :3]
                        world_pts = local_pts @ item_m[:3, :3] + item_m[3, :3]
                        pts_out.append(world_pts)
            comps_el = obj_elem.find(f"{CORE_NS}components")
            if comps_el is not None:
                for comp in comps_el.findall(f"{CORE_NS}component"):
                    comp_m = _parse_3mf_matrix(comp.attrib.get("transform"))
                    target_path = (comp.attrib.get(f"{PROD_NS}path") or model_path).lstrip("/")
                    if target_path not in xml_cache:
                        xml_cache[target_path] = ET.fromstring(zf.read(target_path))
                    target_root = xml_cache[target_path]
                    target_obj = target_root.find(
                        f"./{CORE_NS}resources/{CORE_NS}object[@id='{comp.attrib['objectid']}']"
                    )
                    if target_obj is not None:
                        collect(target_path, target_obj, comp_m @ local_m, item_m, pts_out)

        for item in main_root.findall(f"./{CORE_NS}build/{CORE_NS}item"):
            pts_out: list[np.ndarray] = []
            collect(
                "3D/3dmodel.model",
                resources[item.attrib["objectid"]],
                np.eye(4, dtype=np.float64),
                _parse_3mf_matrix(item.attrib.get("transform")),
                pts_out,
            )
            stacked = np.vstack(pts_out)
            wmin = stacked.min(axis=0)
            wmax = stacked.max(axis=0)
            results.append(
                {
                    "min": wmin,
                    "max": wmax,
                    "size_xy": (float(wmax[0] - wmin[0]), float(wmax[1] - wmin[1])),
                    "center_xy": (float((wmin[0] + wmax[0]) / 2.0), float((wmin[1] + wmax[1]) / 2.0)),
                }
            )
        return results


def _make_rgba_png(path: Path, box_px: tuple[int, int, int, int], size: int = 200) -> Path:
    arr = np.zeros((size, size, 4), dtype=np.uint8)
    x0, y0, x1, y1 = box_px
    mid_x = (x0 + x1) // 2
    arr[y0:y1, x0:mid_x] = [255, 0, 0, 255]
    arr[y0:y1, mid_x:x1] = [0, 0, 255, 255]
    Image.fromarray(arr, mode="RGBA").save(path)
    return path


@pytest.fixture()
def converter_harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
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
        yield {"client": client, "tmp_path": tmp_path}
    finally:
        store.clear_all()
        registry.clear_all()


def _create_preview_session(
    client,
    file_path: Path,
    *,
    modeling_mode: str,
    target_width_mm: float = 100.0,
) -> str:
    mime = "image/svg+xml" if file_path.suffix.lower() == ".svg" else "image/png"
    with file_path.open("rb") as fh:
        resp = client.post(
            "/api/convert/preview",
            files={"image": (file_path.name, fh, mime)},
            data={
                "source_kind": "legacy_single",
                "lut_name": LUT_PRESET_NAME,
                "target_width_mm": str(target_width_mm),
                "color_mode": "4-Color (RYBW)",
                "modeling_mode": modeling_mode,
                "enable_cleanup": "false",
            },
        )
    assert resp.status_code == 200, resp.text
    return resp.json()["session_id"]


def _base_generate_params(target_width_mm: float, modeling_mode: str) -> dict:
    return {
        "lut_name": LUT_PRESET_NAME,
        "target_width_mm": target_width_mm,
        "spacer_thick": 0.60,
        "structure_mode": "Single-sided",
        "color_mode": "4-Color (RYBW)",
        "modeling_mode": modeling_mode,
        "layer_height_mm": 0.08,
        "printer_id": "bambu-h2d",
        "slicer": "BambuStudio",
        "nozzle_size": "0.4",
        "enable_wipe_tower_auto_placement": False,
    }


@pytest.mark.parametrize(
    ("kind", "modeling_mode", "expected_size_mm", "tol_mm"),
    [
        ("svg_2pct", "vector", (98.0, 98.0), 0.05),
        ("svg_15pct", "vector", (70.0, 70.0), 0.05),
        ("svg_asym", "vector", (70.0, 60.0), 0.05),
        ("svg_asym", "high-fidelity", (70.0, 60.0), 0.50),
        ("png_2pct", "high-fidelity", (98.0, 98.0), 0.50),
        ("png_15pct", "high-fidelity", (70.0, 70.0), 0.50),
        ("png_asym", "high-fidelity", (70.0, 60.0), 0.50),
    ],
)
def test_single_generate_preserves_exact_transparent_edge_dimensions(
    converter_harness,
    kind: str,
    modeling_mode: str,
    expected_size_mm: tuple[float, float],
    tol_mm: float,
) -> None:
    client = converter_harness["client"]
    tmp_path: Path = converter_harness["tmp_path"]

    if kind == "svg_2pct":
        asset = CASE_003_2PCT
    elif kind == "svg_15pct":
        asset = CASE_003_15PCT
    elif kind == "svg_asym":
        asset = CASE_004_ASYM
    elif kind == "png_2pct":
        asset = _make_rgba_png(tmp_path / "png_2pct.png", (2, 2, 198, 198))
    elif kind == "png_15pct":
        asset = _make_rgba_png(tmp_path / "png_15pct.png", (30, 30, 170, 170))
    else:
        asset = _make_rgba_png(tmp_path / "png_asym.png", (40, 20, 180, 140))

    sid = _create_preview_session(client, asset, modeling_mode=modeling_mode, target_width_mm=100.0)
    resp = client.post(
        "/api/convert/generate",
        json={"session_id": sid, "params": _base_generate_params(100.0, modeling_mode)},
    )
    assert resp.status_code == 200, resp.text
    dl = client.get(resp.json()["download_url"])
    assert dl.status_code == 200
    threemf_path = tmp_path / f"single_{kind}_{modeling_mode}.3mf"
    threemf_path.write_bytes(dl.content)

    aabbs = _extract_world_aabbs(threemf_path)
    assert len(aabbs) == 1
    w, h = aabbs[0]["size_xy"]  # type: ignore[misc]
    assert w == pytest.approx(expected_size_mm[0], abs=tol_mm)
    assert h == pytest.approx(expected_size_mm[1], abs=tol_mm)
    if kind.endswith("2pct"):
        assert w < 99.0 and h < 99.0, "2% margin must NOT be stretched to 100% canvas"


@pytest.mark.parametrize(
    ("kind", "modeling_mode", "expected_size_mm", "expected_offset_xy", "tol_mm"),
    [
        ("svg_2pct", "vector", (98.0, 98.0), (0.0, 0.0), 0.05),
        ("svg_15pct", "vector", (70.0, 70.0), (0.0, 0.0), 0.05),
        ("svg_asym", "vector", (70.0, 60.0), (-5.0, 10.0), 0.05),
        ("svg_asym", "high-fidelity", (70.0, 60.0), (-5.0, 10.0), 0.50),
        ("png_2pct", "high-fidelity", (98.0, 98.0), (0.0, 0.0), 0.50),
        ("png_15pct", "high-fidelity", (70.0, 70.0), (0.0, 0.0), 0.50),
        ("png_asym", "high-fidelity", (70.0, 60.0), (-5.0, 10.0), 0.50),
    ],
)
def test_generate_plate_preserves_transparent_margins_and_canvas_centering(
    converter_harness,
    kind: str,
    modeling_mode: str,
    expected_size_mm: tuple[float, float],
    expected_offset_xy: tuple[float, float],
    tol_mm: float,
) -> None:
    client = converter_harness["client"]
    tmp_path: Path = converter_harness["tmp_path"]

    if kind == "svg_2pct":
        asset = CASE_003_2PCT
    elif kind == "svg_15pct":
        asset = CASE_003_15PCT
    elif kind == "svg_asym":
        asset = CASE_004_ASYM
    elif kind == "png_2pct":
        asset = _make_rgba_png(tmp_path / "plate_png_2pct.png", (2, 2, 198, 198))
    elif kind == "png_15pct":
        asset = _make_rgba_png(tmp_path / "plate_png_15pct.png", (30, 30, 170, 170))
    else:
        asset = _make_rgba_png(tmp_path / "plate_png_asym.png", (40, 20, 180, 140))

    sid = _create_preview_session(client, asset, modeling_mode=modeling_mode, target_width_mm=100.0)
    plate_x, plate_y = 150.0, 140.0
    resp = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": f"obj-{kind}",
                    "name": kind,
                    "session_id": sid,
                    "x_mm": plate_x,
                    "y_mm": plate_y,
                    "width_mm": 100.0,
                    "height_mm": 100.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(100.0, modeling_mode),
                }
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    dl = client.get(resp.json()["download_url"])
    assert dl.status_code == 200
    threemf_path = tmp_path / f"plate_{kind}_{modeling_mode}.3mf"
    threemf_path.write_bytes(dl.content)

    aabbs = _extract_world_aabbs(threemf_path)
    assert len(aabbs) == 1
    w, h = aabbs[0]["size_xy"]  # type: ignore[misc]
    cx, cy = aabbs[0]["center_xy"]  # type: ignore[misc]
    assert w == pytest.approx(expected_size_mm[0], abs=tol_mm)
    assert h == pytest.approx(expected_size_mm[1], abs=tol_mm)
    # In single-sided face-down coordinates, canvas center (plate_x, plate_y) places
    # asymmetric content center at (plate_x - dx_img, plate_y - dy_img).
    assert cx == pytest.approx(plate_x + expected_offset_xy[0], abs=tol_mm)
    assert cy == pytest.approx(plate_y + expected_offset_xy[1], abs=tol_mm)


def test_generate_plate_asymmetric_margin_rotated_and_scaled(converter_harness) -> None:
    """Scaled + 90deg rotated asymmetric object stays canvas-centered."""
    client = converter_harness["client"]
    tmp_path: Path = converter_harness["tmp_path"]

    sid = _create_preview_session(client, CASE_004_ASYM, modeling_mode="vector", target_width_mm=100.0)
    plate_x, plate_y = 160.0, 150.0
    # 0.5x canvas scale (50x50 mm) + 90deg CCW rotation:
    # content 70x60 -> 35x30 -> rotated 30x35; offset (-5, +10)*0.5=(-2.5, +5) -> rotated (-5, -2.5).
    resp = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "obj-asym-rot",
                    "name": "asym_rot",
                    "session_id": sid,
                    "x_mm": plate_x,
                    "y_mm": plate_y,
                    "width_mm": 50.0,
                    "height_mm": 50.0,
                    "rotation_deg": 90.0,
                    "params": _base_generate_params(50.0, "vector"),
                }
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    dl = client.get(resp.json()["download_url"])
    assert dl.status_code == 200
    threemf_path = tmp_path / "plate_asym_rot90.3mf"
    threemf_path.write_bytes(dl.content)

    aabbs = _extract_world_aabbs(threemf_path)
    assert len(aabbs) == 1
    w, h = aabbs[0]["size_xy"]  # type: ignore[misc]
    cx, cy = aabbs[0]["center_xy"]  # type: ignore[misc]
    assert w == pytest.approx(30.0, abs=0.05)
    assert h == pytest.approx(35.0, abs=0.05)
    assert cx == pytest.approx(plate_x - 5.0, abs=0.05)
    assert cy == pytest.approx(plate_y - 2.5, abs=0.05)
