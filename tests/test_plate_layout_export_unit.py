"""Layout export preserves absolute build transforms through real native 3MFs."""

from dataclasses import replace
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import pytest
import trimesh

from core import wipe_tower_placement as tower
from utils import merged_bambu_3mf_writer as merged
from utils.bambu_3mf_writer import read_wipe_tower_placement_warnings
from utils.fatcat_metadata import read_source_metadata, select_metadata_target
from utils.slicer_3mf_writer import export_scene_with_slicer_metadata


# First source bbox: [2,4,1]..[12,10,5], local XY centre [7,7].
# Layout centre [75,60] => translation [68,53], Z translation -1 grounds it.
# Second bbox: [-8,3,2]..[-2,7,4], local centre [-5,5]. Its scaled 90-degree
# rotation sends that centre to [-2.5,-10]; [182.5,150] puts it at [180,140].
LAYOUT_TRANSFORMS = (
    (1, 0, 0, 0, 1, 0, 0, 0, 1, 68, 53, -1),
    (0, 2, 0, -.5, 0, 0, 0, 0, 1, 182.5, 150, -2),
)


def _make_sources(directory: Path, printer_id: str):
    target = select_metadata_target(
        slicer="BambuStudio", printer_id=printer_id, nozzle_size="0.4",
        device_profile_id=None, build_plate_id=None,
    )
    sources = [
        ((10, 6, 4), (7, 7, 3), "Bambu PLA Black", (16, 16, 16, 255)),
        ((6, 4, 2), (-5, 5, 3), "Bambu PLA White", (245, 245, 245, 255)),
    ]
    items = []
    for index, (extents, centre, name, color) in enumerate(sources):
        mesh = trimesh.creation.box(extents=extents)
        mesh.apply_translation(centre)
        mesh.metadata["bambu_material_name"] = name
        scene = trimesh.Scene()
        scene.add_geometry(mesh, geom_name=name)
        path = directory / f"source-{index}.3mf"
        export_scene_with_slicer_metadata(
            scene=scene, output_path=str(path), slot_names=[name], preview_colors={name: color},
            settings={}, color_mode="4-Color", printer_id=printer_id, slicer="BambuStudio",
            enable_base_layer_height_modifier=False, enable_wipe_tower_auto_placement=False,
        )
        source_slots = read_source_metadata(path, target=target)["slots"]
        assert len(source_slots) == 1
        slots = (replace(merged.MaterialSlot(**source_slots[0]), slot_id=index, source_slot_index=0),)
        # These batch minima deliberately differ from layout's absolute transform.
        items.append(merged.MergedItem(f"layout-object-{index}", path, slots, 2, 3))
    return items, target, printer_id


@pytest.fixture(scope="module")
def real_layout_sources(tmp_path_factory):
    return _make_sources(tmp_path_factory.mktemp("layout-sources"), "bambu-h2d")


def _write_layout(sources, output_path: Path, transforms, *, enabled: bool) -> None:
    items, target, printer_id = sources
    merged.MergedSlicer3MFWriter().write_layout(
        items, output_path, build_transforms=transforms, overview_png_bytes=None,
        metadata_target=target, printer_id=printer_id, nozzle_size="0.4",
        device_profile_id=None, build_plate_id=None, enable_wipe_tower_auto_placement=enabled,
    )


def _read_build_transforms(path: Path) -> np.ndarray:
    with zipfile.ZipFile(path) as package:
        root = ET.fromstring(package.read("3D/3dmodel.model"))
    namespace = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
    items = root.findall("./m:build/m:item", namespace)
    assert len(items) == 2
    assert all(item.attrib.get("printable") == "1" for item in items)
    return np.array([[float(value) for value in item.attrib["transform"].split()] for item in items])


@pytest.mark.parametrize("enabled", [True, False])
def test_real_layout_export_preserves_all_twelve_absolute_transform_values(
    real_layout_sources, tmp_path, monkeypatch, enabled,
) -> None:
    requests = []
    solve = tower.solve_wipe_tower_placement

    def record_request(request):
        requests.append(request)
        return solve(request)

    monkeypatch.setattr(tower, "solve_wipe_tower_placement", record_request)
    transforms = [list(transform) for transform in LAYOUT_TRANSFORMS]
    output = tmp_path / "layout.3mf"
    _write_layout(real_layout_sources, output, transforms, enabled=enabled)

    np.testing.assert_allclose(_read_build_transforms(output), LAYOUT_TRANSFORMS, rtol=0, atol=1e-9)
    assert transforms == [list(transform) for transform in LAYOUT_TRANSFORMS]
    if enabled:
        assert len(requests) == 1
        assert requests[0].model_translation_locked is True
        # Hand-calculated bounds: first [70,57]..[80,63], second [179,134]..[181,146].
        bounds = requests[0].model_bounds
        assert (bounds.left, bounds.bottom, bounds.right, bounds.top) == pytest.approx((70, 57, 181, 146))
        assert requests[0].model_height == pytest.approx(4)
        assert requests[0].material_count == 2
    else:
        assert requests == []


def test_layout_rejects_a_tower_result_that_would_translate_objects(
    real_layout_sources, tmp_path, monkeypatch,
) -> None:
    solve = tower.solve_wipe_tower_placement

    def move_group(request):
        return replace(
            solve(request), model_translation=(3.0, -4.0),
            requires_manual_adjustment=False, model_brim_requires_review=False,
        )

    monkeypatch.setattr(tower, "solve_wipe_tower_placement", move_group)
    output = tmp_path / "must-not-move.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)(translat|locked|layout)"):
        _write_layout(real_layout_sources, output, LAYOUT_TRANSFORMS, enabled=True)
    assert not output.exists()


def test_real_no_room_for_tower_keeps_layout_and_manual_warning(tmp_path) -> None:
    sources = _make_sources(tmp_path, "bambu-a1-mini")
    # Union bbox [.5,.5]..[179.5,179.5] leaves no tower strip on the 180 mm bed.
    transforms = [
        [1, 0, 0, 0, 1, 0, 0, 0, 1, -1.5, -3.5, -1],
        [0, 2, 0, -.5, 0, 0, 0, 0, 1, 181, 183.5, -2],
    ]
    output = tmp_path / "manual-tower-layout.3mf"
    _write_layout(sources, output, transforms, enabled=True)

    np.testing.assert_allclose(_read_build_transforms(output), transforms, rtol=0, atol=1e-9)
    assert read_wipe_tower_placement_warnings(output) == [tower.WIPE_TOWER_MANUAL_WARNING_CODE]
    with zipfile.ZipFile(output) as package:
        placement = json.loads(package.read("Metadata/lumina_wipe_tower_placement.json"))
    assert placement["requires_manual_adjustment"] is True
    assert placement["placement_applied"] is False
    assert placement["adapted"] is False


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("index", range(12))
def test_every_transform_component_must_be_finite_even_when_tower_is_disabled(
    real_layout_sources, tmp_path, enabled, index,
) -> None:
    transforms = [list(transform) for transform in LAYOUT_TRANSFORMS]
    transforms[1][index] = float("nan")
    output = tmp_path / "invalid-transform.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)transform"):
        _write_layout(real_layout_sources, output, transforms, enabled=enabled)
    assert not output.exists()


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("invalid", [
    list(LAYOUT_TRANSFORMS[0])[:-1], list(LAYOUT_TRANSFORMS[0]) + [0],
    [float("inf"), *LAYOUT_TRANSFORMS[0][1:]],
    [*LAYOUT_TRANSFORMS[0][:-1], float("-inf")],
])
def test_wrong_shape_or_infinite_transform_never_writes_a_package(
    real_layout_sources, tmp_path, enabled, invalid,
) -> None:
    output = tmp_path / "invalid-shape.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)transform"):
        _write_layout(real_layout_sources, output, [invalid, LAYOUT_TRANSFORMS[1]], enabled=enabled)
    assert not output.exists()


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("count", [0, 1, 3])
def test_transform_count_must_match_the_object_count(real_layout_sources, tmp_path, enabled, count) -> None:
    output = tmp_path / "wrong-count.3mf"
    with pytest.raises(merged.MergedWriteError, match="(?i)(transform|count|length)"):
        _write_layout(real_layout_sources, output, [LAYOUT_TRANSFORMS[0]] * count, enabled=enabled)
    assert not output.exists()


# ---------------------------------------------------------------------------
# Centered layout transform math & POST /api/convert/generate-plate E2E tests
# ---------------------------------------------------------------------------


def _transform_aabb(
    bounds_xyz: tuple[float, float, float, float, float, float],
    transform_12: tuple[float, ...] | list[float],
) -> tuple[np.ndarray, np.ndarray]:
    """Apply a 12-element 3MF row-vector affine matrix to a local XYZ box."""
    min_x, max_x, min_y, max_y, min_z, max_z = bounds_xyz
    corners = np.asarray(
        [
            (x, y, z)
            for x in (min_x, max_x)
            for y in (min_y, max_y)
            for z in (min_z, max_z)
        ],
        dtype=np.float64,
    )
    matrix = np.asarray(transform_12, dtype=np.float64)
    world = corners @ matrix[:9].reshape(3, 3) + matrix[9:12]
    return world.min(axis=0), world.max(axis=0)


@pytest.mark.parametrize("rotation_deg", [0.0, 90.0, 180.0, 270.0, 30.0])
def test_centered_layout_transform_aligns_bitmap_and_mirrored_svg_bounds(
    rotation_deg: float,
) -> None:
    """Bitmap [0,40]x[0,20] and mirrored SVG [-40,0]x[-20,0] share world AABB."""
    bitmap_bounds = (0.0, 40.0, 0.0, 20.0, 0.5, 2.5)
    svg_bounds = (-40.0, 0.0, -20.0, 0.0, -0.4, 1.6)
    x_mm, y_mm = 125.0, 95.0

    t_bmp = merged.build_centered_layout_transform(
        min_x=bitmap_bounds[0],
        max_x=bitmap_bounds[1],
        min_y=bitmap_bounds[2],
        max_y=bitmap_bounds[3],
        min_z=bitmap_bounds[4],
        x_mm=x_mm,
        y_mm=y_mm,
        rotation_deg=rotation_deg,
    )
    t_svg = merged.build_centered_layout_transform(
        min_x=svg_bounds[0],
        max_x=svg_bounds[1],
        min_y=svg_bounds[2],
        max_y=svg_bounds[3],
        min_z=svg_bounds[4],
        x_mm=x_mm,
        y_mm=y_mm,
        rotation_deg=rotation_deg,
    )

    assert t_bmp[11] == pytest.approx(-bitmap_bounds[4], abs=1e-12)
    assert t_svg[11] == pytest.approx(-svg_bounds[4], abs=1e-12)

    bmp_min, bmp_max = _transform_aabb(bitmap_bounds, t_bmp)
    svg_min, svg_max = _transform_aabb(svg_bounds, t_svg)

    np.testing.assert_allclose(bmp_min, svg_min, rtol=0, atol=1e-12)
    np.testing.assert_allclose(bmp_max, svg_max, rtol=0, atol=1e-12)
    assert bmp_min[2] == pytest.approx(0.0, abs=1e-12)
    assert svg_min[2] == pytest.approx(0.0, abs=1e-12)
    assert (bmp_min[0] + bmp_max[0]) / 2.0 == pytest.approx(x_mm, abs=1e-12)
    assert (bmp_min[1] + bmp_max[1]) / 2.0 == pytest.approx(y_mm, abs=1e-12)

    if rotation_deg in {0.0, 90.0, 180.0, 270.0}:
        for transform in (t_bmp, t_svg):
            for coeff in transform[:9]:
                assert coeff in (0.0, 1.0, -1.0)
        if rotation_deg in {0.0, 180.0}:
            np.testing.assert_allclose(bmp_min[:2], [105.0, 85.0], rtol=0, atol=1e-12)
            np.testing.assert_allclose(bmp_max[:2], [145.0, 105.0], rtol=0, atol=1e-12)
        else:
            np.testing.assert_allclose(bmp_min[:2], [115.0, 75.0], rtol=0, atol=1e-12)
            np.testing.assert_allclose(bmp_max[:2], [135.0, 115.0], rtol=0, atol=1e-12)


