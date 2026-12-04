"""Dual-mode color allocation, anti-aliasing down-weighting, and budget diagnostics.

Implements Step 3 P06 (plan.md §9, §10, §13):
- Strict separation of 4 color concepts:
  1. ``source_hex`` (原图颜色)
  2. ``target_hex`` (目标颜色)
  3. ``achievable_candidate_count`` (候选可实现颜色及配方数)
  4. ``predicted_hex`` (预测匹配颜色) + ``delta_e00``, ``recipe_id``, ``recipe_top_to_bottom``
- Strict separation of 3 budgets:
  1. ``quantize_colors`` (K-means pre-quantization cap)
  2. ``color_budget`` (distinct output recipe budget; ``None`` = unconstrained)
  3. ``filament_slot_count`` (physical filament slots available)
- Per-pixel anti-aliasing detection on ``mask_solid`` in CIE Lab/LCH:
  down-weights spatial collinear edge blends and partial-alpha pixels during
  palette/budget allocation without ever mutating ``mask_solid`` or dropping geometry.
- Dual allocation modes:
  * ``ColorAllocationMode.DETAIL_HUE_PRIORITY`` (色块细节优先 / 色相范围优先)
  * ``ColorAllocationMode.GRADIENT_PRIORITY`` (颜色渐变优先)
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Sequence

import cv2
import numpy as np
from scipy.spatial import KDTree

from api.structured_logging import get_logger
from core.colorchecker.color_metrics import delta_e_2000
from core.material_color_solver import rgb_to_lab

_log = get_logger(__name__)


class ColorAllocationMode(str, Enum):
    """Color reconstruction & budget allocation strategy."""

    DETAIL_HUE_PRIORITY = "detail_hue_priority"
    GRADIENT_PRIORITY = "gradient_priority"


def normalize_color_allocation_mode(
    mode: str | ColorAllocationMode | None,
) -> ColorAllocationMode:
    """Normalize a mode string or enum into :class:`ColorAllocationMode`."""
    if isinstance(mode, ColorAllocationMode):
        return mode
    if mode is None:
        return ColorAllocationMode.DETAIL_HUE_PRIORITY
    text = str(mode).strip().lower().replace("-", "_")
    if text in {
        ColorAllocationMode.GRADIENT_PRIORITY.value,
        "gradient",
        "gradient_first",
        "颜色渐变优先",
    }:
        return ColorAllocationMode.GRADIENT_PRIORITY
    if text in {
        ColorAllocationMode.DETAIL_HUE_PRIORITY.value,
        "detail",
        "hue_priority",
        "detail_priority",
        "色块细节优先",
        "色相范围优先",
    }:
        return ColorAllocationMode.DETAIL_HUE_PRIORITY
    raise ValueError(f"Unsupported color_allocation_mode: {mode!r}")


def rgb_tuple_to_hex(rgb: Sequence[int] | np.ndarray) -> str:
    """Format an RGB triplet as lowercase ``#rrggbb``."""
    r = max(0, min(255, int(rgb[0])))
    g = max(0, min(255, int(rgb[1])))
    b = max(0, min(255, int(rgb[2])))
    return f"#{r:02x}{g:02x}{b:02x}"


def hex_to_rgb_tuple(hex_color: str) -> tuple[int, int, int]:
    """Parse ``#rrggbb`` into an ``(r, g, b)`` uint8 tuple."""
    text = str(hex_color).strip().lower()
    if text.startswith("#"):
        text = text[1:]
    if len(text) != 6:
        raise ValueError(f"Invalid hex color: {hex_color!r}")
    return (int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16))


def recipe_id_from_stack(
    recipe_top_to_bottom: Sequence[int] | np.ndarray | None,
) -> str:
    """Build a deterministic canonical identifier for a Top-to-Bottom recipe."""
    if recipe_top_to_bottom is None:
        return "r:none"
    arr = np.asarray(recipe_top_to_bottom, dtype=np.int32).reshape(-1)
    if arr.size == 0:
        return "r:none"
    return "r:" + "-".join(str(int(v)) for v in arr.tolist())


def lab_to_lch(lab: np.ndarray) -> np.ndarray:
    """Convert standard CIE Lab ``(..., 3)`` to LCH ``(L*, C*, H_deg in [0, 360))``."""
    arr = np.asarray(lab, dtype=np.float64)
    l_star = arr[..., 0]
    a_star = arr[..., 1]
    b_star = arr[..., 2]
    chroma = np.hypot(a_star, b_star)
    hue_deg = np.degrees(np.arctan2(b_star, a_star)) % 360.0
    return np.stack([l_star, chroma, hue_deg], axis=-1)


def _circular_hue_diff_deg(h1: float | np.ndarray, h2: float | np.ndarray) -> np.ndarray:
    diff = np.abs(np.asarray(h1, dtype=np.float64) - np.asarray(h2, dtype=np.float64)) % 360.0
    return np.where(diff > 180.0, 360.0 - diff, diff)


def _hue_chord_distance(
    lch1: np.ndarray,
    lch2: np.ndarray,
) -> np.ndarray:
    """CIEDE2000-style chroma-gated hue chord ``2 * min(C1, C2) * |sin(dH/2)|``."""
    c1 = np.asarray(lch1[..., 1], dtype=np.float64)
    c2 = np.asarray(lch2[..., 1], dtype=np.float64)
    dh_rad = np.radians(_circular_hue_diff_deg(lch1[..., 2], lch2[..., 2]))
    return 2.0 * np.minimum(c1, c2) * np.sin(dh_rad / 2.0)


@dataclass
class LocalColorConstraint:
    """Explicit local magic-wand / region override constraint."""

    constraint_id: str
    application_order: int = 0
    mask: np.ndarray | None = None
    source_hex: str | None = None
    region_id: int | str | None = None
    target_hex: str | None = None
    explicit_recipe_top_to_bottom: list[int] | None = None


@dataclass
class RegionFeatures:
    """Extracted spatial and perceptual features for one color region on ``mask_solid``."""

    region_id: int
    source_rgb: tuple[int, int, int]
    source_hex: str
    target_rgb: tuple[int, int, int]
    target_hex: str
    lab: np.ndarray
    lch: np.ndarray
    total_area: int
    non_aa_area: float
    area_ratio: float
    cc_count: int
    bbox_px: list[int]
    neighbor_de00: dict[int, float] = field(default_factory=dict)
    neighbor_contact_counts: dict[int, int] = field(default_factory=dict)
    max_boundary_de00: float = 0.0
    min_boundary_de00: float = 0.0
    chroma: float = 0.0
    hue_deg: float = 0.0
    hue_sector: int = -1
    is_achromatic_structural: bool = False
    is_smooth_gradient_member: bool = False
    is_pure_aa_artifact: bool = False
    is_local_constrained: bool = False
    constraint_order: int = -1
    explicit_recipe_top_to_bottom: list[int] | None = None


@dataclass
class ColorConceptEntry:
    """Explicit 4-color concept separation for one output palette entry."""

    source_hex: str
    target_hex: str
    achievable_candidate_count: int
    predicted_hex: str
    delta_e00: float
    recipe_id: str
    recipe_top_to_bottom: list[int]
    is_local_constrained: bool = False
    collapsed_source_count: int = 1
    pixel_count: int = 0
    percentage: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "quantized_hex": self.target_hex,
            "matched_hex": self.predicted_hex,
            "source_hex": self.source_hex,
            "target_hex": self.target_hex,
            "achievable_candidate_count": int(self.achievable_candidate_count),
            "predicted_hex": self.predicted_hex,
            "delta_e00": round(float(self.delta_e00), 4),
            "recipe_id": self.recipe_id,
            "recipe_top_to_bottom": [int(v) for v in self.recipe_top_to_bottom],
            "is_local_constrained": bool(self.is_local_constrained),
            "collapsed_source_count": int(self.collapsed_source_count),
            "pixel_count": int(self.pixel_count),
            "percentage": round(float(self.percentage), 2),
        }


@dataclass
class ColorAllocationDiagnostics:
    """Structured diagnostics for dual-mode color allocation and budget conflicts."""

    mode: str
    quantize_colors: int
    color_budget: int | None
    filament_slot_count: int
    distinct_output_recipes: int
    achievable_candidate_count: int
    required_distinct_regions: int
    budget_shortage: bool
    budget_conflict_regions: list[dict[str, Any]]
    remediation_hints: list[str]
    quality_metrics: dict[str, float | int]
    palette_entries: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": str(self.mode),
            "quantize_colors": int(self.quantize_colors),
            "color_budget": int(self.color_budget) if self.color_budget is not None else None,
            "filament_slot_count": int(self.filament_slot_count),
            "distinct_output_recipes": int(self.distinct_output_recipes),
            "achievable_candidate_count": int(self.achievable_candidate_count),
            "required_distinct_regions": int(self.required_distinct_regions),
            "budget_shortage": bool(self.budget_shortage),
            "budget_conflict_regions": [dict(item) for item in self.budget_conflict_regions],
            "remediation_hints": list(self.remediation_hints),
            "quality_metrics": dict(self.quality_metrics),
            "palette_entries": [dict(item) for item in self.palette_entries],
        }

    def __getitem__(self, key: str) -> Any:
        return self.to_dict()[key]

    def get(self, key: str, default: Any = None) -> Any:
        return self.to_dict().get(key, default)

    def __contains__(self, key: object) -> bool:
        return key in self.to_dict()

    def keys(self):
        return self.to_dict().keys()

    def items(self):
        return self.to_dict().items()


@dataclass
class ColorAllocationResult:
    """Complete output of :func:`allocate_colors` on a pixel grid."""

    quantized_image: np.ndarray
    unique_colors: np.ndarray
    matched_rgb_unique: np.ndarray
    recipes_top_to_bottom_unique: np.ndarray
    matched_rgb: np.ndarray
    material_matrix: np.ndarray
    diagnostics: ColorAllocationDiagnostics
    w_aa: np.ndarray


