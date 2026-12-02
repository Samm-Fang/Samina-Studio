"""Regression tests for accepted raster formats in worker_vectorize / core.svg_vectorizer.
矢量化输入栅格格式的回归测试。

Covers PNG, JPEG, BMP, lossless WebP, TIFF (including EXIF/IFD orientation,
16-bit unsigned/signed greyscale in II/MM byte orders, 32-bit int/float,
embedded ICC profiles), RGBA alpha preservation, Pillow pixel guard and
error cleanup, and FastAPI /api/vectorize parity across formats.
"""

from __future__ import annotations

import io
import os
import shutil
import struct
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import numpy as np
import pytest
from PIL import Image

from core.svg_vectorizer import _load_rgba


@pytest.fixture()
def temp_dir(tmp_path, monkeypatch):
    """Isolate config.TEMP_DIR so leftovers can be counted exactly."""
    import config

    work = tmp_path / "temp"
    work.mkdir()
    monkeypatch.setattr(config, "TEMP_DIR", str(work))
    return work


def _banded_rgb() -> Image.Image:
    """Non-square image with four colour bands (stored orientation matters)."""
    img = Image.new("RGB", (96, 64), (255, 255, 255))
    img.paste((220, 20, 60), (0, 16, 96, 32))
    img.paste((255, 230, 0), (0, 32, 96, 48))
    img.paste((0, 102, 255), (48, 48, 96, 64))
    return img


def _rgba_with_transparency() -> Image.Image:
    img = Image.new("RGBA", (80, 80), (0, 0, 0, 0))
    img.paste((255, 0, 0, 255), (16, 16, 64, 64))
    img.paste((0, 0, 255, 255), (32, 32, 48, 48))
    return img


def _write(img: Image.Image, path, fmt: str, **kwargs) -> str:
    img.save(path, fmt, **kwargs)
    return str(path)


def _vectorize(src: str, temp_dir, params: dict | None = None) -> tuple[dict, str]:
    """Run worker_vectorize on a temp copy (the worker deletes its input)."""
    from api.workers.vectorizer_workers import worker_vectorize

    upload = temp_dir / ("upload_" + os.path.basename(src))
    shutil.copyfile(src, upload)
    result = worker_vectorize(str(upload), dict(params or {}))
    with open(result["svg_path"], encoding="utf-8") as f:
        svg = f.read()
    os.unlink(result["svg_path"])
    return result, svg


def _summary(result: dict) -> dict:
    return {k: result[k] for k in ("width", "height", "num_shapes", "num_colors", "palette")}


def _hex_near(palette: list[str], rgb: tuple[int, int, int], tol: int = 16) -> bool:
    return any(
        max(abs(int(h[i:i + 2], 16) - c) for i, c in zip((1, 3, 5), rgb)) <= tol
        for h in palette
    )


# Greyscale bands spanning 8-bit / 16-bit ranges
_BANDS8 = [0, 64, 128, 192, 255]
_BANDS16 = [0, 8192, 16384, 32768, 49152, 65535]
_REVIEW16 = [0, 255, 256, 1000, 65535]
_SIGNED_BANDS16 = [0, 64, 128, 255, 4096, 16384, 32767]
_SIGNED_NEGATIVE16 = [-32768, -8192, -1, 0, 64, 128, 32767]


def _gray16_bands(levels: list[int], width: int = 160, height: int = 64) -> np.ndarray:
    arr = np.zeros((height, width), dtype=np.int32)
    step = width // len(levels)
    for i, value in enumerate(levels):
        end = (i + 1) * step if i < len(levels) - 1 else width
        arr[:, i * step:end] = value
    return arr