@pytest.mark.parametrize(
    "bad_kwargs",
    [
        {"min_x": 10.0, "max_x": 10.0, "min_y": 0.0, "max_y": 20.0, "min_z": 0.0, "x_mm": 50.0, "y_mm": 50.0},
        {"min_x": 0.0, "max_x": 20.0, "min_y": 5.0, "max_y": 2.0, "min_z": 0.0, "x_mm": 50.0, "y_mm": 50.0},
        {"min_x": 0.0, "max_x": 20.0, "min_y": 0.0, "max_y": 20.0, "min_z": float("nan"), "x_mm": 50.0, "y_mm": 50.0},
    ],
)
def test_centered_layout_transform_rejects_invalid_bounds(bad_kwargs: dict) -> None:
    with pytest.raises(merged.MergedWriteError):
        merged.build_centered_layout_transform(**bad_kwargs)


def _write_test_rybw_lut(path: Path) -> str:
    from config import LUTMetadata, PaletteEntry
    from utils.lut_manager import LUTManager

    rgb = np.asarray(
        [
            [255, 255, 255],
            [255, 0, 0],
            [255, 255, 0],
            [0, 0, 255],
        ],
        dtype=np.uint8,
    )
    stacks = np.asarray([[0, 0], [1, 1], [2, 2], [3, 3]], dtype=np.int32)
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


def _seed_plate_object_session(
    store,
    tmp_path: Path,
    *,
    name: str,
    size_px: tuple[int, int],
    color_rgb: tuple[int, int, int],
    lut_path: str,
    target_width_mm: float,
    material_source: str = "lut",
    selected_materials: list[str] | None = None,
) -> str:
    from PIL import Image

    image_path = tmp_path / f"{name}.png"
    Image.new("RGB", size_px, color_rgb).save(image_path)
    sid = store.create()
    store.put(sid, "image_path", str(image_path))
    store.put(sid, "source_basename", name)
    store.put(sid, "lut_path", lut_path)
    store.put(sid, "material_source", material_source)
    if selected_materials is not None:
        store.put(sid, "selected_materials", selected_materials)
    store.put(sid, "replacement_regions", [])
    store.put(sid, "free_color_set", set())
    store.put(
        sid,
        "preview_cache",
        {
            "target_w": size_px[0],
            "target_h": size_px[1],
            "target_width_mm": target_width_mm,
        },
    )
    return sid


def _base_generate_params(target_width_mm: float, **overrides) -> dict:
    params = {
        "lut_name": "test_lut",
        "target_width_mm": target_width_mm,
        "spacer_thick": 0.60,
        "structure_mode": "Single-sided",
        "color_mode": "4-Color (RYBW)",
        "modeling_mode": "high-fidelity",
        "color_layers": 2,
        "layer_height_mm": 0.08,
        "printer_id": "bambu-h2d",
        "slicer": "BambuStudio",
        "nozzle_size": "0.4",
        "enable_wipe_tower_auto_placement": False,
    }
    params.update(overrides)
    return params


def test_raster_and_native_svg_share_source_npy_material_slots(plate_route_harness) -> None:
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path = plate_route_harness["tmp_path"]
    lut_path = Path(__file__).resolve().parents[1] / "lut-preset/bambulab/bambulab_pla_basic_rybw.npy"
    sessions = [
        _seed_plate_object_session(
            store, tmp_path, name=name, size_px=(8, 4), color_rgb=(255, 0, 0),
            lut_path=str(lut_path), target_width_mm=40.0,
        )
        for name in ("bitmap", "vector")
    ]
    svg_path = tmp_path / "vector.svg"
    svg_path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40">'
        '<path fill="#ff0000" d="M0 0H80V40H0Z"/></svg>',
        encoding="utf-8",
    )
    store.put(sessions[1], "image_path", str(svg_path))
    response = client.post("/api/convert/generate-plate", json={
        "plate_width_mm": 350.0,
        "plate_depth_mm": 320.0,
        "objects": [
            {
                "object_id": mode, "name": mode, "session_id": session,
                "x_mm": x, "y_mm": 55.0, "width_mm": 40.0, "height_mm": 20.0,
                "params": _base_generate_params(40.0, modeling_mode=mode, color_layers=None),
            }
            for session, mode, x in zip(sessions, ("high-fidelity", "vector"), (80.0, 175.0))
        ],
    })
    assert response.status_code == 200, response.text
    download = client.get(response.json()["download_url"])
    assert download.status_code == 200
    package_path = tmp_path / "one-palette.3mf"
    package_path.write_bytes(download.content)
    with zipfile.ZipFile(package_path) as package:
        settings = json.loads(package.read("Metadata/project_settings.config"))
        model = ET.fromstring(package.read("Metadata/model_settings.config"))

    assert settings["filament_colour"] == ["#FFFFFF", "#C12E1F", "#F4EE2A", "#0A2989"]
    slot_maps = [
        json.loads(obj.find('./metadata[@key="lumina_merged_slots_json"]').attrib["value"])
        for obj in model.findall("./object")
    ]
    assert len(slot_maps) == 2
    assert slot_maps[0] == slot_maps[1]


