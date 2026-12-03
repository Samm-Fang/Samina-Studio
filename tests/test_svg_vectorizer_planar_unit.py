"""Unit and API tests for Samina's zero-pinhole planar SVG vectorizer.

Covers:
- Smooth gradient + transparent border (100% opaque coverage, zero pinholes, fill-only SVG)
- Auto-color CIELAB Delta E monotonicity
- Salient detail preservation (6px vivid blue dot in warm gradient)
- Alpha de-fringing (no fake white-matte ring) and true transparent hole preservation
- Corner solid background removal (remove_background=True)
- Optional anti_seam_stroke=True output attributes
- Unicode Windows filename and WebP decoding via worker_vectorize + input cleanup
- Legacy 23-field payload backward compatibility (schema & FastAPI route)
- FastAPI GET /api/vectorize/defaults and POST /api/vectorize + SVG download
"""

from __future__ import annotations

import io
import json
import os
import re
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

import config
from api.app import app as fastapi_app
from api.app import create_app
from api.dependencies import get_file_registry, get_worker_pool
from api.file_registry import FileRegistry
from api.schemas.vectorizer import VectorizeParams
from api.workers.vectorizer_workers import worker_vectorize
from core.svg_vectorizer import PlanarVectorizeConfig, vectorize_image_to_svg


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _save_smooth_gradient_with_border(path: Path, size: int = 120, border: int = 12) -> int:
    """Create an RGBA image with a transparent border and smooth RGB gradient interior."""
    arr = np.zeros((size, size, 4), dtype=np.uint8)
    span = max(1, size - 2 * border - 1)
    for y in range(border, size - border):
        ty = (y - border) / span
        for x in range(border, size - border):
            tx = (x - border) / span
            r = int(round(20 + 220 * tx))
            g = int(round(30 + 200 * ty))
            b = int(round(220 - 190 * tx))
            arr[y, x] = (r, g, b, 255)
    Image.fromarray(arr, mode="RGBA").save(path, format="PNG")
    return (size - 2 * border) * (size - 2 * border)


class _InProcessPool:
    async def submit(self, fn, *args):
        return fn(*args)


