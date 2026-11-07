"""Compare deterministic material matching on an explicit source checkout.

Reachable targets use the unchanged forward model. These measurements quantify
search error, not measured print accuracy. Run this same script/interpreter on
the original and changed trees; do not overwrite the historical Stage-3 baseline.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
import time
from pathlib import Path
from statistics import median

import numpy as np


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--materials-root", type=Path)
    parser.add_argument("--material-prefix", default="CMYK-3D")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--candidate-budget", type=int, default=4096)
    parser.add_argument("--persistent-dynamic", action="store_true", help="Exercise the production dynamic loader and persistent catalog cache.")
    args = parser.parse_args()
    root = args.source_root.resolve()
    sys.path.insert(0, str(root))
    from core.material_candidate_cache import MaterialCandidateCacheConfig, build_material_candidate_runtime
    from core.material_cache import describe_palette
    from core.material_color_solver import MaterialParams, forward_batch_model, linear_to_srgb_uint8, rgb_to_lab
    from core.material_dynamic_solver import DynamicMaterialSolveConfig, build_dynamic_candidate_catalog, solve_dynamic_material_colors
    from core.colorchecker.color_metrics import delta_e_2000

    if args.materials_root:
        from core.material_lut_synthesis import load_multiple_materials
        materials_root = args.materials_root.resolve()
        names = sorted(path.parent.relative_to(materials_root).as_posix() for path in (materials_root / args.material_prefix).rglob("material.json"))
        materials = load_multiple_materials(names, materials_dir=str(materials_root))
    else:
        colors = [(0.95, 0.95, 0.95), (0.7, 0.03, 0.05), (0.03, 0.1, 0.7), (0.1, 0.65, 0.04), (0.02, 0.02, 0.02), (0.8, 0.65, 0.02)]
        materials = [MaterialParams(str(i), str(i), np.asarray(color), np.full(3, 0.5 if i == 0 else 4.0), np.ones(3), np.zeros(3, dtype=np.uint8)) for i, color in enumerate(colors)]
    if not materials:
        raise ValueError("benchmark palette is empty")
    refinement = None
    if (root / "core/material_recipe_refinement.py").is_file():
        from core.material_recipe_refinement import refine_fixed_material_matches
        refinement = refine_fixed_material_matches
    rng = np.random.default_rng(20261107)
    known_recipes = rng.integers(0, len(materials), size=(96, 8), dtype=np.int32)
    reachable = linear_to_srgb_uint8(forward_batch_model(known_recipes, materials, 0.08))
    targets = np.vstack((reachable, rng.integers(0, 256, (32, 3), dtype=np.uint8)))
    target_lab = rgb_to_lab(targets)
    runtimes = {}
    build_times = []
    for depth in range(5, 9):
        started = time.perf_counter()
        runtimes[depth] = build_material_candidate_runtime(
            materials=materials, layer_count=depth, layer_height_mm=0.08,
            config=MaterialCandidateCacheConfig(candidate_budget=args.candidate_budget, candidate_pool_multiplier=1, build_worker_count=1, max_refine_bottom_prefixes=4096, max_refine_top_suffixes=4096),
        )
        build_times.append(time.perf_counter() - started)

    def fixed():
        rgb, recipes, errors = runtimes[8].lookup(targets, materials)
        if refinement is not None:
            rgb, recipes, _ = refinement(targets, rgb, recipes, errors, materials, 0.08, "white")
        return rgb, recipes

    def dynamic():
        runtime_options = {
            "material_candidate_budget": args.candidate_budget,
            "catalog_cache_root": args.output.parent / (args.output.stem + "-cache"),
        } if args.persistent_dynamic else {
            "runtime_loader": lambda _m, depth, _h, _s: (runtimes[depth], 64),
        }
        result = solve_dynamic_material_colors(
            targets, materials, backing_material_index=0, layer_height_mm=0.08,
            substrate="white", config=DynamicMaterialSolveConfig(5, 8, 0.5),
            **runtime_options,
        )
        return np.asarray([match.selected.matched_srgb for match in result.matches], dtype=np.uint8), np.asarray([match.selected.print_recipe_bottom_to_top for match in result.matches])

    report = {
        "source_root": str(root), "python": sys.version, "platform": platform.platform(),
        "numpy": np.__version__, "target_count": len(targets), "reachable_target_count": len(reachable),
        "candidate_budget": args.candidate_budget,
        "persistent_dynamic": args.persistent_dynamic,
        "palette": describe_palette(materials), "build_seconds_by_depth": build_times,
        "candidate_recipe_sha256_by_depth": {str(depth): hashlib.sha256(runtime.candidate_recipes.tobytes()).hexdigest() for depth, runtime in runtimes.items()},
        "target_sha256": hashlib.sha256(targets.tobytes()).hexdigest(), "results": {},
    }
    for name, run in (("fixed", fixed), ("dynamic", dynamic)):
        elapsed = []
        for _ in range(max(2, args.repeats + 1)):
            started = time.perf_counter()
            rgb, recipes = run()
            elapsed.append(time.perf_counter() - started)
        errors = np.asarray(delta_e_2000(target_lab, rgb_to_lab(rgb)))
        report["results"][name] = {
            "cold_seconds": elapsed[0], "warm_median_seconds": median(elapsed[1:]),
            "warm_seconds": elapsed[1:], "mean_delta_e00": float(errors.mean()),
            "p95_delta_e00": float(np.percentile(errors, 95)), "max_delta_e00": float(errors.max()),
            "reachable_mean_delta_e00": float(errors[:len(reachable)].mean()),
            "delta_e00_by_target": errors.tolist(), "recipes": recipes.tolist(), "matched_srgb": rgb.tolist(),
        }
    colors = rng.integers(0, 256, (100_000, 3), dtype=np.uint8)
    rgb = colors[rng.integers(0, len(colors), 500_000)]
    recipes = rng.integers(0, len(materials), (len(rgb), 10), dtype=np.int32)
    counts = rng.integers(5, 11, len(rgb), dtype=np.int16)
    elapsed = []
    for _ in range(max(2, args.repeats + 1)):
        started = time.perf_counter()
        catalog = build_dynamic_candidate_catalog(rgb, recipes, counts, 10)
        elapsed.append(time.perf_counter() - started)
    digest = hashlib.sha256()
    for array in (catalog.score_srgb, catalog.print_recipes, catalog.minimum_actual_layer_counts, catalog.max_layer_reachable, catalog.source_indices):
        digest.update(array.tobytes())
    report["deduplication"] = {"rows": len(rgb), "warm_median_seconds": median(elapsed[1:]), "output_sha256": digest.hexdigest()}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "deduplication": report["deduplication"], "results": {name: {key: value for key, value in result.items() if key not in {"recipes", "matched_srgb", "delta_e00_by_target"}} for name, result in report["results"].items()}}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