def _extract_merged_plate_world_aabbs(
    threemf_path: Path,
) -> tuple[list[ET.Element], list[ET.Element], list[tuple[np.ndarray, np.ndarray]]]:
    """Unzip a merged 3MF and compute world XYZ AABBs for every <build>/<item>."""
    ns = {
        "m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02",
        "p": "http://schemas.microsoft.com/3dmanufacturing/production/2015/06",
    }
    with zipfile.ZipFile(threemf_path) as package:
        main_root = ET.fromstring(package.read("3D/3dmodel.model"))
        objects = main_root.findall("./m:resources/m:object", ns)
        items = main_root.findall("./m:build/m:item", ns)
        objects_by_id = {obj.attrib["id"]: obj for obj in objects}
        parsed_parts: dict[str, ET.Element] = {}
        aabbs: list[tuple[np.ndarray, np.ndarray]] = []

        for item in items:
            item_matrix = [float(v) for v in item.attrib["transform"].split()]
            assert len(item_matrix) == 12
            obj = objects_by_id[item.attrib["objectid"]]
            components = obj.findall("./m:components/m:component", ns)
            assert components, f"Object {obj.attrib['id']} has no <component> entries"
            world_points: list[np.ndarray] = []
            for comp in components:
                comp_path = (comp.attrib.get(f"{{{ns['p']}}}path") or "/3D/3dmodel.model").lstrip("/")
                if comp_path not in parsed_parts:
                    parsed_parts[comp_path] = ET.fromstring(package.read(comp_path))
                part_root = parsed_parts[comp_path]
                mesh_obj = next(
                    cand
                    for cand in part_root.findall("./m:resources/m:object", ns)
                    if cand.attrib["id"] == comp.attrib["objectid"]
                )
                verts = np.asarray(
                    [
                        (float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"]))
                        for v in mesh_obj.findall("./m:mesh/m:vertices/m:vertex", ns)
                    ],
                    dtype=np.float64,
                )
                assert verts.size > 0
                comp_str = comp.attrib.get("transform", "").strip()
                if comp_str:
                    c_mat = np.asarray([float(v) for v in comp_str.split()], dtype=np.float64)
                    verts = verts @ c_mat[:9].reshape(3, 3) + c_mat[9:12]
                i_mat = np.asarray(item_matrix, dtype=np.float64)
                verts = verts @ i_mat[:9].reshape(3, 3) + i_mat[9:12]
                world_points.append(verts)
            stacked = np.vstack(world_points)
            aabbs.append((stacked.min(axis=0), stacked.max(axis=0)))
        return objects, items, aabbs


@pytest.fixture()
def plate_route_harness(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Create an isolated FastAPI TestClient running real worker_generate_model in-process."""
    from unittest.mock import MagicMock
    from fastapi.testclient import TestClient

    from api.app import create_app
    from api.dependencies import get_file_registry, get_session_store, get_worker_pool
    from api.file_registry import FileRegistry
    from api.session_store import SessionStore
    from api.worker_pool import WorkerPoolManager
    from core.pipeline import s09_export_3mf as s09

    models_dir = tmp_path / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(s09, "MODELS_DIR", str(models_dir))

    store = SessionStore(ttl=1800)
    registry = FileRegistry()
    pool = MagicMock(spec=WorkerPoolManager)

    async def _run_inprocess_timed(fn, *args, **kwargs):
        return fn(*args, **kwargs), {}

    pool.submit_timed.side_effect = _run_inprocess_timed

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
            "pool": pool,
            "tmp_path": tmp_path,
        }
    finally:
        store.clear_all()
        registry.clear_all()


def test_generate_plate_route_exports_two_independent_objects_and_edits(
    plate_route_harness, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST /api/convert/generate-plate merges 2 distinct objects with exact world AABBs."""
    from core.pipeline import s11_glb_preview
    from utils import merged_bambu_3mf_writer

    parse_source = merged_bambu_3mf_writer._parse_source_assembly
    parsed_paths = []

    def count_source_parse(index, item, **kwargs):
        parsed_paths.append(item.source_3mf_path)
        return parse_source(index, item, **kwargs)

    def unexpected_preview(_ctx):
        pytest.fail("Plate generation should skip S11")

    monkeypatch.setattr(merged_bambu_3mf_writer, "_parse_source_assembly", count_source_parse)
    monkeypatch.setattr(s11_glb_preview, "run", unexpected_preview)
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "plate_lut.npz")

    sid1 = _seed_plate_object_session(
        store,
        tmp_path,
        name="obj_rect",
        size_px=(8, 4),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=40.0,
    )
    sid2 = _seed_plate_object_session(
        store,
        tmp_path,
        name="obj_square",
        size_px=(6, 6),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=30.0,
    )

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "obj-1",
                    "name": "Rect Object",
                    "session_id": sid1,
                    "x_mm": 60.0,
                    "y_mm": 50.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(40.0),
                },
                {
                    "object_id": "obj-2",
                    "name": "Rotated Replaced Object",
                    "session_id": sid2,
                    "x_mm": 150.0,
                    "y_mm": 110.0,
                    "width_mm": 30.0,
                    "height_mm": 30.0,
                    "rotation_deg": 30.0,
                    "params": _base_generate_params(
                        30.0,
                        replacement_regions=[
                            {
                                "quantized_hex": "#ff0000",
                                "matched_hex": "#ff0000",
                                "replacement_hex": "#0000ff",
                            }
                        ],
                    ),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    assert len(parsed_paths) == len(set(parsed_paths)) == 2
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["download_url"].startswith("/api/files/")

    dl_response = client.get(payload["download_url"])
    assert dl_response.status_code == 200
    merged_path = tmp_path / "downloaded_plate.3mf"
    merged_path.write_bytes(dl_response.content)

    objects, items, aabbs = _extract_merged_plate_world_aabbs(merged_path)
    assert len(objects) == 2
    assert len(items) == 2
    assert all("transform" in item.attrib for item in items)

    (min1, max1), (min2, max2) = aabbs
    np.testing.assert_allclose(min1, [40.0, 40.0, 0.0], rtol=0, atol=1e-4)
    np.testing.assert_allclose(max1[:2], [80.0, 60.0], rtol=0, atol=1e-4)

    half_rot = 15.0 * (np.cos(np.radians(30.0)) + np.sin(np.radians(30.0)))
    np.testing.assert_allclose(min2, [150.0 - half_rot, 110.0 - half_rot, 0.0], rtol=0, atol=1e-4)
    np.testing.assert_allclose(max2[:2], [150.0 + half_rot, 110.0 + half_rot], rtol=0, atol=1e-4)

    # Confirm the two world-space XY boxes are strictly disjoint.
    assert max1[0] < min2[0] and max1[1] < min2[1]

    # Verify replacement_regions took effect on object 2 (Blue instead of Red).
    obj2_id = items[1].attrib["objectid"]
    with zipfile.ZipFile(merged_path) as package:
        model_settings = package.read("Metadata/model_settings.config").decode("utf-8")
        project_settings = json.loads(package.read("Metadata/project_settings.config"))
    settings_root = ET.fromstring(model_settings)
    obj2_extruders = {
        int(meta.attrib["value"])
        for meta in settings_root.findall(f"./object[@id='{obj2_id}']/part/metadata[@key='extruder']")
    }
    used_colors = {
        project_settings["filament_colour"][extruder_id - 1].upper()
        for extruder_id in obj2_extruders
    }
    assert "#0A2989" in used_colors
    assert "#C12E1F" not in used_colors


def test_generate_plate_route_forwards_explicit_plate_z_boundaries_um(
    plate_route_harness,
) -> None:
    """Explicit plate_z_boundaries_um drives physical Z vertices and layer_config_ranges.xml."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "zplan_lut.npz")

    sid1 = _seed_plate_object_session(
        store,
        tmp_path,
        name="z_obj1",
        size_px=(6, 4),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=30.0,
    )
    sid2 = _seed_plate_object_session(
        store,
        tmp_path,
        name="z_obj2",
        size_px=(4, 4),
        color_rgb=(0, 0, 255),
        lut_path=lut_path,
        target_width_mm=20.0,
    )

    boundaries = [0, 80, 160, 360, 560, 760]
    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "plate_z_boundaries_um": boundaries,
            "objects": [
                {
                    "object_id": "z-1",
                    "name": "Z Obj 1",
                    "session_id": sid1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 30.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(30.0),
                },
                {
                    "object_id": "z-2",
                    "name": "Z Obj 2",
                    "session_id": sid2,
                    "x_mm": 130.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    dl_response = client.get(response.json()["download_url"])
    assert dl_response.status_code == 200
    merged_path = tmp_path / "zplan_plate.3mf"
    merged_path.write_bytes(dl_response.content)

    ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
    with zipfile.ZipFile(merged_path) as package:
        for name in ("3D/Objects/object_1.model", "3D/Objects/object_2.model"):
            root = ET.fromstring(package.read(name))
            z_values = sorted({round(float(v.attrib["z"]), 6) for v in root.findall(".//m:vertex", ns)})
            assert z_values == [0.0, 0.16, 0.76]
        ranges_root = ET.fromstring(package.read("Metadata/layer_config_ranges.xml"))
        obj_nodes = ranges_root.findall("./object")
        assert len(obj_nodes) == 2
        for obj_node in obj_nodes:
            ranges = sorted(
                (
                    float(item.attrib["min_z"]),
                    float(item.attrib["max_z"]),
                    float(item.find("./option[@opt_key='layer_height']").text),
                )
                for item in obj_node.findall("./range")
                if item.find("./option[@opt_key='layer_height']") is not None
            )
            np.testing.assert_allclose(ranges, [(0.0, 0.16, 0.08), (0.16, 0.76, 0.20)], rtol=0, atol=1e-8)


def test_generate_plate_route_rejects_mismatched_z_plan_and_backing_422(
    plate_route_harness,
) -> None:
    """Conflicting per-object Z boundaries or backing modes return deterministic 422."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "mismatch_lut.npz")

    sid1 = _seed_plate_object_session(
        store, tmp_path, name="m1", size_px=(4, 4), color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=20.0,
    )
    sid2 = _seed_plate_object_session(
        store, tmp_path, name="m2", size_px=(4, 4), color_rgb=(0, 0, 255), lut_path=lut_path, target_width_mm=20.0,
    )

    def _post(plate_z, params1, params2):
        return client.post(
            "/api/convert/generate-plate",
            json={
                "plate_width_mm": 350.0,
                "plate_depth_mm": 320.0,
                "plate_z_boundaries_um": plate_z,
                "objects": [
                    {
                        "object_id": "m-1",
                        "name": "Obj 1",
                        "session_id": sid1,
                        "x_mm": 50.0,
                        "y_mm": 50.0,
                        "width_mm": 20.0,
                        "height_mm": 20.0,
                        "rotation_deg": 0.0,
                        "params": params1,
                    },
                    {
                        "object_id": "m-2",
                        "name": "Obj 2",
                        "session_id": sid2,
                        "x_mm": 120.0,
                        "y_mm": 50.0,
                        "width_mm": 20.0,
                        "height_mm": 20.0,
                        "rotation_deg": 0.0,
                        "params": params2,
                    },
                ],
            },
        )

    res_z = _post(
        [0, 80, 160, 360, 560, 760],
        _base_generate_params(20.0),
        _base_generate_params(20.0, plate_z_boundaries_um=[0, 80, 160, 380, 580, 780]),
    )
    assert res_z.status_code == 422
    assert "plate_z_boundaries_um" in res_z.json()["detail"]

    res_separate = _post(
        None,
        _base_generate_params(20.0, separate_backing=False),
        _base_generate_params(20.0, separate_backing=True),
    )
    assert res_separate.status_code == 422
    assert "separate_backing" in res_separate.json()["detail"]

    res_backing_out = _post(
        None,
        _base_generate_params(20.0, separate_backing=True, backing_output="same_project"),
        _base_generate_params(20.0, separate_backing=True, backing_output="separate_project"),
    )
    assert res_backing_out.status_code == 422
    assert "separate_project" in res_backing_out.json()["detail"]


def test_generate_plate_route_rejects_mismatched_material_source_422(
    plate_route_harness, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mixing 'lut' and 'material_archive' sessions on the same plate returns 422."""
    from api.routers.converter import generate as generate_router

    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    pool = plate_route_harness["pool"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "source_conflict.npz")

    sid_lut = _seed_plate_object_session(
        store,
        tmp_path,
        name="lut_obj",
        size_px=(4, 4),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=20.0,
        material_source="lut",
    )
    sid_archive = _seed_plate_object_session(
        store,
        tmp_path,
        name="archive_obj",
        size_px=(4, 4),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=20.0,
        material_source="material_archive",
        selected_materials=["White", "Red"],
    )
    # Material-archive sessions require cached matched_rgb/mask_solid/material_matrix.
    archive_cache = store.get(sid_archive)["preview_cache"]
    archive_cache["matched_rgb"] = np.full((4, 4, 3), 255, dtype=np.uint8)
    archive_cache["mask_solid"] = np.ones((4, 4), dtype=bool)
    archive_cache["material_matrix"] = np.zeros((4, 4, 2), dtype=np.int16)

    monkeypatch.setattr(generate_router, "require_material_selection", lambda *_a, **_kw: {"ready": True})

    async def _stub_submit(fn, *args, **kwargs):
        stub_3mf = tmp_path / "stub_source.3mf"
        stub_3mf.write_bytes(b"stub-3mf")
        return {"threemf_path": str(stub_3mf), "glb_path": None, "status_msg": "ok"}, {}

    pool.submit_timed.side_effect = _stub_submit

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "src-1",
                    "name": "LUT Object",
                    "session_id": sid_lut,
                    "x_mm": 50.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
                {
                    "object_id": "src-2",
                    "name": "Archive Object",
                    "session_id": sid_archive,
                    "x_mm": 120.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
            ],
        },
    )
    assert response.status_code == 422
    assert "material_source" in response.json()["detail"]


@pytest.mark.parametrize(
    ("size_px", "width_mm", "height_mm", "x_mm", "y_mm", "rotation_deg"),
    [
        ((16, 4), 40.0, 10.0, 15.0, 50.0, 0.0),    # min_x = -5 < 0
        ((16, 4), 40.0, 10.0, 50.0, 92.0, 90.0),   # rotated 90deg -> y in [72, 112] > bed_d
        ((4, 16), 10.0, 40.0, 92.0, 50.0, 90.0),   # rotated 90deg -> x in [72, 112] > bed_w
    ],
)
def test_generate_plate_route_rejects_out_of_bounds_object_422(
    plate_route_harness,
    size_px: tuple[int, int],
    width_mm: float,
    height_mm: float,
    x_mm: float,
    y_mm: float,
    rotation_deg: float,
) -> None:
    """Objects extending past bed bounds (< 0 or > bed_w/bed_d after rotation) return 422."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "oob_lut.npz")

    sid = _seed_plate_object_session(
        store,
        tmp_path,
        name="oob",
        size_px=size_px,
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=width_mm,
    )
    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 100.0,
            "plate_depth_mm": 100.0,
            "objects": [
                {
                    "object_id": "oob-1",
                    "name": "OOB Object",
                    "session_id": sid,
                    "x_mm": x_mm,
                    "y_mm": y_mm,
                    "width_mm": width_mm,
                    "height_mm": height_mm,
                    "rotation_deg": rotation_deg,
                    "params": _base_generate_params(width_mm),
                }
            ],
        },
    )
    assert response.status_code == 422
    assert "outside the build plate" in response.json()["detail"]


