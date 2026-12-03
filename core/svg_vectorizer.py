"""Smooth Bezier bitmap-to-SVG vectorizer with CIELAB ΔE auto-color and zero-pinhole gap filling.

Combines three clean layers:
1. **Format & Alpha Normalization + CIELAB ΔE Auto-Color**:
   - Decodes any Pillow-supported raster format (PNG, JPEG, WebP, TIFF, 16-bit
     greyscale, Unicode Windows paths) cleanly to RGBA.
   - Optional corner-seeded solid background removal (``remove_background``).
   - In ``color_mode="auto"``, analyzes opaque pixels in CIELAB with saliency
     weighting to determine the optimal ``num_colors`` satisfying the user's
     ``color_delta_e`` tolerance (protecting small vivid details).
2. **Smooth C++ Spline Engine (``neroued_vectorizer``)**:
   - Maps Samina's intuitive 4 core controls + 4 advanced tweaks onto
     ``neroued_vectorizer.VectorizerConfig`` to produce buttery-smooth SLIC +
     subpixel-refined cubic Bezier vector artwork (pure fill-only by default).
3. **Exact ``resvg_py`` Zero-Pinhole Gap-Fill Underlay**:
   - Rasterizes the generated SVG via ``resvg_py`` (~15 ms) and compares it
     against the original image's true opaque silhouette (``alpha >= 128``).
   - Every uncovered pinhole, dropped color region, or inter-region crack is
     assigned its nearest covered neighbor's palette color via EDT, tucked
     1–2 px underneath the smooth Bezier paths (clipped strictly inside the
     opaque silhouette), and inserted in ``<g data-lumina-role="pinhole-gap-fill">``
     before the smooth Bezier paths.
   - Preserves 100% of ``neroued_vectorizer``'s smooth curves on top while
     eliminating transparent perforations in both 2D browser preview and
     downstream 3D ``core/vector_engine.py`` painter's-algorithm partitioning.
"""

from __future__ import annotations

import io
import math
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Sequence

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage

ColorModeType = Literal["auto", "fixed"]
DenoiseLevel = Literal["none", "light", "medium", "strong"]

_DENOISE_TO_NV: dict[str, tuple[float, float]] = {
    "none": (0.0, 0.0),
    "light": (8.0, 14.0),
    "medium": (15.0, 25.0),
    "strong": (24.0, 42.0),
}

_ALPHA_THRESHOLD = 128
_FULL_OPAQUE_THRESHOLD = 250
_SVG_COVERED_ALPHA_THRESHOLD = 248
_GAP_AUDIT_MAX_SIDE = 1200
_MAX_AUTO_COLORS = 48
_MIN_AUTO_COLORS = 2


@dataclass(frozen=True)
class PlanarVectorizeConfig:
    """Intuitive configuration for Samina smooth zero-pinhole SVG vectorization."""

    color_mode: ColorModeType = "auto"
    color_delta_e: float = 8.0
    num_colors: int = 16
    detail_level: float = 0.6
    smoothness: float = 0.5
    denoise: DenoiseLevel = "light"
    remove_background: bool = False
    background_tolerance: float = 12.0
    # Advanced optional overrides (None = derived from detail_level & smoothness)
    min_region_area: int | None = None
    curve_fit_error: float | None = None
    max_working_pixels: int = 2_000_000
    anti_seam_stroke: bool = False
    anti_seam_stroke_width: float = 0.35

    def resolved_min_region_area(self, working_pixels: int = 1_000_000) -> int:
        if self.min_region_area is not None:
            return max(0, int(self.min_region_area))
        d = float(np.clip(self.detail_level, 0.0, 1.0))
        scale = math.sqrt(max(working_pixels, 10_000) / 1_000_000.0)
        base_area = 8.0 + ((1.0 - d) ** 2.0) * 100.0
        return max(4, int(round(base_area * max(0.5, min(scale, 1.8)))))

    def resolved_curve_fit_error(self) -> float:
        if self.curve_fit_error is not None:
            return float(np.clip(self.curve_fit_error, 0.1, 5.0))
        d = float(np.clip(self.detail_level, 0.0, 1.0))
        s = float(np.clip(self.smoothness, 0.0, 1.0))
        return round(float(np.clip(0.30 + (1.0 - d) * 0.70 + s * 0.35, 0.20, 2.0)), 3)