def _write_gray16_tiff(
    arr: np.ndarray, path, byte_order: str, *, sample_format: int = 1
) -> str:
    """Write an uncompressed baseline 16-bit grey TIFF by hand (II or MM)."""
    e = "<" if byte_order == "II" else ">"
    height, width = arr.shape
    pixels = arr.astype(f"{e}{'i' if sample_format == 2 else 'u'}2").tobytes()
    tags = [  # tag, type (3=SHORT, 4=LONG), value
        (256, 3, width), (257, 3, height), (258, 3, 16), (259, 3, 1), (262, 3, 1),
        (273, 4, 8 + 2 + 10 * 12 + 4), (277, 3, 1), (278, 3, height), (279, 4, len(pixels)),
        (339, 3, sample_format),
    ]
    ifd = struct.pack(f"{e}H", len(tags))
    for tag, typ, value in tags:
        packed = struct.pack(f"{e}HH", value, 0) if typ == 3 else struct.pack(f"{e}I", value)
        ifd += struct.pack(f"{e}HHI", tag, typ, 1) + packed
    ifd += struct.pack(f"{e}I", 0)
    magic = b"II*\x00" if byte_order == "II" else b"MM\x00*"
    with open(path, "wb") as f:
        f.write(magic + struct.pack(f"{e}I", 8) + ifd + pixels)
    return str(path)


def _write_gray16(arr: np.ndarray, path, source: str) -> str:
    if source in ("II", "MM"):
        return _write_gray16_tiff(arr, path, source)
    fmt = "PNG" if source == "png" else "TIFF"
    mode = "I;16B" if source == "pillow_I;16B" else "I;16"
    data = arr.astype(">u2" if mode == "I;16B" else "<u2").tobytes()
    Image.frombytes(mode, (arr.shape[1], arr.shape[0]), data).save(path, fmt)
    return str(path)


@pytest.mark.parametrize(
    ("name", "fmt", "kwargs"),
    [
        ("img.webp", "WEBP", {"lossless": True}),
        ("webp_bytes.png", "WEBP", {"lossless": True}),
        ("img.tiff", "TIFF", {}),
        ("img.tif", "TIFF", {"compression": "tiff_lzw"}),
    ],
)
def test_webp_and_tiff_match_png_result(tmp_path, temp_dir, name, fmt, kwargs):
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    img = _banded_rgb()
    png = _write(img, src_dir / "ref.png", "PNG")
    other = _write(img, src_dir / name, fmt, **kwargs)

    png_result, png_svg = _vectorize(png, temp_dir)
    result, svg = _vectorize(other, temp_dir)

    assert _summary(result) == _summary(png_result)
    assert (result["width"], result["height"]) == (96, 64)
    assert svg == png_svg
    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize(
    ("fmt", "kwargs"),
    [("WEBP", {"lossless": True, "exact": True}), ("TIFF", {})],
)
def test_alpha_is_preserved_like_png(tmp_path, temp_dir, fmt, kwargs):
    """RGBA WebP/TIFF decode identical RGBA pixels and vectorize like the PNG."""
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    img = _rgba_with_transparency()
    png = _write(img, src_dir / "ref.png", "PNG")
    other = _write(img, src_dir / ("img." + fmt.lower()), fmt, **kwargs)

    rgba, w, h = _load_rgba(other)
    assert (w, h) == (80, 80)
    assert np.array_equal(rgba, np.asarray(img, dtype=np.uint8))
    assert sorted(np.unique(rgba[:, :, 3]).tolist()) == [0, 255]

    png_result, png_svg = _vectorize(png, temp_dir)
    result, svg = _vectorize(other, temp_dir)

    assert _summary(result) == _summary(png_result)
    assert svg == png_svg
    assert (result["width"], result["height"]) == (80, 80)
    assert result["num_colors"] == 2
    assert _hex_near(result["palette"], (255, 0, 0))
    assert _hex_near(result["palette"], (0, 0, 255))
    assert 'viewBox="0 0 80 80"' in svg
    assert list(temp_dir.iterdir()) == []


