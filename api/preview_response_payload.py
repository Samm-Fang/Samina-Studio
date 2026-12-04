"""Preview response payload builders."""

from __future__ import annotations

from typing import Any

import numpy as np

from core.color_allocation import hex_to_rgb_tuple, recipe_id_from_stack
from core.colorchecker.color_metrics import delta_e_2000
from core.material_color_solver import rgb_to_lab


def _extract_dominant_hex_and_counts(
    matched_pixels: np.ndarray,
    other_pixels: np.ndarray,
) -> tuple[dict[str, str], dict[str, int]]:
    """Return dominant source/quantized hex and distinct collapsed count per matched hex."""
    m_enc = (
        (matched_pixels[:, 0].astype(np.uint32) << 16)
        | (matched_pixels[:, 1].astype(np.uint32) << 8)
        | matched_pixels[:, 2].astype(np.uint32)
    )
    o_enc = (
        (other_pixels[:, 0].astype(np.uint32) << 16)
        | (other_pixels[:, 1].astype(np.uint32) << 8)
        | other_pixels[:, 2].astype(np.uint32)
    )

    pair_key = m_enc.astype(np.uint64) * (1 << 24) + o_enc.astype(np.uint64)
    unique_keys, counts = np.unique(pair_key, return_counts=True)

    u_m = (unique_keys >> 24).astype(np.uint32)
    u_o = (unique_keys & 0xFFFFFF).astype(np.uint32)

    order = np.lexsort((-counts, u_m))
    sorted_m = u_m[order]
    sorted_o = u_o[order]
    uniq_m, first_idx, collapsed_counts = np.unique(
        sorted_m, return_index=True, return_counts=True
    )

    dominant: dict[str, str] = {}
    collapsed: dict[str, int] = {}
    for mk, ok, c_cnt in zip(uniq_m, sorted_o[first_idx], collapsed_counts):
        m_hex = f"#{(int(mk) >> 16) & 0xFF:02x}{(int(mk) >> 8) & 0xFF:02x}{int(mk) & 0xFF:02x}"
        o_hex = f"#{(int(ok) >> 16) & 0xFF:02x}{(int(ok) >> 8) & 0xFF:02x}{int(ok) & 0xFF:02x}"
        dominant[m_hex] = o_hex
        collapsed[m_hex] = int(c_cnt)
    return dominant, collapsed


def _extract_dominant_recipes(
    matched_pixels: np.ndarray,
    recipe_pixels: np.ndarray,
) -> dict[str, list[int]]:
    """Return representative Top-to-Bottom recipe row per matched hex."""
    if recipe_pixels.ndim != 2 or recipe_pixels.shape[0] != matched_pixels.shape[0]:
        return {}
    m_enc = (
        (matched_pixels[:, 0].astype(np.uint32) << 16)
        | (matched_pixels[:, 1].astype(np.uint32) << 8)
        | matched_pixels[:, 2].astype(np.uint32)
    )
    uniq_m, first_idx = np.unique(m_enc, return_index=True)
    result: dict[str, list[int]] = {}
    for mk, idx in zip(uniq_m.tolist(), first_idx.tolist()):
        m_hex = f"#{(mk >> 16) & 0xFF:02x}{(mk >> 8) & 0xFF:02x}{mk & 0xFF:02x}"
        row = recipe_pixels[idx]
        result[m_hex] = [int(v) for v in row.tolist()]
    return result


def _resolve_diagnostics_palette_map(
    cache_data: dict[str, Any] | None,
) -> dict[str, dict[str, Any]]:
    if not isinstance(cache_data, dict):
        return {}
    diag = cache_data.get("color_allocation_diagnostics")
    if diag is None:
        lut_info = cache_data.get("lut_match_info")
        if isinstance(lut_info, dict):
            diag = lut_info.get("color_allocation_diagnostics")
    if diag is None:
        mat_info = cache_data.get("material_solver_info")
        if isinstance(mat_info, dict):
            diag = mat_info.get("color_allocation_diagnostics")
    if not isinstance(diag, dict):
        return {}
    entries = diag.get("palette_entries")
    if not isinstance(entries, list):
        return {}
    by_pred: dict[str, dict[str, Any]] = {}
    for item in entries:
        if not isinstance(item, dict):
            continue
        pred = str(item.get("predicted_hex") or item.get("matched_hex") or "").strip().lower()
        if pred:
            by_pred[pred] = item
    return by_pred


def _collect_constrained_hexes(cache_data: dict[str, Any] | None) -> set[str]:
    if not isinstance(cache_data, dict):
        return set()
    constrained: set[str] = set()
    for key in ("local_color_constraints", "replacement_regions"):
        items = cache_data.get(key)
        if not isinstance(items, (list, tuple)):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            for field in (
                "target_hex",
                "replacement_hex",
                "replacement_color",
                "matched_hex",
                "source_hex",
            ):
                val = item.get(field)
                if isinstance(val, str) and val.strip():
                    h = val.strip().lower()
                    constrained.add(h if h.startswith("#") else f"#{h}")
    return constrained


