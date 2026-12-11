"""Exercise physical Z plans through real voxel, mesh, and native 3MF writers."""

import json
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import pytest
from PIL import Image

from config import LUTMetadata, ModelingMode
from core.pipeline import s06_voxel_building as s06
from core.pipeline import s07_mesh_generation as s07
from core.pipeline import s09_export_3mf as s09
from utils.slicer_3mf_writer import export_scene_with_slicer_metadata


CASES = [
    ("4-Color", "Single-sided", [0, 80, 160, 360, 560, 760],
     [0, 80, 160, 760], [0, 1, 4], (2, 4), "down"),
    ("5-Color Extended", "Single-sided", [0, 200, 400, 600, 680, 760],
     [0, 600, 680, 760], [4, 1, 0], (0, 2), "up"),
    ("4-Color", "Single-sided face-up", [0, 200, 400, 600, 680, 760],
     [0, 600, 680, 760], [4, 1, 0], (0, 2), "up"),
    ("4-Color", "Double-sided", [0, 80, 160, 360, 560, 760, 840, 920],
     [0, 80, 160, 760, 840, 920], [0, 1, 4, 1, 0], (2, 4), "double"),
]


def _context(boundaries: list[int] | None, **overrides) -> dict:
    context = {
        "material_matrix": np.array([[[0, 1]]], dtype=np.int16),
        "mask_solid": np.ones((1, 1), dtype=bool),
        "spacer_thick": 0.60,
        "structure_mode": "Single-sided",
        "color_mode": "4-Color",
        "backing_color_id": 4,
        "matched_rgb": np.zeros((1, 1, 3), dtype=np.uint8),
        "pixel_scale": 0.5,
        "slot_names": [f"Slot {index}" for index in range(5)],
        "preview_colors": {index: (40 * index, 100, 160, 255) for index in range(5)},
        "modeling_mode": ModelingMode.HIGH_FIDELITY,
        "target_h": 1,
        "target_w": 1,
        "layer_height_mm": 0.08,
        "disable_material_dilation": True,
    }
    if boundaries is not None:
        context["plate_z_boundaries_um"] = boundaries
    context.update(overrides)
    return context


@pytest.mark.parametrize(
    ("color_mode", "structure_mode", "boundaries", "compact_edges", "labels", "backing_range", "face"),
    CASES,
)
def test_s06_compacts_backing_without_changing_the_plate_plan(
    color_mode, structure_mode, boundaries, compact_edges, labels, backing_range, face,
) -> None:
    result = s06.run(_context(boundaries, color_mode=color_mode, structure_mode=structure_mode))

    assert "error" not in result, result.get("error")
    np.testing.assert_array_equal(result["voxel_z_edges"], compact_edges)
    np.testing.assert_array_equal(result["full_matrix"][:, 0, 0], labels)
    assert result["voxel_z_unit_mm"] == 0.001
    assert result["total_layers"] == len(boundaries) - 1
    metadata = result["backing_metadata"]
    assert metadata["backing_z_range"] == backing_range
    assert metadata["backing_z_min_map"][0, 0] == backing_range[0]
    assert metadata["backing_z_max_map"][0, 0] == backing_range[1]
    assert metadata["backing_color_id"] == 4
    assert result["bambu_base_height_mm"] == pytest.approx(0.60)
    assert result["bambu_color_height_mm"] == pytest.approx(0.16)
    assert result["bambu_face_orientation"] == face


@pytest.mark.parametrize(
    ("color_mode", "structure_mode", "boundaries", "compact_edges", "labels", "backing_range", "face"),
    CASES,
)
def test_s07_real_meshes_preserve_material_order_and_physical_z(
    color_mode, structure_mode, boundaries, compact_edges, labels, backing_range, face,
) -> None:
    result = s06.run(_context(boundaries, color_mode=color_mode, structure_mode=structure_mode))
    assert "error" not in result, result.get("error")
    result = s07.run(result)

    assert "error" not in result, result.get("error")
    assert result["transform"][2, 2] == 0.001
    assert result["scene"].bounds[0, 2] == pytest.approx(0.0)
    assert result["scene"].bounds[1, 2] == pytest.approx(boundaries[-1] / 1000)
    for material in (0, 1, 4):
        mesh = result["scene"].geometry[f"Slot {material}"]
        assert mesh.is_watertight
        expected_intervals = [
            (compact_edges[index] / 1000, compact_edges[index + 1] / 1000)
            for index, label in enumerate(labels) if label == material
        ]
        actual_intervals = sorted(
            tuple(component.bounds[:, 2]) for component in mesh.split(only_watertight=False)
        )
        np.testing.assert_allclose(actual_intervals, expected_intervals, rtol=0, atol=1e-8)
        assert mesh.volume == pytest.approx(
            0.25 * sum(upper - lower for lower, upper in expected_intervals), abs=1e-8,
        )