def test_generate_plate_route_download_survives_closing_source_sessions(
    plate_route_harness,
) -> None:
    """Merged plate.3mf owns an independent TTL entry and survives closing all source sessions."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    registry = plate_route_harness["registry"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "ttl_lut.npz")

    sid1 = _seed_plate_object_session(
        store, tmp_path, name="ttl1", size_px=(4, 4), color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=20.0,
    )
    sid2 = _seed_plate_object_session(
        store, tmp_path, name="ttl2", size_px=(4, 4), color_rgb=(0, 0, 255), lut_path=lut_path, target_width_mm=20.0,
    )

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "ttl-1",
                    "name": "TTL 1",
                    "session_id": sid1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
                {
                    "object_id": "ttl-2",
                    "name": "TTL 2",
                    "session_id": sid2,
                    "x_mm": 120.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    download_url = response.json()["download_url"]
    file_id = download_url.rsplit("/", 1)[-1]

    entry = registry.get_entry(file_id)
    assert entry is not None
    assert entry["lifecycle"] == "ephemeral"
    assert entry["session_id"] not in {sid1, sid2}

    for sid in (sid1, sid2):
        close_resp = client.post("/api/session/close", json={"session_id": sid})
        assert close_resp.status_code == 200
        assert store.get(sid) is None

    resolved = registry.resolve(file_id)
    assert resolved is not None
    disk_path, filename = resolved
    assert filename == "plate.3mf"
    assert Path(disk_path).exists()

    dl_resp = client.get(download_url)
    assert dl_resp.status_code == 200
    assert zipfile.is_zipfile(Path(disk_path))
    with zipfile.ZipFile(disk_path) as package:
        root = ET.fromstring(package.read("3D/3dmodel.model"))
    ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
    assert len(root.findall("./m:build/m:item", ns)) == 2


def test_generate_plate_route_preserves_unlocked_height_scale_and_rotation(
    plate_route_harness,
) -> None:
    """Unlocked heightMm on plate placements scales the generated 3D geometry before rotation."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "unlocked_scale_lut.npz")

    # 16x8 PNG at target_width_mm=40 naturally produces 40 x 20 mm; unlocked workbench requests 40 x 35 mm.
    sid_a = _seed_plate_object_session(
        store, tmp_path, name="stretch0", size_px=(16, 8), color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=40.0,
    )
    sid_b = _seed_plate_object_session(
        store, tmp_path, name="stretch30", size_px=(16, 8), color_rgb=(0, 0, 255), lut_path=lut_path, target_width_mm=40.0,
    )
    sid_c = _seed_plate_object_session(
        store, tmp_path, name="stretch90", size_px=(16, 8), color_rgb=(255, 255, 0), lut_path=lut_path, target_width_mm=40.0,
    )

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "stretch-0",
                    "name": "Stretch 0",
                    "session_id": sid_a,
                    "x_mm": 60.0,
                    "y_mm": 90.0,
                    "width_mm": 40.0,
                    "height_mm": 35.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(40.0),
                },
                {
                    "object_id": "stretch-30",
                    "name": "Stretch 30",
                    "session_id": sid_b,
                    "x_mm": 150.0,
                    "y_mm": 90.0,
                    "width_mm": 40.0,
                    "height_mm": 35.0,
                    "rotation_deg": 30.0,
                    "params": _base_generate_params(40.0),
                },
                {
                    "object_id": "stretch-90",
                    "name": "Stretch 90",
                    "session_id": sid_c,
                    "x_mm": 240.0,
                    "y_mm": 90.0,
                    "width_mm": 40.0,
                    "height_mm": 35.0,
                    "rotation_deg": 90.0,
                    "params": _base_generate_params(40.0),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    dl = client.get(response.json()["download_url"])
    assert dl.status_code == 200
    out_3mf = tmp_path / "unlocked-scale.3mf"
    out_3mf.write_bytes(dl.content)

    _objects, _items, aabbs = _extract_merged_plate_world_aabbs(out_3mf)
    assert len(aabbs) == 3

    # 0 deg: 40 x 35 mm centered at (60, 90)
    b0_min, b0_max = aabbs[0]
    np.testing.assert_allclose(b0_max[:2] - b0_min[:2], [40.0, 35.0], atol=0.15)
    np.testing.assert_allclose((b0_min[:2] + b0_max[:2]) / 2.0, [60.0, 90.0], atol=0.15)
    assert b0_min[2] == pytest.approx(0.0, abs=1e-5)

    # 30 deg CCW: stretched 40x35 rotated AABB + centre preserved
    cos30 = float(np.cos(np.radians(30.0)))
    sin30 = float(np.sin(np.radians(30.0)))
    expected_w30 = 40.0 * cos30 + 35.0 * sin30
    expected_h30 = 40.0 * sin30 + 35.0 * cos30
    b30_min, b30_max = aabbs[1]
    np.testing.assert_allclose(b30_max[:2] - b30_min[:2], [expected_w30, expected_h30], atol=0.2)
    np.testing.assert_allclose((b30_min[:2] + b30_max[:2]) / 2.0, [150.0, 90.0], atol=0.15)
    assert b30_min[2] == pytest.approx(0.0, abs=1e-5)

    # 90 deg CCW: swapped axes -> 35 x 40 mm centered at (240, 90)
    b90_min, b90_max = aabbs[2]
    np.testing.assert_allclose(b90_max[:2] - b90_min[:2], [35.0, 40.0], atol=0.15)
    np.testing.assert_allclose((b90_min[:2] + b90_max[:2]) / 2.0, [240.0, 90.0], atol=0.15)
    assert b90_min[2] == pytest.approx(0.0, abs=1e-5)


def test_generate_plate_route_rejects_stretched_rotated_out_of_bounds_422(
    plate_route_harness,
) -> None:
    """Unlocked non-uniform stretch followed by rotation is checked against plate boundaries."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "stretch_oob_lut.npz")

    # Natural size 20 x 10 mm; stretched to 20 x 50 mm and rotated 90 deg -> X span 50 mm at x=80 exceeds 100 mm bed.
    sid = _seed_plate_object_session(
        store, tmp_path, name="stretch_oob", size_px=(16, 8), color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=20.0,
    )
    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 100.0,
            "plate_depth_mm": 100.0,
            "objects": [
                {
                    "object_id": "stretch-oob-1",
                    "name": "Stretched OOB",
                    "session_id": sid,
                    "x_mm": 80.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 50.0,
                    "rotation_deg": 90.0,
                    "params": _base_generate_params(20.0),
                }
            ],
        },
    )
    assert response.status_code == 422
    assert "outside the build plate" in response.json()["detail"]


def test_generate_plate_route_rejects_puzzle_enabled_422_before_generation(
    plate_route_harness,
) -> None:
    """Plate export rejects any object with puzzle_enabled=True before starting worker generation."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    pool = plate_route_harness["pool"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "puzzle_conflict_lut.npz")

    sid1 = _seed_plate_object_session(
        store, tmp_path, name="plain_obj", size_px=(4, 4), color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=20.0,
    )
    sid2 = _seed_plate_object_session(
        store, tmp_path, name="puzzle_obj", size_px=(4, 4), color_rgb=(0, 0, 255), lut_path=lut_path, target_width_mm=20.0,
    )

    pool.submit_timed.reset_mock()
    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "obj-1",
                    "name": "Plain Badge",
                    "session_id": sid1,
                    "x_mm": 50.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0, puzzle_enabled=False),
                },
                {
                    "object_id": "obj-2",
                    "name": "Puzzle Coaster",
                    "session_id": sid2,
                    "x_mm": 120.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0, puzzle_enabled=True),
                },
            ],
        },
    )
    assert response.status_code == 422
    assert "Puzzle Coaster" in response.json()["detail"]
    assert "Puzzle" in response.json()["detail"]
    pool.submit_timed.assert_not_called()


def test_generate_plate_route_matches_explicit_override_layers_with_lut_default_layers(
    plate_route_harness,
) -> None:
    """Object with explicit color_layers (e.g. from recipe override) matches omitted default on same LUT."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "default_layers_lut.npz")

    sid1 = _seed_plate_object_session(
        store, tmp_path, name="recolored", size_px=(4, 4), color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=20.0,
    )
    sid2 = _seed_plate_object_session(
        store, tmp_path, name="plain", size_px=(4, 4), color_rgb=(0, 0, 255), lut_path=lut_path, target_width_mm=20.0,
    )

    p1 = _base_generate_params(20.0, color_layers=2, layer_height_mm=None)
    p2 = _base_generate_params(20.0, color_layers=None, layer_height_mm=None)

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "plate_z_boundaries_um": [0, 80, 160, 360, 560, 760],
            "objects": [
                {
                    "object_id": "d-1",
                    "name": "Recolored Object",
                    "session_id": sid1,
                    "x_mm": 50.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": p1,
                },
                {
                    "object_id": "d-2",
                    "name": "Plain Object",
                    "session_id": sid2,
                    "x_mm": 120.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": p2,
                },
            ],
        },
    )
    assert response.status_code == 200, response.text


def test_generate_plate_single_object_auto_z_preserves_transform_wipe_tower_and_ttl(
    plate_route_harness,
) -> None:
    """Single on-plate PNG in Auto-Z preserves world transform, wipe tower, layer ranges, and TTL."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    registry = plate_route_harness["registry"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "single_autoz_lut.npz")

    sid = _seed_plate_object_session(
        store,
        tmp_path,
        name="single_png",
        size_px=(16, 8),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=40.0,
    )

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "plate_z_boundaries_um": None,
            "objects": [
                {
                    "object_id": "single-1",
                    "name": "Single Badge",
                    "session_id": sid,
                    "x_mm": 120.0,
                    "y_mm": 95.0,
                    "width_mm": 40.0,
                    "height_mm": 35.0,
                    "rotation_deg": 30.0,
                    "params": _base_generate_params(
                        40.0,
                        enable_wipe_tower_auto_placement=True,
                        enable_base_layer_height_modifier=True,
                    ),
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    download_url = payload["download_url"]
    file_id = download_url.rsplit("/", 1)[-1]

    # Download survives closing the single source session.
    entry = registry.get_entry(file_id)
    assert entry is not None
    assert entry["lifecycle"] == "ephemeral"
    assert entry["session_id"] != sid
    assert client.post("/api/session/close", json={"session_id": sid}).status_code == 200
    assert store.get(sid) is None

    dl = client.get(download_url)
    assert dl.status_code == 200
    out_3mf = tmp_path / "single-autoz.3mf"
    out_3mf.write_bytes(dl.content)

    objects, items, aabbs = _extract_merged_plate_world_aabbs(out_3mf)
    assert len(objects) == 1
    assert len(items) == 1
    b_min, b_max = aabbs[0]
    cos30 = float(np.cos(np.radians(30.0)))
    sin30 = float(np.sin(np.radians(30.0)))
    np.testing.assert_allclose(
        b_max[:2] - b_min[:2],
        [40.0 * cos30 + 35.0 * sin30, 40.0 * sin30 + 35.0 * cos30],
        atol=0.15,
    )
    np.testing.assert_allclose((b_min[:2] + b_max[:2]) / 2.0, [120.0, 95.0], atol=0.15)
    assert b_min[2] == pytest.approx(0.0, abs=1e-5)

    with zipfile.ZipFile(out_3mf) as package:
        lcr_root = ET.fromstring(package.read("Metadata/layer_config_ranges.xml"))
        assert len(lcr_root.findall("./object")) == 1
        wt_meta = json.loads(package.read("Metadata/lumina_wipe_tower_placement.json"))
        assert wt_meta["placement_applied"] is True
        assert wt_meta["requires_manual_adjustment"] is False


def test_generate_plate_single_native_svg_auto_z_with_margins_stroke_and_unlocked_scale(
    plate_route_harness,
) -> None:
    """Single native SVG in Auto-Z with viewBox margin + stroke preserves unlocked WxH & rotation."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "single_svg_lut.npz")

    svg_path = tmp_path / "margin_stroke.svg"
    svg_path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40">'
        '<rect x="10" y="5" width="60" height="30" fill="#ff0000" stroke="#0000ff" stroke-width="4"/>'
        "</svg>",
        encoding="utf-8",
    )
    sid = _seed_plate_object_session(
        store,
        tmp_path,
        name="svg_margin_stroke",
        size_px=(80, 40),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=40.0,
    )
    store.put(sid, "image_path", str(svg_path))

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "plate_z_boundaries_um": None,
            "objects": [
                {
                    "object_id": "svg-1",
                    "name": "SVG Margin Stroke",
                    "session_id": sid,
                    "x_mm": 135.0,
                    "y_mm": 105.0,
                    "width_mm": 40.0,
                    "height_mm": 30.0,
                    "rotation_deg": 90.0,
                    "params": _base_generate_params(40.0, modeling_mode="vector"),
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    dl = client.get(response.json()["download_url"])
    assert dl.status_code == 200
    out_3mf = tmp_path / "single-svg-autoz.3mf"
    out_3mf.write_bytes(dl.content)

    _objects, items, aabbs = _extract_merged_plate_world_aabbs(out_3mf)
    assert len(items) == 1
    b_min, b_max = aabbs[0]
    # Stroked 60x30 rect (stroke-width=4 -> 64x34 outer extent) inside 80x40 viewBox at 40mm
    # -> 32.0x17.0 mm, stretched 1.5x Y -> 32.0x25.5 mm, rotated 90 deg -> 25.5x32.0 mm centered at (135, 105).
    np.testing.assert_allclose(b_max[:2] - b_min[:2], [25.5, 32.0], atol=0.1)
    np.testing.assert_allclose((b_min[:2] + b_max[:2]) / 2.0, [135.0, 105.0], atol=0.15)
    assert b_min[2] == pytest.approx(0.0, abs=1e-5)


def test_generate_plate_preserves_small_unlocked_height_delta_on_transparent_margin_png(
    plate_route_harness,
) -> None:
    """Small unlocked height changes (>0.05 mm) on transparent-margin PNGs are not snapped away."""
    from PIL import Image

    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "small_delta_lut.npz")

    # 40x20 RGBA canvas with centered 20x12 opaque rectangle -> natural 40x20, opaque 20x12.
    img = Image.new("RGBA", (40, 20), (0, 0, 0, 0))
    for y in range(4, 16):
        for x in range(10, 30):
            img.putpixel((x, y), (255, 0, 0, 255))
    img_path = tmp_path / "trans_small_delta_rgba.png"
    img.save(img_path)

    sid = _seed_plate_object_session(
        store,
        tmp_path,
        name="trans_small_delta",
        size_px=(40, 20),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=40.0,
    )
    store.put(sid, "image_path", str(img_path))

    # +0.35 mm (+1.75%) unlocked height edit — previously lost inside the 2% deadband.
    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "plate_z_boundaries_um": None,
            "objects": [
                {
                    "object_id": "delta-1",
                    "name": "Small Delta PNG",
                    "session_id": sid,
                    "x_mm": 120.0,
                    "y_mm": 95.0,
                    "width_mm": 40.0,
                    "height_mm": 20.35,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(40.0),
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    out_3mf = tmp_path / "small-delta.3mf"
    out_3mf.write_bytes(client.get(response.json()["download_url"]).content)
    _objects, _items, aabbs = _extract_merged_plate_world_aabbs(out_3mf)
    b_min, b_max = aabbs[0]
    expected_h = 12.0 * (20.35 / 20.0)
    np.testing.assert_allclose(b_max[:2] - b_min[:2], [20.0, expected_h], atol=0.05)


def test_generate_plate_dynamic_material_archive_layer_schedule_validation(
    plate_route_harness, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Dynamic material-archive plate schedule resolves material_max_layer_count & material_layer_height_mm."""
    from api.routers.converter import generate as generate_router
    from api.schemas.converter import ConvertGenerateRequest

    req = ConvertGenerateRequest(lut_name="test", color_mode="4-Color (RYBW)", target_width_mm=20.0)
    s_dyn8_stale = {
        "material_source": "material_archive",
        "selected_materials": ["White", "Red"],
        "material_dynamic_layer_count_enabled": True,
        "material_max_layer_count": 8,
        "material_layer_count": 5,
        "material_layer_height_mm": 0.08,
        "preview_cache": {"material_matrix": np.zeros((4, 4, 8), dtype=np.int32)},
    }
    s_dyn8_clean = {
        **s_dyn8_stale,
        "material_layer_count": None,
    }
    s_dyn10_stale = {
        **s_dyn8_stale,
        "material_max_layer_count": 10,
        "preview_cache": {"material_matrix": np.zeros((4, 4, 10), dtype=np.int32)},
    }
    s_dyn8_h010 = {
        **s_dyn8_stale,
        "material_layer_height_mm": 0.10,
        "layer_height_mm": 0.08,
    }

    assert generate_router._resolve_plate_effective_layer_schedule(s_dyn8_stale, req) == (8, 0.08)
    assert generate_router._resolve_plate_effective_layer_schedule(s_dyn8_clean, req) == (8, 0.08)
    assert generate_router._resolve_plate_effective_layer_schedule(s_dyn10_stale, req) == (10, 0.08)
    assert generate_router._resolve_plate_effective_layer_schedule(s_dyn8_h010, req) == (8, 0.10)

    # Matching dynamic max=8 (despite stale material_layer_count=5 on one object) succeeds.
    generate_router._validate_plate_shared_session_source(
        [("dyn8-a", s_dyn8_stale, req), ("dyn8-b", s_dyn8_clean, req)]
    )

    # Mismatched dynamic max (8 vs 10) rejects with 422 before invoking any worker on the route.
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    pool = plate_route_harness["pool"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "dyn_conflict.npz")

    sid1 = _seed_plate_object_session(
        store, tmp_path, name="dyn8", size_px=(4, 4), color_rgb=(255, 0, 0),
        lut_path=lut_path, target_width_mm=20.0,
        material_source="material_archive", selected_materials=["White", "Red"],
    )
    sid2 = _seed_plate_object_session(
        store, tmp_path, name="dyn10", size_px=(4, 4), color_rgb=(255, 0, 0),
        lut_path=lut_path, target_width_mm=20.0,
        material_source="material_archive", selected_materials=["White", "Red"],
    )
    for sid, max_layers in ((sid1, 8), (sid2, 10)):
        store.put(sid, "material_dynamic_layer_count_enabled", True)
        store.put(sid, "material_min_layer_count", 5)
        store.put(sid, "material_max_layer_count", max_layers)
        store.put(sid, "material_layer_count", 5)
        store.put(sid, "material_layer_height_mm", 0.08)
        cache = store.get(sid)["preview_cache"]
        cache["matched_rgb"] = np.full((4, 4, 3), 255, dtype=np.uint8)
        cache["mask_solid"] = np.ones((4, 4), dtype=bool)
        cache["material_matrix"] = np.zeros((4, 4, max_layers), dtype=np.int32)

    monkeypatch.setattr(generate_router, "require_material_selection", lambda *_a, **_kw: {"ready": True})
    pool.submit_timed.reset_mock()
    res = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "dyn-1",
                    "name": "Dynamic 8",
                    "session_id": sid1,
                    "x_mm": 50.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0, color_layers=None),
                },
                {
                    "object_id": "dyn-2",
                    "name": "Dynamic 10",
                    "session_id": sid2,
                    "x_mm": 120.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 20.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0, color_layers=None),
                },
            ],
        },
    )
    assert res.status_code == 422
    assert "layer schedule" in res.json()["detail"]
    pool.submit_timed.assert_not_called()


