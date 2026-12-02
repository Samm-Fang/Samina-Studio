"""Zero-pinhole topological planar-graph bitmap-to-SVG vectorizer.

Replaces the black-box ``neroued_vectorizer`` pipeline with a deterministic,
mathematically watertight planar partition engine built on NumPy, OpenCV,
SciPy, and Pillow:

1. **Alpha Silhouette & De-fringing**: Preserves true PNG alpha (`alpha >= 128`)
   and replaces matte-contaminated semi-transparent boundary RGB with nearest
   fully-opaque neighbor colors (eliminating white/black halo rings). Optional
   corner-seeded solid background removal.
2. **Edge-Preserving Denoise**: Bilateral filtering applied on EDT-extended
   opaque pixels so transparent background never bleeds into artwork edges.
3. **Perceptual CIELAB Quantization**:
   - ``color_mode="auto"``: Saliency-weighted CIELAB clustering driven by user
     ``color_delta_e`` tolerance (protects small high-contrast details such as
     eyes/highlights while merging perceptually redundant colors).
   - ``color_mode="fixed"``: Weighted CIELAB K-Means++ for exact ``num_colors``.
4. **Zero-Pinhole Connected-Component Cleanup**: Every tiny region below
   ``min_region_area`` is merged into its perceptually closest opaque neighbor
   (never deleted to transparent). Every opaque pixel retains a valid label.
5. **Planar Boundary Graph & Shared-Edge Bezier Fitting**:
   Extracts directed grid boundary edges, identifies topological junction
   vertices (degree != 2), fits each undirected shared chain **exactly once**
   (corner-preserving smoothing + Douglas-Peucker + smooth cubic Beziers),
   and emits each chain forward for one region and in exact reverse for its
   neighbor. Adjacent regions share bit-identical curves with zero cracks and
   zero overlapping geometry, ready for Samina's native SVG -> 3MF pipeline.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Sequence

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage

ColorModeType = Literal["auto", "fixed"]
DenoiseLevel = Literal["none", "light", "medium", "strong"]

_DENOISE_PRESETS: dict[str, tuple[int, float, float] | None] = {
    "none": None,
    "light": (5, 18.0, 5.0),
    "medium": (7, 32.0, 8.0),
    "strong": (9, 50.0, 12.0),
}

_ALPHA_THRESHOLD = 128
_FULL_OPAQUE_THRESHOLD = 250
_MAX_AUTO_COLORS = 48
_MIN_AUTO_COLORS = 2


@dataclass(frozen=True)
class PlanarVectorizeConfig:
    """Clean, intuitive configuration for Samina planar SVG vectorization."""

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

    def resolved_min_region_area(self, working_pixels: int) -> int:
        if self.min_region_area is not None:
            return max(0, int(self.min_region_area))
        # Scale gently with image size; detail_level 0 -> coarser, 1 -> ultra-fine
        d = float(np.clip(self.detail_level, 0.0, 1.0))
        scale = math.sqrt(max(working_pixels, 10_000) / 500_000.0)
        base_area = 4.0 + ((1.0 - d) ** 2.1) * 140.0
        return max(2, int(round(base_area * max(0.5, min(scale, 2.2)))))

    def resolved_curve_fit_error(self) -> float:
        if self.curve_fit_error is not None:
            return float(np.clip(self.curve_fit_error, 0.1, 5.0))
        d = float(np.clip(self.detail_level, 0.0, 1.0))
        s = float(np.clip(self.smoothness, 0.0, 1.0))
        # High detail -> tighter tolerance; high smoothness -> slightly looser
        return round(float(np.clip(0.35 + (1.0 - d) * 0.95 + s * 0.45, 0.25, 2.2)), 3)


@dataclass(frozen=True)
class PlanarVectorizeResult:
    """Output of planar SVG vectorization."""

    svg_content: str
    width: int
    height: int
    num_shapes: int
    num_colors: int
    palette: list[str]
    opaque_pixel_count: int
    covered_pixel_count: int


# ---------------------------------------------------------------------------
# Color space helpers (true CIE L*a*b* via OpenCV float32)
# ---------------------------------------------------------------------------


def _rgb_uint8_to_lab(rgb: np.ndarray) -> np.ndarray:
    """Convert uint8 RGB array of shape (..., 3) to float32 CIE L*a*b*."""
    orig_shape = rgb.shape
    flat = np.ascontiguousarray(rgb.reshape(-1, 1, 3), dtype=np.float32) / 255.0
    lab = cv2.cvtColor(flat, cv2.COLOR_RGB2LAB)
    return lab.reshape(orig_shape).astype(np.float32)


def _lab_to_rgb_uint8(lab: np.ndarray) -> np.ndarray:
    """Convert float32 CIE L*a*b* array of shape (..., 3) to uint8 RGB."""
    orig_shape = lab.shape
    flat = np.ascontiguousarray(lab.reshape(-1, 1, 3), dtype=np.float32)
    rgb_f = cv2.cvtColor(flat, cv2.COLOR_LAB2RGB)
    return np.clip(np.round(rgb_f * 255.0), 0, 255).astype(np.uint8).reshape(orig_shape)


def _rgb_to_hex(rgb: Sequence[int]) -> str:
    return f"#{int(rgb[0]):02x}{int(rgb[1]):02x}{int(rgb[2]):02x}"


# ---------------------------------------------------------------------------
# Stage 1 & 2: Load, Alpha Silhouette, De-fringe, Optional Background Removal
# ---------------------------------------------------------------------------


def _load_rgba(image_path: str | Path) -> tuple[np.ndarray, int, int]:
    """Load any Pillow-supported image (including Unicode Windows paths, WebP, TIFF)."""
    with Image.open(image_path) as img:
        img.load()
        rgba = img.convert("RGBA")
        orig_w, orig_h = rgba.size
        return np.asarray(rgba, dtype=np.uint8), int(orig_w), int(orig_h)


def _resize_if_needed(
    rgba: np.ndarray,
    max_working_pixels: int,
) -> tuple[np.ndarray, float, float]:
    h, w = rgba.shape[:2]
    total = w * h
    if total <= max_working_pixels:
        return rgba, 1.0, 1.0
    ratio = math.sqrt(max_working_pixels / float(total))
    new_w = max(16, int(round(w * ratio)))
    new_h = max(16, int(round(h * ratio)))
    resized = np.asarray(
        Image.fromarray(rgba, mode="RGBA").resize((new_w, new_h), Image.Resampling.LANCZOS),
        dtype=np.uint8,
    )
    return resized, float(w) / float(new_w), float(h) / float(new_h)


def _defringe_and_extend_rgb(rgb: np.ndarray, alpha: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Build opaque mask (alpha >= 128) and replace boundary/transparent RGB via EDT.

    Eliminates matte halo artifacts on anti-aliased PNG edges and prevents
    transparent pixels from bleeding dark/white colors during bilateral denoise.
    """
    opaque = alpha >= _ALPHA_THRESHOLD
    if not np.any(opaque):
        return rgb.copy(), opaque

    solid = alpha >= _FULL_OPAQUE_THRESHOLD
    if not np.any(solid):
        solid = opaque

    if np.all(solid):
        return rgb.copy(), opaque

    # Nearest solid-pixel lookup for every non-solid pixel (semi-transparent edges + background)
    _, indices = ndimage.distance_transform_edt(~solid, return_indices=True)
    extended = rgb[indices[0], indices[1]].copy()
    extended[solid] = rgb[solid]
    return extended, opaque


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

    # Compute per-pixel Delta E to corner reference color
    diff = lab - ref_lab[None, None, :]
    dist = np.sqrt(np.sum(diff * diff, axis=2))
    within = opaque & (dist <= max(2.0, float(tolerance_de)))
    if not np.any(within):
        return opaque

    # Keep only components touching the image border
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
    # Safety guard: never wipe out the entire image if user clicked remove_background on a solid fill
    if int(np.count_nonzero(result)) < max(16, int(0.005 * int(np.count_nonzero(opaque)))):
        return opaque
    return result


