"""Behavioral checks for forward-verified perceptual material refinement."""

from __future__ import annotations

import numpy as np
import pytest

from core.colorchecker.color_metrics import delta_e_2000
from core.material_color_solver import MaterialParams, forward_batch_model, linear_to_srgb_uint8, rgb_to_lab
from core.material_dynamic_solver import DynamicMaterialColorMatch, DynamicMaterialLayerOption
from core.material_recipe_refinement import refine_dynamic_material_matches, refine_fixed_material_matches, refine_material_recipes, _hue_distance


def _palette() -> list[MaterialParams]:
    return [MaterialParams(
        name=str(index), directory_name=str(index), E=np.asarray(color),
        k=np.asarray(k), C0_white=np.ones(3),
        # Deliberately misleading display colors must not drive the search.
        estimated_rgb=np.zeros(3, dtype=np.uint8),
    ) for index, (color, k) in enumerate([
        ((0.95, 0.95, 0.95), (0.5, 0.5, 0.5)),
        ((0.7, 0.03, 0.05), (4.0, 3.0, 3.5)),
        ((0.03, 0.1, 0.7), (3.0, 4.0, 3.5)),
        ((0.1, 0.65, 0.04), (3.5, 3.0, 4.0)),
    ])]


def _predict(recipes, materials, substrate="white"):
    return linear_to_srgb_uint8(forward_batch_model(
        np.asarray(recipes), materials, 0.08, np.full(3, float(substrate == "white")),
    ))


@pytest.mark.parametrize("substrate", ["white", "black"])
def test_refinement_improves_known_reachable_targets_and_preserves_optics(substrate):
    materials = _palette()
    originals = [(m.E.copy(), m.k.copy(), m.C0_white.copy()) for m in materials]
    expected = np.asarray([[0, 0, 1, 1, 2], [0, 0, 0, 3, 3], [2, 2, 2, 1, 1]])
    targets = _predict(expected, materials, substrate)
    baseline = np.zeros((3, 5), dtype=np.int32)
    before = delta_e_2000(rgb_to_lab(targets), rgb_to_lab(_predict(baseline, materials, substrate)))
    rgb, recipes, errors = refine_material_recipes(targets, baseline, materials, 0.08, substrate)
    assert np.all(errors <= before + 1e-12)
    assert np.any(errors < before - 1.0)
    np.testing.assert_array_equal(rgb, _predict(recipes, materials, substrate))
    np.testing.assert_allclose(errors, delta_e_2000(rgb_to_lab(targets), rgb_to_lab(rgb)), atol=1e-12)
    np.testing.assert_array_equal(baseline, 0)
    for material, original in zip(materials, originals):
        for value, saved in zip((material.E, material.k, material.C0_white), original):
            np.testing.assert_array_equal(value, saved)


def test_refinement_locks_colored_backing_and_rebinds_material_identity():
    materials = _palette()
    baseline = np.asarray([[2, 2, 0, 0, 0, 0], [1, 1, 1, 0, 0, 0]])
    targets = _predict([[2, 2, 3, 3, 3, 3], [1, 1, 1, 2, 2, 2]], materials)
    rgb, recipes, errors = refine_material_recipes(targets, baseline, materials, 0.08, locked_prefix_layers=np.asarray([2, 3]))
    np.testing.assert_array_equal(recipes[0, :2], baseline[0, :2])
    np.testing.assert_array_equal(recipes[1, :3], baseline[1, :3])
    permutation = np.asarray([2, 0, 3, 1])
    inverse = np.argsort(permutation)
    other_rgb, other_recipes, other_errors = refine_material_recipes(
        targets, inverse[baseline], [materials[i] for i in permutation], 0.08,
        locked_prefix_layers=np.asarray([2, 3]),
    )
    np.testing.assert_array_equal(other_rgb, rgb)
    np.testing.assert_array_equal(permutation[other_recipes], recipes)
    np.testing.assert_allclose(other_errors, errors)


def test_exact_matches_and_fully_locked_recipes_are_preserved():
    materials = _palette()
    baseline = np.asarray([[0, 1, 2, 3, 0], [3, 3, 3, 3, 3]])
    targets = _predict(baseline, materials)
    targets[1] = [0, 0, 0]
    rgb, recipes, _ = refine_material_recipes(targets, baseline, materials, 0.08, locked_prefix_layers=np.asarray([0, 5]))
    np.testing.assert_array_equal(recipes, baseline)
    np.testing.assert_array_equal(rgb, _predict(baseline, materials))