def test_load_rgba_keeps_decoded_webp_pixels_and_alpha(tmp_path):
    img = _rgba_with_transparency()
    src = _write(img, tmp_path / "img.webp", "WEBP", lossless=True, exact=True)

    rgba, w, h = _load_rgba(src)
    assert (w, h) == (80, 80)
    assert rgba.shape == (80, 80, 4)
    assert np.array_equal(rgba, np.asarray(img, dtype=np.uint8))


def _orientation6_exif() -> Image.Exif:
    exif = Image.Exif()
    exif[0x0112] = 6  # display rotated 90 degrees clockwise
    return exif


def test_webp_exif_orientation_matches_stored_pixel_png_oracle(tmp_path, temp_dir):
    """WebP/JPEG EXIF orientation is not auto-transposed by _load_rgba."""
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    img = _banded_rgb()
    png = _write(img, src_dir / "ref.png", "PNG")
    jpeg = _write(img, src_dir / "ref.jpg", "JPEG", quality=95, exif=_orientation6_exif())
    webp = _write(img, src_dir / "img.webp", "WEBP", lossless=True, exif=_orientation6_exif())

    png_result, png_svg = _vectorize(png, temp_dir)
    jpeg_result, _ = _vectorize(jpeg, temp_dir)
    result, svg = _vectorize(webp, temp_dir)

    assert (jpeg_result["width"], jpeg_result["height"]) == (96, 64)
    assert _summary(result) == _summary(png_result)
    assert svg == png_svg


def test_tiff_orientation_tag_matches_decoded_pixel_png_oracle(tmp_path, temp_dir):
    """TIFF Orientation is applied by Pillow; the oracle is the rotated PNG."""
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    img = _banded_rgb()
    displayed = img.transpose(Image.Transpose.ROTATE_270)
    oracle_png = _write(displayed, src_dir / "oracle.png", "PNG")
    tiff = _write(img, src_dir / "img.tiff", "TIFF", exif=_orientation6_exif())

    rgba, w, h = _load_rgba(tiff)
    assert (w, h) == (64, 96)
    assert np.array_equal(rgba[:, :, :3], np.asarray(displayed, dtype=np.uint8))

    oracle_result, oracle_svg = _vectorize(oracle_png, temp_dir)
    result, svg = _vectorize(tiff, temp_dir)

    assert _summary(result) == _summary(oracle_result)
    assert svg == oracle_svg
    assert (result["width"], result["height"]) == (64, 96)
    for band in ((255, 255, 255), (220, 20, 60), (255, 230, 0), (0, 102, 255)):
        assert _hex_near(result["palette"], band)
    assert 'viewBox="0 0 64 96"' in svg
    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize(
    ("name", "fmt", "kwargs"),
    [
        ("img.png", "PNG", {}),
        ("img.jpg", "JPEG", {}),
        ("img.bmp", "BMP", {}),
        ("img.webp", "WEBP", {"lossless": True}),
        ("img.tiff", "TIFF", {}),
    ],
)
def test_pillow_pixel_guard_cleans_up_temp_input_on_decompression_bomb(
    temp_dir, monkeypatch, name, fmt, kwargs
):
    """When Image.MAX_IMAGE_PIXELS blocks an oversized image, input temp file is still deleted."""
    from api.workers.vectorizer_workers import worker_vectorize

    upload = _write(_banded_rgb(), temp_dir / name, fmt, **kwargs)
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 200)

    with pytest.raises(Image.DecompressionBombError):
        worker_vectorize(upload, {})

    assert Image.MAX_IMAGE_PIXELS == 200
    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize(
    ("name", "fmt"),
    [("img.png", "PNG"), ("img.jpg", "JPEG"), ("img.bmp", "BMP")],
)
def test_standard_raster_formats_vectorize_and_cleanup(temp_dir, name, fmt):
    from api.workers.vectorizer_workers import worker_vectorize

    upload = _write(_banded_rgb(), temp_dir / name, fmt)
    result = worker_vectorize(upload, {})

    assert (result["width"], result["height"]) == (96, 64)
    assert result["num_shapes"] > 0
    assert result["num_colors"] >= 3
    os.unlink(result["svg_path"])
    assert list(temp_dir.iterdir()) == []