def compute_aa_pixel_weights(
    rgb_arr: np.ndarray,
    mask_solid: np.ndarray,
    alpha_arr: np.ndarray | None = None,
) -> np.ndarray:
    """Compute per-pixel anti-aliasing confidence weights ``w_aa in (0, 1]`` on ``mask_solid``.

    Combines:
    1. Spatial Lab gradient + 3x3 opposite-neighbor collinearity check:
       identifies 1-pixel transition blends that lie on the Lab line segment
       between two contrasting opposite neighbors ``(t in [0.12, 0.88],
       perpendicular residual <= 0.28 * span)``. Intentional extrema (such as
       black outlines or small high-chroma accents like blue eyes) are NOT
       collinear midpoints of their surrounding colors and retain ``w_aa = 1.0``.
    2. Partial alpha down-weighting for semi-transparent edge pixels
       ``10 <= alpha < 245``.

    Never mutates ``mask_solid`` or ``rgb_arr``. Pixels outside ``mask_solid``
    receive weight ``0.0``; pixels inside ``mask_solid`` receive weight in
    ``[0.05, 1.0]``.
    """
    rgb_u8 = np.asarray(rgb_arr, dtype=np.uint8)
    solid = np.asarray(mask_solid, dtype=bool)
    if rgb_u8.ndim != 3 or rgb_u8.shape[2] < 3:
        raise ValueError("rgb_arr must have shape (H, W, 3)")
    h, w = rgb_u8.shape[:2]
    if solid.shape != (h, w):
        raise ValueError(f"mask_solid shape {solid.shape} does not match {(h, w)}")

    weights = np.zeros((h, w), dtype=np.float64)
    if not np.any(solid):
        return weights
    weights[solid] = 1.0

    if h >= 3 and w >= 3:
        lab_flat = rgb_to_lab(rgb_u8[:, :, :3].reshape(-1, 3))
        lab = lab_flat.reshape(h, w, 3)
        center = lab[1:-1, 1:-1]
        center_solid = solid[1:-1, 1:-1]

        pairs = (
            (lab[1:-1, :-2], lab[1:-1, 2:], solid[1:-1, :-2], solid[1:-1, 2:]),
            (lab[:-2, 1:-1], lab[2:, 1:-1], solid[:-2, 1:-1], solid[2:, 1:-1]),
            (lab[:-2, :-2], lab[2:, 2:], solid[:-2, :-2], solid[2:, 2:]),
            (lab[:-2, 2:], lab[2:, :-2], solid[:-2, 2:], solid[2:, :-2]),
        )

        interior_weight = np.ones((h - 2, w - 2), dtype=np.float64)
        for lab_a, lab_b, solid_a, solid_b in pairs:
            valid_pair = center_solid & solid_a & solid_b
            diff_ab = lab_b - lab_a
            span_sq = np.sum(diff_ab * diff_ab, axis=-1)
            span = np.sqrt(span_sq)
            diff_ap = center - lab_a
            diff_bp = center - lab_b
            dist_a = np.sqrt(np.sum(diff_ap * diff_ap, axis=-1))
            dist_b = np.sqrt(np.sum(diff_bp * diff_bp, axis=-1))

            safe_span_sq = np.where(span_sq > 1e-9, span_sq, 1.0)
            t = np.sum(diff_ap * diff_ab, axis=-1) / safe_span_sq
            proj = lab_a + np.clip(t, 0.0, 1.0)[..., None] * diff_ab
            perp_dist = np.sqrt(np.sum((center - proj) ** 2, axis=-1))
            perp_ratio = perp_dist / np.where(span > 1e-6, span, 1.0)

            is_blend = (
                valid_pair
                & (span >= 10.0)
                & (dist_a >= 2.5)
                & (dist_b >= 2.5)
                & (t >= 0.12)
                & (t <= 0.88)
                & (perp_ratio <= 0.26)
            )
            if np.any(is_blend):
                # Closer to midpoint (t=0.5) and smaller perp_ratio => stronger AA down-weight
                midpoint_factor = 4.0 * t * (1.0 - t)  # 1.0 at t=0.5
                candidate_w = np.clip(
                    0.12 + 0.35 * (perp_ratio / 0.26) + 0.15 * (1.0 - midpoint_factor),
                    0.08,
                    0.55,
                )
                interior_weight = np.where(
                    is_blend,
                    np.minimum(interior_weight, candidate_w),
                    interior_weight,
                )

        # Also check silhouette boundary pixels (1px border adjacent to transparent air)
        # where spatial Lab gradient to the interior neighbor is high.
        eroded = cv2.erode(solid.astype(np.uint8), np.ones((3, 3), dtype=np.uint8)) > 0
        silhouette_edge = solid & (~eroded)
        if np.any(silhouette_edge) and np.any(eroded):
            weights[1:-1, 1:-1] = np.where(
                center_solid,
                interior_weight,
                0.0,
            )
        else:
            weights[1:-1, 1:-1] = np.where(center_solid, interior_weight, 0.0)

    if alpha_arr is not None:
        alpha = np.asarray(alpha_arr)
        if alpha.shape == (h, w):
            partial_alpha = solid & (alpha >= 10) & (alpha < 245)
            if np.any(partial_alpha):
                norm_a = np.clip((alpha.astype(np.float64) - 10.0) / 235.0, 0.0, 1.0)
                alpha_w = np.clip(0.08 + 0.42 * (norm_a ** 2), 0.05, 0.50)
                weights = np.where(partial_alpha, np.minimum(weights, alpha_w), weights)

    weights = np.where(solid, np.clip(weights, 0.05, 1.0), 0.0)
    return weights


def select_svg_fill_palette_colors(
    *,
    rgb_arr: np.ndarray,
    mask_transparent: np.ndarray,
    quantize_budget: int,
    coverage_threshold: float = 0.99,
    mode: str | ColorAllocationMode = ColorAllocationMode.DETAIL_HUE_PRIORITY,
) -> np.ndarray:
    """Select true SVG fill colors while preserving crisp small (<1% area) regions.

    Fixes the 99% cumulative frequency cutoff deletion of small high-contrast
    SVG fills (e.g. <0.8% area eyes, icons, line art) by distinguishing crisp
    non-AA interior pixels from 1px collinear anti-aliased edge blends.
    """
    visible_mask = ~np.asarray(mask_transparent, dtype=bool)
    if not np.any(visible_mask):
        return np.zeros((0, 3), dtype=np.uint8)

    visible_pixels = rgb_arr[visible_mask].reshape(-1, 3)
    unique_rgb, counts = np.unique(visible_pixels, axis=0, return_counts=True)
    order = np.argsort(-counts, kind="stable")
    unique_rgb = unique_rgb[order]
    counts = counts[order]

    budget = max(1, int(quantize_budget))
    total_visible = int(visible_pixels.shape[0])
    cumulative = np.cumsum(counts)
    coverage_cap = int(np.searchsorted(cumulative, total_visible * coverage_threshold)) + 1
    base_count = max(1, min(coverage_cap, budget, int(unique_rgb.shape[0])))

    if base_count >= int(unique_rgb.shape[0]):
        return unique_rgb[:base_count]

    # Compute per-pixel AA weights to identify crisp small regions beyond coverage_cap.
    w_aa = compute_aa_pixel_weights(rgb_arr, visible_mask)
    packed_all = (
        (rgb_arr[:, :, 0].astype(np.uint32) << 16)
        | (rgb_arr[:, :, 1].astype(np.uint32) << 8)
        | rgb_arr[:, :, 2].astype(np.uint32)
    )
    packed_unique = (
        (unique_rgb[:, 0].astype(np.uint32) << 16)
        | (unique_rgb[:, 1].astype(np.uint32) << 8)
        | unique_rgb[:, 2].astype(np.uint32)
    )

    # Map every visible pixel to its rank in unique_rgb.
    sort_idx = np.argsort(packed_unique)
    sorted_packed = packed_unique[sort_idx]
    visible_packed = packed_all[visible_mask]
    pos = np.searchsorted(sorted_packed, visible_packed)
    pos = np.clip(pos, 0, len(sorted_packed) - 1)
    pixel_ranks = sort_idx[pos]
    visible_weights = w_aa[visible_mask]

    non_aa_counts = np.bincount(
        pixel_ranks,
        weights=(visible_weights >= 0.80).astype(np.float64),
        minlength=len(unique_rgb),
    )
    weighted_areas = np.bincount(
        pixel_ranks,
        weights=visible_weights,
        minlength=len(unique_rgb),
    )

    unique_lab = rgb_to_lab(unique_rgb)
    base_palette_Indices: list[int] = list(range(base_count))
    base_lab = unique_lab[base_palette_Indices]

    # Check tail candidates (rank >= base_count) for crisp non-AA small regions.
    # A tail color is a genuine small SVG fill (not an AA blend) if:
    # 1. It has crisp non-AA pixels (non_aa_counts[k] >= 2 and non_aa_ratio >= 0.35), AND
    # 2. It is perceptually distinct from existing base fills (min ΔE00 >= 8.0), AND
    # 3. It is NOT a linear Lab interpolation between any pair of base fills.
    crisp_tail_candidates: list[tuple[float, int]] = []
    max_tail_scan = min(len(unique_rgb), base_count + 128)
    for k in range(base_count, max_tail_scan):
        total_k = int(counts[k])
        if total_k < 2:
            break
        non_aa_k = float(non_aa_counts[k])
        if non_aa_k < 2.0 or (non_aa_k / total_k) < 0.35:
            continue

        cand_lab = unique_lab[k]
        de_to_base = delta_e_2000(
            np.broadcast_to(cand_lab, base_lab.shape),
            base_lab,
        )
        min_de = float(np.min(de_to_base)) if de_to_base.size else 999.0
        if min_de < 8.0:
            continue

        # Reject if cand_lab is a collinear blend between any two base fills.
        is_pair_blend = False
        top_check = min(len(base_lab), 16)
        for i in range(top_check):
            for j in range(i + 1, top_check):
                seg = base_lab[j] - base_lab[i]
                seg_len_sq = float(np.dot(seg, seg))
                if seg_len_sq < 64.0:
                    continue
                t = float(np.dot(cand_lab - base_lab[i], seg)) / seg_len_sq
                if 0.08 <= t <= 0.92:
                    proj = base_lab[i] + t * seg
                    perp = float(np.linalg.norm(cand_lab - proj))
                    if perp <= 0.22 * math.sqrt(seg_len_sq):
                        is_pair_blend = True
                        break
            if is_pair_blend:
                break
        if is_pair_blend:
            continue

        salience_score = math.log1p(weighted_areas[k]) * min_de
        crisp_tail_candidates.append((salience_score, k))

    if not crisp_tail_candidates:
        return unique_rgb[:base_count]

    crisp_tail_candidates.sort(key=lambda item: -item[0])
    selected_indices = list(base_palette_Indices)
    resolved_mode = normalize_color_allocation_mode(mode)

    for _score, k in crisp_tail_candidates:
        cand_lab = unique_lab[k]
        current_labs = unique_lab[selected_indices]
        min_de_current = float(
            np.min(
                delta_e_2000(
                    np.broadcast_to(cand_lab, current_labs.shape),
                    current_labs,
                )
            )
        )
        if min_de_current < 8.0:
            continue
        if len(selected_indices) < budget:
            selected_indices.append(k)
        elif resolved_mode == ColorAllocationMode.DETAIL_HUE_PRIORITY and len(selected_indices) >= 3:
            # Replace the most redundant gradient step in selected_indices if its
            # neighbor ΔE00 is much smaller than the crisp small region's contrast.
            pairwise_min = np.full(len(selected_indices), np.inf, dtype=np.float64)
            for idx_a in range(1, len(selected_indices)):
                de_vec = delta_e_2000(
                    np.broadcast_to(current_labs[idx_a], current_labs.shape),
                    current_labs,
                )
                de_vec[idx_a] = np.inf
                pairwise_min[idx_a] = float(np.min(de_vec))
            most_redundant_pos = int(np.argmin(pairwise_min))
            if pairwise_min[most_redundant_pos] * 2.2 < min_de_current:
                selected_indices[most_redundant_pos] = k

    return unique_rgb[selected_indices]


