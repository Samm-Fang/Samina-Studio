"""Extract raised cloisonné wires from boundaries between opaque colours."""
from __future__ import annotations

import math

import cv2
import numpy as np


def extract_wireframe_mask(
    rgb_arr: np.ndarray,
    pixel_scale: float,
    wire_width_mm: float = 0.6,
    *,
    mask_solid: np.ndarray | None = None,
) -> np.ndarray:
    """Mark matched RGB transitions, including same-luminance colours.

    A transition seeds both touching cells. Grow that two-cell band
    symmetrically to the nearest supported width; transparent neighbors and
    the canvas edge are not colour divisions.
    """
    solid = (
        np.ones(rgb_arr.shape[:2], dtype=bool)
        if mask_solid is None else np.asarray(mask_solid, dtype=bool)
    )
    boundaries = np.zeros(solid.shape, dtype=bool)
    horizontal = (
        solid[:, 1:] & solid[:, :-1]
        & np.any(rgb_arr[:, 1:] != rgb_arr[:, :-1], axis=-1)
    )
    boundaries[:, 1:] |= horizontal
    boundaries[:, :-1] |= horizontal
    vertical = (
        solid[1:, :] & solid[:-1, :]
        & np.any(rgb_arr[1:, :] != rgb_arr[:-1, :], axis=-1)
    )
    boundaries[1:, :] |= vertical
    boundaries[:-1, :] |= vertical
    radius = max(0, math.floor((wire_width_mm / pixel_scale) / 2 - 0.5))
    if radius:
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2 * radius + 1, 2 * radius + 1))
        boundaries = cv2.dilate(boundaries.astype(np.uint8), kernel) != 0
    return boundaries & solid
