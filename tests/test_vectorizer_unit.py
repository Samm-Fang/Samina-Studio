"""Unit tests for the Vectorizer feature.
Vectorizer 功能的单元测试。

Covers:
- VectorizeParams schema field count (13) and defaults
- Legacy 23-field payload normalization and extra-field ignoring
- VectorizeResponse / VectorizeDefaultsResponse structure
- SVG MIME type mapping in _guess_media_type
- worker_vectorize return structure and temp-file cleanup (core.svg_vectorizer)
- Pydantic ValidationError on out-of-range params
"""

import os
import tempfile
from unittest.mock import patch

import pytest
from PIL import Image
from pydantic import ValidationError

import config
from api.file_bridge import _guess_media_type
from api.schemas.vectorizer import (
    VectorizeDefaultsResponse,
    VectorizeParams,
    VectorizeResponse,
)
from api.workers.vectorizer_workers import worker_vectorize


# ---------------------------------------------------------------------------
# VectorizeParams schema tests
# ---------------------------------------------------------------------------

class TestVectorizeParamsSchema:
    """Tests for VectorizeParams Pydantic schema."""

    def test_field_count(self):
        """VectorizeParams should have 13 configurable fields."""
        assert len(VectorizeParams.model_fields) == 13

    def test_default_values(self):
        """Default VectorizeParams should match core.svg_vectorizer defaults."""
        p = VectorizeParams()
        assert p.color_mode == "auto"
        assert p.color_delta_e == 8.0
        assert p.num_colors == 16
        assert p.detail_level == 0.6
        assert p.smoothness == 0.5
        assert p.denoise == "light"
        assert p.remove_background is False
        assert p.background_tolerance == 12.0
        assert p.min_region_area is None
        assert p.curve_fit_error is None
        assert p.max_working_pixels == 2_000_000
        assert p.anti_seam_stroke is False
        assert p.anti_seam_stroke_width == 0.35

    def test_valid_params(self):
        """VectorizeParams should accept valid parameter values."""
        p = VectorizeParams(
            color_mode="fixed",
            num_colors=16,
            smoothness=0.8,
            detail_level=0.5,
            denoise="medium",
        )
        assert p.color_mode == "fixed"
        assert p.num_colors == 16
        assert p.smoothness == 0.8
        assert p.detail_level == 0.5
        assert p.denoise == "medium"

    def test_invalid_num_colors_too_high(self):
        """num_colors > 64 (when color_mode is explicit) should raise ValidationError."""
        with pytest.raises(ValidationError) as exc_info:
            VectorizeParams(color_mode="fixed", num_colors=999)
        errors = exc_info.value.errors()
        assert any(e["loc"] == ("num_colors",) for e in errors)

    def test_invalid_color_delta_e_out_of_range(self):
        """color_delta_e outside [2.0, 35.0] should raise ValidationError."""
        with pytest.raises(ValidationError):
            VectorizeParams(color_delta_e=1.0)
        with pytest.raises(ValidationError):
            VectorizeParams(color_delta_e=50.0)

    def test_invalid_smoothness_above_range(self):
        """smoothness > 1.0 should raise ValidationError."""
        with pytest.raises(ValidationError):
            VectorizeParams(smoothness=1.5)

    def test_invalid_smoothness_below_range(self):
        """smoothness < 0.0 should raise ValidationError."""
        with pytest.raises(ValidationError):
            VectorizeParams(smoothness=-0.1)

    def test_partial_params_use_defaults(self):
        """Providing only some params should use defaults for the rest."""
        p = VectorizeParams(color_mode="fixed", num_colors=32)
        assert p.color_mode == "fixed"
        assert p.num_colors == 32
        assert p.smoothness == 0.5
        assert p.detail_level == 0.6
        assert p.color_delta_e == 8.0
        assert p.anti_seam_stroke is False

    def test_legacy_payload_normalization(self):
        """Legacy fields normalize cleanly without raising ValidationError."""
        p = VectorizeParams(
            num_colors=0,
            detail_level=-1.0,
            slic_region_size=20,
            enable_coverage_fix=True,
            svg_enable_stroke=True,
        )
        assert p.color_mode == "auto"
        assert p.num_colors == 16
        assert p.detail_level == 0.6
        assert p.anti_seam_stroke is False


# ---------------------------------------------------------------------------
# VectorizeResponse schema tests
# ---------------------------------------------------------------------------