def recover_salient_minority_colors(
    source_rgb: np.ndarray,
    quantized_rgb: np.ndarray,
    mask_solid: np.ndarray,
    quantize_colors: int,
    *,
    alpha_arr: np.ndarray | None = None,
    mode: str | ColorAllocationMode = ColorAllocationMode.DETAIL_HUE_PRIORITY,
) -> np.ndarray:
    """Recover crisp high-contrast minority regions swallowed by K-Means.

    In ``DETAIL_HUE_PRIORITY`` mode, standard unweighted K-Means can merge
    a <1% area high-contrast detail (such as small blue eyes) into a large
    region when large gradients consume most clusters. This function checks
    non-AA pixels with large quantization residual (``ΔE00 >= 14.0``) and
    restores their representative cluster within the ``quantize_colors`` cap.
    """
    resolved_mode = normalize_color_allocation_mode(mode)
    if resolved_mode != ColorAllocationMode.DETAIL_HUE_PRIORITY:
        return quantized_rgb

    solid = np.asarray(mask_solid, dtype=bool)
    if not np.any(solid) or int(quantize_colors) <= 1:
        return quantized_rgb

    src_u8 = np.asarray(source_rgb, dtype=np.uint8)
    q_u8 = np.asarray(quantized_rgb, dtype=np.uint8)
    w_aa = compute_aa_pixel_weights(src_u8, solid, alpha_arr=alpha_arr)

    crisp_mask = solid & (w_aa >= 0.80)
    if not np.any(crisp_mask):
        return quantized_rgb

    src_pixels = src_u8[crisp_mask]
    q_pixels = q_u8[crisp_mask]
    src_lab = rgb_to_lab(src_pixels)
    q_lab = rgb_to_lab(q_pixels)
    residuals = delta_e_2000(src_lab, q_lab)

    high_err_local = residuals >= 14.0
    if int(np.count_nonzero(high_err_local)) < 3:
        return quantized_rgb

    # Cluster high-residual crisp pixels by rounded 16-level RGB bins to find
    # coherent minority accents rather than scattered noise.
    err_rgb = src_pixels[high_err_local]
    binned = (err_rgb // 16).astype(np.uint32)
    bin_keys = (binned[:, 0] << 8) | (binned[:, 1] << 4) | binned[:, 2]
    uniq_bins, bin_inv, bin_counts = np.unique(
        bin_keys, return_inverse=True, return_counts=True
    )
    valid_bins = np.flatnonzero(bin_counts >= 3)
    if valid_bins.size == 0:
        return quantized_rgb

    existing_unique = np.unique(q_u8[solid].reshape(-1, 3), axis=0)
    existing_lab = rgb_to_lab(existing_unique)

    candidate_accents: list[tuple[float, np.ndarray]] = []
    for b_idx in valid_bins:
        members = err_rgb[bin_inv == b_idx]
        rep_rgb = np.median(members, axis=0).round().astype(np.uint8)
        rep_lab = rgb_to_lab(rep_rgb.reshape(1, 3))[0]
        de_to_existing = delta_e_2000(
            np.broadcast_to(rep_lab, existing_lab.shape),
            existing_lab,
        )
        min_de = float(np.min(de_to_existing)) if de_to_existing.size else 999.0
        if min_de >= 14.0:
            score = math.log1p(int(bin_counts[b_idx])) * min_de
            candidate_accents.append((score, rep_rgb))

    if not candidate_accents:
        return quantized_rgb

    candidate_accents.sort(key=lambda item: -item[0])
    palette_list = [row.copy() for row in existing_unique]
    budget = max(1, int(quantize_colors))

    for _score, rep_rgb in candidate_accents[:4]:
        rep_lab = rgb_to_lab(rep_rgb.reshape(1, 3))[0]
        cur_lab = rgb_to_lab(np.stack(palette_list))
        de_cur = delta_e_2000(np.broadcast_to(rep_lab, cur_lab.shape), cur_lab)
        min_de_cur = float(np.min(de_cur))
        if min_de_cur < 12.0:
            continue

        if len(palette_list) < budget:
            palette_list.append(rep_rgb)
        elif len(palette_list) >= 3:
            # Find the closest pair in palette_list and replace the lower-contrast member.
            n_pal = len(palette_list)
            best_pair_de = np.inf
            drop_idx = -1
            for i in range(n_pal):
                de_row = delta_e_2000(
                    np.broadcast_to(cur_lab[i], cur_lab.shape),
                    cur_lab,
                )
                de_row[i] = np.inf
                min_i = float(np.min(de_row))
                if min_i < best_pair_de:
                    best_pair_de = min_i
                    drop_idx = i
            if drop_idx >= 0 and best_pair_de * 1.8 < min_de_cur:
                palette_list[drop_idx] = rep_rgb

    new_palette = np.stack(palette_list).astype(np.uint8)
    new_palette_lab = rgb_to_lab(new_palette)
    tree = KDTree(new_palette_lab)
    all_solid_lab = rgb_to_lab(src_u8[solid].reshape(-1, 3))
    _, nearest_idx = tree.query(all_solid_lab)
    updated = q_u8.copy()
    updated[solid] = new_palette[nearest_idx]
    return updated


def _normalize_local_constraints(
    local_constraints: Sequence[dict | LocalColorConstraint] | None,
) -> list[LocalColorConstraint]:
    if not local_constraints:
        return []
    normalized: list[LocalColorConstraint] = []
    for idx, item in enumerate(local_constraints):
        if isinstance(item, LocalColorConstraint):
            normalized.append(item)
            continue
        if not isinstance(item, dict):
            continue
        cid = str(item.get("constraint_id") or item.get("region_id") or f"c_{idx}")
        order = int(item.get("application_order", idx))
        mask = item.get("mask")
        if mask is not None:
            mask = np.asarray(mask, dtype=bool)
        src_hex = item.get("source_hex") or item.get("quantized_hex")
        if isinstance(src_hex, str) and src_hex.strip():
            src_hex = rgb_tuple_to_hex(hex_to_rgb_tuple(src_hex))
        else:
            src_hex = None
        tgt_hex = (
            item.get("target_hex")
            or item.get("replacement_hex")
            or item.get("replacement_color")
        )
        if isinstance(tgt_hex, str) and tgt_hex.strip():
            tgt_hex = rgb_tuple_to_hex(hex_to_rgb_tuple(tgt_hex))
        else:
            tgt_hex = None
        recipe = next(
            (value for key in ("explicit_recipe_top_to_bottom", "recipe_top_to_bottom", "recipe")
             if isinstance(value := item.get(key), (list, tuple, np.ndarray)) and len(value) > 0),
            None,
        )
        if isinstance(recipe, (list, tuple, np.ndarray)) and len(recipe) > 0:
            recipe = [int(v) for v in recipe]
        else:
            recipe = None
        normalized.append(
            LocalColorConstraint(
                constraint_id=cid,
                application_order=order,
                mask=mask,
                source_hex=src_hex,
                region_id=item.get("region_id"),
                target_hex=tgt_hex,
                explicit_recipe_top_to_bottom=recipe,
            )
        )
    # Sort chronologically by application_order (stable)
    normalized.sort(key=lambda c: c.application_order)
    return normalized


def extract_raster_region_features(
    quantized_rgb: np.ndarray,
    mask_solid: np.ndarray,
    *,
    source_rgb: np.ndarray | None = None,
    alpha_arr: np.ndarray | None = None,
    w_aa: np.ndarray | None = None,
    local_constraints: Sequence[dict | LocalColorConstraint] | None = None,
) -> tuple[list[RegionFeatures], np.ndarray, np.ndarray]:
    """Extract region & connected-component features on ``mask_solid``.

    Returns:
        ``(regions, label_map, w_aa)`` where ``label_map`` is an ``(H, W)``
        int32 array mapping each solid pixel to its ``region_id in 0..R-1``
        (and ``-1`` outside ``mask_solid``).
    """
    q_u8 = np.asarray(quantized_rgb, dtype=np.uint8)
    solid = np.asarray(mask_solid, dtype=bool)
    h, w = solid.shape
    src_u8 = np.asarray(source_rgb, dtype=np.uint8) if source_rgb is not None else q_u8

    if w_aa is None:
        w_aa = compute_aa_pixel_weights(src_u8, solid, alpha_arr=alpha_arr)

    label_map = np.full((h, w), -1, dtype=np.int32)
    if not np.any(solid):
        return [], label_map, w_aa

    constraints = _normalize_local_constraints(local_constraints)

    # Apply mask-based local constraints in application order (later overrides earlier on overlaps)
    effective_target_rgb = q_u8.copy()
    pixel_constraint_idx = np.full((h, w), -1, dtype=np.int32)
    for c_idx, constraint in enumerate(constraints):
        if constraint.mask is not None:
            if constraint.mask.shape != (h, w):
                raise ValueError("Local color constraint mask does not match the working image grid")
            active_mask = solid & constraint.mask
        elif constraint.source_hex is not None:
            source = np.asarray(hex_to_rgb_tuple(constraint.source_hex), dtype=np.uint8)
            active_mask = solid & np.all(q_u8 == source, axis=-1)
        else:
            continue

        pixel_constraint_idx[active_mask] = c_idx
        if constraint.target_hex is None:
            # A recipe-only edit replaces an earlier target on the same pixels.
            effective_target_rgb[active_mask] = q_u8[active_mask]
        else:
            effective_target_rgb[active_mask] = hex_to_rgb_tuple(constraint.target_hex)

    solid_ys, solid_xs = np.nonzero(solid)
    total_solid_pixels = int(solid_ys.size)

    t_pixels = effective_target_rgb[solid]
    c_owners = pixel_constraint_idx[solid]

    # Group by (target_rgb, constraint_owner) so explicitly constrained masks stay distinct
    packed_t = (
        (t_pixels[:, 0].astype(np.int64) << 16)
        | (t_pixels[:, 1].astype(np.int64) << 8)
        | t_pixels[:, 2].astype(np.int64)
    )
    group_keys = ((c_owners.astype(np.int64) + 1) << 24) | packed_t
    unique_keys, inverse = np.unique(group_keys, return_inverse=True)

    label_map[solid] = inverse.astype(np.int32)
    num_regions = int(unique_keys.size)

    # Boundary adjacency across 4-connected neighbors on label_map
    neighbor_contacts: dict[int, dict[int, int]] = {i: {} for i in range(num_regions)}
    if h > 1:
        top_l = label_map[:-1, :]
        bot_l = label_map[1:, :]
        diff_v = (top_l >= 0) & (bot_l >= 0) & (top_l != bot_l)
        if np.any(diff_v):
            a_v = top_l[diff_v].astype(np.int64)
            b_v = bot_l[diff_v].astype(np.int64)
            pairs_v = np.minimum(a_v, b_v) * num_regions + np.maximum(a_v, b_v)
            u_pairs, p_counts = np.unique(pairs_v, return_counts=True)
            for pk, cnt in zip(u_pairs.tolist(), p_counts.tolist()):
                ra, rb = int(pk // num_regions), int(pk % num_regions)
                neighbor_contacts[ra][rb] = neighbor_contacts[ra].get(rb, 0) + int(cnt)
                neighbor_contacts[rb][ra] = neighbor_contacts[rb].get(ra, 0) + int(cnt)
    if w > 1:
        left_l = label_map[:, :-1]
        right_l = label_map[:, 1:]
        diff_h = (left_l >= 0) & (right_l >= 0) & (left_l != right_l)
        if np.any(diff_h):
            a_h = left_l[diff_h].astype(np.int64)
            b_h = right_l[diff_h].astype(np.int64)
            pairs_h = np.minimum(a_h, b_h) * num_regions + np.maximum(a_h, b_h)
            u_pairs, p_counts = np.unique(pairs_h, return_counts=True)
            for pk, cnt in zip(u_pairs.tolist(), p_counts.tolist()):
                ra, rb = int(pk // num_regions), int(pk % num_regions)
                neighbor_contacts[ra][rb] = neighbor_contacts[ra].get(rb, 0) + int(cnt)
                neighbor_contacts[rb][ra] = neighbor_contacts[rb].get(ra, 0) + int(cnt)

    # Extract per-region RGB, Lab, LCH, area, non_aa_area, bbox, CC count
    target_rgbs = np.empty((num_regions, 3), dtype=np.uint8)
    for r_id, key in enumerate(unique_keys.tolist()):
        rgb_code = int(key) & 0xFFFFFF
        target_rgbs[r_id, 0] = (rgb_code >> 16) & 0xFF
        target_rgbs[r_id, 1] = (rgb_code >> 8) & 0xFF
        target_rgbs[r_id, 2] = rgb_code & 0xFF

    target_labs = rgb_to_lab(target_rgbs)
    target_lchs = lab_to_lch(target_labs)

    solid_weights = w_aa[solid]
    total_areas = np.bincount(inverse, minlength=num_regions)
    non_aa_areas = np.bincount(inverse, weights=solid_weights, minlength=num_regions)
    q_solid = q_u8[solid]

    regions: list[RegionFeatures] = []
    for r_id in range(num_regions):
        key = int(unique_keys[r_id])
        c_owner = (key >> 24) - 1
        t_rgb = (int(target_rgbs[r_id, 0]), int(target_rgbs[r_id, 1]), int(target_rgbs[r_id, 2]))
        t_hex = rgb_tuple_to_hex(t_rgb)

        member_idx = np.flatnonzero(inverse == r_id)
        if member_idx.size > 0:
            # Dominant source quantized color in this region
            src_sample = q_solid[member_idx]
            s_packed = (
                (src_sample[:, 0].astype(np.uint32) << 16)
                | (src_sample[:, 1].astype(np.uint32) << 8)
                | src_sample[:, 2].astype(np.uint32)
            )
            u_s, s_cnt = np.unique(s_packed, return_counts=True)
            dom_s = int(u_s[int(np.argmax(s_cnt))])
            s_rgb = ((dom_s >> 16) & 0xFF, (dom_s >> 8) & 0xFF, dom_s & 0xFF)
            s_hex = rgb_tuple_to_hex(s_rgb)

            rys = solid_ys[member_idx]
            rxs = solid_xs[member_idx]
            x0, y0 = int(rxs.min()), int(rys.min())
            x1, y1 = int(rxs.max()) + 1, int(rys.max()) + 1
            bbox_px = [x0, y0, x1, y1]

            roi = (label_map[y0:y1, x0:x1] == r_id).astype(np.uint8)
            num_labels, _ = cv2.connectedComponents(roi, connectivity=8)
            cc_count = max(1, int(num_labels) - 1)
        else:
            s_rgb = t_rgb
            s_hex = t_hex
            bbox_px = [0, 0, w, h]
            cc_count = 1

        is_constrained = False
        constraint_order = -1
        explicit_recipe: list[int] | None = None

        if c_owner >= 0 and c_owner < len(constraints):
            c_obj = constraints[c_owner]
            is_constrained = True
            constraint_order = c_obj.application_order
            explicit_recipe = c_obj.explicit_recipe_top_to_bottom

        lab_vec = target_labs[r_id]
        lch_vec = target_lchs[r_id]
        chroma = float(lch_vec[1])
        hue_deg = float(lch_vec[2])
        hue_sector = int(hue_deg // 30.0) % 12 if chroma >= 10.0 else -1
        t_area = int(total_areas[r_id])
        naa_area = float(non_aa_areas[r_id])
        area_ratio = float(t_area) / float(max(1, total_solid_pixels))

        regions.append(
            RegionFeatures(
                region_id=r_id,
                source_rgb=s_rgb,
                source_hex=s_hex,
                target_rgb=t_rgb,
                target_hex=t_hex,
                lab=lab_vec,
                lch=lch_vec,
                total_area=t_area,
                non_aa_area=naa_area,
                area_ratio=area_ratio,
                cc_count=cc_count,
                bbox_px=bbox_px,
                neighbor_contact_counts=dict(neighbor_contacts.get(r_id, {})),
                chroma=chroma,
                hue_deg=hue_deg,
                hue_sector=hue_sector,
                is_local_constrained=is_constrained,
                constraint_order=constraint_order,
                explicit_recipe_top_to_bottom=explicit_recipe,
            )
        )

    _populate_region_boundary_metrics(regions, target_labs)
    return regions, label_map, w_aa


def extract_vector_region_features(
    clipped_shapes: Sequence[dict],
    *,
    scale_factor: float = 1.0,
    local_constraints: Sequence[dict | LocalColorConstraint] | None = None,
) -> list[RegionFeatures]:
    """Extract region features from native SVG ``clipped_shapes`` using Shapely area + adjacency."""
    from shapely.strtree import STRtree

    constraints = _normalize_local_constraints(local_constraints)
    hex_constraint_map: dict[str, LocalColorConstraint] = {}
    for c_obj in constraints:
        if c_obj.source_hex is not None:
            hex_constraint_map[c_obj.source_hex] = c_obj

    try:
        mm2_scale = max(1e-6, float(scale_factor) ** 2)
    except (TypeError, ValueError):
        mm2_scale = 1.0

    grouped: dict[tuple[int, int, int], dict[str, Any]] = {}
    shape_records: list[tuple[tuple[int, int, int], Any]] = []

    for item in clipped_shapes or []:
        if not isinstance(item, dict):
            continue
        raw_src = item.get("color")
        raw_tgt = item.get("match_color") if item.get("match_color") is not None else raw_src
        if raw_tgt is None:
            continue
        try:
            tgt_rgb = (
                max(0, min(255, int(raw_tgt[0]))),
                max(0, min(255, int(raw_tgt[1]))),
                max(0, min(255, int(raw_tgt[2]))),
            )
            src_rgb = (
                (
                    max(0, min(255, int(raw_src[0]))),
                    max(0, min(255, int(raw_src[1]))),
                    max(0, min(255, int(raw_src[2]))),
                )
                if raw_src is not None
                else tgt_rgb
            )
        except (TypeError, IndexError, ValueError):
            continue

        geom = item.get("geometry") if item.get("geometry") is not None else item.get("poly")
        try:
            area_mm2 = max(0.0, float(geom.area) * mm2_scale) if geom is not None else 0.0
            bounds = geom.bounds if geom is not None and not geom.is_empty else (0.0, 0.0, 1.0, 1.0)
        except (AttributeError, TypeError, ValueError):
            area_mm2 = 0.0
            bounds = (0.0, 0.0, 1.0, 1.0)

        entry = grouped.setdefault(
            tgt_rgb,
            {
                "source_rgb": src_rgb,
                "area_mm2": 0.0,
                "cc_count": 0,
                "bounds": [float(bounds[0]), float(bounds[1]), float(bounds[2]), float(bounds[3])],
                "geoms": [],
            },
        )
        entry["area_mm2"] += area_mm2
        entry["cc_count"] += 1
        b = entry["bounds"]
        b[0] = min(b[0], float(bounds[0]))
        b[1] = min(b[1], float(bounds[1]))
        b[2] = max(b[2], float(bounds[2]))
        b[3] = max(b[3], float(bounds[3]))
        if geom is not None and not getattr(geom, "is_empty", True):
            entry["geoms"].append(geom)
            shape_records.append((tgt_rgb, geom))

    if not grouped:
        return []

    ordered_rgbs = sorted(grouped.keys())
    rgb_to_rid = {rgb: idx for idx, rgb in enumerate(ordered_rgbs)}
    num_regions = len(ordered_rgbs)

    # Spatial adjacency via STRtree on slightly expanded geometries
    neighbor_contacts: dict[int, dict[int, int]] = {i: {} for i in range(num_regions)}
    if len(shape_records) >= 2:
        try:
            geoms_only = [rec[1] for rec in shape_records]
            tree = STRtree(geoms_only)
            tol = 0.05 / max(float(scale_factor), 1e-3)
            for idx_a, (rgb_a, geom_a) in enumerate(shape_records):
                rid_a = rgb_to_rid[rgb_a]
                probe = geom_a.buffer(tol) if tol > 0 else geom_a
                hits = tree.query(probe)
                for ref in hits:
                    idx_b = int(ref) if isinstance(ref, (int, np.integer)) else -1
                    if idx_b <= idx_a or idx_b >= len(shape_records):
                        continue
                    rgb_b, _ = shape_records[idx_b]
                    rid_b = rgb_to_rid[rgb_b]
                    if rid_a != rid_b:
                        neighbor_contacts[rid_a][rid_b] = neighbor_contacts[rid_a].get(rid_b, 0) + 1
                        neighbor_contacts[rid_b][rid_a] = neighbor_contacts[rid_b].get(rid_a, 0) + 1
        except Exception:
            pass

    total_area_mm2 = max(1e-9, sum(grouped[rgb]["area_mm2"] for rgb in ordered_rgbs))
    target_rgbs_arr = np.asarray(ordered_rgbs, dtype=np.uint8)
    target_labs = rgb_to_lab(target_rgbs_arr)
    target_lchs = lab_to_lch(target_labs)

    regions: list[RegionFeatures] = []
    for r_id, tgt_rgb in enumerate(ordered_rgbs):
        info = grouped[tgt_rgb]
        src_rgb = info["source_rgb"]
        s_hex = rgb_tuple_to_hex(src_rgb)
        t_hex = rgb_tuple_to_hex(tgt_rgb)

        is_constrained = False
        constraint_order = -1
        explicit_recipe = None
        if s_hex in hex_constraint_map:
            c_obj = hex_constraint_map[s_hex]
            is_constrained = True
            constraint_order = c_obj.application_order
            explicit_recipe = c_obj.explicit_recipe_top_to_bottom
            if c_obj.target_hex is not None:
                t_hex = c_obj.target_hex
                tgt_rgb = hex_to_rgb_tuple(t_hex)
                target_rgbs_arr[r_id] = np.asarray(tgt_rgb, dtype=np.uint8)
                target_labs[r_id] = rgb_to_lab(target_rgbs_arr[r_id : r_id + 1])[0]
                target_lchs[r_id] = lab_to_lch(target_labs[r_id : r_id + 1])[0]

        area_mm2 = float(info["area_mm2"])
        # Convert mm² into high-resolution integer area units (100 px/mm² equivalent)
        scaled_area = max(1, int(round(area_mm2 * 100.0)))
        area_ratio = area_mm2 / total_area_mm2 if area_mm2 > 0 else (1.0 / num_regions)
        b = info["bounds"]
        bbox_px = [
            int(round(b[0] * scale_factor * 10)),
            int(round(b[1] * scale_factor * 10)),
            max(int(round(b[0] * scale_factor * 10)) + 1, int(round(b[2] * scale_factor * 10))),
            max(int(round(b[1] * scale_factor * 10)) + 1, int(round(b[3] * scale_factor * 10))),
        ]
        lch_vec = target_lchs[r_id]
        chroma = float(lch_vec[1])
        hue_deg = float(lch_vec[2])
        hue_sector = int(hue_deg // 30.0) % 12 if chroma >= 10.0 else -1

        regions.append(
            RegionFeatures(
                region_id=r_id,
                source_rgb=src_rgb,
                source_hex=s_hex,
                target_rgb=tgt_rgb,
                target_hex=t_hex,
                lab=target_labs[r_id],
                lch=lch_vec,
                total_area=scaled_area,
                non_aa_area=float(scaled_area),
                area_ratio=area_ratio,
                cc_count=max(1, int(info["cc_count"])),
                bbox_px=bbox_px,
                neighbor_contact_counts=dict(neighbor_contacts.get(r_id, {})),
                chroma=chroma,
                hue_deg=hue_deg,
                hue_sector=hue_sector,
                is_local_constrained=is_constrained,
                constraint_order=constraint_order,
                explicit_recipe_top_to_bottom=explicit_recipe,
            )
        )

    _populate_region_boundary_metrics(regions, target_labs)
    return regions


def _populate_region_boundary_metrics(
    regions: list[RegionFeatures],
    target_labs: np.ndarray,
) -> None:
    """Compute pairwise neighbor ΔE00, structural flags, and gradient adjacency."""
    n = len(regions)
    if n == 0:
        return

    for i, reg in enumerate(regions):
        contacts = reg.neighbor_contact_counts
        if contacts:
            n_ids = sorted(contacts.keys())
            n_labs = target_labs[n_ids]
            de_vals = delta_e_2000(
                np.broadcast_to(target_labs[i], n_labs.shape),
                n_labs,
            )
            reg.neighbor_de00 = {
                int(nid): float(de) for nid, de in zip(n_ids, de_vals.tolist())
            }
            reg.max_boundary_de00 = float(np.max(de_vals))
            reg.min_boundary_de00 = float(np.min(de_vals))
        elif n > 1:
            de_all = delta_e_2000(
                np.broadcast_to(target_labs[i], target_labs.shape),
                target_labs,
            )
            de_other = np.delete(de_all, i)
            reg.max_boundary_de00 = float(np.max(de_other))
            reg.min_boundary_de00 = float(np.min(de_other))
            # Populate synthetic adjacency to the 2 nearest Lab neighbors for
            # disconnected bands (e.g. non-touching gradient bars).
            nearest_order = np.argsort(de_all)
            for nid in nearest_order[1:3]:
                reg.neighbor_de00[int(nid)] = float(de_all[int(nid)])
        else:
            reg.max_boundary_de00 = 0.0
            reg.min_boundary_de00 = 0.0

        l_star = float(reg.lab[0])
        reg.is_achromatic_structural = bool(
            reg.chroma < 12.0
            and (
                l_star <= 28.0
                or l_star >= 88.0
                or reg.max_boundary_de00 >= 18.0
            )
        )
        reg.is_smooth_gradient_member = any(
            1.0 <= de <= 26.0 for de in reg.neighbor_de00.values()
        )
        reg.is_pure_aa_artifact = bool(
            not reg.is_local_constrained
            and reg.total_area > 0
            and (reg.non_aa_area / reg.total_area) < 0.35
            and reg.area_ratio < 0.015
        )


def _find_gradient_manifolds(
    regions: Sequence[RegionFeatures],
) -> list[list[int]]:
    """Group regions into continuous gradient manifolds ordered along their principal curve."""
    n = len(regions)
    if n <= 1:
        return [[0]] if n == 1 else []

    adj: dict[int, set[int]] = {i: set() for i in range(n)}
    for i in range(n):
        ri = regions[i]
        if ri.is_pure_aa_artifact:
            continue
        for j, de in ri.neighbor_de00.items():
            rj = regions[j]
            if rj.is_pure_aa_artifact:
                continue
            if not (0.8 <= de <= 28.0):
                continue
            both_achromatic = ri.chroma < 12.0 and rj.chroma < 12.0
            hue_diff = float(_circular_hue_diff_deg(ri.hue_deg, rj.hue_deg))
            hue_compatible = (
                both_achromatic
                or (ri.chroma >= 8.0 and rj.chroma >= 8.0 and hue_diff <= 60.0)
            )
            if hue_compatible:
                adj[i].add(j)
                adj[j].add(i)

    visited: set[int] = set()
    manifolds: list[list[int]] = []
    for i in range(n):
        if i in visited or regions[i].is_pure_aa_artifact:
            continue
        stack = [i]
        comp: list[int] = []
        visited.add(i)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nb in sorted(adj[cur]):
                if nb not in visited:
                    visited.add(nb)
                    stack.append(nb)
        if len(comp) >= 2:
            # Order along lightness L* if L* span >= 10, else along principal Lab direction
            l_vals = [float(regions[idx].lab[0]) for idx in comp]
            if max(l_vals) - min(l_vals) >= 10.0:
                comp.sort(key=lambda idx: (float(regions[idx].lab[0]), float(regions[idx].hue_deg)))
            else:
                labs = np.stack([regions[idx].lab for idx in comp])
                centered = labs - labs.mean(axis=0, keepdims=True)
                _, _, vh = np.linalg.svd(centered, full_matrices=False)
                axis = vh[0]
                if axis[0] < 0:
                    axis = -axis
                proj = centered @ axis
                order = np.argsort(proj, kind="stable")
                comp = [comp[int(k)] for k in order]
        manifolds.append(comp)

    return manifolds


def _compute_gradient_inversions_and_step_variance(
    regions: Sequence[RegionFeatures],
    assigned_pred_labs: np.ndarray,
    manifolds: Sequence[Sequence[int]],
) -> tuple[int, float]:
    """Count lightness/progression inversions and compute step ΔE00 variance across manifolds."""
    inversions = 0
    step_variances: list[float] = []

    for comp in manifolds:
        if len(comp) < 2:
            continue
        src_l = np.array([float(regions[idx].lab[0]) for idx in comp], dtype=np.float64)
        pred_l = np.array([float(assigned_pred_labs[idx, 0]) for idx in comp], dtype=np.float64)

        l_span = float(np.max(src_l) - np.min(src_l))
        if l_span >= 8.0:
            # Comp is ordered by increasing src_l; check pred_l monotonicity
            for k in range(len(comp) - 1):
                if src_l[k + 1] > src_l[k] + 0.5 and pred_l[k] > pred_l[k + 1] + 0.75:
                    inversions += 1
        else:
            # Iso-luminant chromatic manifold: check progression along principal axis
            src_labs = np.stack([regions[idx].lab for idx in comp])
            pred_labs = assigned_pred_labs[list(comp)]
            axis = src_labs[-1] - src_labs[0]
            norm = float(np.linalg.norm(axis))
            if norm > 1e-6:
                axis = axis / norm
                src_p = src_labs @ axis
                pred_p = pred_labs @ axis
                for k in range(len(comp) - 1):
                    if src_p[k + 1] > src_p[k] + 0.5 and pred_p[k] > pred_p[k + 1] + 0.75:
                        inversions += 1

        if len(comp) >= 3:
            c_labs = assigned_pred_labs[list(comp)]
            step_des = delta_e_2000(c_labs[:-1], c_labs[1:])
            nonzero_steps = step_des[step_des > 1e-6]
            # Measure tonal transition unevenness (variance of non-zero transition ΔE00)
            # plus step-collapse run-length imbalance across the manifold.
            run_lengths: list[int] = []
            cur_run = 1
            for d in step_des.tolist():
                if d <= 1e-6:
                    cur_run += 1
                else:
                    run_lengths.append(cur_run)
                    cur_run = 1
            run_lengths.append(cur_run)
            trans_var = float(np.var(nonzero_steps)) if nonzero_steps.size >= 2 else 0.0
            run_var = float(np.var(run_lengths)) if len(run_lengths) >= 2 else 0.0
            # Penalize full collapse into a single color when source has tonal span
            if nonzero_steps.size == 0 and l_span >= 8.0:
                trans_var = float(l_span ** 2)
            step_variances.append(trans_var + 4.0 * run_var)

    mean_step_var = float(np.mean(step_variances)) if step_variances else 0.0
    return inversions, mean_step_var


def _solve_monotonic_manifold_dp(
    manifold_region_ids: Sequence[int],
    regions: Sequence[RegionFeatures],
    unique_cand_labs: np.ndarray,
    unique_cand_lchs: np.ndarray,
    cost_matrix: np.ndarray,
    max_distinct_slots: int,
    preferred_unique_idx: np.ndarray | None = None,
) -> list[int]:
    """Assign candidates to an ordered gradient manifold via monotonic DP.

    Guarantees non-decreasing predicted lightness (or principal axis projection)
    along the ordered manifold using at most ``max_distinct_slots`` distinct
    achievable candidates while penalizing step-collapse variance.
    """
    m = len(manifold_region_ids)
    if m == 0:
        return []
    k_slots = max(1, min(int(max_distinct_slots), m))

    src_labs = np.stack([regions[rid].lab for rid in manifold_region_ids])
    src_l_span = float(np.max(src_labs[:, 0]) - np.min(src_labs[:, 0]))
    mean_src_chroma = float(np.mean([regions[rid].chroma for rid in manifold_region_ids]))

    # Determine ordering scalar s_pred for candidates
    if src_l_span >= 8.0:
        cand_scalar = unique_cand_labs[:, 0]
        src_scalar = src_labs[:, 0]
    else:
        axis = src_labs[-1] - src_labs[0]
        norm = float(np.linalg.norm(axis))
        axis = axis / norm if norm > 1e-6 else np.array([1.0, 0.0, 0.0])
        cand_scalar = unique_cand_labs @ axis
        src_scalar = src_labs @ axis

    # Build a focused pool of top DISTINCT predicted-Lab candidates across the manifold
    # (multiple distinct recipes can predict the exact same sRGB/Lab; deduplicate by
    # rounded Lab so per_region_top explores genuinely distinct lightness/tonal steps).
    rounded_lab_keys = np.round(unique_cand_labs, 2)
    _, distinct_lab_indices = np.unique(rounded_lab_keys, axis=0, return_index=True)
    distinct_lab_indices = np.sort(distinct_lab_indices)

    pool_set: set[int] = set()
    per_region_top = max(12, min(32, 96 // max(1, m)))
    for rid in manifold_region_ids:
        row_cost = cost_matrix[rid, distinct_lab_indices].copy()
        if mean_src_chroma < 8.0:
            # Achromatic gradient: penalize high-chroma candidates so grayscale
            # gradients stay neutral and monotonic in L*.
            row_cost = row_cost + 0.55 * np.maximum(
                0.0, unique_cand_lchs[distinct_lab_indices, 1] - 6.0
            )
        top_local = np.argsort(row_cost, kind="stable")[:per_region_top]
        pool_set.update(int(distinct_lab_indices[int(c)]) for c in top_local.tolist())
        if preferred_unique_idx is not None and 0 <= int(preferred_unique_idx[rid]) < len(unique_cand_labs):
            pool_set.add(int(preferred_unique_idx[rid]))

    pool = sorted(
        pool_set,
        key=lambda c: (round(float(cand_scalar[c]), 4), float(unique_cand_lchs[c, 1]), int(c)),
    )
    n_pool = len(pool)
    if n_pool == 0:
        return [0] * m

    pool_arr = np.asarray(pool, dtype=np.int32)
    pool_scalar = cand_scalar[pool_arr]
    pool_labs = unique_cand_labs[pool_arr]
    pool_chromas = unique_cand_lchs[pool_arr, 1]

    # Precompute per-step data cost (m, n_pool)
    weights = np.array(
        [max(1.0, float(regions[rid].non_aa_area)) for rid in manifold_region_ids],
        dtype=np.float64,
    )
    weights = weights / np.mean(weights)

    data_costs = np.empty((m, n_pool), dtype=np.float64)
    for r_pos, rid in enumerate(manifold_region_ids):
        base_c = cost_matrix[rid, pool_arr].copy()
        if mean_src_chroma < 8.0:
            base_c += 0.85 * np.maximum(0.0, pool_chromas - max(4.0, regions[rid].chroma + 3.0))
        data_costs[r_pos] = weights[r_pos] * base_c

    # Ideal perceptual ΔE00 step over the achievable manifold span when using k_slots distinct levels
    best_start_idx = int(np.argmin(data_costs[0]))
    best_end_idx = int(np.argmin(data_costs[-1]))
    achievable_de_span = float(
        delta_e_2000(
            pool_labs[best_start_idx : best_start_idx + 1],
            pool_labs[best_end_idx : best_end_idx + 1],
        )[0]
    )
    ideal_de_step = (
        max(1.0, achievable_de_span / float(max(1, k_slots - 1)))
        if k_slots > 1
        else 0.0
    )

    # Pairwise transition penalty matrix (n_pool, n_pool) for c_prev < c_curr
    scalar_diff = pool_scalar[None, :] - pool_scalar[:, None]  # (prev, curr)
    de_pair = delta_e_2000(
        np.broadcast_to(pool_labs[:, None, :], (n_pool, n_pool, 3)),
        np.broadcast_to(pool_labs[None, :, :], (n_pool, n_pool, 3)),
    )
    # Disallow backward scalar inversions (scalar_diff < -1e-6)
    valid_step = scalar_diff >= -1e-6
    step_reg = np.where(
        valid_step,
        0.65 * ((de_pair - ideal_de_step) ** 2) / max(1.0, ideal_de_step)
        + np.where(de_pair < 2.0, 6.0, 0.0),
        np.inf,
    )

    # DP table: dp[r, j, c] = min cost for prefix 0..r using j+1 distinct candidates (0 <= j < k_slots)
    dp = np.full((m, k_slots, n_pool), np.inf, dtype=np.float64)
    back_j = np.zeros((m, k_slots, n_pool), dtype=np.int32)
    back_c = np.zeros((m, k_slots, n_pool), dtype=np.int32)

    dp[0, 0, :] = data_costs[0]

    for r in range(1, m):
        for j in range(min(r + 1, k_slots)):
            # Option 1: stay on the same candidate c (distinct count j unchanged)
            same_cost = dp[r - 1, j, :] + data_costs[r]
            # If m >= k_slots and multiple distinct candidates are available,
            # mildly discourage collapsing adjacent distinct steps when budget slots remain
            collapse_penalty = 1.5 if (k_slots >= m and n_pool >= m) else 0.25
            dp[r, j, :] = same_cost + collapse_penalty
            back_j[r, j, :] = j
            back_c[r, j, :] = np.arange(n_pool, dtype=np.int32)

            # Option 2: advance to a strictly later candidate c > c_prev (uses j from j-1)
            if j > 0:
                prev_costs = dp[r - 1, j - 1, :][:, None] + step_reg  # (c_prev, c_curr)
                # Restrict to c_prev < c_curr so distinct count is exact
                upper_tri = np.triu(np.ones((n_pool, n_pool), dtype=bool), k=1)
                prev_costs = np.where(upper_tri, prev_costs, np.inf)
                best_prev = np.argmin(prev_costs, axis=0)
                best_trans_cost = prev_costs[best_prev, np.arange(n_pool)] + data_costs[r]
                improved = best_trans_cost < dp[r, j, :]
                if np.any(improved):
                    dp[r, j, improved] = best_trans_cost[improved]
                    back_j[r, j, improved] = j - 1
                    back_c[r, j, improved] = best_prev[improved]

    # Pick best final state (prefer using available k_slots when distinct candidates exist)
    best_total = np.inf
    best_j = 0
    best_c = 0
    target_j_min = min(k_slots - 1, n_pool - 1)
    for j in range(target_j_min, -1, -1):
        c_idx = int(np.argmin(dp[m - 1, j, :]))
        val = float(dp[m - 1, j, c_idx])
        if val < best_total:
            best_total = val
            best_j = j
            best_c = c_idx
        if np.isfinite(best_total) and j == target_j_min:
            break

    if not np.isfinite(best_total):
        best_c = int(np.argmin(data_costs.sum(axis=0)))
        return [int(pool_arr[best_c])] * m

    chosen_pool_indices = [0] * m
    cur_j, cur_c = best_j, best_c
    for r in range(m - 1, -1, -1):
        chosen_pool_indices[r] = cur_c
        prev_j = int(back_j[r, cur_j, cur_c])
        prev_c = int(back_c[r, cur_j, cur_c])
        cur_j, cur_c = prev_j, prev_c

    return [int(pool_arr[idx]) for idx in chosen_pool_indices]


def allocate_color_budget(
    regions: Sequence[RegionFeatures],
    candidate_rgb: np.ndarray,
    candidate_recipes_top_to_bottom: np.ndarray,
    *,
    preferred_candidate_indices: Sequence[int] | np.ndarray | None = None,
    mode: str | ColorAllocationMode = ColorAllocationMode.DETAIL_HUE_PRIORITY,
    quantize_colors: int = 48,
    color_budget: int | None = None,
    filament_slot_count: int = 4,
    achievable_candidate_count: int | None = None,
    aa_downweighted_pixel_ratio: float = 0.0,
    preserve_preferred_when_unconstrained: bool = False,
    started_perf: float | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, ColorAllocationDiagnostics]:
    """Allocate achievable candidate recipes to regions under ``mode`` and ``color_budget``.

    Returns:
        ``(assigned_rgb_per_region, assigned_recipes_per_region, assigned_cand_idx_per_region, diagnostics)``
    """
    t0 = started_perf if started_perf is not None else time.perf_counter()
    resolved_mode = normalize_color_allocation_mode(mode)
    cand_rgb = np.asarray(candidate_rgb, dtype=np.uint8)
    cand_recipes = np.asarray(candidate_recipes_top_to_bottom, dtype=np.int32)

    num_regions = len(regions)
    layer_count = int(cand_recipes.shape[1]) if cand_recipes.ndim == 2 and cand_recipes.shape[0] > 0 else 1

    if num_regions == 0 or cand_rgb.shape[0] == 0:
        empty_diag = ColorAllocationDiagnostics(
            mode=resolved_mode.value,
            quantize_colors=int(quantize_colors),
            color_budget=int(color_budget) if color_budget is not None else None,
            filament_slot_count=int(filament_slot_count),
            distinct_output_recipes=0,
            achievable_candidate_count=int(achievable_candidate_count or 0),
            required_distinct_regions=0,
            budget_shortage=False,
            budget_conflict_regions=[],
            remediation_hints=[],
            quality_metrics={
                "min_de00": 0.0,
                "median_de00": 0.0,
                "p95_de00": 0.0,
                "max_de00": 0.0,
                "gradient_inversion_count": 0,
                "aa_downweighted_pixel_ratio": round(float(aa_downweighted_pixel_ratio), 4),
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 3),
            },
            palette_entries=[],
        )
        return (
            np.zeros((0, 3), dtype=np.uint8),
            np.zeros((0, layer_count), dtype=np.int32),
            np.zeros((0,), dtype=np.int32),
            empty_diag,
        )

    # Deduplicate candidate table by recipe row (preserving first occurrence order)
    recipe_keys = [tuple(int(v) for v in row) for row in cand_recipes]
    unique_recipe_map: dict[tuple[int, int, ...], int] = {}
    unique_orig_indices: list[int] = []
    orig_to_unique = np.empty(len(cand_rgb), dtype=np.int32)

    for idx, rkey in enumerate(recipe_keys):
        u_idx = unique_recipe_map.get(rkey)
        if u_idx is None:
            u_idx = len(unique_orig_indices)
            unique_recipe_map[rkey] = u_idx
            unique_orig_indices.append(idx)
        orig_to_unique[idx] = u_idx

    u_cand_rgb = cand_rgb[unique_orig_indices]
    u_cand_recipes = cand_recipes[unique_orig_indices]
    u_cand_labs = rgb_to_lab(u_cand_rgb)
    u_cand_lchs = lab_to_lch(u_cand_labs)
    n_u_cand = len(u_cand_rgb)

    total_achievable = (
        max(int(achievable_candidate_count), n_u_cand)
        if achievable_candidate_count is not None
        else n_u_cand
    )

    pref_u_idx: np.ndarray | None = None
    if preferred_candidate_indices is not None:
        pref_arr = np.asarray(preferred_candidate_indices, dtype=np.int32).reshape(-1)
        if pref_arr.size == num_regions:
            pref_u_idx = np.array(
                [
                    int(orig_to_unique[int(p)]) if 0 <= int(p) < len(orig_to_unique) else 0
                    for p in pref_arr
                ],
                dtype=np.int32,
            )

    # Compute region x unique_candidate perceptual cost matrix (num_regions, n_u_cand)
    reg_labs = np.stack([r.lab for r in regions])
    reg_lchs = np.stack([r.lch for r in regions])

    de00_matrix = delta_e_2000(
        np.broadcast_to(reg_labs[:, None, :], (num_regions, n_u_cand, 3)),
        np.broadcast_to(u_cand_labs[None, :, :], (num_regions, n_u_cand, 3)),
    )
    hue_chord_matrix = _hue_chord_distance(
        np.broadcast_to(reg_lchs[:, None, :], (num_regions, n_u_cand, 3)),
        np.broadcast_to(u_cand_lchs[None, :, :], (num_regions, n_u_cand, 3)),
    )

    if resolved_mode == ColorAllocationMode.DETAIL_HUE_PRIORITY:
        # Chromatic regions strongly penalize cross-hue drift; achromatic structural
        # regions penalize spurious chroma so black outlines stay black/dark-gray.
        chroma_mask = (reg_lchs[:, 1] >= 12.0)[:, None]
        achromatic_mask = (reg_lchs[:, 1] < 10.0)[:, None]
        spurious_chroma = np.maximum(0.0, u_cand_lchs[None, :, 1] - reg_lchs[:, 1:2] - 8.0)
        cost_matrix = (
            de00_matrix
            + np.where(chroma_mask, 0.35 * hue_chord_matrix, 0.0)
            + np.where(achromatic_mask, 0.30 * spurious_chroma, 0.0)
        )
    else:
        cost_matrix = de00_matrix + 0.12 * hue_chord_matrix

    # Honor explicit recipe constraints or caller-provided preferred candidate tie-break
    ideal_u_per_region = np.empty(num_regions, dtype=np.int32)
    for i, reg in enumerate(regions):
        if reg.explicit_recipe_top_to_bottom is not None:
            rkey = tuple(int(v) for v in reg.explicit_recipe_top_to_bottom)
            u_idx = unique_recipe_map.get(rkey)
            if u_idx is None:
                raise ValueError("Local recipe is unavailable for the active materials and layer plan")
            ideal_u_per_region[i] = u_idx
            cost_matrix[i, u_idx] = -1e6
            continue
        if pref_u_idx is not None:
            p_u = int(pref_u_idx[i])
            if preserve_preferred_when_unconstrained and color_budget is None and resolved_mode == ColorAllocationMode.DETAIL_HUE_PRIORITY:
                ideal_u_per_region[i] = p_u
                continue
            # Slight tie-break bonus for solver's refined candidate if within 1.5 ΔE00 of min
            min_c = float(np.min(cost_matrix[i]))
            if float(cost_matrix[i, p_u]) <= min_c + 1.5:
                cost_matrix[i, p_u] -= 0.25
        ideal_u_per_region[i] = int(np.argmin(cost_matrix[i]))

    # Determine required_distinct_regions (salient non-AA regions with distinct ideal recipes
    # or pairwise target contrast ΔE00 >= 6.0)
    salient_non_aa_ids = [
        r.region_id
        for r in regions
        if not r.is_pure_aa_artifact and (r.non_aa_area >= 1.0 or r.is_local_constrained)
    ]
    if not salient_non_aa_ids:
        salient_non_aa_ids = [r.region_id for r in regions]

    # Repeated local constraints sharing a recipe consume one slot. Unconstrained
    # targets need a separate slot only if their target and recipe are distinct.
    distinct_target_reps: list[int] = []
    counted_recipes: set[int] = set()
    for rid in sorted(
        salient_non_aa_ids,
        key=lambda idx: (-int(regions[idx].is_local_constrained), -regions[idx].non_aa_area),
    ):
        ideal_recipe = int(ideal_u_per_region[rid])
        if ideal_recipe in counted_recipes:
            continue
        if regions[rid].is_local_constrained or not distinct_target_reps:
            distinct_target_reps.append(rid)
            counted_recipes.add(ideal_recipe)
            continue
        rep_labs = reg_labs[distinct_target_reps]
        min_de_rep = float(
            np.min(delta_e_2000(np.broadcast_to(reg_labs[rid], rep_labs.shape), rep_labs))
        )
        if min_de_rep >= 6.0:
            distinct_target_reps.append(rid)
            counted_recipes.add(ideal_recipe)
    required_distinct_regions = len(distinct_target_reps)

    effective_budget = (
        max(1, int(color_budget))
        if color_budget is not None
        else max(num_regions, n_u_cand)
    )

    manifolds = _find_gradient_manifolds(regions)

    # Compute per-region salience scores for DETAIL_HUE_PRIORITY
    salience_scores = np.zeros(num_regions, dtype=np.float64)
    for i, reg in enumerate(regions):
        if reg.is_pure_aa_artifact:
            salience_scores[i] = 0.02 * math.log1p(max(0.1, reg.non_aa_area))
            continue
        area_term = 2.0 * math.log1p(max(1.0, reg.non_aa_area))
        contrast_term = 1.35 * min(55.0, reg.max_boundary_de00)
        chroma_term = 0.50 * min(65.0, reg.chroma)
        structural_term = 22.0 if reg.is_achromatic_structural else 0.0
        accent_term = (
            26.0
            if (reg.area_ratio < 0.06 and reg.non_aa_area >= 1.5 and reg.max_boundary_de00 >= 15.0)
            else 0.0
        )
        salience_scores[i] = area_term + contrast_term + chroma_term + structural_term + accent_term

    # Step 1: Reserve budget slots for explicit local constraints (later application_order first!)
    constrained_rids = sorted(
        [r.region_id for r in regions if r.is_local_constrained],
        key=lambda rid: (-regions[rid].constraint_order, rid),
    )
    selected_u_set: list[int] = []
    locked_region_to_u: dict[int, int] = {}
    constraint_exceeded_rids: set[int] = set()

    for rid in constrained_rids:
        u_want = int(ideal_u_per_region[rid])
        if u_want in selected_u_set:
            locked_region_to_u[rid] = u_want
        elif len(selected_u_set) < effective_budget:
            selected_u_set.append(u_want)
            locked_region_to_u[rid] = u_want
        else:
            constraint_exceeded_rids.add(rid)

    assigned_u_per_region = np.zeros(num_regions, dtype=np.int32)

    if (
        preserve_preferred_when_unconstrained
        and color_budget is None
        and resolved_mode == ColorAllocationMode.DETAIL_HUE_PRIORITY
        and not constrained_rids
    ):
        assigned_u_per_region[:] = ideal_u_per_region
    elif resolved_mode == ColorAllocationMode.DETAIL_HUE_PRIORITY:
        # Greedy farthest-point + hue-coverage + salience selection
        covered_rids: list[int] = list(locked_region_to_u.keys())
        selected_hue_sectors: set[int] = {
            regions[rid].hue_sector
            for rid in covered_rids
            if regions[rid].hue_sector >= 0
        }

        remaining_candidates = [
            rid
            for rid in salient_non_aa_ids
            if rid not in locked_region_to_u
        ]

        while len(selected_u_set) < effective_budget and remaining_candidates:
            best_rid = -1
            best_u = -1
            best_score = -np.inf

            for rid in remaining_candidates:
                reg = regions[rid]
                u_cand = int(ideal_u_per_region[rid])
                if u_cand in selected_u_set:
                    # If ideal candidate is already selected, this region is already covered
                    continue

                if not selected_u_set:
                    # Seed with highest salience (weighted by log area + contrast)
                    score = float(salience_scores[rid]) + 4.0 * math.log1p(reg.non_aa_area)
                else:
                    sel_pred_labs = u_cand_labs[selected_u_set]
                    min_pred_de = float(
                        np.min(
                            delta_e_2000(
                                np.broadcast_to(u_cand_labs[u_cand], sel_pred_labs.shape),
                                sel_pred_labs,
                            )
                        )
                    )
                    if min_pred_de < 1.5:
                        continue

                    if covered_rids:
                        cov_target_labs = reg_labs[covered_rids]
                        min_target_de = float(
                            np.min(
                                delta_e_2000(
                                    np.broadcast_to(reg.lab, cov_target_labs.shape),
                                    cov_target_labs,
                                )
                            )
                        )
                    else:
                        min_target_de = min_pred_de

                    # New hue sector bonus: ensures distinct hues (like small blue eyes)
                    # are selected before spending additional budget on same-hue hair steps!
                    new_hue_bonus = 0.0
                    if reg.hue_sector >= 0:
                        if reg.hue_sector not in selected_hue_sectors:
                            # Check minimum hue angle distance to all covered chromatic regions
                            chrom_cov = [
                                regions[cid].hue_deg
                                for cid in covered_rids
                                if regions[cid].chroma >= 10.0
                            ]
                            min_h_diff = (
                                float(np.min(_circular_hue_diff_deg(reg.hue_deg, np.asarray(chrom_cov))))
                                if chrom_cov
                                else 180.0
                            )
                            if min_h_diff >= 30.0:
                                new_hue_bonus = 55.0 + 0.45 * min_h_diff + 0.4 * reg.chroma
                            else:
                                new_hue_bonus = 18.0

                    # Structural dark/light outline bonus if no dark/light structural recipe exists yet
                    struct_bonus = 0.0
                    if reg.is_achromatic_structural:
                        min_l_diff = float(np.min(np.abs(sel_pred_labs[:, 0] - reg.lab[0])))
                        if min_l_diff >= 18.0:
                            struct_bonus = 48.0 + 0.5 * min_l_diff

                    diversity_mult = (min(60.0, min_pred_de) / 22.0) ** 0.85
                    score = (
                        float(salience_scores[rid]) * diversity_mult
                        + new_hue_bonus
                        + struct_bonus
                        + 0.65 * min_target_de
                    )

                if score > best_score:
                    best_score = score
                    best_rid = rid
                    best_u = u_cand

            if best_rid < 0 or best_u < 0:
                break

            selected_u_set.append(best_u)
            covered_rids.append(best_rid)
            if regions[best_rid].hue_sector >= 0:
                selected_hue_sectors.add(regions[best_rid].hue_sector)
            remaining_candidates = [
                r for r in remaining_candidates if int(ideal_u_per_region[r]) not in selected_u_set
            ]

        if not selected_u_set:
            selected_u_set.append(int(ideal_u_per_region[0]))

        sel_arr = np.asarray(selected_u_set, dtype=np.int32)
        for i in range(num_regions):
            if i in locked_region_to_u:
                assigned_u_per_region[i] = locked_region_to_u[i]
            else:
                sub_costs = cost_matrix[i, sel_arr]
                assigned_u_per_region[i] = int(sel_arr[int(np.argmin(sub_costs))])

    else:
        # GRADIENT_PRIORITY: allocate budget slots to gradient manifolds + major area regions
        # and run monotonic DP along each gradient manifold.
        remaining_slots = max(0, effective_budget - len(selected_u_set))

        # Rank manifolds by total non-AA area * (1.8 if multi-step gradient else 1.0)
        manifold_infos: list[dict[str, Any]] = []
        for m_idx, comp in enumerate(manifolds):
            free_comp = [rid for rid in comp if rid not in locked_region_to_u]
            if not free_comp:
                continue
            m_area = sum(regions[rid].non_aa_area for rid in free_comp)
            m_ratio = sum(regions[rid].area_ratio for rid in free_comp)
            is_multi = len(free_comp) >= 2
            l_vals = [float(regions[rid].lab[0]) for rid in free_comp]
            tonal_span = (max(l_vals) - min(l_vals)) if is_multi else 0.0
            # Down-weight tiny isolated non-manifold accents (<1.5% area) so budget goes to gradients
            if not is_multi and m_ratio < 0.015:
                priority_weight = m_area * 0.15
            elif is_multi:
                priority_weight = m_area * (2.2 + 0.03 * tonal_span)
            else:
                priority_weight = m_area * 1.0
            manifold_infos.append(
                {
                    "m_idx": m_idx,
                    "rids": free_comp,
                    "area": m_area,
                    "area_ratio": m_ratio,
                    "is_multi": is_multi,
                    "weight": priority_weight,
                    "slots": 0,
                }
            )

        manifold_infos.sort(key=lambda info: (-info["weight"], -info["area"]))

        # Apportion remaining_slots across manifolds
        if remaining_slots > 0 and manifold_infos:
            # First give at least 1 slot to top manifolds with area_ratio >= 0.04
            # (and multi-step gradient manifolds get at least 2 slots when possible)
            for info in manifold_infos:
                if remaining_slots <= 0:
                    break
                if info["is_multi"] and remaining_slots >= 2:
                    give = min(len(info["rids"]), 2)
                    info["slots"] += give
                    remaining_slots -= give
                elif info["area_ratio"] >= 0.03 or len(manifold_infos) == 1:
                    info["slots"] += 1
                    remaining_slots -= 1

            # Spend remaining slots on multi-step gradient manifolds with available steps first!
            while remaining_slots > 0:
                progressed = False
                for info in manifold_infos:
                    if remaining_slots <= 0:
                        break
                    if info["is_multi"] and info["slots"] < len(info["rids"]):
                        info["slots"] += 1
                        remaining_slots -= 1
                        progressed = True
                if not progressed:
                    for info in manifold_infos:
                        if remaining_slots <= 0:
                            break
                        if info["slots"] < len(info["rids"]):
                            info["slots"] += 1
                            remaining_slots -= 1
                            progressed = True
                if not progressed:
                    break

        manifold_assigned: dict[int, int] = dict(locked_region_to_u)
        for info in manifold_infos:
            rids = info["rids"]
            slots = int(info["slots"])
            if slots <= 0:
                continue
            if len(rids) == 1:
                rid = rids[0]
                u_pick = int(ideal_u_per_region[rid])
                if u_pick not in selected_u_set and len(selected_u_set) < effective_budget:
                    selected_u_set.append(u_pick)
                if u_pick in selected_u_set:
                    manifold_assigned[rid] = u_pick
            else:
                dp_u_list = _solve_monotonic_manifold_dp(
                    rids,
                    regions,
                    u_cand_labs,
                    u_cand_lchs,
                    cost_matrix,
                    max_distinct_slots=slots,
                    preferred_unique_idx=pref_u_idx,
                )
                for rid, u_pick in zip(rids, dp_u_list):
                    if u_pick not in selected_u_set:
                        if len(selected_u_set) < effective_budget:
                            selected_u_set.append(u_pick)
                        elif selected_u_set:
                            sel_arr_tmp = np.asarray(selected_u_set, dtype=np.int32)
                            u_pick = int(sel_arr_tmp[int(np.argmin(cost_matrix[rid, sel_arr_tmp]))])
                    manifold_assigned[rid] = u_pick

        if not selected_u_set:
            selected_u_set.append(int(ideal_u_per_region[0]))

        sel_arr = np.asarray(selected_u_set, dtype=np.int32)
        for i in range(num_regions):
            if i in manifold_assigned:
                assigned_u_per_region[i] = manifold_assigned[i]
            else:
                sub_costs = cost_matrix[i, sel_arr]
                assigned_u_per_region[i] = int(sel_arr[int(np.argmin(sub_costs))])

    # Enforce hard invariant: distinct_output_recipes <= color_budget
    distinct_assigned_u = sorted(set(int(u) for u in assigned_u_per_region.tolist()))
    if color_budget is not None and len(distinct_assigned_u) > int(color_budget):
        cap = max(1, int(color_budget))
        keep_u = np.asarray(distinct_assigned_u[:cap], dtype=np.int32)
        for i in range(num_regions):
            if int(assigned_u_per_region[i]) not in keep_u:
                sub_costs = cost_matrix[i, keep_u]
                assigned_u_per_region[i] = int(keep_u[int(np.argmin(sub_costs))])
        distinct_assigned_u = sorted(set(int(u) for u in assigned_u_per_region.tolist()))

    assigned_rgb_per_region = u_cand_rgb[assigned_u_per_region]
    assigned_recipes_per_region = u_cand_recipes[assigned_u_per_region]
    assigned_pred_labs = u_cand_labs[assigned_u_per_region]
    assigned_orig_cand_indices = np.array(
        [unique_orig_indices[int(u)] for u in assigned_u_per_region],
        dtype=np.int32,
    )

    # Compute per-region ΔE00 between target_lab and predicted_lab
    per_region_de00 = delta_e_2000(reg_labs, assigned_pred_labs)

    # Identify budget conflict regions (salient regions that merged into another region's recipe)
    regions_by_assigned_u: dict[int, list[int]] = {}
    for i, u_val in enumerate(assigned_u_per_region.tolist()):
        regions_by_assigned_u.setdefault(int(u_val), []).append(i)

    budget_conflict_regions: list[dict[str, Any]] = []
    for u_val, group_rids in regions_by_assigned_u.items():
        non_aa_group = [rid for rid in group_rids if not regions[rid].is_pure_aa_artifact]
        if len(non_aa_group) <= 1:
            continue
        # Dominant owner of this recipe (locked / highest-order constraint wins first)
        if resolved_mode == ColorAllocationMode.DETAIL_HUE_PRIORITY:
            dom_rid = max(
                non_aa_group,
                key=lambda rid: (
                    int(rid in locked_region_to_u),
                    int(regions[rid].constraint_order),
                    float(salience_scores[rid]),
                ),
            )
        else:
            dom_rid = max(
                non_aa_group,
                key=lambda rid: (
                    int(rid in locked_region_to_u),
                    int(regions[rid].constraint_order),
                    float(regions[rid].non_aa_area),
                ),
            )
        dom_reg = regions[dom_rid]
        merged_hex = rgb_tuple_to_hex(u_cand_rgb[u_val])

        for rid in non_aa_group:
            if rid == dom_rid:
                continue
            reg = regions[rid]
            target_contrast = float(
                delta_e_2000(reg.lab.reshape(1, 3), dom_reg.lab.reshape(1, 3))[0]
            )
            ideal_u = int(ideal_u_per_region[rid])
            ideal_pred_contrast = float(
                delta_e_2000(
                    u_cand_labs[ideal_u].reshape(1, 3),
                    u_cand_labs[u_val].reshape(1, 3),
                )[0]
            )
            lost_de00 = max(target_contrast, ideal_pred_contrast)
            if lost_de00 < 3.0 and rid not in constraint_exceeded_rids:
                continue

            if rid in constraint_exceeded_rids:
                reason = "constraint_exceeds_budget"
            elif ideal_u == u_val or ideal_u == int(ideal_u_per_region[dom_rid]) or ideal_pred_contrast < 1.0:
                reason = "gamut_indistinguishable"
            elif color_budget is None or len(distinct_assigned_u) < effective_budget:
                continue
            else:
                reason = "budget_exceeded"

            budget_conflict_regions.append(
                {
                    "region_id": int(reg.region_id),
                    "source_hex": reg.source_hex,
                    "target_hex": reg.target_hex,
                    "merged_into_hex": merged_hex,
                    "lost_contrast_de00": round(max(0.01, float(lost_de00)), 4),
                    "area_ratio": round(float(reg.area_ratio), 6),
                    "bbox_px": list(reg.bbox_px),
                    "reason": reason,
                }
            )

    budget_conflict_regions.sort(key=lambda item: -float(item["lost_contrast_de00"]))
    has_budget_exceeded = any(
        item["reason"] in {"budget_exceeded", "constraint_exceeds_budget"}
        for item in budget_conflict_regions
    )
    budget_shortage = color_budget is not None and (
        required_distinct_regions > color_budget or has_budget_exceeded
    )

    remediation_hints: list[str] = []
    if budget_shortage:
        suggested_budget = max(color_budget + 1, required_distinct_regions)
        remediation_hints.append(f"Try increasing color_budget from {color_budget} to {suggested_budget}.")
    if any(item["reason"] == "constraint_exceeds_budget" for item in budget_conflict_regions):
        remediation_hints.append(
            "Explicit local Magic Wand constraints exceed color_budget; increase color_budget "
            "or consolidate overlapping local color/recipe edits."
        )
    if any(item["reason"] == "gamut_indistinguishable" for item in budget_conflict_regions):
        remediation_hints.append(
            "Active filament slots cannot distinguish some target colors; add a contrasting "
            "filament slot or increase optical layer count."
        )
    if (
        resolved_mode == ColorAllocationMode.GRADIENT_PRIORITY
        and any(item["area_ratio"] < 0.03 for item in budget_conflict_regions)
    ):
        remediation_hints.append(
            "Switch to 'detail_hue_priority' mode or lock small accents with a local Magic Wand "
            "constraint to prevent large gradients from consuming small feature slots."
        )

    # Pixel-weighted ΔE00 distribution & gradient inversions
    pixel_weights = np.array([max(1, r.total_area) for r in regions], dtype=np.int64)
    expanded_de = np.repeat(per_region_de00, np.minimum(pixel_weights, 10_000))
    if expanded_de.size == 0:
        expanded_de = per_region_de00

    inversions, step_variance = _compute_gradient_inversions_and_step_variance(
        regions, assigned_pred_labs, manifolds
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    quality_metrics: dict[str, float | int] = {
        "min_de00": round(float(np.min(per_region_de00)), 4),
        "median_de00": round(float(np.median(expanded_de)), 4),
        "p95_de00": round(float(np.percentile(expanded_de, 95)), 4),
        "max_de00": round(float(np.max(per_region_de00)), 4),
        "mean_de00": round(float(np.average(per_region_de00, weights=pixel_weights)), 4),
        "gradient_inversion_count": int(inversions),
        "tonal_step_variance": round(float(step_variance), 4),
        "aa_downweighted_pixel_ratio": round(float(aa_downweighted_pixel_ratio), 4),
        "elapsed_ms": round(float(elapsed_ms), 3),
    }

    # Build 4-color concept palette entries grouped by output recipe / predicted_hex
    total_pixels_all = max(1, int(np.sum(pixel_weights)))
    palette_entries: list[dict[str, Any]] = []
    for u_val, group_rids in sorted(
        regions_by_assigned_u.items(),
        key=lambda kv: -sum(regions[r].total_area for r in kv[1]),
    ):
        dom_rid = max(group_rids, key=lambda r: regions[r].total_area)
        dom_reg = regions[dom_rid]
        group_px = sum(regions[r].total_area for r in group_rids)
        group_pct = (float(group_px) / float(total_pixels_all)) * 100.0
        pred_hex = rgb_tuple_to_hex(u_cand_rgb[u_val])
        rec_list = [int(v) for v in u_cand_recipes[u_val].tolist()]
        rec_id = recipe_id_from_stack(rec_list)
        dom_de = float(
            delta_e_2000(dom_reg.lab.reshape(1, 3), u_cand_labs[u_val].reshape(1, 3))[0]
        )
        distinct_sources = len({regions[r].source_hex for r in group_rids})
        any_constrained = any(regions[r].is_local_constrained for r in group_rids)

        concept_entry = ColorConceptEntry(
            source_hex=dom_reg.source_hex,
            target_hex=dom_reg.target_hex,
            achievable_candidate_count=total_achievable,
            predicted_hex=pred_hex,
            delta_e00=dom_de,
            recipe_id=rec_id,
            recipe_top_to_bottom=rec_list,
            is_local_constrained=any_constrained,
            collapsed_source_count=distinct_sources,
            pixel_count=group_px,
            percentage=group_pct,
        )
        palette_entries.append(concept_entry.to_dict())

    diagnostics = ColorAllocationDiagnostics(
        mode=resolved_mode.value,
        quantize_colors=int(quantize_colors),
        color_budget=int(color_budget) if color_budget is not None else None,
        filament_slot_count=int(filament_slot_count),
        distinct_output_recipes=len(distinct_assigned_u),
        achievable_candidate_count=total_achievable,
        required_distinct_regions=required_distinct_regions,
        budget_shortage=budget_shortage,
        budget_conflict_regions=budget_conflict_regions,
        remediation_hints=remediation_hints,
        quality_metrics=quality_metrics,
        palette_entries=palette_entries,
    )
    return (
        assigned_rgb_per_region,
        assigned_recipes_per_region,
        assigned_orig_cand_indices,
        diagnostics,
    )


def allocate_colors(
    quantized_image: np.ndarray,
    mask_solid: np.ndarray,
    unique_colors: np.ndarray,
    candidate_rgb: np.ndarray,
    candidate_recipes_top_to_bottom: np.ndarray,
    *,
    preferred_candidate_indices: Sequence[int] | np.ndarray | None = None,
    source_rgb: np.ndarray | None = None,
    alpha_arr: np.ndarray | None = None,
    mode: str | ColorAllocationMode = ColorAllocationMode.DETAIL_HUE_PRIORITY,
    quantize_colors: int = 48,
    color_budget: int | None = None,
    filament_slot_count: int = 4,
    achievable_candidate_count: int | None = None,
    local_constraints: Sequence[dict | LocalColorConstraint] | None = None,
    preserve_preferred_when_unconstrained: bool = False,
) -> ColorAllocationResult:
    """Run end-to-end dual-mode color allocation on a raster/SVG pixel grid.

    Preserves ``mask_solid`` unchanged. Maps every solid pixel to its allocated
    achievable recipe and predicted sRGB while setting transparent pixels in
    ``material_matrix`` to ``-1``.
    """
    started = time.perf_counter()
    resolved_mode = normalize_color_allocation_mode(mode)
    solid = np.asarray(mask_solid, dtype=bool)
    q_img = np.asarray(quantized_image, dtype=np.uint8)
    h, w = solid.shape
    cand_rgb = np.asarray(candidate_rgb, dtype=np.uint8)
    cand_recipes = np.asarray(candidate_recipes_top_to_bottom, dtype=np.int32)
    layer_count = int(cand_recipes.shape[1]) if cand_recipes.ndim == 2 and cand_recipes.shape[0] > 0 else 1

    regions, label_map, w_aa = extract_raster_region_features(
        q_img,
        solid,
        source_rgb=source_rgb,
        alpha_arr=alpha_arr,
        local_constraints=local_constraints,
    )
    solid_count = max(1, int(np.count_nonzero(solid)))
    aa_ratio = float(np.count_nonzero(w_aa[solid] < 0.85)) / float(solid_count) if np.any(solid) else 0.0

    # Map preferred_candidate_indices from unique_colors order to region order if provided
    region_pref_indices: np.ndarray | None = None
    u_cols = np.asarray(unique_colors, dtype=np.uint8)
    if preferred_candidate_indices is not None and u_cols.shape[0] > 0 and len(regions) > 0:
        pref_arr = np.asarray(preferred_candidate_indices, dtype=np.int32).reshape(-1)
        if pref_arr.size == len(regions) and u_cols.shape[0] == len(regions):
            # Build lookup by source RGB
            u_lookup = {
                (int(row[0]), int(row[1]), int(row[2])): int(pref_arr[idx])
                for idx, row in enumerate(u_cols)
            }
            region_pref_indices = np.array(
                [u_lookup.get(reg.source_rgb, u_lookup.get(reg.target_rgb, 0)) for reg in regions],
                dtype=np.int32,
            )
        elif pref_arr.size == u_cols.shape[0]:
            u_lookup = {
                (int(row[0]), int(row[1]), int(row[2])): int(pref_arr[idx])
                for idx, row in enumerate(u_cols)
            }
            region_pref_indices = np.array(
                [u_lookup.get(reg.source_rgb, u_lookup.get(reg.target_rgb, 0)) for reg in regions],
                dtype=np.int32,
            )

    (
        assigned_rgb_per_region,
        assigned_recipes_per_region,
        _assigned_cand_idx,
        diagnostics,
    ) = allocate_color_budget(
        regions,
        cand_rgb,
        cand_recipes,
        preferred_candidate_indices=region_pref_indices,
        mode=resolved_mode,
        quantize_colors=quantize_colors,
        color_budget=color_budget,
        filament_slot_count=filament_slot_count,
        achievable_candidate_count=achievable_candidate_count,
        aa_downweighted_pixel_ratio=aa_ratio,
        preserve_preferred_when_unconstrained=preserve_preferred_when_unconstrained,
        started_perf=started,
    )

    matched_rgb = np.zeros((h, w, 3), dtype=np.uint8)
    material_matrix = np.full((h, w, layer_count), -1, dtype=np.int32)
    updated_quantized = q_img.copy()

    if len(regions) > 0 and np.any(solid):
        solid_labels = label_map[solid]
        matched_rgb[solid] = assigned_rgb_per_region[solid_labels]
        material_matrix[solid] = assigned_recipes_per_region[solid_labels]

        # If local constraints changed any region's target_rgb, reflect in updated_quantized
        reg_target_rgbs = np.array([reg.target_rgb for reg in regions], dtype=np.uint8)
        updated_quantized[solid] = reg_target_rgbs[solid_labels]

        # In GRADIENT_PRIORITY, suppress isolated 1-pixel quantization noise inside gradient bands
        if resolved_mode == ColorAllocationMode.GRADIENT_PRIORITY and h >= 3 and w >= 3:
            _suppress_single_pixel_gradient_noise(
                matched_rgb,
                material_matrix,
                solid,
                label_map,
                regions,
            )

    # Recompute unique_colors -> matched_rgb_unique / recipes_unique mapping
    if np.any(solid):
        new_unique_colors = np.unique(updated_quantized[solid].reshape(-1, 3), axis=0)
    else:
        new_unique_colors = np.zeros((0, 3), dtype=np.uint8)

    reg_by_target = {reg.target_rgb: idx for idx, reg in enumerate(regions)}
    matched_rgb_unique = np.zeros((len(new_unique_colors), 3), dtype=np.uint8)
    recipes_unique = np.zeros((len(new_unique_colors), layer_count), dtype=np.int32)
    for idx, u_rgb in enumerate(new_unique_colors):
        key = (int(u_rgb[0]), int(u_rgb[1]), int(u_rgb[2]))
        r_idx = reg_by_target.get(key, 0)
        if len(regions) > 0:
            matched_rgb_unique[idx] = assigned_rgb_per_region[r_idx]
            recipes_unique[idx] = assigned_recipes_per_region[r_idx]

    return ColorAllocationResult(
        quantized_image=updated_quantized,
        unique_colors=new_unique_colors,
        matched_rgb_unique=matched_rgb_unique,
        recipes_top_to_bottom_unique=recipes_unique,
        matched_rgb=matched_rgb,
        material_matrix=material_matrix,
        diagnostics=diagnostics,
        w_aa=w_aa,
    )


def _suppress_single_pixel_gradient_noise(
    matched_rgb: np.ndarray,
    material_matrix: np.ndarray,
    mask_solid: np.ndarray,
    label_map: np.ndarray,
    regions: Sequence[RegionFeatures],
) -> None:
    """In-place suppression of single isolated 1-pixel islands inside smooth gradients."""
    center_l = label_map[1:-1, 1:-1]
    up_l = label_map[:-2, 1:-1]
    down_l = label_map[2:, 1:-1]
    left_l = label_map[1:-1, :-2]
    right_l = label_map[1:-1, 2:]

    isolated = (
        mask_solid[1:-1, 1:-1]
        & (up_l >= 0)
        & (up_l == down_l)
        & (up_l == left_l)
        & (up_l == right_l)
        & (center_l != up_l)
    )
    if not np.any(isolated):
        return

    ys, xs = np.nonzero(isolated)
    for dy, dx in zip(ys.tolist(), xs.tolist()):
        y, x = dy + 1, dx + 1
        c_rid = int(label_map[y, x])
        if 0 <= c_rid < len(regions) and regions[c_rid].is_local_constrained:
            continue
        matched_rgb[y, x] = matched_rgb[y - 1, x]
        material_matrix[y, x] = material_matrix[y - 1, x]


def allocate_vector_shapes(
    clipped_shapes: Sequence[dict],
    candidate_rgb: np.ndarray,
    candidate_recipes_top_to_bottom: np.ndarray,
    *,
    preferred_candidate_indices: Sequence[int] | np.ndarray | None = None,
    scale_factor: float = 1.0,
    mode: str | ColorAllocationMode = ColorAllocationMode.DETAIL_HUE_PRIORITY,
    quantize_colors: int = 48,
    color_budget: int | None = None,
    filament_slot_count: int = 4,
    achievable_candidate_count: int | None = None,
    local_constraints: Sequence[dict | LocalColorConstraint] | None = None,
    preserve_preferred_when_unconstrained: bool = False,
) -> tuple[dict[tuple[int, int, int], tuple[np.ndarray, np.ndarray, int]], ColorAllocationDiagnostics]:
    """Allocate achievable recipes across native SVG ``clipped_shapes`` fills & gradient bands.

    Returns:
        ``(fill_map, diagnostics)`` where ``fill_map`` maps each unique source/match
        RGB tuple ``(r, g, b)`` to ``(allocated_rgb_u8, allocated_recipe_t2b_i32, candidate_idx)``.
    """
    started = time.perf_counter()
    regions = extract_vector_region_features(
        clipped_shapes,
        scale_factor=scale_factor,
        local_constraints=local_constraints,
    )
    (
        assigned_rgb,
        assigned_recipes,
        assigned_cand_idx,
        diagnostics,
    ) = allocate_color_budget(
        regions,
        candidate_rgb,
        candidate_recipes_top_to_bottom,
        preferred_candidate_indices=preferred_candidate_indices,
        mode=mode,
        quantize_colors=quantize_colors,
        color_budget=color_budget,
        filament_slot_count=filament_slot_count,
        achievable_candidate_count=achievable_candidate_count,
        aa_downweighted_pixel_ratio=0.0,
        preserve_preferred_when_unconstrained=preserve_preferred_when_unconstrained,
        started_perf=started,
    )

    fill_map: dict[tuple[int, int, int], tuple[np.ndarray, np.ndarray, int]] = {}
    for idx, reg in enumerate(regions):
        entry = (
            assigned_rgb[idx].astype(np.uint8, copy=True),
            assigned_recipes[idx].astype(np.int32, copy=True),
            int(assigned_cand_idx[idx]),
        )
        fill_map[reg.source_rgb] = entry
        fill_map[reg.target_rgb] = entry
    return fill_map, diagnostics