@dataclass(frozen=True)
class PlanarVectorizeResult:
    """Output of smooth zero-pinhole SVG vectorization."""

    svg_content: str
    width: int
    height: int
    num_shapes: int
    num_colors: int
    palette: list[str]
    opaque_pixel_count: int
    covered_pixel_count: int


# ---------------------------------------------------------------------------
# Color space & image loading helpers
# ---------------------------------------------------------------------------


def _rgb_uint8_to_lab(rgb: np.ndarray) -> np.ndarray:
    """Convert uint8 RGB array of shape (..., 3) to float32 CIE L*a*b*."""
    orig_shape = rgb.shape
    flat = np.ascontiguousarray(rgb.reshape(-1, 1, 3), dtype=np.float32) / 255.0
    lab = cv2.cvtColor(flat, cv2.COLOR_RGB2LAB)
    return lab.reshape(orig_shape).astype(np.float32)


def _rgb_to_hex(rgb: Sequence[int]) -> str:
    return f"#{int(rgb[0]):02x}{int(rgb[1]):02x}{int(rgb[2]):02x}"


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def _load_rgba(image_path: str | Path) -> tuple[np.ndarray, int, int]:
    """Load any Pillow-supported image (including Unicode Windows paths, WebP, TIFF, 16-bit)."""
    with Image.open(image_path) as img:
        img.load()
        # Handle 16-bit signed/unsigned greyscale cleanly into 8-bit RGBA
        if img.mode == "I" and getattr(img, "format", None) == "TIFF":
            arr_i = np.asarray(img, dtype=np.int32)
            arr_u8 = np.clip(arr_i >> 8, 0, 255).astype(np.uint8)
            rgba = Image.fromarray(arr_u8, mode="L").convert("RGBA")
        elif img.mode.startswith("I;16"):
            arr_u16 = np.asarray(img, dtype=np.uint16)
            arr_u8 = (arr_u16 >> 8).astype(np.uint8)
            rgba = Image.fromarray(arr_u8, mode="L").convert("RGBA")
        elif img.mode == "F":
            arr_f = np.asarray(img, dtype=np.float32)
            max_v = float(np.nanmax(arr_f)) if arr_f.size else 1.0
            scale = 255.0 if max_v <= 1.0 else 1.0
            arr_u8 = np.clip(np.nan_to_num(arr_f, nan=0.0) * scale, 0.0, 255.0).astype(np.uint8)
            rgba = Image.fromarray(arr_u8, mode="L").convert("RGBA")
        else:
            rgba = img.convert("RGBA")
        orig_w, orig_h = rgba.size
        return np.asarray(rgba, dtype=np.uint8), int(orig_w), int(orig_h)