def test_different_object_recipes_share_the_same_z_boundaries() -> None:
    boundaries = [0, 80, 160, 360, 560, 760]
    first = s06.run(_context(boundaries))
    second = s06.run(_context(
        boundaries, material_matrix=np.array([[[1, 0]]], dtype=np.int16),
    ))
    np.testing.assert_array_equal(first["voxel_z_edges"], second["voxel_z_edges"])
    first_scene = s07.run(first)["scene"]
    second_scene = s07.run(second)["scene"]
    np.testing.assert_allclose(first_scene.geometry["Slot 0"].bounds[:, 2], [0.0, 0.08])
    np.testing.assert_allclose(second_scene.geometry["Slot 0"].bounds[:, 2], [0.08, 0.16])
    np.testing.assert_allclose(first_scene.geometry["Slot 4"].bounds[:, 2], [0.16, 0.76])
    np.testing.assert_allclose(second_scene.geometry["Slot 4"].bounds[:, 2], [0.16, 0.76])


@pytest.mark.parametrize(
    "overrides",
    [
        {"material_matrix": np.array([[[0]]], dtype=np.int16)},
        {"layer_height_mm": 0.10},
        {"layer_height_mm": 0.0},
        {"material_matrix": np.array([[[0, 5]]], dtype=np.int16)},
        {"material_matrix": np.array([[[0, -2]]], dtype=np.int16)},
        {"backing_color_id": 5},
        {"backing_color_id": -2},
        {"lut_metadata": LUTMetadata(layer_height_mm=0.10)},
        {"spacer_thick": 0.64},
        {"enable_relief": True},
        {"enable_cloisonne": True},
        {"enable_fridge_magnet": True},
        {"enable_coating": True},
        {"enable_outline": True},
        {"add_loop": True},
        {"backing_output": "separate_project"},
    ],
)
def test_s06_refuses_incompatible_or_unconnected_features(overrides: dict) -> None:
    context = _context([0, 80, 160, 360, 560, 760], **overrides)
    with pytest.raises(ValueError):
        s06.run(context)
    assert "full_matrix" not in context


def test_absent_requested_layer_height_uses_the_actual_lut_calibration() -> None:
    result = s06.run(_context(
        [0, 100, 200, 400, 600, 800], layer_height_mm=None,
        lut_metadata=LUTMetadata(layer_height_mm=0.10),
    ))
    assert "error" not in result, result.get("error")
    np.testing.assert_array_equal(result["voxel_z_edges"], [0, 100, 200, 800])
    mesh = s07.run(result)["scene"].geometry["Slot 1"]
    np.testing.assert_allclose(mesh.bounds[:, 2], [0.10, 0.20], rtol=0, atol=1e-8)


def test_air_padding_remains_empty_on_the_shared_z_plan() -> None:
    result = s06.run(_context(
        [0, 80, 160, 360, 560, 760],
        material_matrix=np.array([[[-1, 1]]], dtype=np.int16),
    ))
    assert "error" not in result, result.get("error")
    scene = s07.run(result)["scene"]
    assert "Slot 0" not in scene.geometry
    np.testing.assert_allclose(scene.geometry["Slot 1"].bounds[:, 2], [0.08, 0.16])
    np.testing.assert_allclose(scene.geometry["Slot 4"].bounds[:, 2], [0.16, 0.76])


def test_caller_mutation_cannot_replace_the_plan_after_voxel_generation() -> None:
    source_boundaries = [0, 80, 160, 360, 560, 760]
    context = s06.run(_context(source_boundaries))
    source_boundaries[-1] = 800
    assert context["plate_z_boundaries_um"] == (0, 80, 160, 360, 560, 760)
    np.testing.assert_array_equal(context["voxel_z_edges"], [0, 80, 160, 760])


def test_legacy_flat_path_keeps_existing_layer_coordinates() -> None:
    result = s06.run(_context(None, spacer_thick=0.64))
    assert "error" not in result, result.get("error")
    np.testing.assert_array_equal(result["voxel_z_edges"], [0, 1, 2, 10])
    assert result["total_layers"] == 10
    result = s07.run(result)
    assert result["scene"].bounds[1, 2] == pytest.approx(0.80)


