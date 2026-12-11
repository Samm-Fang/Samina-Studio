"""OpenCL RGB k-means for large unconstrained raster palettes."""

from __future__ import annotations

import cv2
import numpy as np

from api.structured_logging import get_logger
from core.opencl_compute import OpenCLError, get_program, opencl_compute_enabled

_log = get_logger(__name__)
_BLOCK_SIZE = 128
_PIXELS_PER_GROUP = 4 * _BLOCK_SIZE
_MAP_BLOCK_PIXELS = 1_000_000
_GPU_KMEANS_SOURCE = r"""
#pragma OPENCL FP_CONTRACT OFF

inline int nearest(uchar3 rgb, __constant const float *centers, int k) {
    float3 pixel = convert_float3(rgb);
    float best = MAXFLOAT;
    int label = 0;
    for (int c = 0; c < k; ++c) {
        float3 d = pixel - vload3(c, centers);
        float distance = d.x*d.x + d.y*d.y + d.z*d.z;
        if (distance < best) {
            best = distance;
            label = c;
        }
    }
    return label;
}

__kernel void assign_and_sum(__global const uchar *pixels, int count,
                             __constant const float *centers, int k,
                             __global uint *partial) {
    __local uint sums[4*256];
    int lane = get_local_id(0);
    int stride = get_local_size(0);
    int group = get_group_id(0);
    for (int i = lane; i < 4*k; i += stride)
        sums[i] = 0;
    barrier(CLK_LOCAL_MEM_FENCE);

    int begin = 4*stride*group;
    for (int i = begin + lane; i < min(begin + 4*stride, count); i += stride) {
        uchar3 pixel = vload3(i, pixels);
        int slot = 4 * nearest(pixel, centers, k);
        atomic_add(&sums[slot], pixel.x);
        atomic_add(&sums[slot+1], pixel.y);
        atomic_add(&sums[slot+2], pixel.z);
        atomic_inc(&sums[slot+3]);
    }
    barrier(CLK_LOCAL_MEM_FENCE);
    for (int i = lane; i < 4*k; i += stride)
        partial[4*k*group+i] = sums[i];
}

__kernel void sum_groups(__global const uint *partial, int groups,
                         int width, __global uint *totals) {
    int slot = get_global_id(0);
    if (slot >= width)
        return;
    uint total = 0;
    for (int group = 0; group < groups; ++group)
        total += partial[group*width+slot];
    totals[slot] = total;
}

__kernel void assign_labels(__global const uchar *pixels, int count,
                            __constant const float *centers, int k,
                            __global uchar *labels) {
    int i = get_global_id(0);
    if (i < count)
        labels[i] = (uchar)nearest(vload3(i, pixels), centers, k);
}
"""


def gpu_kmeans_enabled(rgb: np.ndarray, pixel_count: int, n_colors: int) -> bool:
    """Require explicit opt-in and enough work to amortize device transfers."""
    return (
        opencl_compute_enabled("KMEANS")
        and rgb.dtype == np.uint8
        and pixel_count >= 65_536
        and 8 <= n_colors <= 256
    )


def _round_work_size(count: int) -> int:
    return (count + _BLOCK_SIZE - 1) // _BLOCK_SIZE * _BLOCK_SIZE


def _initial_centers(
    pixels: np.ndarray, n_colors: int, rng: np.random.Generator,
) -> np.ndarray:
    """Seed Lloyd iterations with k-means++ on a reproducible random subset."""
    subset_size = min(len(pixels), 8_192)
    # Use a distinct sample and initialization for each independently fitted palette.
    chosen = rng.choice(len(pixels), size=subset_size, replace=False)
    cv2.setRNGSeed(int(rng.integers(0, 2**31)))
    _, _, centers = cv2.kmeans(
        pixels[chosen].astype(np.float32),
        n_colors, None, (cv2.TERM_CRITERIA_MAX_ITER, 12, 0.0), 1, cv2.KMEANS_PP_CENTERS,
    )
    return centers