def _defringe_rgba(rgba: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Build opaque mask (alpha >= 128) and de-fringe semi-transparent outer edge pixels."""
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3]
    opaque = alpha >= _ALPHA_THRESHOLD
    if not np.any(opaque):
        return rgba.copy(), opaque

    solid = alpha >= _FULL_OPAQUE_THRESHOLD
    if not np.any(solid):
        solid = opaque
    if np.all(solid):
        return rgba.copy(), opaque

    _, indices = ndimage.distance_transform_edt(~solid, return_indices=True)
    clean_rgb = rgb.copy()
    semi = opaque & (~solid)
    if np.any(semi):
        clean_rgb[semi] = rgb[indices[0][semi], indices[1][semi]]
    out = np.empty_like(rgba)
    out[:, :, :3] = clean_rgb
    out[:, :, 3] = np.where(opaque, 255, 0).astype(np.uint8)
    return out, opaque


def _remove_solid_corner_background(
    rgb: np.ndarray,
    opaque: np.ndarray,
    tolerance_de: float,
) -> np.ndarray:
    """Optionally flood-fill solid corner-connected background to transparent."""
    h, w = opaque.shape
    if h < 4 or w < 4:
        return opaque

    corners = [(0, 0), (0, w - 1), (h - 1, 0), (h - 1, w - 1)]
    opaque_corners = [(y, x) for (y, x) in corners if opaque[y, x]]
    if not opaque_corners:
        return opaque

    lab = _rgb_uint8_to_lab(rgb)
    corner_labs = np.array([lab[y, x] for (y, x) in opaque_corners], dtype=np.float32)
    ref_lab = np.median(corner_labs, axis=0)

    diff = lab - ref_lab[None, None, :]
    dist = np.sqrt(np.sum(diff * diff, axis=2))
    within = opaque & (dist <= max(2.0, float(tolerance_de)))
    if not np.any(within):
        return opaque

    num_cc, cc_map = cv2.connectedComponents(within.astype(np.uint8), connectivity=4)
    if num_cc <= 1:
        return opaque
    border_ids = set(np.unique(cc_map[0, :]).tolist())
    border_ids.update(np.unique(cc_map[-1, :]).tolist())
    border_ids.update(np.unique(cc_map[:, 0]).tolist())
    border_ids.update(np.unique(cc_map[:, -1]).tolist())
    border_ids.discard(0)
    if not border_ids:
        return opaque

    bg_mask = np.isin(cc_map, list(border_ids))
    result = opaque & (~bg_mask)
    if int(np.count_nonzero(result)) < max(16, int(0.005 * int(np.count_nonzero(opaque)))):
        return opaque
    return result


# ---------------------------------------------------------------------------
# Stage 1: CIELAB ΔE Auto-Color Estimator (Replaces neroued's weak num_colors=0)
# ---------------------------------------------------------------------------


def _estimate_optimal_num_colors_lab(
    rgb: np.ndarray,
    opaque: np.ndarray,
    color_delta_e: float,
) -> int:
    """Estimate optimal palette size in CIELAB space driven by ``color_delta_e``."""
    h, w = opaque.shape
    # Downsample for fast (< 30 ms) color distribution analysis
    max_side = max(h, w)
    if max_side > 512:
        scale = 512.0 / float(max_side)
        nw = max(16, int(round(w * scale)))
        nh = max(16, int(round(h * scale)))
        rgb_s = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA)
        op_s = cv2.resize(opaque.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST) > 0
    else:
        rgb_s = rgb
        op_s = opaque

    if not np.any(op_s):
        return _MIN_AUTO_COLORS

    lab_img = _rgb_uint8_to_lab(rgb_s)
    l_chan = lab_img[:, :, 0]
    gx = cv2.Sobel(l_chan, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(l_chan, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = np.sqrt(gx * gx + gy * gy)

    opaque_lab = lab_img[op_s]
    opaque_grad = grad_mag[op_s]

    bin_size = 3.0
    q_l = np.clip(np.round(opaque_lab[:, 0] / bin_size), 0, 34).astype(np.int32)
    q_a = np.clip(np.round((opaque_lab[:, 1] + 128.0) / bin_size), 0, 86).astype(np.int32)
    q_b = np.clip(np.round((opaque_lab[:, 2] + 128.0) / bin_size), 0, 86).astype(np.int32)
    keys = q_l * (87 * 87) + q_a * 87 + q_b

    unique_keys, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    n_cells = len(unique_keys)
    if n_cells <= 1:
        return _MIN_AUTO_COLORS

    counts_f = counts.astype(np.float64)
    total_opaque = float(np.sum(counts_f))
    sum_l = np.bincount(inv, weights=opaque_lab[:, 0], minlength=n_cells)
    sum_a = np.bincount(inv, weights=opaque_lab[:, 1], minlength=n_cells)
    sum_b = np.bincount(inv, weights=opaque_lab[:, 2], minlength=n_cells)
    sum_g = np.bincount(inv, weights=opaque_grad, minlength=n_cells)

    cell_labs = np.stack([sum_l / counts_f, sum_a / counts_f, sum_b / counts_f], axis=1).astype(
        np.float32
    )
    mean_grad = sum_g / counts_f
    chroma = np.sqrt(cell_labs[:, 1] ** 2 + cell_labs[:, 2] ** 2)
    cell_weights = (counts_f ** 0.65) * (1.0 + 0.015 * chroma + 0.015 * np.minimum(mean_grad, 60.0))

    target_de = float(np.clip(color_delta_e, 2.0, 35.0))
    max_k = min(_MAX_AUTO_COLORS, n_cells)

    # Seed first 2 centers
    first = int(np.argmax(cell_weights))
    centers = cell_labs[first : first + 1].copy()

    while len(centers) < max_k:
        diff = cell_labs[:, None, :] - centers[None, :, :]
        d_min = np.sqrt(np.min(np.sum(diff * diff, axis=2), axis=1))
        exceed = d_min > target_de
        exceed_ratio = float(np.sum(counts_f[exceed])) / total_opaque
        if len(centers) >= _MIN_AUTO_COLORS and exceed_ratio <= 0.015:
            break
        priority = np.where(exceed, (d_min - target_de) * cell_weights, 0.0)
        best_idx = int(np.argmax(priority))
        if priority[best_idx] <= 0.0:
            break
        centers = np.vstack([centers, cell_labs[best_idx : best_idx + 1]])

    return max(_MIN_AUTO_COLORS, min(len(centers), _MAX_AUTO_COLORS))


# ---------------------------------------------------------------------------
# Stage 3: Exact resvg_py Zero-Pinhole Gap-Fill Underlay
# ---------------------------------------------------------------------------


def _fmt(v: float) -> str:
    s = f"{v:.2f}"
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


def _mask_to_svg_path_d(
    mask_u8: np.ndarray,
    *,
    sx: float,
    sy: float,
    epsilon: float = 0.65,
) -> str:
    """Convert a binary uint8 mask to a compact compound SVG path ``d`` string."""
    contours, _ = cv2.findContours(mask_u8, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return ""
    parts: list[str] = []
    for cnt in contours:
        if len(cnt) < 3:
            continue
        approx = cv2.approxPolyDP(cnt, epsilon, closed=True)
        if len(approx) < 3:
            approx = cnt
        pts = approx.reshape(-1, 2)
        x0 = float(pts[0, 0]) * sx
        y0 = float(pts[0, 1]) * sy
        parts.append(f"M{_fmt(x0)} {_fmt(y0)}")
        for px, py in pts[1:]:
            parts.append(f"L{_fmt(float(px) * sx)} {_fmt(float(py) * sy)}")
        parts.append("Z")
    return "".join(parts)


def _rasterize_svg_rgba(svg_content: str, width: int, height: int) -> np.ndarray:
    """Rasterize SVG string to exact uint8 RGBA array of shape ``(height, width, 4)``."""
    import resvg_py

    png_bytes = resvg_py.svg_to_bytes(
        svg_string=svg_content,
        width=int(width),
        height=int(height),
    )
    with Image.open(io.BytesIO(png_bytes)) as img:
        rgba = img.convert("RGBA")
        if rgba.size != (int(width), int(height)):
            rgba = rgba.resize((int(width), int(height)), Image.Resampling.BILINEAR)
        return np.asarray(rgba, dtype=np.uint8)


def _fill_svg_pinholes_and_gaps(
    svg_content: str,
    orig_rgba: np.ndarray,
    opaque_full: np.ndarray,
    palette_hex: list[str],
    *,
    orig_w: int,
    orig_h: int,
) -> tuple[str, int, int, int]:
    """Detect every uncovered pinhole/gap via resvg_py and tuck exact neighbor-color
    gap-fill patches strictly underneath ``neroued_vectorizer``'s smooth Bezier paths.

    Returns ``(patched_svg, added_shapes, opaque_count, covered_count_after)``.
    """
    max_side = max(orig_w, orig_h)
    if max_side > _GAP_AUDIT_MAX_SIDE:
        scale = _GAP_AUDIT_MAX_SIDE / float(max_side)
        rw = max(16, int(round(orig_w * scale)))
        rh = max(16, int(round(orig_h * scale)))
        opaque_r = (
            cv2.resize(opaque_full.astype(np.uint8), (rw, rh), interpolation=cv2.INTER_NEAREST) > 0
        )
        orig_rgb_r = cv2.resize(orig_rgba[:, :, :3], (rw, rh), interpolation=cv2.INTER_AREA)
    else:
        rw, rh = orig_w, orig_h
        opaque_r = opaque_full
        orig_rgb_r = orig_rgba[:, :, :3]

    opaque_count = int(np.count_nonzero(opaque_r))
    if opaque_count == 0:
        return svg_content, 0, 0, 0

    svg_rgba = _rasterize_svg_rgba(svg_content, rw, rh)
    svg_alpha = svg_rgba[:, :, 3]
    svg_rgb = svg_rgba[:, :, :3]

    gap_mask = opaque_r & (svg_alpha < _SVG_COVERED_ALPHA_THRESHOLD)
    if not np.any(gap_mask):
        return svg_content, 0, opaque_count, opaque_count

    # Prepare palette LAB lookup so gap fills strictly reuse existing palette colors
    if palette_hex:
        pal_rgb = np.array([_hex_to_rgb(c) for c in palette_hex], dtype=np.uint8)
        pal_lab = _rgb_uint8_to_lab(pal_rgb)
    else:
        pal_rgb = np.zeros((0, 3), dtype=np.uint8)
        pal_lab = np.zeros((0, 3), dtype=np.float32)

    solid_svg = opaque_r & (svg_alpha >= _SVG_COVERED_ALPHA_THRESHOLD)
    gap_ys, gap_xs = np.nonzero(gap_mask)

    if np.any(solid_svg):
        # Inherit color from nearest solidly covered SVG pixel (seamlessly bridges cracks!)
        _, indices = ndimage.distance_transform_edt(~solid_svg, return_indices=True)
        inherited_rgb = svg_rgb[indices[0][gap_ys, gap_xs], indices[1][gap_ys, gap_xs]]
    else:
        # Fallback if SVG somehow left the entire opaque area uncovered
        inherited_rgb = orig_rgb_r[gap_ys, gap_xs]

    if len(pal_lab) > 0:
        inherited_lab = _rgb_uint8_to_lab(inherited_rgb)
        # Chunked nearest-palette assignment
        pal_assign = np.empty(len(gap_ys), dtype=np.int32)
        chunk = 65536
        for start in range(0, len(gap_ys), chunk):
            end = min(start + chunk, len(gap_ys))
            diff = inherited_lab[start:end, None, :] - pal_lab[None, :, :]
            pal_assign[start:end] = np.argmin(np.sum(diff * diff, axis=2), axis=1)
        unique_pal_ids = np.unique(pal_assign).tolist()
    else:
        # Single fallback median color
        med = np.median(inherited_rgb, axis=0)
        fallback_hex = _rgb_to_hex(
            (int(round(float(med[0]))), int(round(float(med[1]))), int(round(float(med[2]))))
        )
        palette_hex = [fallback_hex]
        pal_assign = np.zeros(len(gap_ys), dtype=np.int32)
        unique_pal_ids = [0]

    sx = float(orig_w) / float(rw)
    sy = float(orig_h) / float(rh)
    dilate_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    patch_elements: list[str] = []

    for pid in unique_pal_ids:
        sel = pal_assign == pid
        if not np.any(sel):
            continue
        color_mask = np.zeros((rh, rw), dtype=np.uint8)
        color_mask[gap_ys[sel], gap_xs[sel]] = 255
        # Dilate 1px so the underlay tucks cleanly beneath neroued's smooth Bezier edges,
        # and clip strictly inside opaque_r so it NEVER pokes outside the true silhouette!
        dilated = cv2.dilate(color_mask, dilate_kernel, iterations=1)
        clipped = np.where(opaque_r, dilated, 0).astype(np.uint8)
        d_attr = _mask_to_svg_path_d(clipped, sx=sx, sy=sy, epsilon=0.6)
        if not d_attr:
            continue
        hex_color = palette_hex[pid]
        patch_elements.append(f'    <path d="{d_attr}" fill="{hex_color}" fill-rule="evenodd"/>')

    if not patch_elements:
        covered_before = int(np.count_nonzero(solid_svg))
        return svg_content, 0, opaque_count, covered_before

    underlay_group = (
        '\n  <g data-lumina-role="pinhole-gap-fill">\n'
        + "\n".join(patch_elements)
        + "\n  </g>\n"
    )
    # Inject underlay group immediately after the opening <svg ...> tag (behind all smooth Bezier paths)
    patched_svg, count = re.subn(
        r"(<svg\b[^>]*>)",
        r"\1" + underlay_group,
        svg_content,
        count=1,
        flags=re.IGNORECASE,
    )
    if count == 0:
        return svg_content, 0, opaque_count, int(np.count_nonzero(solid_svg))

    # Measure final verified coverage via resvg_py
    final_rgba = _rasterize_svg_rgba(patched_svg, rw, rh)
    covered_after = int(np.count_nonzero(opaque_r & (final_rgba[:, :, 3] >= _ALPHA_THRESHOLD)))
    return patched_svg, len(patch_elements), opaque_count, covered_after


def _is_neroued_v3(nv: object) -> bool:
    """Detect neroued-vectorizer v0.3+ bindings via exported topology controls."""
    cfg_cls = getattr(nv, "VectorizerConfig", None)
    return cfg_cls is not None and {"method", "seam_strategy"}.issubset(dir(cfg_cls))


def _build_neroued_config(
    nv: object,
    cfg: PlanarVectorizeConfig,
    *,
    resolved_colors: int,
    orig_w: int,
    orig_h: int,
) -> tuple[object, bool]:
    """Build either a v0.3 abutting config or a v0.2 legacy config for neroued_vectorizer."""
    d_clamped = float(np.clip(cfg.detail_level, 0.0, 1.0))
    s_clamped = float(np.clip(cfg.smoothness, 0.0, 1.0))
    min_area = cfg.resolved_min_region_area(orig_w * orig_h)

    if _is_neroued_v3(nv):
        fidelity = 60.0 + 40.0 * (d_clamped - 0.5) + 40.0 * (0.5 - s_clamped)
        if cfg.curve_fit_error is not None:
            fidelity += 20.0 * (0.8 - float(np.clip(cfg.curve_fit_error, 0.1, 5.0)))
        v3_options = {
            "method": "abutting",
            "seam_strategy": "micro_overlap" if cfg.anti_seam_stroke else "none",
            "detect_gradients": False,
            "palette": "limited",
            "max_colors": max(2, int(resolved_colors)),
            "path_fidelity": round(max(0.0, min(100.0, fidelity)), 2),
            "noise_min_area": min_area,
            "max_working_dim": max(64, math.isqrt(max(4096, int(cfg.max_working_pixels)))),
        }
        return nv.VectorizerConfig(**v3_options), True

    # v0.2 legacy binding: keep detail_level = -1.0 so explicit min_region_area /
    # curve_fit_error / contour_simplify / slic_region_size are respected directly.
    nv_cfg = nv.VectorizerConfig()
    nv_cfg.num_colors = int(resolved_colors)
    nv_cfg.smoothness = s_clamped
    nv_cfg.detail_level = -1.0
    nv_cfg.max_working_pixels = int(cfg.max_working_pixels)

    spatial, color_sigma = _DENOISE_TO_NV.get(cfg.denoise, (8.0, 14.0))
    nv_cfg.smoothing_spatial = spatial
    nv_cfg.smoothing_color = color_sigma

    nv_cfg.slic_region_size = max(8, int(round(32 - d_clamped * 20)))
    nv_cfg.min_region_area = min_area
    nv_cfg.curve_fit_error = cfg.resolved_curve_fit_error()
    nv_cfg.contour_simplify = round(
        float(np.clip(0.18 + (1.0 - d_clamped) * 0.45 + nv_cfg.smoothness * 0.25, 0.10, 1.2)),
        3,
    )
    nv_cfg.enable_coverage_fix = True
    nv_cfg.min_coverage_ratio = 0.999
    nv_cfg.svg_enable_stroke = bool(cfg.anti_seam_stroke)
    nv_cfg.svg_stroke_width = float(np.clip(cfg.anti_seam_stroke_width, 0.1, 2.0))
    return nv_cfg, False


def _extract_neroued_result(nv_result: object, *, is_v3: bool) -> tuple[str, list[str]]:
    """Extract (svg_content, palette_hex) across neroued-vectorizer v0.2 and v0.3."""
    if is_v3:
        svg_content = str(getattr(nv_result, "svg", ""))
        raw_palette_hex = getattr(nv_result, "palette_hex", None)
        if raw_palette_hex is not None:
            palette_hex = [str(c) for c in raw_palette_hex]
        else:
            palette_hex = [
                f"#{int(rgb.r):02x}{int(rgb.g):02x}{int(rgb.b):02x}"
                for rgb in getattr(nv_result, "palette", [])
            ]
        return svg_content, palette_hex

    svg_content = str(getattr(nv_result, "svg_content", ""))
    palette_hex = []
    for rgb in getattr(nv_result, "palette", []):
        r, g, b = rgb.to_rgb255()
        palette_hex.append(f"#{int(r):02x}{int(g):02x}{int(b):02x}")
    return svg_content, palette_hex


# ---------------------------------------------------------------------------
# Public Entry Point
# ---------------------------------------------------------------------------


def vectorize_image_to_svg(
    image_path: str | Path,
    config: PlanarVectorizeConfig | None = None,
) -> PlanarVectorizeResult:
    """Vectorize a raster image using smooth Bezier splines + CIELAB ΔE auto-color + zero-pinhole gap fill."""
    import neroued_vectorizer as nv

    cfg = config or PlanarVectorizeConfig()
    rgba_raw, orig_w, orig_h = _load_rgba(image_path)

    rgba_clean, opaque = _defringe_rgba(rgba_raw)
    if cfg.remove_background and np.any(opaque):
        opaque = _remove_solid_corner_background(
            rgba_clean[:, :, :3],
            opaque,
            tolerance_de=cfg.background_tolerance,
        )
        rgba_clean[:, :, 3] = np.where(opaque, 255, 0).astype(np.uint8)

    opaque_count = int(np.count_nonzero(opaque))
    if opaque_count == 0:
        empty_svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{orig_w}" height="{orig_h}" '
            f'viewBox="0 0 {orig_w} {orig_h}" data-lumina-origin="image-vectorizer"></svg>'
        )
        return PlanarVectorizeResult(
            svg_content=empty_svg,
            width=orig_w,
            height=orig_h,
            num_shapes=0,
            num_colors=0,
            palette=[],
            opaque_pixel_count=0,
            covered_pixel_count=0,
        )

    # 1. Resolve target color count via CIELAB ΔE auto-color or explicit fixed count
    if cfg.color_mode == "auto":
        resolved_colors = _estimate_optimal_num_colors_lab(
            rgba_clean[:, :, :3], opaque, cfg.color_delta_e
        )
    else:
        resolved_colors = max(2, min(int(cfg.num_colors), 64))

    # 2. Map intuitive controls onto neroued_vectorizer (dual v0.3 abutting / v0.2 legacy)
    nv_cfg, is_v3 = _build_neroued_config(
        nv,
        cfg,
        resolved_colors=resolved_colors,
        orig_w=orig_w,
        orig_h=orig_h,
    )

    # 3. Hand clean RGBA PNG bytes directly to neroued_vectorizer (zero Windows Unicode/WebP/TIFF bugs!)
    png_buf = io.BytesIO()
    Image.fromarray(rgba_clean, mode="RGBA").save(png_buf, format="PNG")
    nv_result = nv.vectorize(png_buf.getvalue(), nv_cfg)

    svg_content, palette_hex = _extract_neroued_result(nv_result, is_v3=is_v3)
    if "data-lumina-origin=" not in svg_content:
        svg_content = re.sub(
            r"(<svg\b)",
            r'\1 data-lumina-origin="image-vectorizer"',
            svg_content,
            count=1,
            flags=re.IGNORECASE,
        )

    # 4. Fill every remaining pinhole / narrow crack strictly underneath neroued's smooth Bezier paths
    patched_svg, added_shapes, audited_opaque, audited_covered = _fill_svg_pinholes_and_gaps(
        svg_content,
        rgba_clean,
        opaque,
        palette_hex,
        orig_w=orig_w,
        orig_h=orig_h,
    )

    return PlanarVectorizeResult(
        svg_content=patched_svg,
        width=int(nv_result.width),
        height=int(nv_result.height),
        num_shapes=int(nv_result.num_shapes) + added_shapes,
        num_colors=len(palette_hex),
        palette=palette_hex,
        opaque_pixel_count=audited_opaque,
        covered_pixel_count=audited_covered,
    )