def _apply_edge_preserving_denoise(rgb_extended: np.ndarray, denoise: DenoiseLevel) -> np.ndarray:
    spec = _DENOISE_PRESETS.get(denoise)
    if spec is None:
        return rgb_extended
    d, sigma_color, sigma_space = spec
    return cv2.bilateralFilter(rgb_extended, d=d, sigmaColor=sigma_color, sigmaSpace=sigma_space)


# ---------------------------------------------------------------------------
# Stage 3: Perceptual CIELAB Quantization (Auto Delta E + Salient Detail Protection)
# ---------------------------------------------------------------------------


def _build_weighted_lab_cells(
    rgb_denoised: np.ndarray,
    opaque: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Compress opaque pixels into saliency-weighted CIELAB histogram cells.

    Returns ``(cell_labs, cell_counts, cell_weights, opaque_lab)``.
    """
    lab_img = _rgb_uint8_to_lab(rgb_denoised)

    # Local luminance contrast (Sobel magnitude on L* channel) for salient detail protection
    l_chan = lab_img[:, :, 0]
    gx = cv2.Sobel(l_chan, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(l_chan, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = np.sqrt(gx * gx + gy * gy)

    opaque_lab = lab_img[opaque]
    opaque_grad = grad_mag[opaque]

    # Quantize LAB into 3.0-unit bins for fast deduplication
    bin_size = 3.0
    q_l = np.clip(np.round(opaque_lab[:, 0] / bin_size), 0, 34).astype(np.int32)
    q_a = np.clip(np.round((opaque_lab[:, 1] + 128.0) / bin_size), 0, 86).astype(np.int32)
    q_b = np.clip(np.round((opaque_lab[:, 2] + 128.0) / bin_size), 0, 86).astype(np.int32)
    keys = q_l * (87 * 87) + q_a * 87 + q_b

    unique_keys, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    n_cells = len(unique_keys)

    # Accumulate exact mean LAB per cell
    sum_l = np.bincount(inv, weights=opaque_lab[:, 0], minlength=n_cells)
    sum_a = np.bincount(inv, weights=opaque_lab[:, 1], minlength=n_cells)
    sum_b = np.bincount(inv, weights=opaque_lab[:, 2], minlength=n_cells)
    sum_g = np.bincount(inv, weights=opaque_grad, minlength=n_cells)

    counts_f = counts.astype(np.float64)
    cell_labs = np.stack([sum_l / counts_f, sum_a / counts_f, sum_b / counts_f], axis=1).astype(
        np.float32
    )
    mean_grad = sum_g / counts_f
    chroma = np.sqrt(cell_labs[:, 1] ** 2 + cell_labs[:, 2] ** 2)

    # Sub-linear area weight + chroma & local-contrast saliency boost
    cell_weights = (counts_f ** 0.65) * (1.0 + 0.015 * chroma + 0.015 * np.minimum(mean_grad, 60.0))
    return cell_labs, counts_f, cell_weights, opaque_lab


def _weighted_kmeans_lab(
    cell_labs: np.ndarray,
    cell_weights: np.ndarray,
    centers: np.ndarray,
    max_iter: int = 20,
) -> np.ndarray:
    """Fast weighted K-Means refinement in CIELAB space."""
    c = centers.astype(np.float32, copy=True)
    k = len(c)
    if k <= 1 or len(cell_labs) <= k:
        return c

    for _ in range(max_iter):
        # Squared Euclidean distance in CIELAB
        diff = cell_labs[:, None, :] - c[None, :, :]
        d2 = np.sum(diff * diff, axis=2)
        assign = np.argmin(d2, axis=1)

        moved = 0.0
        for idx in range(k):
            mask = assign == idx
            if not np.any(mask):
                continue
            w = cell_weights[mask]
            w_sum = float(np.sum(w))
            if w_sum <= 0.0:
                continue
            new_center = np.sum(cell_labs[mask] * w[:, None], axis=0) / w_sum
            moved = max(moved, float(np.linalg.norm(new_center - c[idx])))
            c[idx] = new_center
        if moved < 0.08:
            break
    return c


def _seed_kmeans_pp_deterministic(
    cell_labs: np.ndarray,
    cell_weights: np.ndarray,
    k: int,
) -> np.ndarray:
    """Deterministic weighted farthest-point / K-Means++ seeding in CIELAB."""
    n = len(cell_labs)
    k = min(k, n)
    if k <= 0:
        return np.zeros((0, 3), dtype=np.float32)

    chosen = [int(np.argmax(cell_weights))]
    diff0 = cell_labs - cell_labs[chosen[0]][None, :]
    min_d2 = np.sum(diff0 * diff0, axis=1).astype(np.float64)

    for _ in range(1, k):
        scores = min_d2 * cell_weights
        next_idx = int(np.argmax(scores))
        if scores[next_idx] <= 1e-9:
            break
        chosen.append(next_idx)
        diff = cell_labs - cell_labs[next_idx][None, :]
        d2 = np.sum(diff * diff, axis=1).astype(np.float64)
        min_d2 = np.minimum(min_d2, d2)

    return cell_labs[chosen].copy()


def _merge_close_centers(
    centers: np.ndarray,
    cell_labs: np.ndarray,
    cell_counts: np.ndarray,
    merge_delta_e: float,
) -> np.ndarray:
    """Greedily merge pairs of palette centers closer than ``merge_delta_e``."""
    if len(centers) <= 1 or merge_delta_e <= 0.0:
        return centers

    c = centers.astype(np.float32, copy=True)
    while len(c) > _MIN_AUTO_COLORS:
        diff = cell_labs[:, None, :] - c[None, :, :]
        assign = np.argmin(np.sum(diff * diff, axis=2), axis=1)
        cluster_counts = np.bincount(assign, weights=cell_counts, minlength=len(c))

        # Pairwise center distance
        cdiff = c[:, None, :] - c[None, :, :]
        cdist = np.sqrt(np.sum(cdiff * cdiff, axis=2))
        np.fill_diagonal(cdist, np.inf)
        flat_min = int(np.argmin(cdist))
        i, j = divmod(flat_min, len(c))
        if cdist[i, j] >= merge_delta_e:
            break

        wi = max(float(cluster_counts[i]), 1.0)
        wj = max(float(cluster_counts[j]), 1.0)
        merged = (c[i] * wi + c[j] * wj) / (wi + wj)
        keep = [idx for idx in range(len(c)) if idx not in (i, j)]
        c = np.vstack([c[keep], merged[None, :]]).astype(np.float32)
    return c


def _quantize_opaque_pixels(
    rgb_orig: np.ndarray,
    rgb_denoised: np.ndarray,
    opaque: np.ndarray,
    config: PlanarVectorizeConfig,
) -> tuple[np.ndarray, list[tuple[int, int, int]], np.ndarray]:
    """Quantize opaque pixels into discrete labels ``0..K-1`` (transparent = ``-1``).

    Returns ``(label_map, palette_rgb, palette_lab)``.
    """
    h, w = opaque.shape
    label_map = np.full((h, w), -1, dtype=np.int32)
    cell_labs, cell_counts, cell_weights, opaque_lab = _build_weighted_lab_cells(
        rgb_denoised, opaque
    )
    total_opaque = float(np.sum(cell_counts))
    if len(cell_labs) == 0 or total_opaque <= 0.0:
        return label_map, [], np.zeros((0, 3), dtype=np.float32)

    if len(cell_labs) == 1:
        label_map[opaque] = 0
        med_rgb = tuple(int(round(v)) for v in np.median(rgb_orig[opaque], axis=0))
        return label_map, [med_rgb], cell_labs.copy()

    if config.color_mode == "fixed":
        k = max(2, min(int(config.num_colors), len(cell_labs), 64))
        seeds = _seed_kmeans_pp_deterministic(cell_labs, cell_weights, k)
        centers = _weighted_kmeans_lab(cell_labs, cell_weights, seeds, max_iter=24)
    else:
        # Auto mode: iterative error-driven splitting until 98% of opaque pixels <= color_delta_e
        target_de = float(np.clip(config.color_delta_e, 1.5, 40.0))
        max_k = min(_MAX_AUTO_COLORS, len(cell_labs))
        centers = _seed_kmeans_pp_deterministic(cell_labs, cell_weights, min(2, max_k))
        centers = _weighted_kmeans_lab(cell_labs, cell_weights, centers, max_iter=12)

        while len(centers) < max_k:
            diff = cell_labs[:, None, :] - centers[None, :, :]
            d_min = np.sqrt(np.min(np.sum(diff * diff, axis=2), axis=1))
            exceed_mask = d_min > target_de
            exceed_ratio = float(np.sum(cell_counts[exceed_mask])) / total_opaque
            if exceed_ratio <= 0.015:
                break

            # Pick the highest-priority uncovered cell (error * saliency weight)
            priority = np.where(exceed_mask, (d_min - target_de) * cell_weights, 0.0)
            best_idx = int(np.argmax(priority))
            if priority[best_idx] <= 0.0:
                break

            centers = np.vstack([centers, cell_labs[best_idx : best_idx + 1]])
            if len(centers) <= 12 or len(centers) % 3 == 0:
                centers = _weighted_kmeans_lab(cell_labs, cell_weights, centers, max_iter=10)

        centers = _weighted_kmeans_lab(cell_labs, cell_weights, centers, max_iter=20)
        centers = _merge_close_centers(
            centers,
            cell_labs,
            cell_counts,
            merge_delta_e=target_de * 0.6,
        )

    # Assign every opaque pixel to nearest palette centroid in CIELAB (chunked for low peak RAM)
    n_opaque = len(opaque_lab)
    assigned = np.empty(n_opaque, dtype=np.int32)
    chunk = 65536
    for start in range(0, n_opaque, chunk):
        end = min(start + chunk, n_opaque)
        pts = opaque_lab[start:end]
        diff = pts[:, None, :] - centers[None, :, :]
        assigned[start:end] = np.argmin(np.sum(diff * diff, axis=2), axis=1)

    # Compact to actually-used labels and derive faithful display RGB from original image
    used_labels = np.unique(assigned)
    remap = np.full(len(centers), -1, dtype=np.int32)
    palette_rgb: list[tuple[int, int, int]] = []
    palette_lab_list: list[np.ndarray] = []
    opaque_rgb_orig = rgb_orig[opaque]

    for new_idx, old_idx in enumerate(used_labels):
        remap[old_idx] = new_idx
        mask = assigned == old_idx
        # Median RGB is robust against remaining boundary noise
        med = np.median(opaque_rgb_orig[mask], axis=0)
        rgb_tuple = (
            int(np.clip(round(float(med[0])), 0, 255)),
            int(np.clip(round(float(med[1])), 0, 255)),
            int(np.clip(round(float(med[2])), 0, 255)),
        )
        palette_rgb.append(rgb_tuple)
        palette_lab_list.append(centers[old_idx])

    label_map[opaque] = remap[assigned]
    palette_lab = np.stack(palette_lab_list, axis=0).astype(np.float32)
    return label_map, palette_rgb, palette_lab


# ---------------------------------------------------------------------------
# Stage 4: Zero-Pinhole Connected-Component Cleanup
# ---------------------------------------------------------------------------


def _cleanup_small_regions_zero_pinhole(
    label_map: np.ndarray,
    palette_lab: np.ndarray,
    min_area: int,
) -> np.ndarray:
    """Merge small connected components into their perceptually closest opaque neighbor.

    NEVER sets an interior opaque pixel to ``-1`` (transparent), guaranteeing
    100% opaque silhouette coverage with zero pinholes.
    """
    if min_area <= 1 or len(palette_lab) <= 1:
        return label_map

    out = label_map.copy()
    h, w = out.shape

    # Precompute pairwise LAB distance matrix between palette labels
    cdiff = palette_lab[:, None, :] - palette_lab[None, :, :]
    color_dist = np.sqrt(np.sum(cdiff * cdiff, axis=2))

    # Up to 2 passes handle cascading merges cleanly
    for _pass in range(2):
        merged_any = False
        present_labels = np.unique(out)
        present_labels = present_labels[present_labels >= 0]

        for lbl in present_labels:
            mask = (out == lbl).astype(np.uint8)
            num_cc, cc_map, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=4)
            if num_cc <= 1:
                continue

            for cc_id in range(1, num_cc):
                area = int(stats[cc_id, cv2.CC_STAT_AREA])
                if area >= min_area:
                    continue

                x0 = int(stats[cc_id, cv2.CC_STAT_LEFT])
                y0 = int(stats[cc_id, cv2.CC_STAT_TOP])
                bw = int(stats[cc_id, cv2.CC_STAT_WIDTH])
                bh = int(stats[cc_id, cv2.CC_STAT_HEIGHT])

                # Expand ROI by 1 pixel to inspect 4-neighbors
                rx0 = max(0, x0 - 1)
                ry0 = max(0, y0 - 1)
                rx1 = min(w, x0 + bw + 1)
                ry1 = min(h, y0 + bh + 1)

                roi_cc = cc_map[ry0:ry1, rx0:rx1] == cc_id
                roi_lbl = out[ry0:ry1, rx0:rx1]

                # 4-connected perimeter pixels outside this component
                dilated = cv2.dilate(
                    roi_cc.astype(np.uint8),
                    np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=np.uint8),
                    iterations=1,
                ).astype(bool)
                ring = dilated & (~roi_cc)
                neighbor_vals = roi_lbl[ring]
                opaque_neighbors = neighbor_vals[(neighbor_vals >= 0) & (neighbor_vals != lbl)]

                if opaque_neighbors.size > 0:
                    uniq_n, n_counts = np.unique(opaque_neighbors, return_counts=True)
                    # Choose neighbor with minimum LAB color distance (tie-break: longest shared border)
                    best_idx = min(
                        range(len(uniq_n)),
                        key=lambda i: (float(color_dist[lbl, uniq_n[i]]), -int(n_counts[i])),
                    )
                    target_lbl = int(uniq_n[best_idx])
                    out[ry0:ry1, rx0:rx1][roi_cc] = target_lbl
                    merged_any = True
                # If completely isolated in transparency, keep it (never create holes;
                # only drop ultra-tiny 1-2px floating dust outside the silhouette)
                elif area <= 2 and min_area >= 12:
                    out[ry0:ry1, rx0:rx1][roi_cc] = -1
                    merged_any = True

        if not merged_any:
            break

    return out


def _regularize_labels_and_prune_narrow_bridges(
    label_map: np.ndarray,
    opaque: np.ndarray,
    *,
    detail_level: float,
    smoothness: float,
) -> np.ndarray:
    """Eliminate 1-2px thin bridges, spikes, and checkerboard diagonal pinches.

    Operates strictly inside ``opaque`` pixels and reassigns every pruned pixel
    to a valid opaque neighbor label (never ``-1``), preserving 100% opaque
    coverage while dramatically reducing downstream ``narrow_bridge`` and
    ``narrow_feature`` printability warnings.
    """
    h, w = label_map.shape
    if h < 4 or w < 4:
        return label_map

    out = label_map.copy()

    # Pass A: Vectorized 1px spike, hairline bridge, and checkerboard pinch cleanup
    if smoothness > 0.05 or detail_level < 0.95:
        passes = 2 if smoothness >= 0.35 else 1
        for _ in range(passes):
            padded = np.pad(out, 1, mode="constant", constant_values=-1)
            c = out
            up = padded[0:h, 1 : w + 1]
            dn = padded[2 : h + 2, 1 : w + 1]
            lt = padded[1 : h + 1, 0:w]
            rt = padded[1 : h + 1, 2 : w + 2]
            ul = padded[0:h, 0:w]
            ur = padded[0:h, 2 : w + 2]
            dl = padded[2 : h + 2, 0:w]
            dr = padded[2 : h + 2, 2 : w + 2]

            same4 = (
                (up == c).astype(np.int8)
                + (dn == c).astype(np.int8)
                + (lt == c).astype(np.int8)
                + (rt == c).astype(np.int8)
            )
            same8 = (
                same4
                + (ul == c).astype(np.int8)
                + (ur == c).astype(np.int8)
                + (dl == c).astype(np.int8)
                + (dr == c).astype(np.int8)
            )
            # Flag 1px tendrils/spikes (same4 <= 1) and 1px bridges / diagonal pinches (same4 == 2 & same8 <= 2)
            unstable = opaque & (c >= 0) & ((same4 <= 1) | ((same4 == 2) & (same8 <= 2)))
            if not np.any(unstable):
                break

            # Replace each unstable pixel with the most frequent opaque 4-neighbor != self
            ys, xs = np.nonzero(unstable)
            n_stack = np.stack([up[ys, xs], dn[ys, xs], lt[ys, xs], rt[ys, xs]], axis=1)
            cur_vals = c[ys, xs]
            changed = False
            for idx in range(len(ys)):
                cur_l = int(cur_vals[idx])
                best_l = -1
                best_cnt = 0
                row = n_stack[idx]
                for cand in row:
                    cand_i = int(cand)
                    if cand_i < 0 or cand_i == cur_l:
                        continue
                    cnt = int(np.sum(row == cand_i))
                    if cnt > best_cnt:
                        best_cnt = cnt
                        best_l = cand_i
                if best_l >= 0:
                    out[ys[idx], xs[idx]] = best_l
                    changed = True
            if not changed:
                break

    # Pass B: Morphological thin-neck / narrow-bridge pruning on solid bodies
    # Only runs when detail_level <= 0.88 and smoothness >= 0.15 so ultra-fine pixel art stays crisp.
    if detail_level <= 0.88 and smoothness >= 0.15:
        ksize = 5 if (detail_level <= 0.45 and smoothness >= 0.5) else 3
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksize, ksize))
        pruned_mask = np.zeros((h, w), dtype=bool)
        present_labels = np.unique(out)
        present_labels = present_labels[present_labels >= 0]

        for lbl in present_labels:
            mask = (out == lbl).astype(np.uint8)
            opened = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
            # Only prune thin bridges/wisps attached to a real solid body (never erase standalone small features)
            if not np.any(opened):
                continue
            thin = (mask > 0) & (opened == 0)
            if np.any(thin):
                pruned_mask |= thin

        valid_cores = opaque & (out >= 0) & (~pruned_mask)
        if np.any(pruned_mask) and np.any(valid_cores):
            _, indices = ndimage.distance_transform_edt(~valid_cores, return_indices=True)
            out[pruned_mask] = out[indices[0][pruned_mask], indices[1][pruned_mask]]

    return out


# ---------------------------------------------------------------------------
# Stage 5: Planar Boundary Graph Extraction & Shared-Edge Bezier Fitting
# ---------------------------------------------------------------------------


def _extract_planar_boundary_chains(
    label_map: np.ndarray,
) -> tuple[
    list[tuple[list[tuple[int, int]], bool]],
    dict[int, list[tuple[int, bool]]],
]:
    """Build exact planar boundary graph on integer pixel corners ``(0..W, 0..H)``.

    Every undirected boundary chain separating two labels ``(L_a, L_b)`` is
    extracted once between topological junction vertices (degree != 2), or as a
    closed loop if no junctions exist along it.

    Returns:
        chains: list of ``(points, is_closed)`` where ``points`` is a list of
            grid vertices ``(x, y)``.
        label_chains: mapping ``label -> [(chain_id, forward), ...]`` where
            each oriented chain has ``label`` on its **left** (CCW outer ring,
            CW interior hole in screen coordinates Y-down).
    """
    h, w = label_map.shape
    padded = np.full((h + 2, w + 2), -1, dtype=np.int32)
    padded[1 : h + 1, 1 : w + 1] = label_map

    # 1. Horizontal grid edges at y in 0..H, x in 0..W-1:
    #    top pixel is padded[y, x+1], bottom pixel is padded[y+1, x+1].
    #    For an edge directed LEFT -> RIGHT ((x,y) -> (x+1,y)), in Y-down screen coords,
    #    the region on the RIGHT of the edge is bottom, LEFT is top.
    #    We orient every canonical undirected edge so (l_min, l_max) has l_max on its RIGHT
    #    (equivalently, region L traces edges with L on its RIGHT -> standard CW in Y-down).
    top = padded[0 : h + 1, 1 : w + 1]
    bot = padded[1 : h + 2, 1 : w + 1]
    h_diff = top != bot
    hy, hx = np.nonzero(h_diff)

    # 2. Vertical grid edges at x in 0..W, y in 0..H-1:
    #    left pixel is padded[y+1, x], right pixel is padded[y+1, x+1].
    left = padded[1 : h + 1, 0 : w + 1]
    right = padded[1 : h + 1, 1 : w + 2]
    v_diff = left != right
    vy, vx = np.nonzero(v_diff)

    # Store undirected edges as (u, v, l_right_of_uv, l_left_of_uv)
    # Using canonical orientation:
    # - Horizontal edge (x,y)->(x+1,y): right=bot, left=top
    # - Vertical edge (x,y)->(x,y+1): right=left, left=right
    # Adjacency: vertex -> list of edge indices
    edges_u: list[tuple[int, int]] = []
    edges_v: list[tuple[int, int]] = []
    edges_r: list[int] = []  # label on right side of u->v
    edges_l: list[int] = []  # label on left side of u->v
    adj: dict[tuple[int, int], list[int]] = {}

    def _add_edge(u: tuple[int, int], v: tuple[int, int], lr: int, ll: int) -> None:
        eid = len(edges_u)
        edges_u.append(u)
        edges_v.append(v)
        edges_r.append(lr)
        edges_l.append(ll)
        adj.setdefault(u, []).append(eid)
        adj.setdefault(v, []).append(eid)

    for y, x in zip(hy.tolist(), hx.tolist()):
        _add_edge((x, y), (x + 1, y), int(bot[y, x]), int(top[y, x]))

    for y, x in zip(vy.tolist(), vx.tolist()):
        _add_edge((x, y), (x, y + 1), int(left[y, x]), int(right[y, x]))

    num_edges = len(edges_u)
    if num_edges == 0:
        return [], {}

    # A vertex is a junction if degree != 2 (i.e. >= 3, or 1 if malformed)
    junctions = {pt for pt, eids in adj.items() if len(eids) != 2}
    visited = [False] * num_edges

    chains: list[tuple[list[tuple[int, int]], bool]] = []
    label_chains: dict[int, list[tuple[int, bool]]] = {}

    def _edge_labels_oriented(eid: int, u: tuple[int, int]) -> tuple[tuple[int, int], int, int]:
        """Return ``(v, l_right, l_left)`` when traversing ``eid`` starting at ``u``."""
        if edges_u[eid] == u:
            return edges_v[eid], edges_r[eid], edges_l[eid]
        return edges_u[eid], edges_l[eid], edges_r[eid]

    def _record_chain(pts: list[tuple[int, int]], is_closed: bool, lr: int, ll: int) -> None:
        cid = len(chains)
        chains.append((pts, is_closed))
        if lr >= 0:
            label_chains.setdefault(lr, []).append((cid, True))
        if ll >= 0:
            label_chains.setdefault(ll, []).append((cid, False))

    # 1. Trace all open chains starting from junction vertices
    for start_pt in junctions:
        for eid in adj[start_pt]:
            if visited[eid]:
                continue
            visited[eid] = True
            cur_v, lr, ll = _edge_labels_oriented(eid, start_pt)
            pts = [start_pt, cur_v]
            while cur_v not in junctions:
                next_eid = None
                for cand in adj[cur_v]:
                    if not visited[cand]:
                        next_eid = cand
                        break
                if next_eid is None:
                    break
                visited[next_eid] = True
                cur_v, _, _ = _edge_labels_oriented(next_eid, cur_v)
                pts.append(cur_v)
            _record_chain(pts, is_closed=(pts[0] == pts[-1] and len(pts) > 2), lr=lr, ll=ll)

    # 2. Trace remaining pure closed loops (all vertices degree == 2)
    for eid in range(num_edges):
        if visited[eid]:
            continue
        visited[eid] = True
        start_pt = edges_u[eid]
        cur_v = edges_v[eid]
        lr = edges_r[eid]
        ll = edges_l[eid]
        pts = [start_pt, cur_v]
        while cur_v != start_pt:
            next_eid = None
            for cand in adj[cur_v]:
                if not visited[cand]:
                    next_eid = cand
                    break
            if next_eid is None:
                break
            visited[next_eid] = True
            cur_v, _, _ = _edge_labels_oriented(next_eid, cur_v)
            pts.append(cur_v)
        _record_chain(pts, is_closed=True, lr=lr, ll=ll)

    return chains, label_chains


def _smooth_chain(
    pts: np.ndarray,
    is_closed: bool,
    smoothness: float,
) -> np.ndarray:
    """Corner-preserving iterative smoothing with pinned endpoints for open chains."""
    n = len(pts)
    if smoothness <= 0.02 or n < 4:
        return pts.astype(np.float64, copy=True)

    # Remove closing duplicate before smoothing closed loops
    work = pts[:-1].astype(np.float64, copy=True) if (is_closed and np.allclose(pts[0], pts[-1])) else pts.astype(np.float64, copy=True)
    m = len(work)
    if m < 3:
        return pts.astype(np.float64, copy=True)

    # Number of Chaikin / Laplacian-like smoothing passes controlled by smoothness [0..1]
    iterations = max(1, int(round(1 + smoothness * 3.0)))
    weight = 0.22 + 0.16 * smoothness  # gentle [0.22..0.38] to prevent shrinkage

    for _ in range(iterations):
        if is_closed:
            prev_p = np.roll(work, 1, axis=0)
            next_p = np.roll(work, -1, axis=0)
            avg = 0.5 * (prev_p + next_p)
            # Detect sharp macro corners (> 65 deg turn) using 2-step chords to avoid stair-step noise
            prev2 = np.roll(work, 2, axis=0)
            next2 = np.roll(work, -2, axis=0)
            v1 = work - prev2
            v2 = next2 - work
            n1 = np.linalg.norm(v1, axis=1)
            n2 = np.linalg.norm(v2, axis=1)
            cos_a = np.sum(v1 * v2, axis=1) / np.maximum(n1 * n2, 1e-9)
            corner_protect = np.clip((cos_a + 0.2) / 0.8, 0.15, 1.0)[:, None]
            work = work + (avg - work) * (weight * corner_protect)
        else:
            if m <= 2:
                break
            prev_p = work[:-2]
            curr_p = work[1:-1]
            next_p = work[2:]
            avg = 0.5 * (prev_p + next_p)
            # Keep endpoints strictly pinned at topological junction vertices!
            work[1:-1] = curr_p + (avg - curr_p) * weight

    if is_closed:
        return np.vstack([work, work[0:1]])
    return work


def _rdp_simplify(pts: np.ndarray, epsilon: float) -> np.ndarray:
    """Iterative Ramer-Douglas-Peucker polyline simplification (preserves endpoints)."""
    n = len(pts)
    if n <= 2 or epsilon <= 0.0:
        return pts

    keep = np.zeros(n, dtype=bool)
    keep[0] = True
    keep[-1] = True
    stack: list[tuple[int, int]] = [(0, n - 1)]
    eps2 = epsilon * epsilon

    while stack:
        i0, i1 = stack.pop()
        if i1 - i0 <= 1:
            continue
        p0 = pts[i0]
        p1 = pts[i1]
        seg = p1 - p0
        seg_len2 = float(seg[0] * seg[0] + seg[1] * seg[1])
        sub = pts[i0 + 1 : i1]
        if seg_len2 <= 1e-12:
            d2 = np.sum((sub - p0) ** 2, axis=1)
        else:
            t = np.clip(np.sum((sub - p0) * seg, axis=1) / seg_len2, 0.0, 1.0)
            proj = p0 + t[:, None] * seg[None, :]
            d2 = np.sum((sub - proj) ** 2, axis=1)
        rel_idx = int(np.argmax(d2))
        if d2[rel_idx] > eps2:
            split = i0 + 1 + rel_idx
            keep[split] = True
            stack.append((i0, split))
            stack.append((split, i1))

    return pts[keep]


@dataclass(frozen=True)
class _CurveSegment:
    """Single atomic SVG path segment (either Line or Cubic Bezier)."""

    kind: Literal["L", "C"]
    p0: tuple[float, float]
    p1: tuple[float, float]
    c1: tuple[float, float] | None = None
    c2: tuple[float, float] | None = None

    def reversed(self) -> "_CurveSegment":
        if self.kind == "L":
            return _CurveSegment(kind="L", p0=self.p1, p1=self.p0)
        return _CurveSegment(kind="C", p0=self.p1, p1=self.p0, c1=self.c2, c2=self.c1)


def _fit_chain_to_segments(
    pts_int: list[tuple[int, int]],
    is_closed: bool,
    *,
    smoothness: float,
    fit_error: float,
    sx: float,
    sy: float,
) -> list[_CurveSegment]:
    """Smooth, simplify, and convert a shared topological chain into exact curve segments."""
    arr = np.asarray(pts_int, dtype=np.float64)
    # Apply corner-preserving smoothing in working-pixel space
    smoothed = _smooth_chain(arr, is_closed=is_closed, smoothness=smoothness)

    # Simplify while keeping endpoints strictly pinned
    if is_closed and len(smoothed) > 4:
        # Split closed loop at farthest point from start so RDP preserves full loop shape
        dists = np.sum((smoothed[:-1] - smoothed[0]) ** 2, axis=1)
        mid = int(np.argmax(dists))
        if 0 < mid < len(smoothed) - 1:
            part1 = _rdp_simplify(smoothed[: mid + 1], fit_error)
            part2 = _rdp_simplify(smoothed[mid:], fit_error)
            simp = np.vstack([part1[:-1], part2])
        else:
            simp = _rdp_simplify(smoothed, fit_error)
        if len(simp) < 4:
            simp = smoothed
    else:
        simp = _rdp_simplify(smoothed, fit_error)

    # Scale to original image coordinates
    simp = simp.copy()
    simp[:, 0] *= sx
    simp[:, 1] *= sy
    # Round to 2 decimal places so forward and reverse endpoints are bit-identical
    simp = np.round(simp, 2)

    m = len(simp)
    if m < 2:
        return []

    # Pure polyline mode when smoothness is very low or too few points
    if smoothness < 0.12 or m <= 2:
        return [
            _CurveSegment(
                kind="L",
                p0=(float(simp[i, 0]), float(simp[i, 1])),
                p1=(float(simp[i + 1, 0]), float(simp[i + 1, 1])),
            )
            for i in range(m - 1)
        ]

    # Catmull-Rom -> Cubic Bezier with automatic sharp-corner detection (angle < 115 deg -> sharp)
    tension = float(np.clip(0.20 + 0.30 * smoothness, 0.2, 0.5)) / 3.0
    n_verts = m - 1 if (is_closed and np.allclose(simp[0], simp[-1])) else m
    verts = simp[:n_verts]

    # Identify sharp corners
    is_corner = [False] * n_verts
    if not is_closed:
        is_corner[0] = True
        is_corner[-1] = True
    for i in range(n_verts):
        if not is_closed and (i == 0 or i == n_verts - 1):
            continue
        p_prev = verts[(i - 1) % n_verts]
        p_curr = verts[i]
        p_next = verts[(i + 1) % n_verts]
        v1 = p_curr - p_prev
        v2 = p_next - p_curr
        l1 = float(np.linalg.norm(v1))
        l2 = float(np.linalg.norm(v2))
        if l1 < 1e-6 or l2 < 1e-6:
            is_corner[i] = True
            continue
        cos_theta = float(np.dot(v1, v2) / (l1 * l2))
        # cos(65 deg) ≈ 0.42 -> turn sharper than 65 deg (interior angle < 115 deg) stays crisp
        if cos_theta < 0.42:
            is_corner[i] = True

    segments: list[_CurveSegment] = []
    num_segs = n_verts if is_closed else n_verts - 1
    for i in range(num_segs):
        i_next = (i + 1) % n_verts
        p0 = verts[i]
        p1 = verts[i_next]
        seg_len = float(np.linalg.norm(p1 - p0))
        if seg_len < 1e-6:
            continue

        if is_corner[i] and is_corner[i_next]:
            segments.append(
                _CurveSegment(
                    kind="L",
                    p0=(float(p0[0]), float(p0[1])),
                    p1=(float(p1[0]), float(p1[1])),
                )
            )
            continue

        # Tangent at p0
        if is_corner[i]:
            t0 = (p1 - p0) * (tension * 0.5)
        else:
            p_prev = verts[(i - 1) % n_verts]
            t0 = (p1 - p_prev) * tension

        # Tangent at p1
        if is_corner[i_next]:
            t1 = (p1 - p0) * (tension * 0.5)
        else:
            p_next2 = verts[(i_next + 1) % n_verts]
            t1 = (p_next2 - p0) * tension

        # Clamp handle lengths to <= 0.45 * seg_len to prevent loops/overshoot
        max_handle = 0.45 * seg_len
        t0_len = float(np.linalg.norm(t0))
        if t0_len > max_handle:
            t0 = t0 * (max_handle / t0_len)
        t1_len = float(np.linalg.norm(t1))
        if t1_len > max_handle:
            t1 = t1 * (max_handle / t1_len)

        c1 = np.round(p0 + t0, 2)
        c2 = np.round(p1 - t1, 2)
        segments.append(
            _CurveSegment(
                kind="C",
                p0=(float(p0[0]), float(p0[1])),
                p1=(float(p1[0]), float(p1[1])),
                c1=(float(c1[0]), float(c1[1])),
                c2=(float(c2[0]), float(c2[1])),
            )
        )

    return segments


def _fmt(v: float) -> str:
    s = f"{v:.2f}"
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


def _stitch_label_subpaths(
    oriented_chains: list[tuple[int, bool]],
    fitted_chains: list[list[_CurveSegment]],
) -> str:
    """Stitch all oriented boundary chains for one color label into an SVG ``d`` string."""
    # Separate already-closed single-chain loops from open chains needing stitching
    subpaths: list[list[_CurveSegment]] = []
    open_pieces: list[list[_CurveSegment]] = []

    for cid, forward in oriented_chains:
        segs = fitted_chains[cid]
        if not segs:
            continue
        oriented = segs if forward else [s.reversed() for s in reversed(segs)]
        if oriented[0].p0 == oriented[-1].p1:
            subpaths.append(oriented)
        else:
            open_pieces.append(oriented)

    # Stitch open chains end-to-end into closed loops (handles T-junctions & 4-way vertices)
    if open_pieces:
        by_start: dict[tuple[float, float], list[int]] = {}
        for idx, piece in enumerate(open_pieces):
            by_start.setdefault(piece[0].p0, []).append(idx)
        used = [False] * len(open_pieces)

        for start_idx in range(len(open_pieces)):
            if used[start_idx]:
                continue
            used[start_idx] = True
            loop = list(open_pieces[start_idx])
            start_pt = loop[0].p0
            cur_pt = loop[-1].p1

            while cur_pt != start_pt:
                candidates = by_start.get(cur_pt, [])
                next_idx = None
                for cand in candidates:
                    if not used[cand]:
                        next_idx = cand
                        break
                if next_idx is None:
                    break
                used[next_idx] = True
                loop.extend(open_pieces[next_idx])
                cur_pt = loop[-1].p1

            if loop:
                subpaths.append(loop)

    parts: list[str] = []
    for sp in subpaths:
        if not sp:
            continue
        p0 = sp[0].p0
        parts.append(f"M{_fmt(p0[0])} {_fmt(p0[1])}")
        for seg in sp:
            if seg.kind == "L":
                parts.append(f"L{_fmt(seg.p1[0])} {_fmt(seg.p1[1])}")
            else:
                assert seg.c1 is not None and seg.c2 is not None
                parts.append(
                    f"C{_fmt(seg.c1[0])} {_fmt(seg.c1[1])} "
                    f"{_fmt(seg.c2[0])} {_fmt(seg.c2[1])} "
                    f"{_fmt(seg.p1[0])} {_fmt(seg.p1[1])}"
                )
        parts.append("Z")
    return "".join(parts)


# ---------------------------------------------------------------------------
# Public Entry Point
# ---------------------------------------------------------------------------


def vectorize_image_to_svg(
    image_path: str | Path,
    config: PlanarVectorizeConfig | None = None,
) -> PlanarVectorizeResult:
    """Vectorize a raster image into a zero-pinhole, exact planar-partition SVG."""
    cfg = config or PlanarVectorizeConfig()

    rgba_full, orig_w, orig_h = _load_rgba(image_path)
    rgba_work, sx, sy = _resize_if_needed(rgba_full, cfg.max_working_pixels)
    rgb_work = rgba_work[:, :, :3]
    alpha_work = rgba_work[:, :, 3]

    rgb_extended, opaque = _defringe_and_extend_rgb(rgb_work, alpha_work)
    if cfg.remove_background and np.any(opaque):
        opaque = _remove_solid_corner_background(
            rgb_extended, opaque, tolerance_de=cfg.background_tolerance
        )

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

    rgb_denoised = _apply_edge_preserving_denoise(rgb_extended, cfg.denoise)
    label_map, palette_rgb, palette_lab = _quantize_opaque_pixels(
        rgb_extended, rgb_denoised, opaque, cfg
    )

    min_area = cfg.resolved_min_region_area(rgba_work.shape[0] * rgba_work.shape[1])
    label_map = _cleanup_small_regions_zero_pinhole(label_map, palette_lab, min_area)
    label_map = _regularize_labels_and_prune_narrow_bridges(
        label_map,
        opaque,
        detail_level=float(np.clip(cfg.detail_level, 0.0, 1.0)),
        smoothness=float(np.clip(cfg.smoothness, 0.0, 1.0)),
    )
    label_map = _cleanup_small_regions_zero_pinhole(label_map, palette_lab, min_area)

    covered_count = int(np.count_nonzero(label_map >= 0))

    # Extract exact planar boundary graph & fit each shared chain ONCE
    chains, label_chains = _extract_planar_boundary_chains(label_map)
    fit_error = cfg.resolved_curve_fit_error()
    fitted_chains = [
        _fit_chain_to_segments(
            pts,
            is_closed,
            smoothness=float(np.clip(cfg.smoothness, 0.0, 1.0)),
            fit_error=fit_error,
            sx=sx,
            sy=sy,
        )
        for pts, is_closed in chains
    ]

    # Order labels from largest area to smallest for clean SVG structure
    label_areas = [
        (lbl, int(np.count_nonzero(label_map == lbl)))
        for lbl in label_chains.keys()
    ]
    label_areas.sort(key=lambda item: -item[1])

    path_elements: list[str] = []
    final_palette: list[str] = []
    stroke_width_str = _fmt(float(np.clip(cfg.anti_seam_stroke_width, 0.1, 2.0)))

    for lbl, _area in label_areas:
        d_attr = _stitch_label_subpaths(label_chains[lbl], fitted_chains)
        if not d_attr:
            continue
        hex_color = _rgb_to_hex(palette_rgb[lbl])
        final_palette.append(hex_color)
        if cfg.anti_seam_stroke:
            path_elements.append(
                f'  <path d="{d_attr}" fill="{hex_color}" fill-rule="evenodd" '
                f'stroke="{hex_color}" stroke-width="{stroke_width_str}" stroke-linejoin="round"/>'
            )
        else:
            path_elements.append(
                f'  <path d="{d_attr}" fill="{hex_color}" fill-rule="evenodd"/>'
            )

    svg_lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{orig_w}" height="{orig_h}" '
        f'viewBox="0 0 {orig_w} {orig_h}" shape-rendering="geometricPrecision" '
        f'data-lumina-origin="image-vectorizer">',
        *path_elements,
        "</svg>",
    ]
    svg_content = "\n".join(svg_lines)

    return PlanarVectorizeResult(
        svg_content=svg_content,
        width=orig_w,
        height=orig_h,
        num_shapes=len(path_elements),
        num_colors=len(final_palette),
        palette=final_palette,
        opaque_pixel_count=opaque_count,
        covered_pixel_count=covered_count,
    )