def test_vectorizer_failure_cleans_input_file(temp_dir):
    from api.workers.vectorizer_workers import worker_vectorize

    upload = _write(_banded_rgb(), temp_dir / "img.webp", "WEBP", lossless=True)

    with patch(
        "core.svg_vectorizer.vectorize_image_to_svg",
        side_effect=RuntimeError("planar vectorizer failure"),
    ):
        with pytest.raises(RuntimeError, match="planar vectorizer failure"):
            worker_vectorize(upload, {})

    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize("keep", [12, 40, -20])
def test_undecodable_webp_still_fails_inside_boundary_and_cleans_up(temp_dir, keep):
    """Broken WebP keeps the existing worker-error policy (mapped to 500)."""
    from api.routers.vectorizer import _VECTORIZER_BOUNDARY_ERRORS
    from api.workers.vectorizer_workers import worker_vectorize

    buf = io.BytesIO()
    _banded_rgb().save(buf, "WEBP", lossless=True)
    upload = temp_dir / "truncated.webp"
    upload.write_bytes(buf.getvalue()[:keep])

    with pytest.raises(_VECTORIZER_BOUNDARY_ERRORS):
        worker_vectorize(str(upload), {})

    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize(
    ("filename", "fmt", "content_type"),
    [
        ("input.webp", "WEBP", "image/webp"),
        ("input.tiff", "TIFF", "image/tiff"),
        ("webp_bytes.png", "WEBP", "image/png"),
    ],
)
def test_api_vectorize_returns_same_svg_as_png(temp_dir, filename, fmt, content_type):
    from fastapi.testclient import TestClient

    from api.app import create_app
    from api.dependencies import get_file_registry, get_worker_pool
    from api.file_registry import FileRegistry
    from api.workers.vectorizer_workers import worker_vectorize

    async def _run_inline(fn, *args):
        return fn(*args)

    def _encode(img_fmt: str) -> bytes:
        buf = io.BytesIO()
        kwargs = {"lossless": True} if img_fmt == "WEBP" else {}
        _banded_rgb().save(buf, img_fmt, **kwargs)
        return buf.getvalue()

    app = create_app()
    registry = FileRegistry()
    pool = SimpleNamespace(submit=AsyncMock(side_effect=_run_inline))
    app.dependency_overrides[get_file_registry] = lambda: registry
    app.dependency_overrides[get_worker_pool] = lambda: pool
    client = TestClient(app)
    try:
        bodies = {}
        svgs = {}
        for key, name, img_fmt, ctype in (
            ("png", "input.png", "PNG", "image/png"),
            ("other", filename, fmt, content_type),
        ):
            response = client.post(
                "/api/vectorize",
                files={"image": (name, _encode(img_fmt), ctype)},
                data={"params": "{}"},
            )
            assert response.status_code == 200, response.text
            bodies[key] = response.json()
            download = client.get(bodies[key]["svg_url"])
            assert download.status_code == 200
            svgs[key] = download.text
    finally:
        app.dependency_overrides.clear()

    assert pool.submit.await_args_list[1].args[0] is worker_vectorize
    for field in ("width", "height", "num_shapes", "num_colors", "palette"):
        assert bodies["other"][field] == bodies["png"][field]
    assert svgs["other"] == svgs["png"]
    assert svgs["other"].lstrip().startswith(("<?xml", "<svg"))
    assert 'data-lumina-origin="image-vectorizer"' in svgs["other"]
    leftovers = {p.suffix for p in temp_dir.iterdir()}
    assert leftovers <= {".svg"}
    assert len(list(temp_dir.iterdir())) == 2  # the two registered outputs