@pytest.mark.parametrize(
    ("case_id", "plate_z", "param_overrides", "expected_fragment"),
    [
        ("large_format", None, {"large_format_enabled": True}, "Large Format"),
        ("locked_z_relief", [0, 80, 160, 360, 560, 760], {"enable_relief": True}, "enable_relief"),
        ("locked_z_cloisonne", [0, 80, 160, 360, 560, 760], {"enable_cloisonne": True}, "enable_cloisonne"),
        ("locked_z_outline", [0, 80, 160, 360, 560, 760], {"enable_outline": True}, "enable_outline"),
        ("locked_z_loop", [0, 80, 160, 360, 560, 760], {"add_loop": True}, "add_loop"),
        ("locked_z_coating", [0, 80, 160, 360, 560, 760], {"enable_coating": True}, "enable_coating"),
        ("locked_z_fridge", [0, 80, 160, 360, 560, 760], {"enable_fridge_magnet": True}, "enable_fridge_magnet"),
        ("locked_z_sep_backing", [0, 80, 160, 360, 560, 760], {"separate_backing": True}, "separate_backing"),
        ("locked_z_sparse_infill", [0, 80, 160, 360, 560, 760], {"backing_infill_density_percent": 15}, "solid backing"),
        ("locked_z_wrong_spacer", [0, 80, 160, 360, 560, 760], {"spacer_thick": 1.20}, "Backing thickness"),
        ("locked_z_device_max_lh", [0, 80, 160, 1160], {"spacer_thick": 1.00}, "device maximum"),
    ],
)
def test_generate_plate_preflight_rejects_incompatible_options_before_workers(
    plate_route_harness,
    case_id: str,
    plate_z: list[int] | None,
    param_overrides: dict,
    expected_fragment: str,
) -> None:
    """Incompatible plate / locked-Z options return deterministic 422 with zero worker calls."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    pool = plate_route_harness["pool"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / f"{case_id}_lut.npz")

    sid = _seed_plate_object_session(
        store, tmp_path, name=case_id, size_px=(8, 4), color_rgb=(255, 0, 0),
        lut_path=lut_path, target_width_mm=20.0,
    )
    pool.submit_timed.reset_mock()
    res = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "plate_z_boundaries_um": plate_z,
            "objects": [
                {
                    "object_id": case_id,
                    "name": case_id,
                    "session_id": sid,
                    "x_mm": 80.0,
                    "y_mm": 80.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0, **param_overrides),
                }
            ],
        },
    )
    assert res.status_code == 422, res.text
    assert expected_fragment.lower() in str(res.json()["detail"]).lower()
    pool.submit_timed.assert_not_called()


def test_generate_plate_preflight_rejects_empty_oob_surface_and_lut_conflict_zero_workers(
    plate_route_harness,
) -> None:
    """Empty items, rotated OOB, obj-2 model-surface, and obj-2 LUT mismatch all reject at 0 workers."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    pool = plate_route_harness["pool"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut1 = _write_test_rybw_lut(tmp_path / "pf_lut1.npz")
    lut2 = _write_test_rybw_lut(tmp_path / "pf_lut2.npz")

    sid_ok = _seed_plate_object_session(
        store, tmp_path, name="pf_ok", size_px=(16, 8), color_rgb=(255, 0, 0), lut_path=lut1, target_width_mm=20.0,
    )
    sid_ms = _seed_plate_object_session(
        store, tmp_path, name="pf_ms", size_px=(16, 8), color_rgb=(255, 0, 0), lut_path=lut1, target_width_mm=20.0,
    )
    store.put(sid_ms, "surface_overlay_enabled", True)
    sid_lut2 = _seed_plate_object_session(
        store, tmp_path, name="pf_lut2", size_px=(16, 8), color_rgb=(255, 0, 0), lut_path=lut2, target_width_mm=20.0,
    )

    # 1. Empty objects
    pool.submit_timed.reset_mock()
    res_empty = client.post(
        "/api/convert/generate-plate",
        json={"plate_width_mm": 350.0, "plate_depth_mm": 320.0, "objects": []},
    )
    assert res_empty.status_code == 422
    pool.submit_timed.assert_not_called()

    # 2. Out-of-bounds after unlocked stretch + 90-deg rotation
    pool.submit_timed.reset_mock()
    res_oob = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 100.0,
            "plate_depth_mm": 100.0,
            "objects": [
                {
                    "object_id": "oob-pf",
                    "name": "OOB Preflight",
                    "session_id": sid_ok,
                    "x_mm": 80.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 50.0,
                    "rotation_deg": 90.0,
                    "params": _base_generate_params(20.0),
                }
            ],
        },
    )
    assert res_oob.status_code == 422
    assert "outside the build plate" in res_oob.json()["detail"]
    pool.submit_timed.assert_not_called()

    # 3. Model-surface overlay on object 2 must NOT run worker for object 1
    pool.submit_timed.reset_mock()
    res_ms = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "ms-1",
                    "name": "Normal Obj",
                    "session_id": sid_ok,
                    "x_mm": 50.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
                {
                    "object_id": "ms-2",
                    "name": "Surface Obj",
                    "session_id": sid_ms,
                    "x_mm": 120.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
            ],
        },
    )
    assert res_ms.status_code == 422
    assert "model-surface" in res_ms.json()["detail"].lower()
    pool.submit_timed.assert_not_called()

    # 4. Mismatched LUT on object 2 must NOT run workers for object 1 or 2
    pool.submit_timed.reset_mock()
    res_lut = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "lut-1",
                    "name": "LUT One",
                    "session_id": sid_ok,
                    "x_mm": 50.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
                {
                    "object_id": "lut-2",
                    "name": "LUT Two",
                    "session_id": sid_lut2,
                    "x_mm": 120.0,
                    "y_mm": 50.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "rotation_deg": 0.0,
                    "params": _base_generate_params(20.0),
                },
            ],
        },
    )
    assert res_lut.status_code == 422
    assert "LUT" in res_lut.json()["detail"]
    pool.submit_timed.assert_not_called()


# ---------------------------------------------------------------------------
# Step 2 (P10): Shared-slot alignment, preset readback & preflight enforcement
# ---------------------------------------------------------------------------


def _write_test_keyed_json_rybw_lut(path: Path) -> str:
    payload = {
        "color_mode": "4-Color (RYBW)",
        "layer_order": "Bottom2Top",
        "palette": [
            {"color": "White", "material": "PLA", "hex": "#FFFFFF"},
            {"color": "Red", "material": "PLA", "hex": "#FF0000"},
            {"color": "Yellow", "material": "PLA", "hex": "#FFFF00"},
            {"color": "Blue", "material": "PLA", "hex": "#0000FF"},
        ],
        "entries": [
            {"rgb": [255, 255, 255], "stack": [0, 0]},
            {"rgb": [255, 0, 0], "stack": [1, 1]},
            {"rgb": [255, 255, 0], "stack": [2, 2]},
            {"rgb": [0, 0, 255], "stack": [3, 3]},
        ],
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    return str(path)


def _write_test_material_archive(root: Path) -> list[str]:
    specs = [
        ("test_white_pla", "Test White", "PLA", [250, 250, 250], [0.96, 0.96, 0.96], [1.2, 1.2, 1.2]),
        ("test_red_pla", "Test Red", "PLA", [220, 30, 30], [0.85, 0.04, 0.04], [4.5, 4.5, 4.5]),
        ("test_yellow_pla", "Test Yellow", "PLA", [245, 225, 20], [0.92, 0.85, 0.05], [3.5, 3.5, 3.5]),
        ("test_blue_pla", "Test Blue", "PLA", [20, 60, 220], [0.04, 0.12, 0.85], [4.5, 4.5, 4.5]),
    ]
    dir_names: list[str] = []
    for dir_name, display_name, mat_type, rgb, e_vals, k_vals in specs:
        mat_dir = root / dir_name
        mat_dir.mkdir(parents=True, exist_ok=True)
        (mat_dir / "stage_A_parameters.json").write_text(
            json.dumps(
                {
                    "parameters": {
                        "channels": [{"E": e_vals, "k": k_vals}],
                        "substrates": [{"substrate_id": "white", "C0": [1.0, 1.0, 1.0]}],
                    },
                }
            ),
            encoding="utf-8",
        )
        (mat_dir / "material.json").write_text(
            json.dumps(
                {
                    "name": display_name,
                    "brand": "TestBrand",
                    "material_type": mat_type,
                    "color_name": display_name,
                    "display_color": "#{:02X}{:02X}{:02X}".format(*rgb),
                    "material_summary": {"estimated_rgb": rgb},
                }
            ),
            encoding="utf-8",
        )
        dir_names.append(dir_name)
    return dir_names


def _seed_disjoint_png_and_svg(
    store,
    tmp_path: Path,
    *,
    prefix: str,
    lut_path: str,
    material_source: str = "lut",
    selected_materials: list[str] | None = None,
) -> tuple[str, str]:
    from PIL import Image

    png_path = tmp_path / f"{prefix}_red.png"
    Image.new("RGB", (8, 4), (255, 0, 0)).save(png_path)
    svg_path = tmp_path / f"{prefix}_blue.svg"
    svg_path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40">'
        '<path fill="#0000ff" d="M0 0H80V40H0Z"/></svg>',
        encoding="utf-8",
    )
    sid_png = _seed_plate_object_session(
        store,
        tmp_path,
        name=f"{prefix}_red",
        size_px=(8, 4),
        color_rgb=(255, 0, 0),
        lut_path=lut_path,
        target_width_mm=40.0,
        material_source=material_source,
        selected_materials=selected_materials,
    )
    store.put(sid_png, "image_path", str(png_path))

    sid_svg = _seed_plate_object_session(
        store,
        tmp_path,
        name=f"{prefix}_blue",
        size_px=(8, 4),
        color_rgb=(0, 0, 255),
        lut_path=lut_path,
        target_width_mm=40.0,
        material_source=material_source,
        selected_materials=selected_materials,
    )
    store.put(sid_svg, "image_path", str(svg_path))
    if material_source == "material_archive":
        for sid, ch_idx, rgb in ((sid_png, 1, (220, 30, 30)), (sid_svg, 3, (20, 60, 220))):
            store.put(sid, "material_layer_count", 3)
            store.put(sid, "material_layer_height_mm", 0.08)
            store.put(sid, "material_backing_material_index", 0)
            cache = store.get(sid)["preview_cache"]
            cache["matched_rgb"] = np.full((4, 8, 3), rgb, dtype=np.uint8)
            cache["mask_solid"] = np.ones((4, 8), dtype=bool)
            cache["material_matrix"] = np.full((4, 8, 3), ch_idx, dtype=np.int32)
    return sid_png, sid_svg