class TestPlanarSvgVectorizerCore:
    """Core planar SVG vectorizer invariants and visual quality tests."""

    def test_smooth_gradient_transparent_border_zero_pinholes_and_fill_only(
        self, tmp_path: Path
    ) -> None:
        img_path = tmp_path / "gradient_border.png"
        expected_opaque = _save_smooth_gradient_with_border(img_path)

        result = vectorize_image_to_svg(img_path, PlanarVectorizeConfig())

        assert result.width == 120
        assert result.height == 120
        assert result.opaque_pixel_count == expected_opaque
        assert result.covered_pixel_count == result.opaque_pixel_count
        assert result.num_shapes > 0
        assert result.num_colors >= 2
        assert len(result.palette) == result.num_colors
        assert "stroke=" not in result.svg_content
        assert 'data-lumina-origin="image-vectorizer"' in result.svg_content

        root = ET.fromstring(result.svg_content)
        assert root.tag.endswith("svg")
        assert root.attrib["width"] == "120"
        assert root.attrib["height"] == "120"
        assert root.attrib["viewBox"] == "0 0 120 120"
        assert root.attrib["data-lumina-origin"] == "image-vectorizer"

        paths = [el for el in root.iter() if el.tag.endswith("path")]
        assert len(paths) == result.num_shapes
        for path_el in paths:
            assert path_el.attrib.get("d")
            assert path_el.attrib.get("fill", "").startswith("#")
            assert "stroke" not in path_el.attrib

    def test_auto_color_delta_e_monotonicity(self, tmp_path: Path) -> None:
        img_path = tmp_path / "gradient_mono.png"
        _save_smooth_gradient_with_border(img_path)

        res_fine = vectorize_image_to_svg(
            img_path,
            PlanarVectorizeConfig(color_mode="auto", color_delta_e=4.0),
        )
        res_coarse = vectorize_image_to_svg(
            img_path,
            PlanarVectorizeConfig(color_mode="auto", color_delta_e=18.0),
        )

        assert res_fine.covered_pixel_count == res_fine.opaque_pixel_count
        assert res_coarse.covered_pixel_count == res_coarse.opaque_pixel_count
        assert res_fine.num_colors >= res_coarse.num_colors
        assert res_fine.num_colors > res_coarse.num_colors

    def test_salient_6px_blue_dot_preserved_in_warm_gradient(self, tmp_path: Path) -> None:
        arr = np.zeros((100, 100, 4), dtype=np.uint8)
        for y in range(100):
            for x in range(100):
                arr[y, x] = (
                    235,
                    int(120 + 80 * (x / 99.0)),
                    int(40 + 30 * (y / 99.0)),
                    255,
                )
        # 6x6 vivid blue dot at center
        arr[47:53, 47:53] = (0, 70, 255, 255)

        img_path = tmp_path / "warm_with_blue_dot.png"
        Image.fromarray(arr, mode="RGBA").save(img_path, format="PNG")

        result = vectorize_image_to_svg(img_path, PlanarVectorizeConfig())

        assert result.covered_pixel_count == result.opaque_pixel_count == 10_000
        assert any(
            abs(r - 0) <= 35 and abs(g - 70) <= 35 and abs(b - 255) <= 35
            for r, g, b in (_hex_to_rgb(c) for c in result.palette)
        ), f"Expected vivid blue dot to be preserved in palette, got {result.palette}"

    def test_alpha_defringe_and_true_transparent_hole_preservation(
        self, tmp_path: Path
    ) -> None:
        size = 120
        arr = np.zeros((size, size, 4), dtype=np.uint8)
        yy, xx = np.ogrid[:size, :size]
        dist = np.sqrt((xx - 60) ** 2 + (yy - 60) ** 2)

        fg = np.array([20.0, 110.0, 150.0])
        solid = (dist >= 20.0) & (dist <= 44.0)
        arr[solid] = (20, 110, 150, 255)

        # Semi-transparent white-matte outer & inner fringes (alpha >= 128 -> opaque boundary)
        fringe_opaque = ((dist >= 18.0) & (dist < 20.0)) | ((dist > 44.0) & (dist <= 46.0))
        a_hi = 170
        rgb_hi = np.round(fg * (a_hi / 255.0) + 255.0 * (1.0 - a_hi / 255.0)).astype(np.uint8)
        arr[fringe_opaque] = (rgb_hi[0], rgb_hi[1], rgb_hi[2], a_hi)

        # Sub-threshold white-matte fringes (alpha < 128 -> stays transparent)
        fringe_trans = ((dist >= 16.0) & (dist < 18.0)) | ((dist > 46.0) & (dist <= 48.0))
        a_lo = 80
        rgb_lo = np.round(fg * (a_lo / 255.0) + 255.0 * (1.0 - a_lo / 255.0)).astype(np.uint8)
        arr[fringe_trans] = (rgb_lo[0], rgb_lo[1], rgb_lo[2], a_lo)

        img_path = tmp_path / "white_matte_donut.png"
        Image.fromarray(arr, mode="RGBA").save(img_path, format="PNG")

        result = vectorize_image_to_svg(img_path, PlanarVectorizeConfig())

        expected_opaque = int(np.count_nonzero(arr[:, :, 3] >= 128))
        assert result.opaque_pixel_count == expected_opaque
        assert result.covered_pixel_count == result.opaque_pixel_count
        assert result.opaque_pixel_count < size * size

        # No fake white / washed-out matte ring color should appear in the palette
        for hex_color in result.palette:
            r, g, b = _hex_to_rgb(hex_color)
            assert not (r > 180 and g > 180 and b > 180), (
                f"Fake white-matte halo color detected in palette: {result.palette}"
            )
        assert any(
            abs(r - 20) <= 15 and abs(g - 110) <= 15 and abs(b - 150) <= 15
            for r, g, b in (_hex_to_rgb(c) for c in result.palette)
        )

        # Verify donut has both outer and inner hole subpaths
        root = ET.fromstring(result.svg_content)
        paths = [el for el in root if el.tag.endswith("path")]
        assert len(paths) == 1
        d_attr = paths[0].attrib["d"]
        assert paths[0].attrib.get("fill-rule") == "evenodd"
        assert len(re.findall(r"M-?\d", d_attr)) >= 2

    def test_remove_corner_solid_background(self, tmp_path: Path) -> None:
        arr = np.full((100, 100, 3), 255, dtype=np.uint8)
        arr[25:75, 25:75] = (200, 40, 60)
        arr[38:62, 38:62] = (30, 130, 210)

        img_path = tmp_path / "white_bg_shape.png"
        Image.fromarray(arr, mode="RGB").save(img_path, format="PNG")

        res_kept = vectorize_image_to_svg(
            img_path,
            PlanarVectorizeConfig(remove_background=False),
        )
        res_removed = vectorize_image_to_svg(
            img_path,
            PlanarVectorizeConfig(remove_background=True),
        )

        assert res_kept.opaque_pixel_count == 10_000
        assert any(
            r >= 245 and g >= 245 and b >= 245
            for r, g, b in (_hex_to_rgb(c) for c in res_kept.palette)
        )

        assert res_removed.opaque_pixel_count == 50 * 50
        assert res_removed.covered_pixel_count == res_removed.opaque_pixel_count
        assert all(
            not (r >= 245 and g >= 245 and b >= 245)
            for r, g, b in (_hex_to_rgb(c) for c in res_removed.palette)
        )
        assert res_removed.num_colors == 2

    def test_optional_anti_seam_stroke_emits_stroke_attributes(self, tmp_path: Path) -> None:
        img_path = tmp_path / "anti_seam.png"
        _save_smooth_gradient_with_border(img_path, size=80, border=8)

        result = vectorize_image_to_svg(
            img_path,
            PlanarVectorizeConfig(anti_seam_stroke=True),
        )

        root = ET.fromstring(result.svg_content)
        stroked_paths = [
            el for el in root.iter()
            if el.tag.endswith("path") and "stroke" in el.attrib
        ]
        assert len(stroked_paths) > 0
        for path_el in stroked_paths:
            stroke = path_el.attrib.get("stroke", "")
            assert stroke.startswith("#")
            assert float(path_el.attrib.get("stroke-width", "0")) > 0.0


