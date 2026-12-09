"""Verify real bitmap cloisonné exports retain printable wire geometry."""
from __future__ import annotations

from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import json

import numpy as np
from PIL import Image, ImageDraw
import pytest
import trimesh

from config import ModelingMode
from core.converter import generate_final_model
from core.errors import CoreValidationError
from core.pipeline import s09_export_3mf, s10_color_recipe, s11_glb_preview
from core.pipeline.processing_ops.wireframe_extractor import extract_wireframe_mask


def test_wire_detects_equal_grayscale_colours_without_tracing_transparency() -> None:
    # Both red and green become luminance 76 in the old grayscale conversion.
    rgb = np.zeros((8, 12, 3), dtype=np.uint8)
    rgb[1:7, 1:6] = (255, 0, 0)
    rgb[1:7, 6:11] = (0, 129, 0)
    solid = np.any(rgb != 0, axis=-1)
    result = extract_wireframe_mask(rgb, 0.1, 0.4, mask_solid=solid)
    expected = np.zeros_like(solid)
    expected[1:7, 4:8] = True
    np.testing.assert_array_equal(result, expected)
    uniform = np.where(solid[..., None], np.array([255, 0, 0]), 0)
    assert not extract_wireframe_mask(uniform, 0.1, 0.4, mask_solid=solid).any()


def _generate(tmp_path: Path, mode: ModelingMode, *, uniform: bool = False):
    image = Image.new("RGBA", (120, 100))
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, 105, 88), fill="white")
    if not uniform:
        draw.rectangle((13, 14, 55, 55), fill="#d12428")
        draw.rectangle((56, 14, 102, 55), fill="#1c40b7")
        draw.rectangle((13, 56, 102, 84), fill="#ffe980")
    artwork = tmp_path / "cloisonne.png"
    image.save(artwork)
    lut = next(Path("lut-preset").glob("*RYBW*.npy"))
    return generate_final_model(
        image_path=str(artwork), lut_path=str(lut), target_width_mm=45,
        spacer_thick=1, structure_mode="Single-sided", color_mode="4-Color (RYBW)",
        add_loop=False, loop_width=4, loop_length=8, loop_hole=2.5,
        loop_pos=None, modeling_mode=mode,
        enable_cloisonne=True, wire_width_mm=0.7, wire_height_mm=0.4,
        separate_backing=True, printer_id="bambu-lab-x2d", nozzle_size="0.4",
        slicer="BambuStudio", device_profile_id="BambuStudio:bbl:bambu-lab-x2d:0.4",
    )


@pytest.mark.parametrize("mode", [ModelingMode.PIXEL, ModelingMode.HIGH_FIDELITY])
def test_preview_and_x2d_project_include_the_same_raised_wire(
    tmp_path: Path, mode: ModelingMode, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(s09_export_3mf, "MODELS_DIR", str(tmp_path))
    monkeypatch.setattr(s10_color_recipe, "OUTPUT_DIR", str(tmp_path))
    monkeypatch.setattr(s11_glb_preview, "OUTPUT_DIR", str(tmp_path))
    output, preview, _, message, _ = _generate(tmp_path, mode)
    assert output is not None and preview is not None, message
    with ZipFile(output) as archive:
        settings = json.loads(archive.read("Metadata/project_settings.config"))
        assert settings["printer_model"] == "Bambu Lab X2D"
        model = ET.fromstring(archive.read("Metadata/model_settings.config"))
        names = {
            part.get("id"): part.find("./metadata[@key='name']").get("value")
            for part in model.findall(".//part")
        }
        wire_id = next(identity for identity, name in names.items() if name == "Wire")
        wire_part = model.find(f".//part[@id='{wire_id}']")
        wire_slot = int(wire_part.find("./metadata[@key='extruder']").get("value"))
        assert settings["filament_colour"][wire_slot - 1].upper() == "#DAA520"
        assert all(
            int(part.find("./metadata[@key='extruder']").get("value")) != wire_slot
            for part in model.findall(".//part") if part.get("id") != wire_id
        )
        solids = {}
        for filename in archive.namelist():
            if not filename.endswith(".model"):
                continue
            for obj in ET.fromstring(archive.read(filename)).findall(".//{*}object"):
                mesh = obj.find("./{*}mesh")
                if mesh is None:
                    continue
                vertices = [[float(v.get(axis)) for axis in "xyz"] for v in mesh.findall(".//{*}vertex")]
                faces = [[int(f.get(f"v{i}")) for i in (1, 2, 3)] for f in mesh.findall(".//{*}triangle")]
                solids[names[obj.get("id")]] = trimesh.Trimesh(vertices, faces, process=False)
        assert solids["Wire"].is_volume
        assert all(mesh.is_volume for mesh in solids.values())
    scene = trimesh.load(preview, force="scene")
    assert scene.geometry["Wire"].is_volume
    np.testing.assert_allclose(scene.geometry["Wire"].extents, solids["Wire"].extents, atol=3e-4)
    assert scene.geometry["Wire"].extents[2] == pytest.approx(0.4, abs=5e-7)
    assert scene.geometry["Wire"].bounds[0, 2] > scene.geometry["Backing"].bounds[1, 2]


def test_solid_colour_does_not_export_as_successful_cloisonne(tmp_path: Path) -> None:
    with pytest.raises(CoreValidationError, match="adjacent solid colours"):
        _generate(tmp_path, ModelingMode.PIXEL, uniform=True)


def test_native_svg_mode_cannot_silently_discard_requested_wires(tmp_path: Path) -> None:
    with pytest.raises(CoreValidationError, match="High-Fidelity or Pixel"):
        _generate(tmp_path, ModelingMode.VECTOR)