def _quantize(
    training: np.ndarray,
    pixels: np.ndarray | None,
    n_colors: int,
    seed: int,
    max_iterations: int,
    epsilon: float,
    attempts: int,
) -> np.ndarray:
    training = np.ascontiguousarray(training, dtype=np.uint8)
    groups = (len(training) + _PIXELS_PER_GROUP - 1) // _PIXELS_PER_GROUP
    stats = np.empty((n_colors, 4), dtype=np.uint32)
    labels = np.empty(len(training), dtype=np.uint8)
    rng = np.random.default_rng(seed & 0xFFFFFFFF)
    best_score = float("inf")
    best_centers = None
    best_quantized = None

    with get_program(_GPU_KMEANS_SOURCE).job() as job:
        train_buffer = job.buffer(training.nbytes)
        center_buffer = job.buffer(n_colors * 3 * np.dtype(np.float32).itemsize)
        partial_buffer = job.buffer(groups * stats.nbytes)
        total_buffer = job.buffer(stats.nbytes)
        label_buffer = job.buffer(labels.nbytes)
        accumulate = job.kernel("assign_and_sum")
        reduce = job.kernel("sum_groups")
        assign = job.kernel("assign_labels")

        job.write(train_buffer, training)
        for _ in range(attempts):
            centers = _initial_centers(training, n_colors, rng)
            for _ in range(max_iterations):
                job.write(center_buffer, centers)
                job.run(
                    accumulate, groups * _BLOCK_SIZE, _BLOCK_SIZE,
                    train_buffer, len(training), center_buffer, n_colors, partial_buffer,
                )
                job.run(
                    reduce, _round_work_size(stats.size), _BLOCK_SIZE,
                    partial_buffer, groups, stats.size, total_buffer,
                )
                job.read(total_buffer, stats)
                present = stats[:, 3] != 0
                updated = centers.copy()
                updated[present] = stats[present, :3] / stats[present, 3, None]
                shift_sq = float(np.max(np.sum((updated - centers) ** 2, axis=1)))
                centers = updated
                if shift_sq <= epsilon * epsilon:
                    break

            job.write(center_buffer, centers)
            job.run(
                assign, _round_work_size(len(training)), _BLOCK_SIZE,
                train_buffer, len(training), center_buffer, n_colors, label_buffer,
            )
            job.read(label_buffer, labels)
            quantized = centers.astype(np.uint8)[labels]
            score = cv2.norm(training, quantized, cv2.NORM_L2SQR)
            if score < best_score:
                best_score, best_centers, best_quantized = score, centers, quantized

        if best_centers is None or best_quantized is None:
            raise OpenCLError("OpenCL k-means did not produce a finite palette")
        if pixels is None:
            return best_quantized

        job.write(center_buffer, best_centers)
        capacity = min(_MAP_BLOCK_PIXELS, len(pixels))
        map_buffer = job.buffer(capacity * 3)
        map_labels_buffer = job.buffer(capacity)
        result = np.empty((len(pixels), 3), dtype=np.uint8)
        palette = best_centers.astype(np.uint8)
        for start in range(0, len(pixels), capacity):
            block = np.ascontiguousarray(pixels[start:start + capacity], dtype=np.uint8)
            block_labels = np.empty(len(block), dtype=np.uint8)
            job.write(map_buffer, block)
            job.run(
                assign, _round_work_size(len(block)), _BLOCK_SIZE,
                map_buffer, len(block), center_buffer, n_colors, map_labels_buffer,
            )
            job.read(map_labels_buffer, block_labels)
            result[start:start + len(block)] = palette[block_labels]
        return result


def try_quantize_gpu(
    training: np.ndarray,
    pixels: np.ndarray | None,
    n_colors: int,
    seed: int,
    *,
    max_iterations: int,
    epsilon: float,
    attempts: int,
) -> np.ndarray | None:
    """Fit the palette and optionally project it onto the full-sized image."""
    try:
        return _quantize(training, pixels, n_colors, seed, max_iterations, epsilon, attempts)
    except (OpenCLError, OSError, cv2.error) as exc:
        _log.debug(
            "OpenCL k-means fell back to CPU",
            extra={"event": "opencl_kmeans_cpu_fallback", "error_message": str(exc)},
        )
        return None
