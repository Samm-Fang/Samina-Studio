"""
双边滤波模块（Bilateral Filter）

从 image_processing.py 的 _process_high_fidelity_mode Step 1 搬入。
边缘保持平滑滤波，减少噪声同时保留边缘细节。

Bilateral filter for edge-preserving smoothing.
Extracted from _process_high_fidelity_mode Step 1.
"""

from api.structured_logging import get_logger
import os
import time
import numpy as np
import cv2

_log = get_logger(__name__)
_MIN_OPENCL_PIXELS = 1_000_000


def apply_bilateral_filter(rgb: np.ndarray, sigma: float, d: int = 9) -> np.ndarray:
    """双边滤波（边缘保持平滑）。
    Bilateral filter for edge-preserving smoothing.

    Args:
        rgb: (H, W, 3) uint8 RGB 图像数组
        sigma: 滤波 sigma 值（sigmaColor 和 sigmaSpace 共用），0 表示禁用
        d: 滤波直径，默认 9

    Returns:
        (H, W, 3) uint8 滤波后的 RGB 图像数组
    """
    t0 = time.perf_counter()
    source = np.asarray(rgb, dtype=np.uint8)
    if sigma > 0:
        _log.debug(f"Applying bilateral filter (sigma={sigma})...")
        rgb_processed = _filter_large_image_on_gpu(source, sigma, d)
        if rgb_processed is None:
            rgb_processed = cv2.bilateralFilter(source, d=d, sigmaColor=sigma, sigmaSpace=sigma)
    else:
        _log.debug(f"Bilateral filter disabled (sigma=0)")
        rgb_processed = source.copy()
    _log.debug(f"⏱️ Bilateral filter: {time.perf_counter() - t0:.2f}s")
    return rgb_processed


def _filter_large_image_on_gpu(source: np.ndarray, sigma: float, diameter: int) -> np.ndarray | None:
    """Try the optional OpenCV OpenCL path, including upload and download."""
    if os.getenv("LUMINA_OPENCL_BILATERAL") != "1" or source.shape[0] * source.shape[1] < _MIN_OPENCL_PIXELS:
        return None
    try:
        if not cv2.ocl.useOpenCL() or not (cv2.ocl.Device_getDefault().type() & cv2.ocl.DEVICE_TYPE_GPU):
            return None
        return cv2.bilateralFilter(
            cv2.UMat(source), d=diameter, sigmaColor=sigma, sigmaSpace=sigma,
        ).get()
    except cv2.error:
        return None
