"""Property-Based tests for the Vectorizer feature.
Vectorizer 功能的 Property-Based 测试。

Uses Hypothesis to verify universal properties across all valid inputs.
使用 Hypothesis 验证跨所有有效输入的通用属性。
"""

import os
import tempfile
from unittest.mock import patch

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from pydantic import ValidationError

from api.file_bridge import _guess_media_type
from api.schemas.vectorizer import VectorizeParams
from api.workers.vectorizer_workers import worker_vectorize
from core.svg_vectorizer import PlanarVectorizeResult


# ---------------------------------------------------------------------------
# Field metadata derived from the actual VectorizeParams schema (13 fields)
# ---------------------------------------------------------------------------

# Map of field_name -> (type, default, ge, le) for fields with BOTH ge and le
CONSTRAINED_FIELDS: dict[str, tuple[str, float | None, float, float]] = {
    "color_delta_e":          ("float", 8.0,       2.0,     35.0),
    "num_colors":             ("int",   16,        0,       64),
    "detail_level":           ("float", 0.6,       -1.0,    1.0),
    "smoothness":             ("float", 0.5,       0.0,     1.0),
    "background_tolerance":   ("float", 12.0,      2.0,     40.0),
    "min_region_area":        ("int",   None,      0,       100_000),
    "curve_fit_error":        ("float", None,      0.1,     5.0),
    "max_working_pixels":     ("int",   2_000_000, 100_000, 16_000_000),
    "anti_seam_stroke_width": ("float", 0.35,      0.1,     2.0),
}

# Snapshot of all defaults from a fresh VectorizeParams instance
ALL_DEFAULTS: dict = VectorizeParams().model_dump()


# ---------------------------------------------------------------------------
# Hypothesis strategies
# ---------------------------------------------------------------------------

field_subset_st = st.lists(
    st.sampled_from(sorted(ALL_DEFAULTS.keys())),
    min_size=0,
    max_size=len(ALL_DEFAULTS),
    unique=True,
)


# =========================================================================
# Property 1: Schema 参数默认值完整性
# =========================================================================


class TestProperty1DefaultCompleteness:
    """Feature: vectorizer-tab, Property 1: Schema 参数默认值完整性"""

    @given(subset=field_subset_st)
    @settings(max_examples=100)
    def test_unprovided_fields_equal_defaults(self, subset: list[str]) -> None:
        """For any subset of fields provided, unprovided fields equal defaults
        (accounting for legacy color_mode inference when only num_colors is sent).
        """
        kwargs: dict = {}
        for name in subset:
            kwargs[name] = ALL_DEFAULTS[name]

        params = VectorizeParams(**kwargs)
        result = params.model_dump()

        for name, default_value in ALL_DEFAULTS.items():
            if name not in subset:
                if name == "color_mode" and "num_colors" in subset:
                    expected = "fixed" if kwargs["num_colors"] > 0 else "auto"
                    assert result[name] == expected
                else:
                    assert result[name] == default_value, (
                        f"Field '{name}' should be {default_value!r}, got {result[name]!r}"
                    )


# =========================================================================
# Property 2: Schema 参数范围验证
# =========================================================================