@pytest.mark.parametrize(
    ("color_mode", "structure_mode", "boundaries", "compact_edges", "labels", "backing_range", "face"),
    CASES,
)
def test_real_s09_package_geometry_and_native_ranges_use_the_same_physical_plan(
    tmp_path, monkeypatch, color_mode, structure_mode, boundaries,
    compact_edges, labels, backing_range, face,
) -> None:
    image_path = tmp_path / "source.png"
    Image.new("RGB", (1, 1), (255, 255, 255)).save(image_path)
    monkeypatch.setattr(s09, "MODELS_DIR", str(tmp_path))
    monkeypatch.setattr(s09, "generate_model_filename", lambda *_args, **_kwargs: "physical-plan.3mf")
    context = _context(
        boundaries, color_mode=color_mode, structure_mode=structure_mode,
        image_path=str(image_path), printer_id="bambu-h2d", slicer="BambuStudio",
        nozzle_size="0.4", center_on_bed=False,
        enable_wipe_tower_auto_placement=False,
    )
    result = s09.run(s07.run(s06.run(context)))
    assert "error" not in result, result.get("error")

    namespace = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
    with zipfile.ZipFile(result["out_path"]) as package:
        project = json.loads(package.read("Metadata/project_settings.config"))
        assert float(project["layer_height"]) == pytest.approx(0.08)
        assert float(project["initial_layer_print_height"]) == pytest.approx(
            0.20 if face == "up" else 0.08,
        )
        z_values = set()
        for name in package.namelist():
            if name.startswith("3D/Objects/") and name.endswith(".model"):
                root = ET.fromstring(package.read(name))
                z_values.update(
                    float(vertex.attrib["z"])
                    for vertex in root.findall(".//m:vertex", namespace)
                )
        # Native mesh vertices are serialized through float32 coordinates.
        np.testing.assert_allclose(
            sorted(z_values), [edge / 1000 for edge in compact_edges], rtol=0, atol=1e-7,
        )
        ranges_root = ET.fromstring(package.read("Metadata/layer_config_ranges.xml"))
        ranges = sorted(
            (
                float(item.attrib["min_z"]), float(item.attrib["max_z"]),
                float(item.find("./option[@opt_key='layer_height']").text),
            )
            for item in ranges_root.findall("./object/range")
            if item.find("./option[@opt_key='layer_height']") is not None
        )
        expected = {
            "down": [(0, .16, .08), (.16, .76, .20)],
            "up": [(0, .60, .20), (.60, .76, .08)],
            "double": [(0, .16, .08), (.16, .76, .20), (.76, .92, .08)],
        }[face]
        np.testing.assert_allclose(ranges, expected, rtol=0, atol=1e-8)


def test_convert_generate_schema_and_worker_params_plumb_plate_z_boundaries() -> None:
    from pydantic import ValidationError
    from api.routers.converter.generation_params import build_generation_worker_params
    from api.schemas.converter import ConvertGenerateRequest

    req = ConvertGenerateRequest(
        lut_name="test_lut",
        plate_z_boundaries_um=[0, 80, 160, 360, 560, 760],
    )
    assert req.plate_z_boundaries_um == (0, 80, 160, 360, 560, 760)
    worker_params = build_generation_worker_params(req)
    assert worker_params["plate_z_boundaries_um"] == [0, 80, 160, 360, 560, 760]

    omitted = ConvertGenerateRequest(lut_name="test_lut")
    assert omitted.plate_z_boundaries_um is None
    assert build_generation_worker_params(omitted)["plate_z_boundaries_um"] is None

    for bad in ([0], [80, 160], [0, 80, 80], [0, 80.5], "0,80,160"):
        with pytest.raises(ValidationError):
            ConvertGenerateRequest(lut_name="test_lut", plate_z_boundaries_um=bad)