class TestWorkerVectorizeUnicodeAndFormats:
    """Worker integration tests for Unicode Windows paths and WebP decoding."""

    def test_unicode_windows_filename_and_webp_decode_and_cleanup(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        out_dir = tmp_path / "输出目录"
        out_dir.mkdir(parents=True)
        monkeypatch.setattr(config, "TEMP_DIR", str(out_dir))

        src_dir = tmp_path / "测试目录"
        src_dir.mkdir(parents=True)

        png_path = src_dir / "测试图片_渐变.png"
        _save_smooth_gradient_with_border(png_path, size=96, border=8)
        assert png_path.exists()

        png_res = worker_vectorize(str(png_path), {})
        try:
            assert not png_path.exists()
            assert os.path.exists(png_res["svg_path"])
            assert (png_res["width"], png_res["height"]) == (96, 96)
            assert png_res["num_shapes"] > 0
            assert png_res["num_colors"] >= 2
            svg_text = Path(png_res["svg_path"]).read_text(encoding="utf-8")
            assert 'data-lumina-origin="image-vectorizer"' in svg_text
            ET.fromstring(svg_text)
        finally:
            if os.path.exists(png_res["svg_path"]):
                os.unlink(png_res["svg_path"])

        webp_path = src_dir / "测试图片_格式.webp"
        arr = np.zeros((80, 80, 4), dtype=np.uint8)
        arr[10:70, 10:70] = (220, 90, 30, 255)
        arr[25:55, 25:55] = (30, 120, 220, 255)
        Image.fromarray(arr, mode="RGBA").save(webp_path, format="WEBP", lossless=True)
        assert webp_path.exists()

        webp_res = worker_vectorize(str(webp_path), {"color_mode": "auto"})
        try:
            assert not webp_path.exists()
            assert os.path.exists(webp_res["svg_path"])
            assert (webp_res["width"], webp_res["height"]) == (80, 80)
            assert webp_res["num_colors"] == 2
            svg_text = Path(webp_res["svg_path"]).read_text(encoding="utf-8")
            assert 'data-lumina-origin="image-vectorizer"' in svg_text
            ET.fromstring(svg_text)
        finally:
            if os.path.exists(webp_res["svg_path"]):
                os.unlink(webp_res["svg_path"])


class TestLegacyPayloadAndFastApiEndpoints:
    """Backward compatibility and FastAPI endpoint tests."""

    def test_legacy_23_field_payload_backward_compatibility(self) -> None:
        legacy_payload = {
            "num_colors": 0,
            "smoothness": 0.5,
            "detail_level": -1.0,
            "svg_enable_stroke": True,
            "svg_stroke_width": 0.5,
            "thin_line_max_radius": 2.5,
            "enable_coverage_fix": True,
            "min_coverage_ratio": 0.998,
            "enable_smoothing": True,
            "smoothing_spatial": 15.0,
            "smoothing_color": 25.0,
            "max_working_pixels": 3_000_000,
            "slic_region_size": 20,
            "edge_sensitivity": 0.8,
            "refine_passes": 6,
            "aa_tolerance": 10.0,
            "curve_fit_error": 0.8,
            "contour_simplify": 0.45,
            "merge_segment_tolerance": 0.05,
            "min_region_area": 50,
            "max_merge_color_dist": 200.0,
            "min_contour_area": 10.0,
            "min_hole_area": 4.0,
        }
        assert len(legacy_payload) == 23

        params = VectorizeParams(**legacy_payload)
        assert params.color_mode == "auto"
        assert params.detail_level == 0.6
        assert params.anti_seam_stroke is False
        assert params.num_colors == 16

        # Legacy fixed num_colors without color_mode
        fixed_legacy = VectorizeParams(num_colors=8, detail_level=-1.0)
        assert fixed_legacy.color_mode == "fixed"
        assert fixed_legacy.num_colors == 8
        assert fixed_legacy.detail_level == 0.6

    def test_fastapi_defaults_and_vectorize_endpoints(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(config, "TEMP_DIR", str(tmp_path))

        # Verify GET /api/vectorize/defaults directly against the app instance
        direct_client = TestClient(fastapi_app)
        defaults_resp = direct_client.get("/api/vectorize/defaults")
        assert defaults_resp.status_code == 200
        defaults_body = defaults_resp.json()["defaults"]
        assert len(defaults_body) == 13
        assert defaults_body["color_mode"] == "auto"
        assert defaults_body["color_delta_e"] == 8.0
        assert defaults_body["detail_level"] == 0.6
        assert defaults_body["anti_seam_stroke"] is False

        # Verify POST /api/vectorize with isolated registry + in-process pool
        app = create_app()
        registry = FileRegistry()
        app.dependency_overrides[get_file_registry] = lambda: registry
        app.dependency_overrides[get_worker_pool] = lambda: _InProcessPool()
        client = TestClient(app)
        try:
            buf = io.BytesIO()
            img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
            for y in range(8, 56):
                for x in range(8, 56):
                    img.putpixel((x, y), (40 + x * 3, 200 - y * 2, 160, 255))
            img.save(buf, format="PNG")

            post_resp = client.post(
                "/api/vectorize",
                files={"image": ("测试图片.png", buf.getvalue(), "image/png")},
                data={
                    "params": json.dumps(
                        {
                            "num_colors": 0,
                            "detail_level": -1.0,
                            "slic_region_size": 20,
                            "enable_coverage_fix": True,
                            "svg_enable_stroke": True,
                        }
                    )
                },
            )
            assert post_resp.status_code == 200, post_resp.text
            body = post_resp.json()
            assert body["status"] == "ok"
            assert body["width"] == 64
            assert body["height"] == 64
            assert body["num_shapes"] > 0
            assert body["num_colors"] >= 1
            assert body["svg_url"].startswith("/api/files/")

            svg_resp = client.get(body["svg_url"])
            assert svg_resp.status_code == 200
            assert "image/svg+xml" in svg_resp.headers["content-type"]
            assert 'data-lumina-origin="image-vectorizer"' in svg_resp.text
            assert "stroke=" not in svg_resp.text
            ET.fromstring(svg_resp.text)
        finally:
            app.dependency_overrides.clear()


def test_1px_spike_cleanup_preserves_2px_lineart_and_zero_pinholes(tmp_path: Path) -> None:
    """1px isolated spikes are cleaned while genuine 2px lineart stays intact with 100% coverage."""
    arr = np.full((160, 160, 3), 240, dtype=np.uint8)
    arr[30:90, 20:70] = [200, 30, 30]
    arr[30:90, 90:140] = [200, 30, 30]
    arr[59:61, 70:90] = [200, 30, 30]  # genuine 2px lineart bar — must NOT be blurred away!
    arr[10, 10] = [200, 30, 30]        # 1px isolated spike — must be cleaned!
    img_path = tmp_path / "lineart_sharpness.png"
    Image.fromarray(arr).save(img_path)

    res = vectorize_image_to_svg(
        img_path,
        PlanarVectorizeConfig(color_mode="fixed", num_colors=2, detail_level=0.6, smoothness=0.5),
    )
    assert res.covered_pixel_count == res.opaque_pixel_count
    assert res.num_colors == 2
    root = ET.fromstring(res.svg_content)
    red_paths = [
        el.attrib["d"]
        for el in root
        if el.attrib.get("fill", "").lower() not in ("#f0f0f0", "#efefef", "#f1f1f1")
    ]
    assert len(red_paths) == 1
    # Single connected red shape preserved (2px bar intact), 1px spike gone -> exactly 1 'M'
    assert red_paths[0].count("M") == 1


class TestNerouedV3AbuttingDualVersion:
    """Verify dual-version neroued-vectorizer v0.3 abutting contract alongside v0.2."""

    def test_v3_abutting_binding_maps_controls_and_skips_underlay_when_fully_covered(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        import sys
        from types import SimpleNamespace

        captured_kwargs: list[dict[str, object]] = []

        class FakeV3Config:
            method = None
            seam_strategy = None

            def __init__(self, **kwargs: object) -> None:
                captured_kwargs.append(kwargs)
                self.kwargs = kwargs

        full_svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">'
            '<path d="M0 0 L64 0 L64 64 L0 64 Z" fill="#dc5a1e"/>'
            "</svg>"
        )

        def fake_vectorize(png_bytes: bytes, cfg: FakeV3Config) -> SimpleNamespace:
            assert png_bytes.startswith(b"\x89PNG")
            return SimpleNamespace(
                svg=full_svg,
                palette_hex=["#dc5a1e"],
                width=64,
                height=64,
                num_shapes=1,
            )

        fake_nv = SimpleNamespace(VectorizerConfig=FakeV3Config, vectorize=fake_vectorize)
        monkeypatch.setitem(sys.modules, "neroued_vectorizer", fake_nv)

        img_path = tmp_path / "solid_orange.png"
        Image.new("RGB", (64, 64), (220, 90, 30)).save(img_path, format="PNG")

        res = vectorize_image_to_svg(
            img_path,
            PlanarVectorizeConfig(
                color_mode="fixed",
                num_colors=4,
                detail_level=0.8,
                smoothness=0.25,
                anti_seam_stroke=True,
                max_working_pixels=1_000_000,
            ),
        )

        assert len(captured_kwargs) == 1
        opts = captured_kwargs[0]
        assert opts["method"] == "abutting"
        assert opts["seam_strategy"] == "micro_overlap"
        assert opts["detect_gradients"] is False
        assert opts["palette"] == "limited"
        assert opts["max_colors"] == 4
        assert opts["max_working_dim"] == 1000
        assert 0.0 <= float(opts["path_fidelity"]) <= 100.0
        assert res.palette == ["#dc5a1e"]
        assert res.covered_pixel_count == res.opaque_pixel_count == 64 * 64
        # Fully covered by v0.3 abutting -> zero pinhole-gap-fill underlay needed
        assert 'data-lumina-role="pinhole-gap-fill"' not in res.svg_content
        assert 'data-lumina-origin="image-vectorizer"' in res.svg_content