@pytest.mark.parametrize("levels", [_BANDS8, _BANDS16, _REVIEW16], ids=["8bit_range", "bands16", "review_values"])
@pytest.mark.parametrize(
    ("source", "decoded_mode"),
    [("II", "I;16"), ("MM", "I;16B"), ("pillow_I;16", "I;16"), ("pillow_I;16B", "I;16B")],
)
def test_16bit_grey_tiff_load_matches_16bit_png(tmp_path, levels, source, decoded_mode):
    """Every 16-bit grey byte order decodes identically to a 16-bit PNG."""
    arr = _gray16_bands(levels)
    png16 = _write_gray16(arr, tmp_path / "ref16.png", "png")
    src = _write_gray16(arr, tmp_path / "img.tiff", source)
    with Image.open(src) as im:
        assert im.mode == decoded_mode

    tiff_rgba, tw, th = _load_rgba(src)
    png_rgba, pw, ph = _load_rgba(png16)
    assert (tw, th) == (pw, ph) == (160, 64)
    assert np.array_equal(tiff_rgba, png_rgba)


@pytest.mark.parametrize("levels", [_BANDS8, _BANDS16, _REVIEW16], ids=["8bit_range", "bands16", "review_values"])
@pytest.mark.parametrize("byte_order", ["II", "MM"])
def test_16bit_grey_tiff_vectorizes_like_16bit_png(tmp_path, temp_dir, levels, byte_order):
    """A 16-bit grey TIFF in either byte order vectorizes identically to a 16-bit PNG."""
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    arr = _gray16_bands(levels)
    png16 = _write_gray16(arr, src_dir / "ref16.png", "png")
    tiff = _write_gray16_tiff(arr, src_dir / "img.tiff", byte_order)

    png_result, png_svg = _vectorize(png16, temp_dir)
    result, svg = _vectorize(tiff, temp_dir)

    assert _summary(result) == _summary(png_result)
    assert svg == png_svg
    if levels is _BANDS8:
        assert result["num_colors"] == len(_BANDS8)
    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize("byte_order", ["MM", "II"])
@pytest.mark.parametrize(
    ("sample_format", "levels"),
    [
        (1, _BANDS8),
        (1, _REVIEW16),
        (2, _SIGNED_BANDS16),
        (2, _SIGNED_NEGATIVE16),
    ],
    ids=["unsigned_8bit_range", "unsigned_review", "signed_positive", "signed_negative"],
)
def test_api_16bit_grey_tiff_returns_consistent_svg(
    tmp_path, temp_dir, byte_order, sample_format, levels
):
    from fastapi.testclient import TestClient

    from api.app import create_app
    from api.dependencies import get_file_registry, get_worker_pool
    from api.file_registry import FileRegistry

    async def _run_inline(fn, *args):
        return fn(*args)

    arr = _gray16_bands(levels)
    ref_path = tmp_path / ("ref.png" if sample_format == 1 else "ref_ii.tiff")
    if sample_format == 1:
        _write_gray16(arr, ref_path, "png")
        ref_ctype = "image/png"
    else:
        _write_gray16_tiff(arr, ref_path, "II", sample_format=2)
        ref_ctype = "image/tiff"

    tiff_path = _write_gray16_tiff(
        arr, tmp_path / "bands16.tiff", byte_order, sample_format=sample_format
    )
    uploads = {
        "ref": (ref_path.name, str(ref_path), ref_ctype),
        "tiff": ("bands16.tiff", tiff_path, "image/tiff"),
    }

    app = create_app()
    registry = FileRegistry()
    app.dependency_overrides[get_file_registry] = lambda: registry
    app.dependency_overrides[get_worker_pool] = lambda: SimpleNamespace(
        submit=AsyncMock(side_effect=_run_inline)
    )
    client = TestClient(app)
    bodies, svgs = {}, {}
    try:
        for key, (name, path, ctype) in uploads.items():
            with open(path, "rb") as f:
                response = client.post(
                    "/api/vectorize",
                    files={"image": (name, f.read(), ctype)},
                    data={"params": "{}"},
                )
            assert response.status_code == 200, response.text
            bodies[key] = response.json()
            download = client.get(bodies[key]["svg_url"])
            assert download.status_code == 200
            svgs[key] = download.text
    finally:
        app.dependency_overrides.clear()

    for field in ("width", "height", "num_shapes", "num_colors", "palette"):
        assert bodies["tiff"][field] == bodies["ref"][field]
    expected_colors = len({min(max(v, 0), 255) for v in levels})
    assert bodies["tiff"]["num_colors"] == expected_colors
    assert svgs["tiff"] == svgs["ref"]
    assert {p.suffix for p in temp_dir.iterdir()} <= {".svg"}