def test_requested_hue_protection_does_not_regress():
    materials = _palette()
    rng = np.random.default_rng(812)
    baseline = rng.integers(0, 4, (24, 8))
    targets = rng.integers(0, 256, (24, 3), dtype=np.uint8)
    before = _predict(baseline, materials)
    rgb, _, errors = refine_material_recipes(targets, baseline, materials, 0.08, hue_weight=0.8)
    target_lab = rgb_to_lab(targets)
    assert np.all(_hue_distance(target_lab, rgb_to_lab(rgb), 0.8) <= _hue_distance(target_lab, rgb_to_lab(before), 0.8) + 1e-9)
    assert np.all(errors <= delta_e_2000(target_lab, rgb_to_lab(before)) + 1e-9)


def test_dynamic_refinement_preserves_padding_frontier_and_tolerance():
    materials = _palette()
    target = _predict([[0, 0, 0, 1, 1, 2]], materials)[0]
    target_lab = rgb_to_lab(target.reshape(1, 3))
    options = []
    for cap in (5, 6):
        recipe = (0,) * 6
        rgb = _predict([recipe], materials)[0]
        error = float(delta_e_2000(target_lab, rgb_to_lab(rgb.reshape(1, 3)))[0])
        options.append(DynamicMaterialLayerOption(cap, 5, tuple(rgb), recipe[-5:], recipe, error))
    match = DynamicMaterialColorMatch(tuple(target), options[0], options[-1], options[-1].delta_e00, 0.0, tuple(options))
    refined, = refine_dynamic_material_matches([match], materials, 0.08, "white", 5, 6, 0, 0.5)
    assert refined.selected.delta_e00 <= match.selected.delta_e00
    assert refined.selected.delta_e00 <= refined.best_range.delta_e00 + 0.5 + 1e-12
    values = [option.delta_e00 for option in refined.layer_cap_options]
    assert values == sorted(values, reverse=True)
    for option in refined.layer_cap_options:
        padding = 6 - option.actual_layer_count
        assert option.print_recipe_bottom_to_top[:padding] == (0,) * padding
        assert option.print_recipe_bottom_to_top[padding:] == option.actual_recipe_bottom_to_top
        np.testing.assert_array_equal(_predict([option.print_recipe_bottom_to_top], materials)[0], option.matched_srgb)


def test_empty_batch_and_invalid_palette_indices():
    rgb, recipes, errors = refine_material_recipes(np.zeros((0, 3), dtype=np.uint8), np.zeros((0, 5), dtype=np.int32), _palette(), 0.08)
    assert rgb.shape == (0, 3) and recipes.shape == (0, 5) and errors.shape == (0,)
    with pytest.raises(ValueError, match="outside the palette"):
        refine_material_recipes(np.zeros((1, 3), dtype=np.uint8), np.full((1, 5), -1), _palette(), 0.08)


def test_cached_results_are_isolated_and_optical_parameter_changes_invalidate():
    materials = _palette()
    baseline = np.zeros((1, 6), dtype=np.int32)
    target = np.asarray([[145, 90, 155]], dtype=np.uint8)
    first = refine_material_recipes(target, baseline, materials, 0.08)
    expected = tuple(array.copy() for array in first)
    first[0][:] = 0
    first[1][:] = 3
    first[2][:] = -100
    repeated = refine_material_recipes(target, baseline, materials, 0.08)
    for actual, saved in zip(repeated, expected):
        np.testing.assert_array_equal(actual, saved)
    materials[1].E[:] = (0.1, 0.5, 0.1)
    changed = refine_material_recipes(target, baseline, materials, 0.08)
    np.testing.assert_array_equal(changed[0], _predict(changed[1], materials))
    np.testing.assert_allclose(changed[2], delta_e_2000(rgb_to_lab(target), rgb_to_lab(changed[0])))


def test_fixed_matches_preserve_cie76_diagnostics_and_improve_delta_e00():
    materials = _palette()
    rng = np.random.default_rng(912)
    targets = rng.integers(0, 256, (48, 3), dtype=np.uint8)
    recipes = rng.integers(0, 4, (48, 7), dtype=np.int32)
    baseline_rgb = _predict(recipes, materials)
    target_lab = rgb_to_lab(targets)
    baseline_errors = np.linalg.norm(rgb_to_lab(baseline_rgb) - target_lab, axis=1)
    rgb, result_recipes, errors = refine_fixed_material_matches(
        targets, baseline_rgb, recipes, baseline_errors, materials, 0.08, "white",
    )
    np.testing.assert_array_equal(rgb, _predict(result_recipes, materials))
    np.testing.assert_allclose(errors, np.linalg.norm(rgb_to_lab(rgb) - target_lab, axis=1))
    assert np.all(delta_e_2000(target_lab, rgb_to_lab(rgb)) <= delta_e_2000(target_lab, rgb_to_lab(baseline_rgb)) + 1e-12)
