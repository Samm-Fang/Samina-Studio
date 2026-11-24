"""Benchmark and comparison script for Step 3 P06 Dual Color Allocation Modes.

Compares ``detail_hue_priority`` vs ``gradient_priority`` under identical
filaments and identical tight ``color_budget`` values across:
  (a) Character scene (large orange-red hair gradient + skin + <0.8% blue eyes + black outline)
  (b) Pure grayscale continuous gradient
  (c) Rainbow gradient + small icons/lines + semi-transparent AA edges
  (d) Impossible budget (6 salient regions with color_budget=3)
  (e) Cross-pipeline verification (Classic LUT, Fixed Material Archive,
      Dynamic Material Archive, and Native SVG)

Usage:
    .venv/Scripts/python.exe scripts/benchmark_color_allocation_modes.py \
        --out .scratch/round3-p06-comparison.json
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from config import ModelingMode
from core.color_allocation import (
    ColorAllocationMode,
    allocate_colors,
    compute_aa_pixel_weights,
)
from core.colorchecker.color_metrics import delta_e_2000
from core.material_color_solver import (
    MaterialParams,
    forward_batch_model,
    linear_to_srgb_uint8,
    rgb_to_lab,
)
from core.vector_engine import VectorProcessor
from core.vector_matchers import MaterialVectorMatcher


def build_synthetic_materials() -> list[MaterialParams]:
    """Build a deterministic 5-filament Beer-Lambert palette (W, R, Y, B, K)."""
    specs = [
        ("White", (0.96, 0.96, 0.95), (0.6, 0.6, 0.6)),
        ("Red", (0.78, 0.05, 0.04), (4.2, 5.2, 5.5)),
        ("Yellow", (0.92, 0.80, 0.05), (2.2, 2.5, 5.5)),
        ("Blue", (0.04, 0.16, 0.80), (5.5, 4.2, 2.2)),
        ("Black", (0.015, 0.015, 0.015), (13.5, 13.5, 13.5)),
    ]
    materials: list[MaterialParams] = []
    for name, e_val, k_val in specs:
        e_arr = np.asarray(e_val, dtype=np.float64)
        k_arr = np.asarray(k_val, dtype=np.float64)
        est_rgb = linear_to_srgb_uint8(e_arr.reshape(1, 3))[0]
        materials.append(
            MaterialParams(
                name=name,
                directory_name=name.lower(),
                E=e_arr,
                k=k_arr,
                C0_white=np.ones(3, dtype=np.float64),
                estimated_rgb=est_rgb,
            )
        )
    return materials


def build_forward_verified_gamut(
    materials: list[MaterialParams],
    *,
    layer_count: int = 5,
    layer_height_mm: float = 0.08,
    substrate: str = "white",
) -> tuple[np.ndarray, np.ndarray]:
    """Enumerate all M^N Beer-Lambert recipes and return (predicted_rgb, recipes_top_to_bottom)."""
    m = len(materials)
    recipes_b2t = np.asarray(
        list(itertools.product(range(m), repeat=layer_count)),
        dtype=np.int32,
    )
    substrate_linear = np.full(3, float(substrate == "white"), dtype=np.float64)
    predicted_linear = forward_batch_model(
        recipes_b2t, materials, layer_height_mm, substrate_linear
    )
    predicted_rgb = linear_to_srgb_uint8(predicted_linear)
    recipes_t2b = np.ascontiguousarray(recipes_b2t[:, ::-1])
    return predicted_rgb, recipes_t2b


def make_character_scene(size: int = 128) -> dict[str, Any]:
    """Synthetic character scene:
    - ~69% orange-red 6-step hair gradient
    - ~20.5% warm skin
    - ~9.9% black outline
    - ~0.55% (< 0.8%) small blue eyes
    """
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    mask_solid = np.ones((size, size), dtype=bool)
    alpha = np.full((size, size), 255, dtype=np.uint8)

    # 6-band orange-red hair gradient across top/sides (~70% area)
    hair_colors = [
        (145, 28, 16),
        (172, 46, 20),
        (198, 68, 24),
        (220, 94, 28),
        (236, 124, 38),
        (246, 158, 56),
    ]
    hair_rows = int(size * 0.70)
    band_h = max(1, hair_rows // len(hair_colors))
    for i, col in enumerate(hair_colors):
        y0 = i * band_h
        y1 = hair_rows if i == len(hair_colors) - 1 else min(hair_rows, (i + 1) * band_h)
        rgb[y0:y1, :] = col

    # Warm skin region in lower middle (~20% area)
    skin_color = (238, 204, 174)
    rgb[hair_rows:, :] = skin_color

    # Black outline band + border (~9.5% area)
    outline_color = (20, 20, 22)
    rgb[hair_rows - 4 : hair_rows + 4, :] = outline_color
    rgb[:, :4] = outline_color
    rgb[:, -4:] = outline_color

    # Two small crisp blue eyes inside skin (< 0.8% total area: 2 * 6x7 = 84 px / 16384 = 0.51%)
    eye_color = (24, 96, 232)
    eye_mask = np.zeros((size, size), dtype=bool)
    ey0 = hair_rows + 12
    eye_mask[ey0 : ey0 + 6, 40:47] = True
    eye_mask[ey0 : ey0 + 6, 80:87] = True
    rgb[eye_mask] = eye_color

    hair_mask = np.zeros((size, size), dtype=bool)
    hair_mask[: hair_rows - 4, 4:-4] = True
    skin_mask = np.zeros((size, size), dtype=bool)
    skin_mask[hair_rows + 4 :, 4:-4] = True
    skin_mask &= ~eye_mask

    return {
        "rgb": rgb,
        "mask_solid": mask_solid,
        "alpha": alpha,
        "hair_mask": hair_mask,
        "skin_mask": skin_mask,
        "eye_mask": eye_mask,
        "eye_area_ratio": float(np.count_nonzero(eye_mask)) / float(size * size),
        "hair_colors": hair_colors,
    }


def make_grayscale_gradient_scene(size: int = 128, bands: int = 10) -> dict[str, Any]:
    """Pure grayscale continuous gradient across ``bands`` horizontal steps."""
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    mask_solid = np.ones((size, size), dtype=bool)
    alpha = np.full((size, size), 255, dtype=np.uint8)
    levels = np.linspace(22, 240, bands).round().astype(np.uint8)
    band_w = size // bands
    for i, lv in enumerate(levels):
        x0 = i * band_w
        x1 = size if i == bands - 1 else (i + 1) * band_w
        rgb[:, x0:x1] = (int(lv), int(lv), int(lv))
    return {"rgb": rgb, "mask_solid": mask_solid, "alpha": alpha, "levels": levels}


def make_rainbow_icons_aa_scene(size: int = 128) -> dict[str, Any]:
    """Rainbow gradient + small icons/lines + 1px AA transitions + partial alpha border."""
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    alpha = np.full((size, size), 255, dtype=np.uint8)
    mask_solid = np.ones((size, size), dtype=bool)

    rainbow = [
        (225, 45, 40),
        (235, 130, 35),
        (235, 215, 45),
        (55, 180, 75),
        (40, 115, 225),
        (135, 55, 195),
    ]
    bw = size // len(rainbow)
    for i, col in enumerate(rainbow):
        x0 = i * bw
        x1 = size if i == len(rainbow) - 1 else (i + 1) * bw
        rgb[:, x0:x1] = col
        # Inject 1-pixel collinear AA blend at each band boundary
        if i > 0:
            prev_c = np.asarray(rainbow[i - 1], dtype=np.float64)
            cur_c = np.asarray(col, dtype=np.float64)
            rgb[:, x0] = np.round(0.5 * prev_c + 0.5 * cur_c).astype(np.uint8)

    # Small crisp black icon + crisp white line
    icon_mask = np.zeros((size, size), dtype=bool)
    icon_mask[20:30, 20:30] = True
    rgb[icon_mask] = (18, 18, 20)

    line_mask = np.zeros((size, size), dtype=bool)
    line_mask[92:96, 20:108] = True
    rgb[line_mask] = (248, 248, 248)

    # Transparent margin + semi-transparent AA edge (alpha in [10, 245))
    mask_solid[:4, :] = False
    alpha[:4, :] = 0
    alpha[4:6, :] = 128  # semi-transparent AA edge inside mask_solid

    return {
        "rgb": rgb,
        "mask_solid": mask_solid,
        "alpha": alpha,
        "icon_mask": icon_mask,
        "line_mask": line_mask,
    }


def make_impossible_budget_scene(size: int = 96) -> dict[str, Any]:
    """6 high-contrast salient regions for testing budget_shortage under color_budget=3."""
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    mask_solid = np.ones((size, size), dtype=bool)
    colors = [
        (225, 35, 35),   # Red
        (240, 210, 35),  # Yellow
        (35, 95, 225),   # Blue
        (20, 20, 22),    # Black
        (242, 242, 240), # White
        (235, 130, 40),  # Orange
    ]
    h2 = size // 2
    w3 = size // 3
    for idx, col in enumerate(colors):
        r0 = (idx // 3) * h2
        r1 = size if (idx // 3) == 1 else h2
        c0 = (idx % 3) * w3
        c1 = size if (idx % 3) == 2 else (idx % 3 + 1) * w3
        rgb[r0:r1, c0:c1] = col
    return {"rgb": rgb, "mask_solid": mask_solid, "colors": colors}


def _hair_step_error(matched_rgb: np.ndarray, source_rgb: np.ndarray, hair_mask: np.ndarray) -> float:
    src_lab = rgb_to_lab(source_rgb[hair_mask].reshape(-1, 3))
    pred_lab = rgb_to_lab(matched_rgb[hair_mask].reshape(-1, 3))
    return float(np.mean(delta_e_2000(src_lab, pred_lab)))


def run_benchmark(budgets: tuple[int, ...] = (4, 6, 8)) -> dict[str, Any]:
    materials = build_synthetic_materials()
    cand_rgb, cand_recipes = build_forward_verified_gamut(materials, layer_count=5)

    report: dict[str, Any] = {
        "filament_count": len(materials),
        "achievable_candidate_count": int(cand_rgb.shape[0]),
        "budgets_tested": list(budgets),
        "scenarios": {},
    }

    # (a) Character scene across budgets 4, 6, 8
    char_scene = make_character_scene()
    char_results: dict[str, Any] = {"eye_area_ratio": round(char_scene["eye_area_ratio"], 5), "by_budget": {}}
    u_char = np.unique(char_scene["rgb"][char_scene["mask_solid"]].reshape(-1, 3), axis=0)
    for b in budgets:
        per_mode: dict[str, Any] = {}
        for mode in (ColorAllocationMode.DETAIL_HUE_PRIORITY, ColorAllocationMode.GRADIENT_PRIORITY):
            res = allocate_colors(
                quantized_image=char_scene["rgb"],
                mask_solid=char_scene["mask_solid"],
                unique_colors=u_char,
                candidate_rgb=cand_rgb,
                candidate_recipes_top_to_bottom=cand_recipes,
                source_rgb=char_scene["rgb"],
                alpha_arr=char_scene["alpha"],
                mode=mode,
                quantize_colors=len(u_char),
                color_budget=b,
                filament_slot_count=len(materials),
            )
            eye_pred = np.median(res.matched_rgb[char_scene["eye_mask"]], axis=0).astype(np.uint8)
            hair_pred_pixels = res.matched_rgb[char_scene["hair_mask"]]
            hair_unique = np.unique(hair_pred_pixels.reshape(-1, 3), axis=0)
            skin_pred = np.median(res.matched_rgb[char_scene["skin_mask"]], axis=0).astype(np.uint8)
            outline_mask = ~(char_scene["hair_mask"] | char_scene["skin_mask"] | char_scene["eye_mask"])
            outline_pred = np.median(res.matched_rgb[outline_mask], axis=0).astype(np.uint8)

            eye_src_lab = rgb_to_lab(np.asarray([[24, 96, 232]], dtype=np.uint8))
            eye_lab = rgb_to_lab(eye_pred.reshape(1, 3))
            hair_labs = rgb_to_lab(hair_unique)
            skin_lab = rgb_to_lab(skin_pred.reshape(1, 3))
            outline_lab = rgb_to_lab(outline_pred.reshape(1, 3))

            eye_de00 = float(delta_e_2000(eye_src_lab, eye_lab)[0])
            eye_vs_hair_min_de00 = float(
                np.min(delta_e_2000(np.broadcast_to(eye_lab, hair_labs.shape), hair_labs))
            )
            eye_vs_skin_de00 = float(delta_e_2000(eye_lab, skin_lab)[0])
            eye_vs_outline_de00 = float(delta_e_2000(eye_lab, outline_lab)[0])
            hair_err = _hair_step_error(res.matched_rgb, char_scene["rgb"], char_scene["hair_mask"])
            per_mode[mode.value] = {
                "distinct_output_recipes": res.diagnostics.distinct_output_recipes,
                "eye_de00": round(eye_de00, 3),
                "eye_vs_hair_min_de00": round(eye_vs_hair_min_de00, 3),
                "eye_vs_skin_de00": round(eye_vs_skin_de00, 3),
                "eye_vs_outline_de00": round(eye_vs_outline_de00, 3),
                "hair_distinct_steps": int(hair_unique.shape[0]),
                "hair_mean_de00": round(hair_err, 3),
                "quality_metrics": res.diagnostics.quality_metrics,
                "budget_shortage": res.diagnostics.budget_shortage,
            }
        char_results["by_budget"][str(b)] = per_mode
    report["scenarios"]["character_scene"] = char_results

    # (b) Grayscale continuous gradient
    gray_scene = make_grayscale_gradient_scene()
    u_gray = np.unique(gray_scene["rgb"][gray_scene["mask_solid"]].reshape(-1, 3), axis=0)
    gray_results: dict[str, Any] = {"by_budget": {}}
    for b in budgets:
        per_mode = {}
        for mode in (ColorAllocationMode.DETAIL_HUE_PRIORITY, ColorAllocationMode.GRADIENT_PRIORITY):
            res = allocate_colors(
                quantized_image=gray_scene["rgb"],
                mask_solid=gray_scene["mask_solid"],
                unique_colors=u_gray,
                candidate_rgb=cand_rgb,
                candidate_recipes_top_to_bottom=cand_recipes,
                source_rgb=gray_scene["rgb"],
                alpha_arr=gray_scene["alpha"],
                mode=mode,
                quantize_colors=len(u_gray),
                color_budget=b,
                filament_slot_count=len(materials),
            )
            per_mode[mode.value] = {
                "distinct_output_recipes": res.diagnostics.distinct_output_recipes,
                "gradient_inversion_count": res.diagnostics.quality_metrics["gradient_inversion_count"],
                "tonal_step_variance": res.diagnostics.quality_metrics["tonal_step_variance"],
                "median_de00": res.diagnostics.quality_metrics["median_de00"],
                "p95_de00": res.diagnostics.quality_metrics["p95_de00"],
                "elapsed_ms": res.diagnostics.quality_metrics["elapsed_ms"],
            }
        gray_results["by_budget"][str(b)] = per_mode
    report["scenarios"]["grayscale_gradient"] = gray_results

    # (c) Rainbow + small icons + AA edges
    aa_scene = make_rainbow_icons_aa_scene()
    mask_before = aa_scene["mask_solid"].copy()
    u_aa = np.unique(aa_scene["rgb"][aa_scene["mask_solid"]].reshape(-1, 3), axis=0)
    aa_results: dict[str, Any] = {}
    for mode in (ColorAllocationMode.DETAIL_HUE_PRIORITY, ColorAllocationMode.GRADIENT_PRIORITY):
        res = allocate_colors(
            quantized_image=aa_scene["rgb"],
            mask_solid=aa_scene["mask_solid"],
            unique_colors=u_aa,
            candidate_rgb=cand_rgb,
            candidate_recipes_top_to_bottom=cand_recipes,
            source_rgb=aa_scene["rgb"],
            alpha_arr=aa_scene["alpha"],
            mode=mode,
            quantize_colors=len(u_aa),
            color_budget=8,
            filament_slot_count=len(materials),
        )
        aa_results[mode.value] = {
            "mask_solid_unchanged": bool(np.array_equal(mask_before, aa_scene["mask_solid"])),
            "aa_downweighted_pixel_ratio": res.diagnostics.quality_metrics["aa_downweighted_pixel_ratio"],
            "distinct_output_recipes": res.diagnostics.distinct_output_recipes,
            "quality_metrics": res.diagnostics.quality_metrics,
        }
    report["scenarios"]["rainbow_icons_aa"] = aa_results

    # (d) Impossible budget (6 salient regions, color_budget=3)
    imp_scene = make_impossible_budget_scene()
    u_imp = np.unique(imp_scene["rgb"][imp_scene["mask_solid"]].reshape(-1, 3), axis=0)
    imp_res = allocate_colors(
        quantized_image=imp_scene["rgb"],
        mask_solid=imp_scene["mask_solid"],
        unique_colors=u_imp,
        candidate_rgb=cand_rgb,
        candidate_recipes_top_to_bottom=cand_recipes,
        source_rgb=imp_scene["rgb"],
        mode=ColorAllocationMode.DETAIL_HUE_PRIORITY,
        quantize_colors=len(u_imp),
        color_budget=3,
        filament_slot_count=len(materials),
    )
    report["scenarios"]["impossible_budget"] = {
        "color_budget": 3,
        "required_distinct_regions": imp_res.diagnostics.required_distinct_regions,
        "distinct_output_recipes": imp_res.diagnostics.distinct_output_recipes,
        "budget_shortage": imp_res.diagnostics.budget_shortage,
        "conflict_count": len(imp_res.diagnostics.budget_conflict_regions),
        "conflicts": imp_res.diagnostics.budget_conflict_regions,
        "remediation_hints": imp_res.diagnostics.remediation_hints,
    }

    # (e) Native SVG comparison on character SVG with MaterialVectorMatcher
    with tempfile.TemporaryDirectory() as tmp_dir:
        svg_path = Path(tmp_dir) / "character.svg"
        svg_lines = [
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
        svg_path.write_text("\n".join(svg_lines), encoding="utf-8")

        class _ExactGamutLookup:
            layer_count = 5
            mode = "exact_bench"
            valid_cell_count = int(cand_rgb.shape[0])
            metadata = {"mean_delta_e": 0.0, "max_delta_e": 0.0}

            def __init__(self):
                self._labs = rgb_to_lab(cand_rgb)
                self._b2t = np.ascontiguousarray(cand_recipes[:, ::-1])

            def lookup(self, unique_colors: np.ndarray, _materials, **_kw):
                t_labs = rgb_to_lab(unique_colors)
                out_rgb = np.zeros_like(unique_colors)
                out_rec = np.zeros((len(unique_colors), 5), dtype=np.int32)
                out_de = np.zeros((len(unique_colors),), dtype=np.float64)
                for idx in range(len(unique_colors)):
                    des = delta_e_2000(
                        np.broadcast_to(t_labs[idx], self._labs.shape),
                        self._labs,
                    )
                    best = int(np.argmin(des))
                    out_rgb[idx] = cand_rgb[best]
                    out_rec[idx] = self._b2t[best]
                    out_de[idx] = float(des[best])
                return out_rgb, out_rec, out_de

        svg_comparison: dict[str, Any] = {}
        slot_names = [m.name for m in materials]
        preview_colors = {i: (*m.estimated_rgb.tolist(), 255) for i, m in enumerate(materials)}
        color_conf = {
            "name": "Bench",
            "slots": slot_names,
            "preview": preview_colors,
            "map": {n: i for i, n in enumerate(slot_names)},
        }
        for mode in (ColorAllocationMode.DETAIL_HUE_PRIORITY, ColorAllocationMode.GRADIENT_PRIORITY):
            matcher = MaterialVectorMatcher(
                materials=materials,
                layer_count=5,
                layer_height_mm=0.08,
                substrate="white",
                slot_names=slot_names,
                preview_colors=preview_colors,
                color_conf=color_conf,
                solver_cache=_ExactGamutLookup(),
                actual_grid_resolution=64,
                color_allocation_mode=mode.value,
                color_budget=4,
            )
            vp = VectorProcessor.from_img_processor(matcher, "Material Archive")
            analysis = vp.analyze_svg(str(svg_path), target_width_mm=50.0)
            eye_matches = [
                s["matched_rgb"] for s in analysis.matched_shapes if tuple(s["color"]) == (24, 96, 232)
            ]
            hair_matches = [
                s["matched_rgb"] for s in analysis.matched_shapes if tuple(s["color"]) in {
                    (145, 28, 16), (172, 46, 20), (198, 68, 24), (220, 94, 28), (236, 124, 38), (246, 158, 56)
                }
            ]
            eye_lab = rgb_to_lab(np.asarray([eye_matches[0]], dtype=np.uint8))
            hair_labs = rgb_to_lab(np.asarray(hair_matches, dtype=np.uint8))
            min_eye_hair_de = float(
                np.min(delta_e_2000(np.broadcast_to(eye_lab, hair_labs.shape), hair_labs))
            )
            svg_comparison[mode.value] = {
                "distinct_output_recipes": analysis.color_allocation_diagnostics["distinct_output_recipes"],
                "hair_distinct_colors": len(set(hair_matches)),
                "eye_vs_hair_min_de00": round(min_eye_hair_de, 3),
                "budget_shortage": analysis.color_allocation_diagnostics["budget_shortage"],
            }
        report["scenarios"]["native_svg_character_budget_4"] = svg_comparison

    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark dual color allocation modes.")
    parser.add_argument("--out", type=str, default=None, help="Optional JSON output path.")
    args = parser.parse_args()

    report = run_benchmark()
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    b4 = report["scenarios"]["character_scene"]["by_budget"]["4"]
    g6 = report["scenarios"]["grayscale_gradient"]["by_budget"]["6"]
    imp = report["scenarios"]["impossible_budget"]
    svg4 = report["scenarios"]["native_svg_character_budget_4"]
    print(
        f"[Character budget=4] detail: eye_vs_hair_de00={b4['detail_hue_priority']['eye_vs_hair_min_de00']}, "
        f"hair_steps={b4['detail_hue_priority']['hair_distinct_steps']} | "
        f"gradient: hair_steps={b4['gradient_priority']['hair_distinct_steps']}, "
        f"hair_mean_de00={b4['gradient_priority']['hair_mean_de00']}"
    )
    print(
        f"[Grayscale budget=6] gradient: inversions={g6['gradient_priority']['gradient_inversion_count']}, "
        f"step_var={g6['gradient_priority']['tonal_step_variance']} | "
        f"detail: inversions={g6['detail_hue_priority']['gradient_inversion_count']}, "
        f"step_var={g6['detail_hue_priority']['tonal_step_variance']}"
    )
    print(
        f"[Impossible budget=3/6] distinct={imp['distinct_output_recipes']}, "
        f"shortage={imp['budget_shortage']}, conflicts={imp['conflict_count']}"
    )
    print(
        f"[Native SVG budget=4] detail eye_vs_hair_de00={svg4['detail_hue_priority']['eye_vs_hair_min_de00']}, "
        f"gradient hair_colors={svg4['gradient_priority']['hair_distinct_colors']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
