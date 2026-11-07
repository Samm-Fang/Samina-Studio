"""Bounded perceptual recipe refinement using unchanged archive optics.

Refine full Bottom-to-Top print stacks, including their backing padding.
All accepted colors are re-simulated with the canonical forward model.
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import replace
from threading import RLock
from typing import TYPE_CHECKING, Sequence

import numpy as np

from core.colorchecker.color_metrics import delta_e_2000
from core.material_color_solver import (
    MaterialParams, forward_batch_model, linear_to_srgb_uint8, rgb_to_lab,
)

if TYPE_CHECKING:
    from core.material_dynamic_solver import DynamicMaterialColorMatch


REFINEMENT_VERSION = "perceptual-neighborhood-v1"
_CHUNK_ROWS = 64
_MAX_PASSES = 3
_RESULT_CACHE_LIMIT_BYTES = 16 * 1024 * 1024
_result_cache: OrderedDict[tuple, tuple[tuple[np.ndarray, np.ndarray, np.ndarray], int]] = OrderedDict()
_result_cache_bytes = 0
_result_cache_lock = RLock()


def _hue_distance(target_lab: np.ndarray, lab: np.ndarray, weight: float) -> np.ndarray:
    """Match the existing material-cache LCH hue-protection distance."""
    target_chroma = np.hypot(target_lab[..., 1], target_lab[..., 2])
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    angle = np.arctan2(lab[..., 2], lab[..., 1]) - np.arctan2(
        target_lab[..., 2], target_lab[..., 1],
    )
    hue = 2.0 * np.minimum(target_chroma, chroma) * np.sin(angle / 2.0)
    scale = 0.15 + 0.85 * (1.0 - float(np.clip(weight, 0.0, 1.0))) ** 3
    return np.sqrt(
        (lab[..., 0] - target_lab[..., 0]) ** 2
        + (chroma - target_chroma) ** 2 + (hue / scale) ** 2,
    )


def refine_material_recipes(
    target_srgb: np.ndarray,
    recipes_bottom_to_top: np.ndarray,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str = "white",
    *,
    locked_prefix_layers: int | np.ndarray = 0,
    hue_weight: float = 0.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Refine recipes, reusing bounded immutable results for identical inputs.

    Cache identity includes actual E/k values, palette order, source targets,
    baseline recipes, padding locks, substrate, layer height and hue settings.
    Display names/colors never stand in for the optical parameters.
    """
    targets = np.asarray(target_srgb, dtype=np.uint8)
    recipes = np.asarray(recipes_bottom_to_top, dtype=np.int32)
    locks = np.asarray(locked_prefix_layers)
    input_bytes = targets.nbytes + recipes.nbytes + locks.nbytes
    cache_key = None
    if input_bytes <= 1024 * 1024:
        optics = tuple((tuple(material.E), tuple(material.k)) for material in materials)
        cache_key = (
            targets.shape, targets.tobytes(), recipes.shape, recipes.tobytes(),
            optics, float(layer_height_mm), substrate, locks.shape,
            locks.dtype.str, locks.tobytes(), float(hue_weight),
        )
        with _result_cache_lock:
            cached = _result_cache.get(cache_key)
            if cached is not None:
                _result_cache.move_to_end(cache_key)
                return tuple(array.copy() for array in cached[0])
    result = _refine_material_recipes_uncached(
        targets, recipes, materials, layer_height_mm, substrate,
        locked_prefix_layers=locked_prefix_layers, hue_weight=hue_weight,
    )
    if cache_key is not None:
        global _result_cache_bytes
        stored_bytes = input_bytes + sum(array.nbytes for array in result)
        with _result_cache_lock:
            previous = _result_cache.pop(cache_key, None)
            if previous is not None:
                _result_cache_bytes -= previous[1]
            for array in result:
                array.flags.writeable = False
            _result_cache[cache_key] = (result, stored_bytes)
            _result_cache_bytes += stored_bytes
            while _result_cache_bytes > _RESULT_CACHE_LIMIT_BYTES or len(_result_cache) > 64:
                _, (_, removed_bytes) = _result_cache.popitem(last=False)
                _result_cache_bytes -= removed_bytes
        return tuple(array.copy() for array in result)
    return result