@pytest.mark.parametrize("source_kind", ["npy", "npz", "json", "material_archive"])
def test_disjoint_color_png_and_svg_share_canonical_slots_without_duplication(
    plate_route_harness,
    monkeypatch: pytest.MonkeyPatch,
    source_kind: str,
) -> None:
    """Disjoint-color PNG (#ff0000) + SVG (#0000ff) keep exact source slot count across all sources."""
    import config
    from core import material_lut_provider, material_lut_synthesis

    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]

    material_source = "lut"
    selected_materials: list[str] | None = None
    color_layers: int | None = 2
    if source_kind == "npy":
        lut_path = str(Path(__file__).resolve().parents[1] / "lut-preset/bambulab/bambulab_pla_basic_rybw.npy")
        color_layers = None
    elif source_kind == "npz":
        lut_path = _write_test_rybw_lut(tmp_path / "disjoint_rybw.npz")
    elif source_kind == "json":
        lut_path = _write_test_keyed_json_rybw_lut(tmp_path / "disjoint_rybw.json")
    else:
        mat_root = tmp_path / "materials_archive"
        selected_materials = _write_test_material_archive(mat_root)
        monkeypatch.setattr(config, "MATERIALS_DIR", str(mat_root))
        monkeypatch.setattr(material_lut_provider, "MATERIALS_DIR", str(mat_root))
        monkeypatch.setattr(material_lut_synthesis, "MATERIALS_DIR", str(mat_root))
        lut_path = ""
        material_source = "material_archive"
        color_layers = 3

    sid_png, sid_svg = _seed_disjoint_png_and_svg(
        store,
        tmp_path,
        prefix=source_kind,
        lut_path=lut_path,
        material_source=material_source,
        selected_materials=selected_materials,
    )
    extra_params: dict = {}
    if material_source == "material_archive":
        extra_params = {
            "lut_name": "__material_archive__",
            "material_source": "material_archive",
            "selected_materials": selected_materials,
            "material_layer_count": 3,
            "material_layer_height_mm": 0.08,
        }

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "obj-png",
                    "name": "red.png",
                    "session_id": sid_png,
                    "x_mm": 80.0,
                    "y_mm": 55.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(
                        40.0,
                        modeling_mode="high-fidelity",
                        color_layers=color_layers,
                        **extra_params,
                    ),
                },
                {
                    "object_id": "obj-svg",
                    "name": "blue.svg",
                    "session_id": sid_svg,
                    "x_mm": 175.0,
                    "y_mm": 55.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(
                        40.0,
                        modeling_mode="vector",
                        color_layers=color_layers,
                        **extra_params,
                    ),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    dl = client.get(response.json()["download_url"])
    assert dl.status_code == 200
    pkg_path = tmp_path / f"disjoint_{source_kind}.3mf"
    pkg_path.write_bytes(dl.content)

    with zipfile.ZipFile(pkg_path) as package:
        project_settings = json.loads(package.read("Metadata/project_settings.config"))
        model_root = ET.fromstring(package.read("Metadata/model_settings.config"))

    assert len(project_settings["filament_colour"]) == 4
    slot_maps = [
        json.loads(obj.find('./metadata[@key="lumina_merged_slots_json"]').attrib["value"])
        for obj in model_root.findall("./object")
    ]
    assert len(slot_maps) == 2
    assert slot_maps[0] == slot_maps[1]
    assert len(slot_maps[0]) == 4
    assert all(not str(slot["slot_name"]).startswith("Slot ") for slot in slot_maps[0])


def test_generate_plate_propagates_switched_presets_02_nozzle_orca_and_survives_session_close(
    plate_route_harness,
) -> None:
    """Switched OrcaSlicer + A1 mini + 0.2mm nozzle + plate + filament profiles + infill + wipe tower read back cleanly."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "orca_a1m_02.npz")

    sid_png, sid_svg = _seed_disjoint_png_and_svg(
        store, tmp_path, prefix="orca02", lut_path=lut_path,
    )
    explicit_profiles = {
        "White": "Bambu PLA Matte @BBL A1M 0.2 nozzle",
        "Red": "Bambu PLA Matte @BBL A1M 0.2 nozzle",
        "Yellow": "Bambu PLA Matte @BBL A1M 0.2 nozzle",
        "Blue": "Bambu PLA Matte @BBL A1M 0.2 nozzle",
    }
    shared_overrides = dict(
        printer_id="bambu-a1-mini",
        slicer="OrcaSlicer",
        nozzle_size="0.2",
        device_profile_id="OrcaSlicer:bbl:bambu-lab-a1-mini:0.2",
        build_plate_id="smooth-high-temp-plate",
        native_filament_profiles=explicit_profiles,
        spacer_thick=4.0,
        enable_base_layer_height_modifier=False,
        enable_wipe_tower_auto_placement=True,
        backing_infill_density_percent=25,
    )

    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 180.0,
            "plate_depth_mm": 180.0,
            "objects": [
                {
                    "object_id": "orca-png",
                    "name": "orca_red.png",
                    "session_id": sid_png,
                    "x_mm": 50.0,
                    "y_mm": 55.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="high-fidelity", **shared_overrides),
                },
                {
                    "object_id": "orca-svg",
                    "name": "orca_blue.svg",
                    "session_id": sid_svg,
                    "x_mm": 120.0,
                    "y_mm": 55.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="vector", **shared_overrides),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    download_url = response.json()["download_url"]

    # Close both source sessions and confirm the final download survives via its independent TTL.
    for sid in (sid_png, sid_svg):
        assert client.post("/api/session/close", json={"session_id": sid}).status_code == 200
    dl = client.get(download_url)
    assert dl.status_code == 200

    pkg_path = tmp_path / "orca_a1m_02_plate.3mf"
    pkg_path.write_bytes(dl.content)
    with zipfile.ZipFile(pkg_path) as package:
        names = set(package.namelist())
        project_settings = json.loads(package.read("Metadata/project_settings.config"))
        model_xml = package.read("Metadata/model_settings.config").decode("utf-8")
        tower_meta = json.loads(package.read("Metadata/lumina_wipe_tower_placement.json"))
        plate_json = (
            json.loads(package.read("Metadata/plate_1.json"))
            if "Metadata/plate_1.json" in names
            else None
        )

    assert "A1 mini" in project_settings["printer_settings_id"]
    assert project_settings["nozzle_diameter"] == ["0.2"]
    assert project_settings["line_width"] == "0.23"
    assert project_settings["initial_layer_line_width"] == "0.23"
    assert project_settings["filament_settings_id"] == [
        "Bambu PLA Matte @BBL A1M 0.2 nozzle",
    ] * 4
    assert "High Temp" in project_settings["curr_bed_type"]
    assert project_settings["sparse_infill_density"] == "25%"
    if plate_json is not None:
        assert plate_json["nozzle_diameter"] == pytest.approx(0.2)
        assert "High Temp" in plate_json["bed_type"]
    assert "High Temp" in model_xml
    assert "Metadata/layer_config_ranges.xml" in names
    with zipfile.ZipFile(pkg_path) as package:
        ranges_root = ET.fromstring(package.read("Metadata/layer_config_ranges.xml"))
    # enable_base_layer_height_modifier=False -> no coarse backing layer_height override (stays at 0.08mm fine),
    # while sparse backing infill (25%) emits protected 100% viewing-surface ranges.
    lh_opts = [
        float(opt.text)
        for opt in ranges_root.findall(".//option[@opt_key='layer_height']")
        if opt.text is not None
    ]
    assert all(val == pytest.approx(0.08) for val in lh_opts)
    infill_opts = [
        opt.text for opt in ranges_root.findall(".//option[@opt_key='sparse_infill_density']")
    ]
    assert infill_opts and all(val == "100%" for val in infill_opts)
    assert tower_meta["enabled"] is True


def test_generate_plate_non_008_layer_height_mixed_png_and_svg_succeeds_and_reads_back(
    plate_route_harness,
) -> None:
    """Mixed PNG + SVG with layer_height_mm=0.10 unifies process settings instead of 500."""
    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "lh_010.npz")

    sid_png, sid_svg = _seed_disjoint_png_and_svg(
        store, tmp_path, prefix="lh010", lut_path=lut_path,
    )
    response = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "lh-png",
                    "name": "lh_red.png",
                    "session_id": sid_png,
                    "x_mm": 80.0,
                    "y_mm": 60.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="high-fidelity", layer_height_mm=0.10),
                },
                {
                    "object_id": "lh-svg",
                    "name": "lh_blue.svg",
                    "session_id": sid_svg,
                    "x_mm": 175.0,
                    "y_mm": 60.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="vector", layer_height_mm=0.10),
                },
            ],
        },
    )
    assert response.status_code == 200, response.text
    pkg_path = tmp_path / "lh_010_plate.3mf"
    pkg_path.write_bytes(client.get(response.json()["download_url"]).content)
    with zipfile.ZipFile(pkg_path) as package:
        names = set(package.namelist())
        project_settings = json.loads(package.read("Metadata/project_settings.config"))
        plate_json = (
            json.loads(package.read("Metadata/plate_1.json"))
            if "Metadata/plate_1.json" in names
            else None
        )

    assert float(project_settings["layer_height"]) == pytest.approx(0.10)
    assert float(project_settings["initial_layer_print_height"]) == pytest.approx(0.10)
    if plate_json is not None:
        assert float(plate_json["layer_height"]) == pytest.approx(0.10)


def test_generate_plate_prusaslicer_and_custom_3mf_template_readback(
    plate_route_harness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Whole-plate export propagates both PrusaSlicer and custom_3mf_template_id presets."""
    from core import custom_3mf_templates

    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "slicer_tpl.npz")

    # 1) PrusaSlicer whole-plate export with core 3MF layout readback.
    sid_p1, sid_p2 = _seed_disjoint_png_and_svg(
        store, tmp_path, prefix="prusa", lut_path=lut_path,
    )
    prusa_overrides = dict(
        printer_id="prusa-core-one-mmu3",
        slicer="PrusaSlicer",
        nozzle_size="0.4",
        device_profile_id="PrusaSlicer:prusa-coreone-mmu3-32bit:0.4",
        build_plate_id="prusa-sheet:satin",
    )
    res_prusa = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 250.0,
            "plate_depth_mm": 220.0,
            "objects": [
                {
                    "object_id": "p-1",
                    "name": "prusa_red.png",
                    "session_id": sid_p1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="high-fidelity", **prusa_overrides),
                },
                {
                    "object_id": "p-2",
                    "name": "prusa_blue.svg",
                    "session_id": sid_p2,
                    "x_mm": 150.0,
                    "y_mm": 60.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="vector", **prusa_overrides),
                },
            ],
        },
    )
    assert res_prusa.status_code == 200, res_prusa.text
    prusa_3mf = tmp_path / "prusa_plate.3mf"
    prusa_3mf.write_bytes(client.get(res_prusa.json()["download_url"]).content)
    with zipfile.ZipFile(prusa_3mf) as package:
        names = set(package.namelist())
        assert "3D/3dmodel.model" in names
        assert "Metadata/PrusaSlicer3_project.json" in names
        prusa_cfg = package.read("Metadata/PrusaSlicer3_project.json").decode("utf-8")
        assert "CORE One" in prusa_cfg
        main_root = ET.fromstring(package.read("3D/3dmodel.model"))
        ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
        assert len(main_root.findall("./m:build/m:item", ns)) == 2

    # 2) Custom 3MF template export propagates template settings & build plate.
    tpl_root = tmp_path / "custom_templates"
    monkeypatch.setattr(custom_3mf_templates, "_root", lambda: tpl_root)

    # Create a real BambuStudio H2D 3MF, patch a custom wall_speed & smooth-pei plate, and import it.
    mesh = trimesh.creation.box(extents=(10, 10, 1))
    mesh.metadata["bambu_material_name"] = "White"
    scene = trimesh.Scene()
    scene.add_geometry(mesh, geom_name="White")
    raw_tpl_path = tmp_path / "seed_template.3mf"
    export_scene_with_slicer_metadata(
        scene=scene,
        output_path=str(raw_tpl_path),
        slot_names=["White"],
        preview_colors={"White": (255, 255, 255, 255)},
        project_slot_names=["White", "Red", "Yellow", "Blue"],
        settings={"outer_wall_speed": "123"},
        color_mode="4-Color (RYBW)",
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        device_profile_id="BambuStudio:bbl:bambu-lab-h2d:0.4",
        build_plate_id="smooth-pei-plate",
        enable_wipe_tower_auto_placement=False,
    )
    imported_meta = custom_3mf_templates.import_template(
        raw_tpl_path.read_bytes(),
        "Custom H2D Template",
        slicer_hint="BambuStudio",
    )
    template_id = imported_meta["id"]

    sid_t1, sid_t2 = _seed_disjoint_png_and_svg(
        store, tmp_path, prefix="tpl", lut_path=lut_path,
    )
    tpl_overrides = dict(
        printer_id="bambu-h2d",
        slicer="BambuStudio",
        nozzle_size="0.4",
        device_profile_id="BambuStudio:bbl:bambu-lab-h2d:0.4",
        build_plate_id=None,
        custom_3mf_template_id=template_id,
    )
    res_tpl = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "t-1",
                    "name": "tpl_red.png",
                    "session_id": sid_t1,
                    "x_mm": 80.0,
                    "y_mm": 60.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="high-fidelity", **tpl_overrides),
                },
                {
                    "object_id": "t-2",
                    "name": "tpl_blue.svg",
                    "session_id": sid_t2,
                    "x_mm": 175.0,
                    "y_mm": 60.0,
                    "width_mm": 40.0,
                    "height_mm": 20.0,
                    "params": _base_generate_params(40.0, modeling_mode="vector", **tpl_overrides),
                },
            ],
        },
    )
    assert res_tpl.status_code == 200, res_tpl.text
    tpl_3mf = tmp_path / "tpl_plate.3mf"
    tpl_3mf.write_bytes(client.get(res_tpl.json()["download_url"]).content)
    with zipfile.ZipFile(tpl_3mf) as package:
        names = set(package.namelist())
        tpl_ps = json.loads(package.read("Metadata/project_settings.config"))
        tpl_plate_json = (
            json.loads(package.read("Metadata/plate_1.json"))
            if "Metadata/plate_1.json" in names
            else None
        )

    outer_wall_speed = tpl_ps["outer_wall_speed"]
    if isinstance(outer_wall_speed, list):
        assert outer_wall_speed and all(str(v) == "123" for v in outer_wall_speed)
    else:
        assert str(outer_wall_speed) == "123"
    assert "High Temp" in tpl_ps["curr_bed_type"] or "Smooth" in tpl_ps["curr_bed_type"]
    if tpl_plate_json is not None:
        assert "High Temp" in tpl_plate_json["bed_type"] or "Smooth" in tpl_plate_json["bed_type"]