def build_preview_response_palette(
    cache_data: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Build the preview API palette from a preview cache.

    从预览缓存构造 preview API 返回给前端的调色板列表。
    Preserves ``quantized_hex``, ``matched_hex``, ``pixel_count``, and
    ``percentage`` for backward compatibility while exposing the 4-color
    concept separation fields (``source_hex``, ``target_hex``,
    ``predicted_hex``, ``delta_e00``, ``recipe_id``,
    ``recipe_top_to_bottom``, ``is_local_constrained``,
    ``collapsed_source_count``).
    """
    raw_palette: list[dict[str, Any]] = (
        cache_data.get("color_palette", []) if cache_data else []
    )
    quantized_image = cache_data.get("quantized_image") if cache_data else None
    original_quantized_image = (
        cache_data.get("original_quantized_image") if cache_data else None
    )
    matched_rgb_arr = cache_data.get("matched_rgb") if cache_data else None
    mask_solid_arr = cache_data.get("mask_solid") if cache_data else None
    material_matrix_arr = cache_data.get("material_matrix") if cache_data else None

    palette: list[dict[str, Any]] = []
    if not raw_palette or matched_rgb_arr is None or mask_solid_arr is None:
        return palette

    solid_mask = np.asarray(mask_solid_arr, dtype=bool)
    m_pixels = np.asarray(matched_rgb_arr, dtype=np.uint8)[solid_mask]

    matched_to_quantized: dict[str, str] = {}
    matched_to_collapsed: dict[str, int] = {}
    matched_to_source: dict[str, str] = {}
    matched_to_recipe: dict[str, list[int]] = {}

    if quantized_image is not None and m_pixels.size > 0:
        quantized_arr = np.asarray(quantized_image, dtype=np.uint8)
        if quantized_arr.shape == np.shape(matched_rgb_arr):
            matched_to_quantized, matched_to_collapsed = _extract_dominant_hex_and_counts(
                m_pixels, quantized_arr[solid_mask]
            )

    if original_quantized_image is not None and m_pixels.size > 0:
        orig_arr = np.asarray(original_quantized_image, dtype=np.uint8)
        if orig_arr.shape[:2] == solid_mask.shape:
            orig_pixels = orig_arr[solid_mask]
            matched_to_source, orig_collapsed = _extract_dominant_hex_and_counts(
                m_pixels, orig_pixels
            )
            for mk, c_cnt in orig_collapsed.items():
                matched_to_collapsed[mk] = max(matched_to_collapsed.get(mk, 1), c_cnt)

    if material_matrix_arr is not None and m_pixels.size > 0:
        mat_arr = np.asarray(material_matrix_arr)
        if mat_arr.ndim == 3 and mat_arr.shape[:2] == solid_mask.shape:
            matched_to_recipe = _extract_dominant_recipes(m_pixels, mat_arr[solid_mask])

    diag_map = _resolve_diagnostics_palette_map(cache_data)
    constrained_hexes = _collect_constrained_hexes(cache_data)

    for entry in raw_palette:
        m_hex = str(entry["hex"]).strip().lower()
        q_hex = matched_to_quantized.get(m_hex, m_hex)
        diag_entry = diag_map.get(m_hex)

        source_hex = matched_to_source.get(
            m_hex,
            str(diag_entry.get("source_hex")) if diag_entry and diag_entry.get("source_hex") else q_hex,
        ).lower()
        target_hex = (
            str(diag_entry.get("target_hex")).lower()
            if diag_entry and diag_entry.get("target_hex") and q_hex == m_hex
            else q_hex
        )
        predicted_hex = m_hex

        recipe_t2b = matched_to_recipe.get(m_hex)
        if recipe_t2b is None and diag_entry and isinstance(diag_entry.get("recipe_top_to_bottom"), list):
            recipe_t2b = [int(v) for v in diag_entry["recipe_top_to_bottom"]]
        if recipe_t2b is None:
            recipe_t2b = []
        recipe_id = (
            recipe_id_from_stack(recipe_t2b)
            if recipe_t2b
            else (str(diag_entry.get("recipe_id")) if diag_entry and diag_entry.get("recipe_id") else "r:none")
        )

        try:
            tgt_rgb = np.asarray([hex_to_rgb_tuple(target_hex)], dtype=np.uint8)
            pred_rgb = np.asarray([hex_to_rgb_tuple(predicted_hex)], dtype=np.uint8)
            de00 = round(float(delta_e_2000(rgb_to_lab(tgt_rgb), rgb_to_lab(pred_rgb))[0]), 4)
        except (ValueError, TypeError, IndexError):
            de00 = float(diag_entry.get("delta_e00", 0.0)) if diag_entry else 0.0

        collapsed_count = max(
            1,
            int(
                matched_to_collapsed.get(
                    m_hex,
                    diag_entry.get("collapsed_source_count", 1) if diag_entry else 1,
                )
            ),
        )
        if diag_entry and isinstance(diag_entry.get("collapsed_source_count"), int):
            collapsed_count = max(collapsed_count, int(diag_entry["collapsed_source_count"]))

        is_constrained = bool(
            (diag_entry and diag_entry.get("is_local_constrained"))
            or (m_hex in constrained_hexes)
            or (target_hex in constrained_hexes)
            or (source_hex in constrained_hexes)
        )

        palette.append(
            {
                "quantized_hex": q_hex,
                "matched_hex": m_hex,
                "pixel_count": entry["count"],
                "percentage": entry["percentage"],
                "source_hex": source_hex,
                "target_hex": target_hex,
                "predicted_hex": predicted_hex,
                "delta_e00": de00,
                "recipe_id": recipe_id,
                "recipe_top_to_bottom": recipe_t2b,
                "is_local_constrained": is_constrained,
                "collapsed_source_count": collapsed_count,
            }
        )

    return palette