@pytest.mark.parametrize("levels", [_SIGNED_BANDS16, _SIGNED_NEGATIVE16], ids=["positive", "negative"])
def test_signed16_tiff_byte_orders_match(tmp_path, temp_dir, levels):
    samples = _gray16_bands(levels)
    src_ii = _write_gray16_tiff(samples, tmp_path / "signed_ii.tiff", "II", sample_format=2)
    src_mm = _write_gray16_tiff(samples, tmp_path / "signed_mm.tiff", "MM", sample_format=2)

    rgba_ii, _, _ = _load_rgba(src_ii)
    rgba_mm, _, _ = _load_rgba(src_mm)
    assert np.array_equal(rgba_ii, rgba_mm)

    res_ii, svg_ii = _vectorize(src_ii, temp_dir)
    res_mm, svg_mm = _vectorize(src_mm, temp_dir)
    assert _summary(res_ii) == _summary(res_mm)
    assert svg_ii == svg_mm
    assert list(temp_dir.iterdir()) == []


@pytest.mark.parametrize(
    ("dtype", "mode", "sample_format"),
    [(np.int32, "I", 2), (np.float32, "F", 3)],
    ids=["integer", "float"],
)
def test_32bit_tiff_keeps_native_unscaled_greys(tmp_path, temp_dir, dtype, mode, sample_format):
    """32-bit integer/float samples must not be reinterpreted as 16-bit."""
    samples = _gray16_bands([0, 64, 128, 255, 1000, 65536]).astype(dtype)
    source = _write(Image.fromarray(samples), tmp_path / "integer32.tiff", "TIFF")
    oracle = _write(
        Image.fromarray(_gray16_bands([0, 64, 128, 255, 255, 255]).astype(np.uint8)),
        tmp_path / "display.png",
        "PNG",
    )
    with Image.open(source) as image:
        assert image.mode == mode
        assert image.tag_v2[258] == (32,)
        assert image.tag_v2[339] == (sample_format,)

    result, svg = _vectorize(source, temp_dir)
    expected, expected_svg = _vectorize(oracle, temp_dir)

    assert _summary(result) == _summary(expected)
    assert svg == expected_svg


@pytest.mark.parametrize("fmt", ["WEBP", "TIFF"])
def test_webp_and_tiff_with_icc_profile_vectorize_like_png(tmp_path, temp_dir, fmt):
    from PIL import ImageCms

    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    image = _banded_rgb()
    options = {"lossless": True} if fmt == "WEBP" else {}
    png = _write(image, tmp_path / "ref.png", "PNG")
    source = _write(image, tmp_path / ("profile." + fmt.lower()), fmt, icc_profile=profile, **options)

    rgba, _, _ = _load_rgba(source)
    assert np.array_equal(rgba[:, :, :3], np.asarray(image, dtype=np.uint8))

    png_result, png_svg = _vectorize(png, temp_dir)
    result, svg = _vectorize(source, temp_dir)
    assert _summary(result) == _summary(png_result)
    assert svg == png_svg
    assert list(temp_dir.iterdir()) == []