def test_generate_plate_preflight_rejects_preset_conflicts_oversized_bed_and_abs_plate_422(
    plate_route_harness,
) -> None:
    """Device mismatch, oversized plate, shared infill/profile conflict, and ABS+Supertack return 422 at 0 workers."""
    from config import LUTMetadata, PaletteEntry
    from utils.lut_manager import LUTManager

    client = plate_route_harness["client"]
    store = plate_route_harness["store"]
    pool = plate_route_harness["pool"]
    tmp_path: Path = plate_route_harness["tmp_path"]
    lut_pla = _write_test_rybw_lut(tmp_path / "pf_pla.npz")

    # Build an ABS-typed LUT to trigger real FatCat native_material_selection_required on Supertack plate.
    lut_abs_path = tmp_path / "pf_abs.npz"
    LUTManager.save_npz_with_metadata(
        str(lut_abs_path),
        np.asarray([[255, 255, 255], [255, 0, 0], [255, 255, 0], [0, 0, 255]], dtype=np.uint8),
        np.asarray([[0, 0], [1, 1], [2, 2], [3, 3]], dtype=np.int32),
        LUTMetadata(
            color_mode="4-Color (RYBW)",
            palette=[PaletteEntry(color=c, material="ABS") for c in ("White", "Red", "Yellow", "Blue")],
        ),
    )

    sid_pla1 = _seed_plate_object_session(
        store, tmp_path, name="pf_pla1", size_px=(8, 4), color_rgb=(255, 0, 0), lut_path=lut_pla, target_width_mm=20.0,
    )
    sid_pla2 = _seed_plate_object_session(
        store, tmp_path, name="pf_pla2", size_px=(8, 4), color_rgb=(0, 0, 255), lut_path=lut_pla, target_width_mm=20.0,
    )
    sid_abs = _seed_plate_object_session(
        store, tmp_path, name="pf_abs", size_px=(8, 4), color_rgb=(255, 0, 0), lut_path=str(lut_abs_path), target_width_mm=20.0,
    )

    # 1) Mismatched device_profile_id vs printer_id -> 422 (NOT 500), 0 workers
    pool.submit_timed.reset_mock()
    res_mismatch = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 180.0,
            "plate_depth_mm": 180.0,
            "objects": [
                {
                    "object_id": "d-1",
                    "name": "Device Mismatch",
                    "session_id": sid_pla1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(
                        20.0,
                        printer_id="bambu-a1-mini",
                        device_profile_id="BambuStudio:bbl:bambu-lab-h2d:0.4",
                    ),
                }
            ],
        },
    )
    assert res_mismatch.status_code == 422, res_mismatch.text
    pool.submit_timed.assert_not_called()

    # 2) Oversized plate (256x256) for bambu-a1-mini (180x180) -> 422, 0 workers
    pool.submit_timed.reset_mock()
    res_bed = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 256.0,
            "plate_depth_mm": 256.0,
            "objects": [
                {
                    "object_id": "b-1",
                    "name": "Oversized Bed",
                    "session_id": sid_pla1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(20.0, printer_id="bambu-a1-mini"),
                }
            ],
        },
    )
    assert res_bed.status_code == 422, res_bed.text
    assert "exceed the selected printer bed" in res_bed.json()["detail"]
    pool.submit_timed.assert_not_called()

    # 3) Conflicting backing_infill_density_percent across objects -> 422, 0 workers
    pool.submit_timed.reset_mock()
    res_infill = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "i-1",
                    "name": "Infill A",
                    "session_id": sid_pla1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(20.0, backing_infill_density_percent=100),
                },
                {
                    "object_id": "i-2",
                    "name": "Infill B",
                    "session_id": sid_pla2,
                    "x_mm": 120.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(20.0, backing_infill_density_percent=25),
                },
            ],
        },
    )
    assert res_infill.status_code == 422, res_infill.text
    assert "backing_infill_density_percent" in res_infill.json()["detail"]
    pool.submit_timed.assert_not_called()

    # 4) Conflicting native_filament_profiles across objects -> 422, 0 workers
    pool.submit_timed.reset_mock()
    res_prof = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "p-1",
                    "name": "Profile A",
                    "session_id": sid_pla1,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(
                        20.0, native_filament_profiles={"Red": "Bambu PLA Basic @BBL H2D"},
                    ),
                },
                {
                    "object_id": "p-2",
                    "name": "Profile B",
                    "session_id": sid_pla2,
                    "x_mm": 120.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(
                        20.0, native_filament_profiles={"Red": "Bambu PLA Matte @BBL H2D"},
                    ),
                },
            ],
        },
    )
    assert res_prof.status_code == 422, res_prof.text
    assert "native_filament_profiles" in res_prof.json()["detail"]
    pool.submit_timed.assert_not_called()

    # 5) ABS on Supertack Plate -> structured 422 native_material_selection_required, 0 workers
    pool.submit_timed.reset_mock()
    res_abs = client.post(
        "/api/convert/generate-plate",
        json={
            "plate_width_mm": 350.0,
            "plate_depth_mm": 320.0,
            "objects": [
                {
                    "object_id": "abs-1",
                    "name": "ABS On Supertack",
                    "session_id": sid_abs,
                    "x_mm": 60.0,
                    "y_mm": 60.0,
                    "width_mm": 20.0,
                    "height_mm": 10.0,
                    "params": _base_generate_params(
                        20.0,
                        printer_id="bambu-h2d",
                        slicer="BambuStudio",
                        nozzle_size="0.4",
                        device_profile_id="BambuStudio:bbl:bambu-lab-h2d:0.4",
                        build_plate_id="supertack-plate",
                    ),
                }
            ],
        },
    )
    assert res_abs.status_code == 422, res_abs.text
    detail = res_abs.json()["detail"]
    assert isinstance(detail, dict)
    assert detail["error"] == "native_material_selection_required"
    assert detail["material_selection"]["ready"] is False
    assert any(
        issue["code"] == "native_material_plate_incompatible"
        for issue in detail["material_selection"]["issues"]
    )
    pool.submit_timed.assert_not_called()