class TestProperty2RangeValidation:
    """Feature: vectorizer-tab, Property 2: Schema 参数范围验证"""

    @given(
        field_name=st.sampled_from(sorted(CONSTRAINED_FIELDS.keys())),
        data=st.data(),
    )
    @settings(max_examples=100)
    def test_out_of_range_raises_validation_error(
        self, field_name: str, data: st.DataObject
    ) -> None:
        """Out-of-range values must trigger ValidationError naming the field.
        超出范围的值必须触发包含字段名的 ValidationError。
        """
        typ, _default, lo, hi = CONSTRAINED_FIELDS[field_name]

        if typ == "int":
            lo_int, hi_int = int(lo), int(hi)
            out_value = data.draw(
                st.one_of(
                    st.integers(max_value=lo_int - 1),
                    st.integers(min_value=hi_int + 1),
                )
            )
        else:
            if field_name == "detail_level":
                # _normalize_legacy_payload maps any negative detail_level to 0.6
                out_value = data.draw(
                    st.floats(
                        min_value=hi + 0.01,
                        allow_nan=False,
                        allow_infinity=False,
                    )
                )
            else:
                out_value = data.draw(
                    st.one_of(
                        st.floats(
                            max_value=lo - 0.01,
                            allow_nan=False,
                            allow_infinity=False,
                        ),
                        st.floats(
                            min_value=hi + 0.01,
                            allow_nan=False,
                            allow_infinity=False,
                        ),
                    )
                )

        payload: dict = {field_name: out_value}
        if field_name == "num_colors":
            # Explicit color_mode disables legacy >64 clamping so bounds check runs
            payload["color_mode"] = "fixed"

        with pytest.raises(ValidationError) as exc_info:
            VectorizeParams(**payload)

        error_fields = [
            e["loc"][0] for e in exc_info.value.errors() if e.get("loc")
        ]
        assert field_name in error_fields, (
            f"ValidationError should mention '{field_name}', got {error_fields}"
        )


# =========================================================================
# Property 3: Worker 临时文件清理
# =========================================================================


def _fake_planar_result() -> PlanarVectorizeResult:
    return PlanarVectorizeResult(
        svg_content='<svg xmlns="http://www.w3.org/2000/svg" data-lumina-origin="image-vectorizer"></svg>',
        width=100,
        height=100,
        num_shapes=1,
        num_colors=1,
        palette=["#ff0000"],
        opaque_pixel_count=10_000,
        covered_pixel_count=10_000,
    )


class TestProperty3TempFileCleanup:
    """Feature: vectorizer-tab, Property 3: Worker 临时文件清理"""

    @given(content=st.binary(min_size=1, max_size=1024))
    @settings(max_examples=100)
    def test_input_file_cleaned_on_success(self, content: bytes) -> None:
        """Input temp file must not exist after successful vectorization.
        成功矢量化后输入临时文件不应存在。
        """
        fd, input_path = tempfile.mkstemp(suffix=".png")
        os.write(fd, content)
        os.close(fd)

        with patch(
            "core.svg_vectorizer.vectorize_image_to_svg",
            return_value=_fake_planar_result(),
        ):
            result = worker_vectorize(input_path, {})

        assert not os.path.exists(input_path), "Input file should be deleted on success"

        if os.path.exists(result["svg_path"]):
            os.unlink(result["svg_path"])

    @given(content=st.binary(min_size=1, max_size=1024))
    @settings(max_examples=100)
    def test_input_file_cleaned_on_failure(self, content: bytes) -> None:
        """Input temp file must not exist after failed vectorization.
        失败矢量化后输入临时文件不应存在。
        """
        fd, input_path = tempfile.mkstemp(suffix=".png")
        os.write(fd, content)
        os.close(fd)

        with patch(
            "core.svg_vectorizer.vectorize_image_to_svg",
            side_effect=RuntimeError("mock failure"),
        ):
            with pytest.raises(RuntimeError):
                worker_vectorize(input_path, {})

        assert not os.path.exists(input_path), "Input file should be deleted on failure"


# =========================================================================
# Property 9: SVG MIME 类型映射
# =========================================================================


class TestProperty9SvgMimeType:
    """Feature: vectorizer-tab, Property 9: SVG MIME 类型映射"""

    @given(
        prefix=st.text(
            alphabet=st.characters(
                whitelist_categories=("L", "N"),
                whitelist_characters="/_-",
            ),
            min_size=0,
            max_size=50,
        ),
        stem=st.text(
            alphabet=st.characters(
                whitelist_categories=("L", "N"),
                whitelist_characters="_-",
            ),
            min_size=1,
            max_size=20,
        ),
    )
    @settings(max_examples=100)
    def test_svg_extension_always_returns_svg_mime(self, prefix: str, stem: str) -> None:
        """Any path ending in .svg must map to image/svg+xml.
        任何以 .svg 结尾的路径必须映射为 image/svg+xml。
        """
        path = f"{prefix}{stem}.svg"
        assert _guess_media_type(path) == "image/svg+xml"