class TestVectorizeResponse:
    """Tests for VectorizeResponse schema."""

    def test_required_fields(self):
        """VectorizeResponse should accept required fields and set defaults."""
        resp = VectorizeResponse(
            svg_url="/api/files/abc",
            width=800,
            height=600,
            num_shapes=42,
            num_colors=8,
        )
        assert resp.status == "ok"
        assert resp.message == ""
        assert resp.svg_url == "/api/files/abc"
        assert resp.width == 800
        assert resp.height == 600
        assert resp.num_shapes == 42
        assert resp.num_colors == 8
        assert resp.palette == []


# ---------------------------------------------------------------------------
# VectorizeDefaultsResponse schema tests
# ---------------------------------------------------------------------------

class TestVectorizeDefaultsResponse:
    """Tests for VectorizeDefaultsResponse schema."""

    def test_defaults_response(self):
        """VectorizeDefaultsResponse should contain default VectorizeParams."""
        resp = VectorizeDefaultsResponse()
        assert resp.defaults.color_mode == "auto"
        assert resp.defaults.num_colors == 16
        assert resp.defaults.smoothness == 0.5
        assert resp.defaults.detail_level == 0.6
        assert resp.defaults.anti_seam_stroke is False


# ---------------------------------------------------------------------------
# SVG MIME type mapping tests
# ---------------------------------------------------------------------------

class TestSvgMimeType:
    """Tests for SVG MIME type mapping in _guess_media_type."""

    def test_svg_extension(self):
        """_guess_media_type should return image/svg+xml for .svg files."""
        assert _guess_media_type("output.svg") == "image/svg+xml"

    def test_svg_full_path(self):
        """_guess_media_type should handle full paths with .svg extension."""
        assert _guess_media_type("/tmp/vectorizer/result.svg") == "image/svg+xml"

    def test_png_unchanged(self):
        """Existing MIME types should not be affected."""
        assert _guess_media_type("image.png") == "image/png"

    def test_glb_unchanged(self):
        assert _guess_media_type("model.glb") == "model/gltf-binary"


# ---------------------------------------------------------------------------
# Helpers: create real temporary PNG inputs
# ---------------------------------------------------------------------------

def _create_temp_png(size: tuple[int, int] = (48, 32)) -> str:
    """Create a temporary two-color PNG file and return its path."""
    fd, path = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    img = Image.new("RGBA", size, (240, 240, 240, 255))
    for y in range(size[1] // 4, size[1] * 3 // 4):
        for x in range(size[0] // 4, size[0] * 3 // 4):
            img.putpixel((x, y), (220, 40, 40, 255))
    img.save(path, format="PNG")
    return path


# ---------------------------------------------------------------------------
# worker_vectorize tests
# ---------------------------------------------------------------------------

class TestWorkerVectorize:
    """Tests for worker_vectorize function."""

    def test_returns_expected_keys(self, tmp_path, monkeypatch):
        """worker_vectorize should return dict with expected keys."""
        monkeypatch.setattr(config, "TEMP_DIR", str(tmp_path))
        input_path = _create_temp_png()

        result = worker_vectorize(
            input_path,
            {"color_mode": "fixed", "num_colors": 2},
        )

        assert "svg_path" in result
        assert "width" in result
        assert "height" in result
        assert "num_shapes" in result
        assert "num_colors" in result
        assert "palette" in result
        assert result["width"] == 48
        assert result["height"] == 32
        assert result["num_shapes"] == 2
        assert result["num_colors"] == 2
        assert len(result["palette"]) == 2

        assert os.path.exists(result["svg_path"])
        with open(result["svg_path"], encoding="utf-8") as f:
            svg = f.read()
            assert svg.startswith("<svg")
            assert 'data-lumina-origin="image-vectorizer"' in svg

        os.unlink(result["svg_path"])

    def test_cleans_up_input_file(self, tmp_path, monkeypatch):
        """worker_vectorize should delete the input temp file after processing."""
        monkeypatch.setattr(config, "TEMP_DIR", str(tmp_path))
        input_path = _create_temp_png()
        assert os.path.exists(input_path)

        result = worker_vectorize(input_path, {})

        assert not os.path.exists(input_path)
        os.unlink(result["svg_path"])

    def test_cleans_up_on_failure(self):
        """worker_vectorize should clean up input file even on failure."""
        input_path = _create_temp_png()
        assert os.path.exists(input_path)

        with patch(
            "core.svg_vectorizer.vectorize_image_to_svg",
            side_effect=RuntimeError("vectorization failed"),
        ):
            with pytest.raises(RuntimeError, match="vectorization failed"):
                worker_vectorize(input_path, {})

        assert not os.path.exists(input_path)