def test_generate_plate_prusaslicer_8t_mixed_coating_does_not_exceed_native_capacity(
    tmp_path: Path,
) -> None:
    """#46 P1 #3: PrusaSlicer 8-toolhead merge omits unused trailing slots so coating stays <= 8."""
    import trimesh
    from api.routers.converter.generate import (
        _align_plate_material_slots,
    )
    from utils.fatcat_metadata import select_metadata_target
    from utils.merged_bambu_3mf_writer import (
        MergedBambu3MFWriter,
        MergedItem,
        build_centered_layout_transform,
        read_layout_source,
    )
    from utils.slicer_3mf_writer import Slicer3MFWriter

    def _write_prusa_8t_3mf(path: Path, *, with_coating: bool) -> None:
        writer = Slicer3MFWriter(
            str(path),
            slicer="PrusaSlicer",
            printer_id="prusa-core-one-indx-8t",
            nozzle_size="0.4",
            device_profile_id="PrusaSlicer:prusa-coreone-indx-8t:0.4",
        )
        colors = [
            ("White", [255, 255, 255]),
            ("Red", [193, 46, 31]),
            ("Yellow", [244, 238, 42]),
            ("Blue", [10, 41, 137]),
        ]
        for idx, (name, rgb) in enumerate(colors):
            mesh = trimesh.creation.box((10.0, 10.0, 0.4))
            mesh.apply_translation([idx * 12.0, 0.0, 0.2])
            mesh.metadata["name"] = name
            writer.add_mesh(mesh, name=name, color_rgb=rgb)
        if with_coating:
            coat = trimesh.creation.box((46.0, 10.0, 0.16))
            coat.apply_translation([18.0, 0.0, -0.08])
            coat.metadata["name"] = "Coating"
            coat.metadata["bambu_material_name"] = "Clear PLA"
            writer.add_mesh(coat, name="Coating", color_rgb=[200, 200, 200])
        writer.export()

    src_plain = tmp_path / "obj_plain.3mf"
    src_coat = tmp_path / "obj_coat.3mf"
    merged_out = tmp_path / "merged_8t.3mf"
    _write_prusa_8t_3mf(src_plain, with_coating=False)
    _write_prusa_8t_3mf(src_coat, with_coating=True)

    target = select_metadata_target(
        slicer="PrusaSlicer",
        printer_id="prusa-core-one-indx-8t",
        device_profile_id="PrusaSlicer:prusa-coreone-indx-8t:0.4",
        nozzle_size="0.4",
        build_plate_id=None,
    )
    source1 = read_layout_source(src_plain, metadata_target=target)
    source2 = read_layout_source(src_coat, metadata_target=target)
    bounds1, raw1, used1 = source1.bounds_xyz, source1.slots, source1.used_slot_indices
    bounds2, raw2, used2 = source2.bounds_xyz, source2.slots, source2.used_slot_indices
    assert len(raw1) == 8 and len(raw2) == 8
    assert used1 == {0, 1, 2, 3}
    assert used2 == {0, 1, 2, 3, 4}

    aligned = _align_plate_material_slots(
        [raw1, raw2],
        canonical_base_names=["White", "Red", "Yellow", "Blue"],
        used_slot_indices_per_object=[used1, used2],
    )
    assert [s.slot_id for s in aligned[0]] == [0, 1, 2, 3]
    assert [s.slot_id for s in aligned[1]] == [0, 1, 2, 3, 4]

    t1 = build_centered_layout_transform(
        min_x=bounds1[0], max_x=bounds1[1], min_y=bounds1[2], max_y=bounds1[3], min_z=bounds1[4],
        x_mm=60.0, y_mm=100.0,
    )
    t2 = build_centered_layout_transform(
        min_x=bounds2[0], max_x=bounds2[1], min_y=bounds2[2], max_y=bounds2[3], min_z=bounds2[4],
        x_mm=150.0, y_mm=100.0,
    )
    MergedBambu3MFWriter().write_layout(
        [
            MergedItem("Plain", src_plain, aligned[0], 0.0, 0.0),
            MergedItem("Coated", src_coat, aligned[1], 0.0, 0.0),
        ],
        merged_out,
        build_transforms=[t1, t2],
        overview_png_bytes=None,
        metadata_target=target,
        printer_id="prusa-core-one-indx-8t",
        nozzle_size="0.4",
        device_profile_id="PrusaSlicer:prusa-coreone-indx-8t:0.4",
        build_plate_id=None,
        enable_wipe_tower_auto_placement=True,
    )
    assert merged_out.exists()


def test_generate_plate_preflight_checks_all_coating_materials_and_material_archive_locked_z_face() -> None:
    """#46 P2 #8 + P1 #6: union preflight validates every distinct coating_material & Material Archive Locked-Z uses face=down."""
    from unittest.mock import patch
    from api.routers.converter.generate import (
        _require_plate_union_material_selection,
        _validate_plate_locked_z_preflight,
    )
    from api.schemas.converter import (
        CoatingMaterialReference,
        ColorMode,
        ConvertGenerateRequest,
        StructureMode,
    )

    coat_a = CoatingMaterialReference(source="palette", key="Clear PLA")
    coat_b = CoatingMaterialReference(source="palette", key="Clear PETG")
    req_coat_a = ConvertGenerateRequest(
        lut_name="example",
        enable_coating=True,
        coating_material=coat_a,
    )
    req_coat_b = ConvertGenerateRequest(
        lut_name="example",
        enable_coating=True,
        coating_material=coat_b,
    )
    seen_coatings: list[object] = []

    def _capture_require(req, _session, *, plate_checks=None):
        seen_coatings.append(req.coating_material)

    with patch(
        "api.routers.converter.generate.require_material_selection",
        side_effect=_capture_require,
    ):
        _require_plate_union_material_selection(
            [
                ("Obj A", {"material_source": "lut"}, req_coat_a),
                ("Obj B", {"material_source": "lut"}, req_coat_b),
            ],
            req_coat_a,
        )
    assert seen_coatings == [coat_a, coat_b]

    # Material Archive with lingering color_mode=5-Color Extended must validate Locked-Z with face="down"
    # (optical layers 0..400um at 80um, coarse backing 400..800um at 200um).
    ma_req = ConvertGenerateRequest(
        lut_name="example",
        color_mode=ColorMode.FIVE_COLOR_EXT,
        structure_mode=StructureMode.SINGLE_SIDED,
        spacer_thick=0.40,
        layer_height_mm=0.08,
    )
    ma_session: dict[str, object] = {
        "material_source": "material_archive",
        "material_layer_count": 5,
        "material_layer_height_mm": 0.08,
    }
    # Face-down boundaries [0, 80, 160, 240, 320, 400, 600, 800] succeed ONLY when face="down"
    # (face="up" expects coarse backing first, then 5 fine optical layers, so it would raise 422).
    _validate_plate_locked_z_preflight(
        [("MA Obj", ma_session, ma_req)],
        (0, 80, 160, 240, 320, 400, 600, 800),
        first_params=ma_req,
    )


def _lifecycle_plate(harness: dict, count: int = 2) -> dict:
    """A plate with independent sessions; no optional client revisions supplied."""
    tmp_path = harness["tmp_path"]
    lut_path = _write_test_rybw_lut(tmp_path / "lifecycle.npz")
    objects = []
    for index in range(count):
        name = f"part-{index}"
        session = _seed_plate_object_session(
            harness["store"], tmp_path, name=name, size_px=(8, 4),
            color_rgb=(255, 0, 0), lut_path=lut_path, target_width_mm=20.0,
        )
        objects.append({
            "object_id": name, "name": name, "session_id": session,
            "x_mm": 50.0 + index * 50.0, "y_mm": 50.0, "width_mm": 20.0, "height_mm": 10.0,
            "params": _base_generate_params(20.0),
        })
    return {"plate_width_mm": 350.0, "plate_depth_mm": 320.0, "objects": objects}


@pytest.mark.parametrize("revision", ["editor_content_revision", "editor_selection_revision"])
def test_plate_rechecks_all_source_revisions_before_publication(
    plate_route_harness: dict, monkeypatch: pytest.MonkeyPatch, revision: str,
) -> None:
    """An edit during the final merge invalidates the whole plate, including early finishers."""
    from unittest.mock import Mock
    from api.routers.converter import generate

    harness = plate_route_harness
    body = _lifecycle_plate(harness)
    first = body["objects"][0]["session_id"]
    write = generate._write_generated_plate
    register = Mock(wraps=harness["registry"].register_path)
    merged = []

    def edit_during_merge(*args):
        warnings = write(*args)
        merged.append(args[-1])
        harness["store"].put(first, revision, 1)
        return warnings

    monkeypatch.setattr(generate, "_write_generated_plate", edit_during_merge)
    monkeypatch.setattr(harness["registry"], "register_path", register)
    response = harness["client"].post("/api/convert/generate-plate", json=body)
    assert response.status_code == 409, response.text
    assert "changed" in response.json()["detail"]
    assert len(merged) == 1 and not merged[0].exists()
    assert not list((harness["tmp_path"] / "models").glob("*.3mf"))
    register.assert_not_called()


def test_plate_preflight_freezes_even_queued_inputs_without_client_revisions(
    plate_route_harness: dict,
) -> None:
    harness = plate_route_harness
    body = _lifecycle_plate(harness)
    second = body["objects"][1]["session_id"]
    pool = harness["pool"]
    pool.max_workers = 1
    run = pool.submit_timed.side_effect

    async def edit_queued_source(*args):
        result = await run(*args)
        harness["store"].put(second, "editor_content_revision", 1)
        return result

    pool.submit_timed.side_effect = edit_queued_source
    response = harness["client"].post("/api/convert/generate-plate", json=body)
    assert response.status_code == 409, response.text
    assert pool.submit_timed.await_count == 1
    assert not list((harness["tmp_path"] / "models").glob("*.3mf"))


def test_plate_only_copies_each_session_once(
    plate_route_harness: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import Mock
    from api.routers.converter import generate

    harness = plate_route_harness
    body = _lifecycle_plate(harness)
    capture = Mock(wraps=generate._snapshot_generation_session)
    monkeypatch.setattr(generate, "_snapshot_generation_session", capture)
    response = harness["client"].post("/api/convert/generate-plate", json=body)
    assert response.status_code == 200, response.text
    assert capture.call_count == len(body["objects"])
    for item in body["objects"]:
        harness["store"].close(item["session_id"])
    assert harness["client"].get(response.json()["download_url"]).status_code == 200


@pytest.mark.asyncio
async def test_plate_cancel_reclaims_completed_and_in_flight_outputs(plate_route_harness: dict) -> None:
    """Cancellation must neither leak late worker files nor start the next queued item."""
    import asyncio
    from api.routers.converter.generate import convert_generate_plate
    from api.schemas.converter import PlateGenerateRequest

    harness = plate_route_harness
    body = PlateGenerateRequest.model_validate(_lifecycle_plate(harness, 3))
    pool = harness["pool"]
    pool.max_workers = 1
    second_started = asyncio.Event()
    finish = asyncio.Event()
    outputs: list[Path] = []

    async def worker(_fn, image, *_args):
        if Path(image).stem == "part-1":
            second_started.set()
            await finish.wait()
        threemf = Path(image).with_suffix(".3mf")
        glb = Path(image).with_suffix(".glb")
        for output in (threemf, glb):
            output.write_bytes(b"intermediate")
            outputs.append(output)
        return {"threemf_path": str(threemf), "glb_path": str(glb)}, {}

    pool.submit_timed.side_effect = worker
    job = asyncio.create_task(convert_generate_plate(body, harness["store"], harness["registry"], pool))
    try:
        await asyncio.wait_for(second_started.wait(), timeout=5)
        job.cancel()
        await asyncio.sleep(0)
    finally:
        finish.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(job, timeout=5)
    assert not [output for output in outputs if output.exists()]
    assert len(outputs) == 4
    assert pool.submit_timed.await_count == 2


def test_plate_reuses_only_identical_native_material_checks_within_one_request(
    plate_route_harness: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import Mock
    from core import export_material_selection as materials

    native = Mock(wraps=materials.resolve_project_materials)
    monkeypatch.setattr(materials, "resolve_project_materials", native)
    harness = plate_route_harness
    body = _lifecycle_plate(harness)
    for request_count in (1, 2):
        response = harness["client"].post("/api/convert/generate-plate", json=body)
        assert response.status_code == 200, response.text
        # The union and both objects use exactly the same native records.
        # A subsequent request must do its own checks.
        assert native.call_count == request_count


def test_plate_different_material_records_are_still_checked(
    plate_route_harness: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import Mock
    from core import export_material_selection as materials

    harness = plate_route_harness
    body = _lifecycle_plate(harness)
    native = Mock(wraps=materials.resolve_project_materials)
    monkeypatch.setattr(materials, "resolve_project_materials", native)
    from utils.lut_manager import LUTManager

    # Same LUT name and slot labels but a different source palette on one
    # object. A name-only key would incorrectly reuse the first result.
    session = harness["store"].get(body["objects"][1]["session_id"])
    _, _, metadata = LUTManager.load_lut_with_metadata(session["lut_path"])
    metadata.palette[0].hex_color = "#888888"
    session["preview_cache"]["lut_metadata"] = metadata
    response = harness["client"].post("/api/convert/generate-plate", json=body)
    assert response.status_code == 200, response.text
    assert native.call_count == 2
    assert native.call_args_list[0].args[0] != native.call_args_list[1].args[0]
