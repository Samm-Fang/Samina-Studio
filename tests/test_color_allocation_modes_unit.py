"""Unit tests for Step 3 P06 Dual Color Allocation Modes & Diagnostics.

Covers:
1. Strict 4-color concept separation & 3-budget separation in core + preview payload.
2. Per-pixel AA down-weighting (never mutating ``mask_solid``) & SVG small-region retention.
3. Explicit local constraint precedence (later overrides earlier on overlaps) & conflict reporting.
4. Identical-filament, identical-budget comparisons of ``detail_hue_priority`` vs
   ``gradient_priority`` across:
   (a) Character scene (large orange-red hair gradient + skin + <0.8% blue eyes + black outline)
   (b) Pure grayscale continuous gradient (inversions == 0 & lower tonal step variance)
   (c) Rainbow gradient + small icons/lines + semi-transparent AA edges
   (d) Impossible budget (6 salient regions with color_budget=3)
   (e) Cross-pipeline integration: Classic LUT, Fixed Material Archive, Dynamic
       Material Archive, and Native SVG.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from api.preview_response_payload import build_preview_response_palette
from config import ModelingMode
from core.color_allocation import (
    ColorAllocationMode,
    LocalColorConstraint,
    allocate_colors,
    compute_aa_pixel_weights,
)
from core.colorchecker.color_metrics import delta_e_2000
from core.image_processing import LuminaImageProcessor
from core.material_color_solver import (
    DEFAULT_LAYER_HEIGHT_MM,
    MaterialParams,
    forward_batch_model,
    linear_to_srgb_uint8,
    rgb_to_lab,
)
from core.pipeline.p03_core_processing import (
    _run_material_archive_branch,
    _snap_svg_to_fill_palette,
    run as p03_run,
)
from core.vector_engine import VectorProcessor
from core.vector_matchers import MaterialVectorMatcher
from scripts.benchmark_color_allocation_modes import (
    build_forward_verified_gamut,
    build_synthetic_materials,
    make_character_scene,
    make_grayscale_gradient_scene,
    make_impossible_budget_scene,
    make_rainbow_icons_aa_scene,
)


@pytest.fixture(scope="module")
def synthetic_gamut() -> tuple[list[MaterialParams], np.ndarray, np.ndarray]:
    materials = build_synthetic_materials()
    cand_rgb, cand_recipes = build_forward_verified_gamut(materials, layer_count=5)
    return materials, cand_rgb, cand_recipes


class _ExactGamutSolverCache:
    """Forward-verified exact lookup stub over the synthetic Beer-Lambert gamut."""

    def __init__(self, cand_rgb: np.ndarray, cand_recipes_t2b: np.ndarray):
        self.layer_count = int(cand_recipes_t2b.shape[1])
        self.mode = "exact_test"
        self.valid_cell_count = int(cand_rgb.shape[0])
        self.metadata = {"mean_delta_e": 0.0, "max_delta_e": 0.0}
        self._cand_rgb = cand_rgb
        self._cand_labs = rgb_to_lab(cand_rgb)
        self._cand_b2t = np.ascontiguousarray(cand_recipes_t2b[:, ::-1])

    def lookup(self, unique_colors: np.ndarray, _materials, *, hue_weight: float = 0.0, **_kw):
        del hue_weight
        t_labs = rgb_to_lab(unique_colors)
        n = unique_colors.shape[0]
        out_rgb = np.zeros((n, 3), dtype=np.uint8)
        out_rec = np.zeros((n, self.layer_count), dtype=np.int32)
        out_de = np.zeros((n,), dtype=np.float64)
        for i in range(n):
            des = delta_e_2000(
                np.broadcast_to(t_labs[i], self._cand_labs.shape),
                self._cand_labs,
            )
            best = int(np.argmin(des))
            out_rgb[i] = self._cand_rgb[best]
            out_rec[i] = self._cand_b2t[best]
            out_de[i] = float(des[best])
        return out_rgb, out_rec, out_de


def _write_rgba_png(path: Path, rgb: np.ndarray, alpha: np.ndarray | None = None) -> Path:
    h, w = rgb.shape[:2]
    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = rgb
    rgba[:, :, 3] = 255 if alpha is None else alpha
    Image.fromarray(rgba, mode="RGBA").save(path)
    return path


def _write_synthetic_4color_lut(path: Path, cand_rgb: np.ndarray) -> Path:
    """Write a valid 1024-entry 4-Color LUT .npy file from our synthetic gamut."""
    n = 1024
    idx = np.linspace(0, len(cand_rgb) - 1, n).round().astype(np.int32)
    lut_arr = cand_rgb[idx].astype(np.uint8)
    np.save(path, lut_arr)
    return path


# ---------------------------------------------------------------------------
# (a) Character Scene: Detail/Hue-Coverage Priority vs Gradient Priority
# ---------------------------------------------------------------------------


def test_character_scene_detail_preserves_small_blue_eyes_while_gradient_favors_hair(
    synthetic_gamut,
) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    scene = make_character_scene(size=128)
    assert scene["eye_area_ratio"] < 0.008

    u_cols = np.unique(scene["rgb"][scene["mask_solid"]].reshape(-1, 3), axis=0)
    outline_mask = ~(scene["hair_mask"] | scene["skin_mask"] | scene["eye_mask"])

    for budget in (4, 6):
        res_detail = allocate_colors(
            quantized_image=scene["rgb"],
            mask_solid=scene["mask_solid"],
            unique_colors=u_cols,
            candidate_rgb=cand_rgb,
            candidate_recipes_top_to_bottom=cand_recipes,
            source_rgb=scene["rgb"],
            alpha_arr=scene["alpha"],
            mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
            quantize_colors=len(u_cols),
            color_budget=budget,
            filament_slot_count=len(materials),
        )
        res_grad = allocate_colors(
            quantized_image=scene["rgb"],
            mask_solid=scene["mask_solid"],
            unique_colors=u_cols,
            candidate_rgb=cand_rgb,
            candidate_recipes_top_to_bottom=cand_recipes,
            source_rgb=scene["rgb"],
            alpha_arr=scene["alpha"],
            mode=ColorAllocationMode.GRADIENT_PRIORITY,
            quantize_colors=len(u_cols),
            color_budget=budget,
            filament_slot_count=len(materials),
        )

        # Invariant: distinct_output_recipes <= color_budget
        assert res_detail.diagnostics.distinct_output_recipes <= budget
        assert res_grad.diagnostics.distinct_output_recipes <= budget

        # Detail mode keeps small (<0.8%) blue eyes distinct from hair, skin, and black outline
        eye_pred = np.median(res_detail.matched_rgb[scene["eye_mask"]], axis=0).astype(np.uint8)
        hair_unique = np.unique(res_detail.matched_rgb[scene["hair_mask"]].reshape(-1, 3), axis=0)
        skin_pred = np.median(res_detail.matched_rgb[scene["skin_mask"]], axis=0).astype(np.uint8)
        outline_pred = np.median(res_detail.matched_rgb[outline_mask], axis=0).astype(np.uint8)

        eye_lab = rgb_to_lab(eye_pred.reshape(1, 3))
        hair_labs = rgb_to_lab(hair_unique)
        skin_lab = rgb_to_lab(skin_pred.reshape(1, 3))
        outline_lab = rgb_to_lab(outline_pred.reshape(1, 3))

        min_eye_hair_de00 = float(
            np.min(delta_e_2000(np.broadcast_to(eye_lab, hair_labs.shape), hair_labs))
        )
        eye_skin_de00 = float(delta_e_2000(eye_lab, skin_lab)[0])
        eye_outline_de00 = float(delta_e_2000(eye_lab, outline_lab)[0])

        assert min_eye_hair_de00 >= 12.0
        assert eye_skin_de00 >= 12.0
        assert eye_outline_de00 >= 12.0

        # Gradient mode lowers mean perceptual error across the large hair gradient
        hair_err_detail = float(
            np.mean(
                delta_e_2000(
                    rgb_to_lab(scene["rgb"][scene["hair_mask"]].reshape(-1, 3)),
                    rgb_to_lab(res_detail.matched_rgb[scene["hair_mask"]].reshape(-1, 3)),
                )
            )
        )
        hair_err_grad = float(
            np.mean(
                delta_e_2000(
                    rgb_to_lab(scene["rgb"][scene["hair_mask"]].reshape(-1, 3)),
                    rgb_to_lab(res_grad.matched_rgb[scene["hair_mask"]].reshape(-1, 3)),
                )
            )
        )
        assert hair_err_grad < hair_err_detail
        if budget >= 6:
            grad_hair_steps = int(
                np.unique(res_grad.matched_rgb[scene["hair_mask"]].reshape(-1, 3), axis=0).shape[0]
            )
            assert grad_hair_steps > int(hair_unique.shape[0])


# ---------------------------------------------------------------------------
# (b) Pure Grayscale Continuous Gradient
# ---------------------------------------------------------------------------


def test_grayscale_gradient_monotonicity_and_lower_step_variance(synthetic_gamut) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    scene = make_grayscale_gradient_scene(size=128, bands=10)
    u_cols = np.unique(scene["rgb"][scene["mask_solid"]].reshape(-1, 3), axis=0)

    for budget in (4, 6, 8):
        res_grad = allocate_colors(
            quantized_image=scene["rgb"],
            mask_solid=scene["mask_solid"],
            unique_colors=u_cols,
            candidate_rgb=cand_rgb,
            candidate_recipes_top_to_bottom=cand_recipes,
            source_rgb=scene["rgb"],
            mode=ColorAllocationMode.GRADIENT_PRIORITY,
            quantize_colors=len(u_cols),
            color_budget=budget,
            filament_slot_count=len(materials),
        )
        res_detail = allocate_colors(
            quantized_image=scene["rgb"],
            mask_solid=scene["mask_solid"],
            unique_colors=u_cols,
            candidate_rgb=cand_rgb,
            candidate_recipes_top_to_bottom=cand_recipes,
            source_rgb=scene["rgb"],
            mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
            quantize_colors=len(u_cols),
            color_budget=budget,
            filament_slot_count=len(materials),
        )

        assert res_grad.diagnostics.distinct_output_recipes <= budget
        assert res_grad.diagnostics.quality_metrics["gradient_inversion_count"] == 0
        assert (
            res_grad.diagnostics.quality_metrics["tonal_step_variance"]
            <= res_detail.diagnostics.quality_metrics["tonal_step_variance"] + 1e-6
        )


# ---------------------------------------------------------------------------
# (c) Rainbow Gradient + Small Icons/Lines + Semi-Transparent AA Edges
# ---------------------------------------------------------------------------


def test_aa_downweighting_preserves_mask_solid_and_small_svg_fills(synthetic_gamut) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    scene = make_rainbow_icons_aa_scene(size=128)
    mask_before = scene["mask_solid"].copy()

    w_aa = compute_aa_pixel_weights(scene["rgb"], scene["mask_solid"], alpha_arr=scene["alpha"])
    assert np.array_equal(mask_before, scene["mask_solid"])
    assert np.all(w_aa[~scene["mask_solid"]] == 0.0)
    assert np.all((w_aa[scene["mask_solid"]] > 0.0) & (w_aa[scene["mask_solid"]] <= 1.0))

    # Semi-transparent AA border (rows 4..5, alpha=128) must be down-weighted
    assert float(np.mean(w_aa[4:6, :])) < 0.50
    # Crisp interior icon & white line must stay high-confidence
    assert float(np.mean(w_aa[scene["icon_mask"]])) > 0.90
    assert float(np.mean(w_aa[scene["line_mask"]])) > 0.90

    u_cols = np.unique(scene["rgb"][scene["mask_solid"]].reshape(-1, 3), axis=0)
    res = allocate_colors(
        quantized_image=scene["rgb"],
        mask_solid=scene["mask_solid"],
        unique_colors=u_cols,
        candidate_rgb=cand_rgb,
        candidate_recipes_top_to_bottom=cand_recipes,
        source_rgb=scene["rgb"],
        alpha_arr=scene["alpha"],
        mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
        quantize_colors=len(u_cols),
        color_budget=8,
        filament_slot_count=len(materials),
    )
    assert np.array_equal(mask_before, scene["mask_solid"])
    assert res.diagnostics.quality_metrics["aa_downweighted_pixel_ratio"] > 0.01
    assert res.diagnostics.distinct_output_recipes <= 8

    # Verify _snap_svg_to_fill_palette retains crisp <1% small SVG region (blue eyes)
    char = make_character_scene(size=128)
    # Inject a few 1px AA edge pixels between hair and outline so there are tail noise colors
    svg_rgb = char["rgb"].copy()
    svg_rgb[85, 10:25] = (82, 24, 19)
    snapped = _snap_svg_to_fill_palette(
        rgb_arr=svg_rgb,
        mask_transparent=np.zeros((128, 128), dtype=bool),
        quantize_budget=16,
        coverage_threshold=0.99,
    )
    eye_snapped = np.median(snapped[char["eye_mask"]], axis=0).astype(np.uint8)
    assert tuple(int(c) for c in eye_snapped) == (24, 96, 232)


# ---------------------------------------------------------------------------
# (d) Impossible Budget + Local Constraint Precedence
# ---------------------------------------------------------------------------


def test_impossible_budget_reports_shortage_conflicts_and_hints(synthetic_gamut) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    scene = make_impossible_budget_scene(size=96)
    u_cols = np.unique(scene["rgb"][scene["mask_solid"]].reshape(-1, 3), axis=0)

    res = allocate_colors(
        quantized_image=scene["rgb"],
        mask_solid=scene["mask_solid"],
        unique_colors=u_cols,
        candidate_rgb=cand_rgb,
        candidate_recipes_top_to_bottom=cand_recipes,
        source_rgb=scene["rgb"],
        mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
        quantize_colors=len(u_cols),
        color_budget=3,
        filament_slot_count=len(materials),
    )
    diag = res.diagnostics
    assert diag.distinct_output_recipes <= 3
    assert diag.required_distinct_regions == 6
    assert diag.budget_shortage is True
    assert len(diag.budget_conflict_regions) >= 3
    for conflict in diag.budget_conflict_regions:
        assert conflict["lost_contrast_de00"] > 0.0
        assert conflict["reason"] in {
            "budget_exceeded",
            "gamut_indistinguishable",
            "constraint_exceeds_budget",
        }
        assert len(conflict["bbox_px"]) == 4
        assert conflict["source_hex"].startswith("#")
        assert conflict["merged_into_hex"].startswith("#")
    assert len(diag.remediation_hints) >= 1


def test_local_constraints_later_order_overrides_overlap_and_flags_overflow(
    synthetic_gamut,
) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    rgb = np.full((32, 32, 3), (230, 120, 40), dtype=np.uint8)
    mask_solid = np.ones((32, 32), dtype=bool)
    u_cols = np.unique(rgb.reshape(-1, 3), axis=0)

    mask_a = np.zeros((32, 32), dtype=bool)
    mask_a[4:16, 4:16] = True
    mask_b = np.zeros((32, 32), dtype=bool)
    mask_b[10:22, 10:22] = True  # Overlaps mask_a on [10:16, 10:16]

    constraints = [
        LocalColorConstraint(
            constraint_id="c1",
            application_order=1,
            mask=mask_a,
            target_hex="#1860e8",  # Blue
        ),
        LocalColorConstraint(
            constraint_id="c2",
            application_order=2,
            mask=mask_b,
            target_hex="#141416",  # Black overrides overlap
        ),
    ]
    res = allocate_colors(
        quantized_image=rgb,
        mask_solid=mask_solid,
        unique_colors=u_cols,
        candidate_rgb=cand_rgb,
        candidate_recipes_top_to_bottom=cand_recipes,
        mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
        quantize_colors=8,
        color_budget=3,
        filament_slot_count=len(materials),
        local_constraints=constraints,
    )
    # Overlap pixel [12, 12] must match Black (c2), while non-overlap [6, 6] stays Blue (c1)
    overlap_rgb = res.matched_rgb[12, 12]
    only_a_rgb = res.matched_rgb[6, 6]
    assert float(delta_e_2000(rgb_to_lab(overlap_rgb.reshape(1, 3)), rgb_to_lab(only_a_rgb.reshape(1, 3)))[0]) >= 15.0
    assert int(overlap_rgb[2]) < int(only_a_rgb[2])

    # Overflow case: 2 distinct constrained regions with color_budget=1
    res_overflow = allocate_colors(
        quantized_image=rgb,
        mask_solid=mask_solid,
        unique_colors=u_cols,
        candidate_rgb=cand_rgb,
        candidate_recipes_top_to_bottom=cand_recipes,
        mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
        quantize_colors=8,
        color_budget=1,
        filament_slot_count=len(materials),
        local_constraints=constraints,
    )
    assert res_overflow.diagnostics.distinct_output_recipes == 1
    assert res_overflow.diagnostics.budget_shortage is True
    assert any(
        c["reason"] == "constraint_exceeds_budget"
        for c in res_overflow.diagnostics.budget_conflict_regions
    )


@pytest.mark.parametrize("mode", list(ColorAllocationMode))
def test_shared_local_recipe_consumes_one_slot(mode: ColorAllocationMode) -> None:
    rgb = np.full((8, 8, 3), (20, 80, 220), dtype=np.uint8)
    first = np.zeros((8, 8), dtype=bool)
    first[:, :3] = True
    second = np.zeros((8, 8), dtype=bool)
    second[:, 5:] = True
    result = allocate_colors(
        rgb, np.ones((8, 8), dtype=bool), np.array([[20, 80, 220]], dtype=np.uint8),
        np.array([[20, 80, 220], [240, 120, 10]], dtype=np.uint8),
        np.array([[0], [1]], dtype=np.int32),
        mode=mode, color_budget=1,
        local_constraints=[
            LocalColorConstraint("a", 1, mask=first, target_hex="#1450DC"),
            LocalColorConstraint("b", 2, mask=second, target_hex="#1450DC"),
        ],
    )
    assert result.diagnostics.distinct_output_recipes == 1
    assert result.diagnostics.required_distinct_regions == 1
    assert result.diagnostics.budget_shortage is False


@pytest.mark.parametrize("mode", list(ColorAllocationMode))
def test_mask_and_color_constraints_share_the_same_application_order(mode: ColorAllocationMode) -> None:
    rgb = np.full((8, 8, 3), (20, 80, 220), dtype=np.uint8)
    mask = np.zeros((8, 8), dtype=bool)
    mask[:4, :4] = True
    gamut = np.array([[20, 80, 220], [220, 40, 30], [30, 180, 30]], dtype=np.uint8)
    result = allocate_colors(
        rgb, np.ones((8, 8), dtype=bool), gamut[:1], gamut, np.arange(3).reshape(-1, 1),
        mode=mode, color_budget=2,
        local_constraints=[
            LocalColorConstraint("early", 1, mask=mask, target_hex="#DC281E"),
            LocalColorConstraint("whole-color", 2, source_hex="#1450DC", target_hex="#1EB41E"),
            LocalColorConstraint("recipe", 3, mask=mask, explicit_recipe_top_to_bottom=[0]),
        ],
    )
    assert result.matched_rgb[1, 1].tolist() == [20, 80, 220]
    assert result.matched_rgb[7, 7].tolist() == [30, 180, 30]
    by_recipe = {tuple(entry["recipe_top_to_bottom"]): entry for entry in result.diagnostics.palette_entries}
    assert by_recipe[(0,)]["target_hex"].upper() == "#1450DC"
    assert by_recipe[(2,)]["target_hex"].upper() == "#1EB41E"


def test_invalid_local_recipe_does_not_truncate_to_available_stack() -> None:
    gamut = np.array([[20, 80, 220]], dtype=np.uint8)
    rgb = np.full((8, 8, 3), tuple(gamut[0]), dtype=np.uint8)
    with pytest.raises(ValueError, match="Local recipe is unavailable"):
        allocate_colors(
            rgb, np.ones((8, 8), dtype=bool), gamut, gamut, np.array([[0]]),
            local_constraints=[{
                "source_hex": "#1450DC",
                "recipe_top_to_bottom": np.array([0, 0]),
            }],
        )


# ---------------------------------------------------------------------------
# Task 2: Preview Response Palette 4-Color Concept Enrichment
# ---------------------------------------------------------------------------


def test_build_preview_response_palette_separates_four_concepts_and_preserves_legacy_keys(
    synthetic_gamut,
) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    scene = make_impossible_budget_scene(size=48)
    u_cols = np.unique(scene["rgb"].reshape(-1, 3), axis=0)
    res = allocate_colors(
        quantized_image=scene["rgb"],
        mask_solid=scene["mask_solid"],
        unique_colors=u_cols,
        candidate_rgb=cand_rgb,
        candidate_recipes_top_to_bottom=cand_recipes,
        mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
        quantize_colors=6,
        color_budget=3,
        filament_slot_count=len(materials),
    )

    from core.pipeline.pipeline_utils import extract_color_palette

    cache_data = {
        "matched_rgb": res.matched_rgb,
        "quantized_image": res.quantized_image,
        "original_quantized_image": scene["rgb"],
        "mask_solid": scene["mask_solid"],
        "material_matrix": res.material_matrix,
        "color_allocation_diagnostics": res.diagnostics.to_dict(),
    }
    cache_data["color_palette"] = extract_color_palette(cache_data)

    payload_palette = build_preview_response_palette(cache_data)
    assert 1 <= len(payload_palette) <= 3
    total_collapsed = 0
    for item in payload_palette:
        # Backward-compatible keys
        assert "quantized_hex" in item
        assert "matched_hex" in item
        assert "pixel_count" in item
        assert "percentage" in item
        # New 4-color concept separation keys
        assert item["source_hex"].startswith("#")
        assert item["target_hex"].startswith("#")
        assert item["predicted_hex"] == item["matched_hex"]
        assert isinstance(item["delta_e00"], float) and item["delta_e00"] >= 0.0
        assert item["recipe_id"].startswith("r:")
        assert isinstance(item["recipe_top_to_bottom"], list) and len(item["recipe_top_to_bottom"]) == 5
        assert isinstance(item["is_local_constrained"], bool)
        assert isinstance(item["collapsed_source_count"], int) and item["collapsed_source_count"] >= 1
        total_collapsed += item["collapsed_source_count"]
    assert total_collapsed >= 6


# ---------------------------------------------------------------------------
# (e) Cross-Pipeline Verification: Classic LUT, Fixed Material, Dynamic Material, Native SVG
# ---------------------------------------------------------------------------


def test_cross_pipeline_classic_lut_p03(tmp_path: Path, synthetic_gamut) -> None:
    _materials, cand_rgb, _cand_recipes = synthetic_gamut
    lut_path = _write_synthetic_4color_lut(tmp_path / "test_lut.npy", cand_rgb)
    char = make_character_scene(size=64)
    img_path = _write_rgba_png(tmp_path / "char.png", char["rgb"], char["alpha"])

    proc = LuminaImageProcessor(
        str(lut_path),
        "4-Color (RYBW)",
        color_allocation_mode="detail_hue_priority",
        color_budget=4,
    )
    proc.enable_cleanup = False
    res = proc.process_image(
        str(img_path),
        target_width_mm=6.4,
        modeling_mode=ModelingMode.HIGH_FIDELITY,
        quantize_colors=16,
    )
    diag = res["color_allocation_diagnostics"]
    assert diag is not None
    assert diag["mode"] == "detail_hue_priority"
    assert diag["color_budget"] == 4
    assert diag["distinct_output_recipes"] <= 4
    assert "color_allocation_diagnostics" in proc.last_match_info

    # Also verify via p03_core_processing.run
    ctx = {
        "actual_lut_path": str(lut_path),
        "color_mode": "4-Color (RYBW)",
        "image_path": str(img_path),
        "target_width_mm": 6.4,
        "modeling_mode": ModelingMode.HIGH_FIDELITY,
        "quantize_colors": 16,
        "enable_cleanup": False,
        "color_allocation_mode": "gradient_priority",
        "color_budget": 4,
    }
    out_ctx = p03_run(ctx)
    assert out_ctx["color_allocation_diagnostics"]["mode"] == "gradient_priority"
    assert out_ctx["color_allocation_diagnostics"]["distinct_output_recipes"] <= 4
    assert (
        out_ctx["preview_cache"]["color_allocation_diagnostics"]["mode"]
        == "gradient_priority"
    )


def test_cross_pipeline_fixed_and_dynamic_material_archive(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    synthetic_gamut,
) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    char = make_character_scene(size=48)
    img_path = _write_rgba_png(tmp_path / "char_mat.png", char["rgb"], char["alpha"])

    # 1. Fixed Material Archive via P03
    exact_cache = _ExactGamutSolverCache(cand_rgb, cand_recipes)
    import core.material_lut_provider as provider

    monkeypatch.setattr(provider, "load_solver_cache", lambda *a, **kw: (exact_cache, 64))

    ctx_fixed = {
        "image_path": str(img_path),
        "target_width_mm": 4.8,
        "modeling_mode": ModelingMode.PIXEL,
        "quantize_colors": 16,
        "_material_params": materials,
        "color_layers": 5,
        "layer_height_mm": DEFAULT_LAYER_HEIGHT_MM,
        "material_substrate": "white",
        "material_source": "material_archive",
        "enable_cleanup": False,
        "color_allocation_mode": "detail_hue_priority",
        "color_budget": 4,
    }
    res_fixed = _run_material_archive_branch(ctx_fixed)
    assert "error" not in res_fixed
    diag_fixed = res_fixed["color_allocation_diagnostics"]
    assert diag_fixed["mode"] == "detail_hue_priority"
    assert diag_fixed["distinct_output_recipes"] <= 4
    assert res_fixed["preview_cache"]["color_allocation_diagnostics"] == diag_fixed

    # 2. Dynamic Material Archive via P03 (small 3-material palette for fast exact solve)
    dyn_materials = materials[:3]  # White, Red, Yellow (3^5=243 fast exact catalog)
    ctx_dyn = {
        "image_path": str(img_path),
        "target_width_mm": 4.8,
        "modeling_mode": ModelingMode.PIXEL,
        "quantize_colors": 12,
        "_material_params": dyn_materials,
        "color_layers": 5,
        "layer_height_mm": DEFAULT_LAYER_HEIGHT_MM,
        "material_substrate": "white",
        "material_source": "material_archive",
        "material_dynamic_layer_count_enabled": True,
        "material_min_layer_count": 5,
        "material_max_layer_count": 5,
        "material_backing_material_index": 0,
        "enable_cleanup": False,
        "color_allocation_mode": "gradient_priority",
        "color_budget": 4,
    }
    res_dyn = _run_material_archive_branch(ctx_dyn)
    assert "error" not in res_dyn
    diag_dyn = res_dyn["color_allocation_diagnostics"]
    assert diag_dyn["mode"] == "gradient_priority"
    assert diag_dyn["distinct_output_recipes"] <= 4
    assert diag_dyn["quality_metrics"]["gradient_inversion_count"] == 0


def test_cross_pipeline_native_svg_material_and_lut(
    tmp_path: Path,
    synthetic_gamut,
) -> None:
    materials, cand_rgb, cand_recipes = synthetic_gamut
    svg_path = tmp_path / "character.svg"
    svg_path.write_text(
        "\n".join(
            [
                '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">',
                '  <rect x="0" y="0" width="100" height="12" fill="#911c10"/>',
                '  <rect x="0" y="12" width="100" height="12" fill="#ac2e14"/>',
                '  <rect x="0" y="24" width="100" height="12" fill="#c64418"/>',
                '  <rect x="0" y="36" width="100" height="12" fill="#dc5e1c"/>',
                '  <rect x="0" y="48" width="100" height="11" fill="#ec7c26"/>',
                '  <rect x="0" y="59" width="100" height="11" fill="#f69e38"/>',
                '  <rect x="0" y="70" width="100" height="30" fill="#eeccae"/>',
                '  <rect x="0" y="67" width="100" height="6" fill="#141416"/>',
                '  <rect x="30" y="80" width="5" height="6" fill="#1860e8"/>',
                '  <rect x="65" y="80" width="5" height="6" fill="#1860e8"/>',
                "</svg>",
            ]
        ),
        encoding="utf-8",
    )

    slot_names = [m.name for m in materials]
    preview_colors = {i: (*m.estimated_rgb.tolist(), 255) for i, m in enumerate(materials)}
    color_conf = {
        "name": "TestMat",
        "slots": slot_names,
        "preview": preview_colors,
        "map": {n: i for i, n in enumerate(slot_names)},
    }
    cache = _ExactGamutSolverCache(cand_rgb, cand_recipes)

    # MaterialVectorMatcher + VectorProcessor (detail vs gradient under budget=4)
    matcher_detail = MaterialVectorMatcher(
        materials=materials,
        layer_count=5,
        layer_height_mm=0.08,
        substrate="white",
        slot_names=slot_names,
        preview_colors=preview_colors,
        color_conf=color_conf,
        solver_cache=cache,
        actual_grid_resolution=64,
        color_allocation_mode="detail_hue_priority",
        color_budget=4,
    )
    vp_detail = VectorProcessor.from_img_processor(matcher_detail, "Material Archive")
    analysis_detail = vp_detail.analyze_svg(str(svg_path), target_width_mm=50.0)
    assert analysis_detail.color_allocation_diagnostics is not None
    assert analysis_detail.color_allocation_diagnostics["distinct_output_recipes"] <= 4

    eye_matches = [
        s["matched_rgb"] for s in analysis_detail.matched_shapes if tuple(s["color"]) == (24, 96, 232)
    ]
    hair_matches = [
        s["matched_rgb"]
        for s in analysis_detail.matched_shapes
        if tuple(s["color"]) in {(145, 28, 16), (172, 46, 20), (198, 68, 24), (220, 94, 28), (236, 124, 38), (246, 158, 56)}
    ]
    eye_lab = rgb_to_lab(np.asarray([eye_matches[0]], dtype=np.uint8))
    hair_labs = rgb_to_lab(np.asarray(hair_matches, dtype=np.uint8))
    assert float(np.min(delta_e_2000(np.broadcast_to(eye_lab, hair_labs.shape), hair_labs))) >= 12.0

    # LUT-backed VectorProcessor with color_budget=4
    lut_path = _write_synthetic_4color_lut(tmp_path / "vec_lut.npy", cand_rgb)
    vp_lut = VectorProcessor(
        str(lut_path),
        "4-Color (RYBW)",
        color_allocation_mode="gradient_priority",
        color_budget=4,
    )
    analysis_lut = vp_lut.analyze_svg(str(svg_path), target_width_mm=50.0)
    assert analysis_lut.color_allocation_diagnostics is not None
    assert analysis_lut.color_allocation_diagnostics["mode"] == "gradient_priority"
    assert analysis_lut.color_allocation_diagnostics["distinct_output_recipes"] <= 4
    preview_cache = VectorProcessor.build_preview_cache(analysis_lut)
    assert preview_cache["color_allocation_diagnostics"] == analysis_lut.color_allocation_diagnostics


def test_high_fidelity_process_image_transparent_white_background_no_index_error(
    tmp_path: Path,
    synthetic_gamut,
) -> None:
    _materials, cand_rgb, _cand_recipes = synthetic_gamut
    lut_path = _write_synthetic_4color_lut(tmp_path / "test_lut.npy", cand_rgb)

    size = 64
    rgb = np.full((size, size, 3), (255, 255, 255), dtype=np.uint8)
    alpha = np.zeros((size, size), dtype=np.uint8)
    rgb[16:48, 16:48] = (40, 80, 180)
    alpha[16:48, 16:48] = 255
    img_path = _write_rgba_png(tmp_path / "transparent_white_bg.png", rgb, alpha)

    proc = LuminaImageProcessor(
        str(lut_path),
        "4-Color (RYBW)",
        color_allocation_mode="detail_hue_priority",
        color_budget=4,
    )
    proc.enable_cleanup = False
    res = proc.process_image(
        str(img_path),
        target_width_mm=6.4,
        modeling_mode=ModelingMode.HIGH_FIDELITY,
        quantize_colors=8,
    )

    mask_solid = res["mask_solid"]
    material_matrix = res["material_matrix"]
    assert mask_solid.shape == (size, size)
    assert np.all(~mask_solid[alpha == 0])
    assert np.all(mask_solid[alpha == 255])
    assert np.all(material_matrix[~mask_solid] == -1)
    assert np.all(material_matrix[mask_solid] >= 0)