def test_worker_generate_model_forwards_plate_z_boundaries_and_raises_domain_validation_error(
    tmp_path, monkeypatch,
) -> None:
    from api.errors import to_http_exception
    from api.workers.converter_workers import worker_generate_model
    from core.plate_z_plan import PlateZPlanError
    import core.converter as conv_mod

    image_path = tmp_path / "source.png"
    Image.new("RGB", (2, 2), (255, 0, 0)).save(image_path)

    captured: dict = {}

    def _fake_convert_image_to_3d(
        image_path,
        lut_path,
        target_width_mm,
        spacer_thick,
        structure_mode,
        color_mode,
        add_loop,
        loop_width,
        loop_length,
        loop_hole,
        loop_pos,
        modeling_mode=None,
        color_layers=None,
        layer_height_mm=None,
        *args,
        **kwargs,
    ):
        captured.update(kwargs)
        captured["spacer_thick"] = spacer_thick
        captured["color_layers"] = color_layers
        captured["layer_height_mm"] = layer_height_mm
        from core.plate_z_plan import resolve_flat_plate_z_plan

        if kwargs.get("plate_z_boundaries_um") is not None:
            resolve_flat_plate_z_plan(
                kwargs["plate_z_boundaries_um"],
                optical_layers=int(color_layers or 2),
                optical_layer_height_mm=float(layer_height_mm or 0.08),
                backing_thickness_mm=float(spacer_thick),
                face="down",
            )
        out_3mf = tmp_path / "out.3mf"
        out_3mf.write_bytes(b"3mf")
        return str(out_3mf), None, None, "ok", None

    monkeypatch.setattr(conv_mod, "convert_image_to_3d", _fake_convert_image_to_3d)

    res = worker_generate_model(
        str(image_path),
        "dummy.npy",
        {
            "target_width_mm": 20.0,
            "spacer_thick": 0.60,
            "structure_mode": "Single-sided",
            "color_mode": "4-Color",
            "add_loop": False,
            "loop_width": 4.0,
            "loop_length": 8.0,
            "loop_hole": 2.5,
            "loop_pos": None,
            "color_layers": 2,
            "layer_height_mm": 0.08,
            "plate_z_boundaries_um": [0, 80, 160, 360, 560, 760],
        },
    )
    assert res["threemf_path"] == str(tmp_path / "out.3mf")
    assert captured["plate_z_boundaries_um"] == [0, 80, 160, 360, 560, 760]

    with pytest.raises(PlateZPlanError) as exc_info:
        worker_generate_model(
            str(image_path),
            "dummy.npy",
            {
                "target_width_mm": 20.0,
                "spacer_thick": 0.64,
                "structure_mode": "Single-sided",
                "color_mode": "4-Color",
                "add_loop": False,
                "loop_width": 4.0,
                "loop_length": 8.0,
                "loop_hole": 2.5,
                "loop_pos": None,
                "color_layers": 2,
                "layer_height_mm": 0.08,
                "plate_z_boundaries_um": [0, 80, 160, 360, 560, 760],
            },
        )
    http_exc = to_http_exception(exc_info.value, "3MF layout")
    assert http_exc.status_code == 422
    assert "Backing thickness" in str(http_exc.detail)


def test_worker_generate_model_surface_overlay_rejects_explicit_plate_z_plan(tmp_path) -> None:
    from api.workers.converter_workers import worker_generate_model_surface_overlay
    from core.plate_z_plan import PlateZPlanError

    image_path = tmp_path / "source.png"
    Image.new("RGB", (2, 2), (255, 0, 0)).save(image_path)

    with pytest.raises(PlateZPlanError, match="model surface overlay"):
        worker_generate_model_surface_overlay(
            str(image_path),
            "dummy.npy",
            {
                "plate_z_boundaries_um": [0, 80, 160, 360, 560, 760],
                "converter_params": {
                    "plate_z_boundaries_um": [0, 80, 160, 360, 560, 760],
                },
            },
        )


def test_native_writer_rejects_plate_layers_beyond_real_device_limits(tmp_path) -> None:
    context = s07.run(s06.run(_context([0, 80, 160, 360, 560, 760])))
    with pytest.raises(ValueError, match="(?i)(height|maximum|minimum|limit)"):
        export_scene_with_slicer_metadata(
            scene=context["scene"], output_path=str(tmp_path / "invalid-device-height.3mf"),
            slot_names=context["valid_slot_names"], preview_colors=context["preview_colors"],
            printer_id="bambu-h2d", slicer="BambuStudio", nozzle_size="0.4",
            plate_z_boundaries_um=[0, 80, 160, 1160],
            enable_wipe_tower_auto_placement=False,
        )
    assert not (tmp_path / "invalid-device-height.3mf").exists()


@pytest.mark.parametrize(
    "settings",
    [{"layer_height": "0.10"}, {"initial_layer_height": "0.20"},
     {"initial_layer_print_height": "0.20"}],
)
def test_native_writer_rejects_process_overrides_that_move_the_shared_layers(tmp_path, settings) -> None:
    boundaries = [0, 80, 160, 360, 560, 760]
    context = s07.run(s06.run(_context(boundaries)))
    output_path = tmp_path / "conflicting-process.3mf"
    with pytest.raises(ValueError, match="(?i)conflict"):
        export_scene_with_slicer_metadata(
            scene=context["scene"], output_path=str(output_path), settings=settings,
            slot_names=context["valid_slot_names"], preview_colors=context["preview_colors"],
            printer_id="bambu-h2d", slicer="BambuStudio", nozzle_size="0.4",
            plate_z_boundaries_um=boundaries, enable_wipe_tower_auto_placement=False,
        )
    assert not output_path.exists()