def _refine_material_recipes_uncached(
    target_srgb: np.ndarray,
    recipes_bottom_to_top: np.ndarray,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    *,
    locked_prefix_layers: int | np.ndarray,
    hue_weight: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Improve CIEDE2000 without changing optics, stack depth or locked layers.

    Search three deterministic starts: the existing recipe and the two best
    pure-material tails predicted by E/k. At each step test single-layer and
    adjacent two-layer replacements with every selected material. Prefix and
    suffix transforms avoid re-simulating every full trial stack. Only strict,
    forward-verified improvements replace the original recipe. When hue
    protection is requested, its existing LCH distance must not increase.

    Returns predicted uint8 sRGB, Bottom-to-Top int32 recipes and Delta-E00.
    This is a bounded local improvement, not a global-optimum guarantee.
    """
    targets = np.asarray(target_srgb, dtype=np.uint8)
    recipes = np.asarray(recipes_bottom_to_top, dtype=np.int32).copy()
    if targets.ndim != 2 or targets.shape[1] != 3:
        raise ValueError("target_srgb must have shape (C, 3)")
    if recipes.ndim != 2 or recipes.shape[0] != targets.shape[0]:
        raise ValueError("recipes must have shape (C, N)")
    if not materials or not np.isfinite(layer_height_mm) or layer_height_mm <= 0:
        raise ValueError("materials and a positive finite layer height are required")
    if substrate not in {"white", "black"}:
        raise ValueError("substrate must be 'white' or 'black'")
    if np.any(recipes < 0) or np.any(recipes >= len(materials)):
        raise ValueError("recipe material index is outside the palette")
    count, depth = recipes.shape
    locks = np.broadcast_to(np.asarray(locked_prefix_layers), (count,))
    if not np.issubdtype(locks.dtype, np.integer) or np.any(locks < 0) or np.any(locks > depth):
        raise ValueError("locked_prefix_layers must be integer depths in [0, N]")
    if count == 0:
        return np.zeros((0, 3), dtype=np.uint8), recipes, np.zeros(0, dtype=np.float64)
    substrate_linear = np.full(3, float(substrate == "white"), dtype=np.float64)
    predicted = linear_to_srgb_uint8(
        forward_batch_model(recipes, materials, layer_height_mm, substrate_linear),
    )
    target_lab = rgb_to_lab(targets)
    initial_lab = rgb_to_lab(predicted)
    errors = np.asarray(delta_e_2000(target_lab, initial_lab), dtype=np.float64)
    equilibrium = np.stack([material.E for material in materials])
    attenuation = np.exp(-np.stack([material.k for material in materials]) * layer_height_mm)
    emission = equilibrium * (1.0 - attenuation)
    material_ids = np.arange(len(materials))
    positions = np.arange(depth)

    for start in range(0, count, _CHUNK_ROWS):
        stop = min(count, start + _CHUNK_ROWS)
        active = np.flatnonzero((errors[start:stop] > 1e-9) & (locks[start:stop] < depth)) + start
        if not active.size:
            continue
        base = recipes[active]
        row_count = active.size
        # Predict pure tails on the actual (possibly colored) locked prefix.
        pure = np.broadcast_to(base[:, None, :], (row_count, len(materials), depth)).copy()
        editable = positions[None, :] >= locks[active, None]
        pure = np.where(editable[:, None, :], material_ids[None, :, None], pure)
        pure_rgb = linear_to_srgb_uint8(forward_batch_model(
            pure.reshape(-1, depth), materials, layer_height_mm, substrate_linear,
        )).reshape(row_count, len(materials), 3)
        pure_lab = rgb_to_lab(pure_rgb.reshape(-1, 3)).reshape(pure_rgb.shape)
        pure_error = delta_e_2000(target_lab[active, None, :], pure_lab)
        seed_indices = np.argsort(pure_error, axis=1, kind="stable")[:, :2]
        seeds = np.concatenate((base[:, None, :], pure[np.arange(row_count)[:, None], seed_indices]), axis=1)
        seed_count = seeds.shape[1]
        working = seeds.reshape(-1, depth)
        repeated_targets = np.repeat(target_lab[active], seed_count, axis=0)
        repeated_locks = np.repeat(locks[active], seed_count)
        baseline_hue = np.repeat(
            _hue_distance(target_lab[active], initial_lab[active], hue_weight), seed_count,
        ) if hue_weight > 0 else None
        rows = np.arange(working.shape[0])

        for _ in range(_MAX_PASSES):
            prefix = np.empty((working.shape[0], depth, 3), dtype=np.float64)
            color = np.broadcast_to(substrate_linear, (working.shape[0], 3)).copy()
            for layer in range(depth):
                prefix[:, layer] = color
                indices = working[:, layer]
                color = equilibrium[indices] + (color - equilibrium[indices]) * attenuation[indices]
            current_rgb = linear_to_srgb_uint8(color)
            current_lab = rgb_to_lab(current_rgb)
            current_error = delta_e_2000(repeated_targets, current_lab)
            suffix_a = np.empty_like(prefix)
            suffix_b = np.empty_like(prefix)
            a = np.ones_like(color)
            b = np.zeros_like(color)
            for layer in range(depth - 1, -1, -1):
                suffix_a[:, layer], suffix_b[:, layer] = a, b
                indices = working[:, layer]
                b = a * emission[indices] + b
                a = a * attenuation[indices]
            replacement = equilibrium[None, None, :, :] + (
                prefix[:, :, None, :] - equilibrium[None, None, :, :]
            ) * attenuation[None, None, :, :]
            trials = suffix_a[:, :, None, :] * replacement + suffix_b[:, :, None, :]
            if depth > 1:
                pair_color = equilibrium[None, None, :, :] + (
                    replacement[:, :-1] - equilibrium[None, None, :, :]
                ) * attenuation[None, None, :, :]
                pairs = suffix_a[:, 1:, None, :] * pair_color + suffix_b[:, 1:, None, :]
                trials = np.concatenate((trials, pairs), axis=1)
            trial_rgb = linear_to_srgb_uint8(trials.reshape(-1, 3))
            trial_lab = rgb_to_lab(trial_rgb).reshape(trials.shape)
            scores = delta_e_2000(repeated_targets[:, None, None, :], trial_lab)
            move_positions = np.concatenate((positions, positions[:-1]))
            allowed = move_positions[None, :] >= repeated_locks[:, None]
            scores = np.where(allowed[:, :, None], scores, np.inf)
            if baseline_hue is not None:
                hue = _hue_distance(repeated_targets[:, None, None, :], trial_lab, hue_weight)
                scores = np.where(hue <= baseline_hue[:, None, None] + 1e-9, scores, np.inf)
            flat_scores = scores.reshape(working.shape[0], -1)
            chosen = np.argmin(flat_scores, axis=1)
            better = flat_scores[rows, chosen] < current_error - 1e-9
            if not np.any(better):
                break
            chosen_rows = rows[better]
            move = chosen[better] // len(materials)
            selected_materials = chosen[better] % len(materials)
            changed_positions = move_positions[move]
            working[chosen_rows, changed_positions] = selected_materials
            pair_rows = move >= depth
            working[chosen_rows[pair_rows], changed_positions[pair_rows] + 1] = selected_materials[pair_rows]

        verified_rgb = linear_to_srgb_uint8(forward_batch_model(
            working, materials, layer_height_mm, substrate_linear,
        ))
        verified_lab = rgb_to_lab(verified_rgb)
        verified_errors = delta_e_2000(repeated_targets, verified_lab)
        if baseline_hue is not None:
            verified_errors = np.where(
                _hue_distance(repeated_targets, verified_lab, hue_weight) <= baseline_hue + 1e-9,
                verified_errors, np.inf,
            )
        verified_errors = verified_errors.reshape(row_count, seed_count)
        best = np.argmin(verified_errors, axis=1)
        best_errors = verified_errors[np.arange(row_count), best]
        accept = best_errors < errors[active] - 1e-9
        selected = np.arange(row_count)[accept] * seed_count + best[accept]
        recipes[active[accept]] = working[selected]
        predicted[active[accept]] = verified_rgb[selected]
        errors[active[accept]] = best_errors[accept]
    return predicted, recipes, errors


def refine_dynamic_material_matches(
    matches: Sequence[DynamicMaterialColorMatch],
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    min_layer_count: int,
    max_layer_count: int,
    backing_index: int,
    tolerance: float,
) -> tuple[DynamicMaterialColorMatch, ...]:
    """Refine each dynamic frontier while locking its physical backing prefix."""
    if not matches:
        return tuple(matches)
    options = [option for match in matches for option in match.layer_cap_options]
    targets = np.asarray([match.target_srgb for match in matches for _ in match.layer_cap_options], dtype=np.uint8)
    recipes = np.asarray([option.print_recipe_bottom_to_top for option in options], dtype=np.int32)
    locks = np.asarray([max_layer_count - option.max_effective_layer_count for option in options])
    rgb, refined, errors = refine_material_recipes(
        targets, recipes, materials, layer_height_mm, substrate, locked_prefix_layers=locks,
    )
    result = []
    offset = 0
    for match in matches:
        frontier = []
        for original in match.layer_cap_options:
            candidate = original
            if errors[offset] < original.delta_e00 - 1e-9:
                count = original.max_effective_layer_count
                while count > min_layer_count and refined[offset, max_layer_count - count] == backing_index:
                    count -= 1
                print_recipe = tuple(int(value) for value in refined[offset])
                candidate = replace(
                    original, actual_layer_count=count,
                    matched_srgb=tuple(int(value) for value in rgb[offset]),
                    actual_recipe_bottom_to_top=print_recipe[-count:],
                    print_recipe_bottom_to_top=print_recipe, delta_e00=float(errors[offset]),
                )
            if frontier and frontier[-1].delta_e00 < candidate.delta_e00:
                candidate = replace(frontier[-1], max_effective_layer_count=original.max_effective_layer_count)
            frontier.append(candidate)
            offset += 1
        best = frontier[-1]
        # Additional candidates must not make tolerance-based selection worse
        # than the previously selected color.
        threshold = min(best.delta_e00 + tolerance, match.selected.delta_e00)
        selected = next(option for option in frontier if option.delta_e00 <= threshold + 1e-12)
        result.append(replace(
            match, selected=selected, best_range=best,
            delta_e00_sacrifice=max(0.0, selected.delta_e00 - best.delta_e00),
            layer_cap_options=tuple(frontier),
        ))
    return tuple(result)


def refine_fixed_material_matches(
    targets: np.ndarray,
    matched_srgb: np.ndarray,
    recipes: np.ndarray,
    delta_e76: np.ndarray,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    *,
    hue_weight: float = 0.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Improve fixed matches without replacing an already exact stored match.

    Keep the cache's existing CIE76 return contract, while accepting only
    strict CIEDE2000 improvements over its actual displayed baseline color.
    """
    rgb = np.asarray(matched_srgb, dtype=np.uint8).copy()
    result_recipes = np.asarray(recipes, dtype=np.int32).copy()
    errors76 = np.asarray(delta_e76, dtype=np.float64).copy()
    if targets.shape[0] == 0:
        return rgb, result_recipes, errors76
    target_lab = rgb_to_lab(targets)
    baseline_lab = rgb_to_lab(rgb)
    baseline_errors = delta_e_2000(target_lab, baseline_lab)
    active = np.flatnonzero(baseline_errors > 1e-9)
    if not active.size:
        return rgb, result_recipes, errors76
    refined_rgb, refined_recipes, refined_errors = refine_material_recipes(
        targets[active], result_recipes[active], materials, layer_height_mm,
        substrate, hue_weight=hue_weight,
    )
    better = refined_errors < baseline_errors[active] - 1e-9
    if hue_weight > 0:
        better &= _hue_distance(target_lab[active], rgb_to_lab(refined_rgb), hue_weight) <= _hue_distance(
            target_lab[active], baseline_lab[active], hue_weight,
        ) + 1e-9
    accepted = active[better]
    rgb[accepted] = refined_rgb[better]
    result_recipes[accepted] = refined_recipes[better]
    errors76[accepted] = np.linalg.norm(rgb_to_lab(rgb[accepted]) - target_lab[accepted], axis=1) if accepted.size else np.zeros(0)
    return rgb, result_recipes, errors76
