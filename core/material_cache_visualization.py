"""Build LUT-details-shaped visualization payloads from a solver cache.
基于求解器穷举缓存生成与 LUT 详情同构的可视化载荷。

The exhaustive material-solver cache (:class:`core.material_cache.
MaterialSolverCache`) stores, per occupied Lab bucket, the best recipe and
its predicted ``achieved_srgb`` / ``achieved_lab``. That is exactly the
shape :mod:`core.lut_details.service` needs to build the four scatter charts
(Lab a*/b* projection, RGB isometric projection, Hue × Lightness, Hue ×
Saturation) shown by ``LutDetailsPanel``. This module reuses those visual
primitives so the UI for "view the cache's color distribution" can render
verbatim.

穷举缓存里每个被占用的 Lab 桶都存了最优配方与对应的 ``achieved_srgb``/
``achieved_lab``，这正是 :mod:`core.lut_details.service` 用来生成四张
散点图（Lab a*/b*、RGB 等距投影、色相×亮度、色相×饱和度）的输入形状。
本模块把缓存数据按相同形式组织，让前端能直接复用 LUT 详情的可视化组件。
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import threading
import time
from typing import Any

import numpy as np

from core.colorchecker.color_metrics import delta_e_2000
from core.lut_details.service import (
    AxisRange,
    LutCoverageStats,
    LutPlotPoint,
    LutPlotPoint3D,
)
from core.material_cache import MaterialSolverCache
from core.material_candidate_cache import MaterialCandidateRuntime
from core.material_color_solver import (
    MaterialParams,
    forward_batch_model,
    linear_to_srgb_uint8,
    rgb_to_lab,
    suggest_colors_for_target,
)

MAX_GAMUT_RECIPE_COUNT = 10_000_000
MAX_GAMUT_PLOT_POINTS = 4_000
_GAMUT_BATCH_SIZE = 65_536
_SRGB_COLOR_COUNT = 1 << 24
_GAMUT_CACHE_MAX_ENTRIES = 32
_GAMUT_CACHE_LOCK = threading.RLock()
_GAMUT_CACHE: OrderedDict[str, tuple[int, MaterialSolverCacheDetails, dict[str, float]]] = OrderedDict()


@dataclass(frozen=True)
class MaterialSolverCacheDetails:
    """Aggregated visualization payload for one solver cache.
    单份求解器缓存的聚合可视化载荷。

    Mirrors the subset of :class:`core.lut_details.service.LutDetails` fields
    that the four scatter charts consume; metadata fields irrelevant to the
    cache (manufacturer / supported_modes / ...) are intentionally omitted.
    仅镜像 ``LutDetails`` 中四张散点图所需的字段；与缓存无关的元数据字段（厂商、
    支持模式等）刻意省略。
    """

    palette_hash: str
    layer_count: int
    layer_height_mm: float
    substrate: str
    grid_resolution: int
    valid_cell_count: int
    total_cell_count: int
    coverage_stats: LutCoverageStats
    lab_points: tuple[LutPlotPoint, ...]
    lab_points_3d: tuple[LutPlotPoint3D, ...]
    lab_hull: tuple[tuple[float, float], ...]
    rgb_points: tuple[LutPlotPoint, ...]


@dataclass(frozen=True)
class MaterialSolverRuntimeDetails:
    """Aggregated visualization payload for one hybrid candidate runtime.
    单份 hybrid candidate runtime 的聚合可视化载荷。

    The chart fields mirror :class:`MaterialSolverCacheDetails`; candidate
    metadata is kept separately so API/UI callers can distinguish bounded
    runtime coverage from exhaustive Lab-grid cache coverage.
    图表字段与 :class:`MaterialSolverCacheDetails` 同构；候选元数据单独保留，
    便于 API/UI 区分有界 runtime 覆盖与穷举 Lab-grid 缓存覆盖。
    """

    palette_hash: str
    layer_count: int
    layer_height_mm: float
    substrate: str
    grid_resolution: int
    valid_cell_count: int
    total_cell_count: int
    candidate_budget: int
    candidate_count: int
    coverage_stats: LutCoverageStats
    lab_points: tuple[LutPlotPoint, ...]
    lab_points_3d: tuple[LutPlotPoint3D, ...]
    lab_hull: tuple[tuple[float, float], ...]
    rgb_points: tuple[LutPlotPoint, ...]


@dataclass(frozen=True)
class _MaterialDetailsArrayView:
    """Minimal array view consumed by :func:`build_material_cache_details`."""

    achieved_srgb: np.ndarray
    achieved_lab: np.ndarray
    metadata: dict[str, Any]


def _axis_range(values: np.ndarray) -> AxisRange:
    if values.size == 0:
        return AxisRange(min=0.0, max=0.0)
    return AxisRange(
        min=round(float(np.min(values)), 6),
        max=round(float(np.max(values)), 6),
    )


def _project_rgb_points(rgb: np.ndarray) -> np.ndarray:
    """Isometric 2-D projection of RGB cubes used by the RGB scatter chart.
    RGB 等距投影，与 LUT 详情面板使用的投影方式保持一致。
    """
    if rgb.size == 0:
        return np.zeros((0, 2), dtype=np.float32)
    rgb_norm = rgb.astype(np.float32) / 255.0
    x = (rgb_norm[:, 0] - rgb_norm[:, 2]) * 0.8660254
    y = rgb_norm[:, 1] - (rgb_norm[:, 0] + rgb_norm[:, 2]) * 0.5
    return np.stack([x, y], axis=1)


def _compute_lab_hull(lab: np.ndarray) -> tuple[tuple[float, float], ...]:
    """Convex hull of unique Lab a*/b* points (Andrew's monotone chain).
    Lab a*/b* 唯一点的凸包（Andrew 单调链）。
    """
    if lab.size == 0:
        return ()
    points = np.unique(np.round(lab[:, 1:3].astype(np.float64), 6), axis=0)
    if points.shape[0] < 3:
        return ()
    sorted_points = sorted(
        (float(point[0]), float(point[1])) for point in points.tolist()
    )

    def cross(
        o: tuple[float, float],
        a: tuple[float, float],
        b: tuple[float, float],
    ) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for point in sorted_points:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], point) <= 0:
            lower.pop()
        lower.append(point)

    upper: list[tuple[float, float]] = []
    for point in reversed(sorted_points):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], point) <= 0:
            upper.pop()
        upper.append(point)

    hull = lower[:-1] + upper[:-1]
    return tuple((round(point[0], 6), round(point[1], 6)) for point in hull)


def _rgb_to_hex(color: np.ndarray) -> str:
    return "#{:02X}{:02X}{:02X}".format(int(color[0]), int(color[1]), int(color[2]))


def _coerce_total_cells(metadata: dict[str, Any], grid_resolution: int) -> int:
    """Best-effort total cell count from cache metadata, with a safe fallback.
    从缓存元数据尽力解析总桶数；失败时按 grid^3 兜底。
    """
    raw = metadata.get("total_cell_count")
    if isinstance(raw, (int, float)) and raw > 0:
        return int(raw)
    if grid_resolution > 0:
        return int(grid_resolution) ** 3
    return 0


def _downsample_points(
    rgb: np.ndarray,
    lab: np.ndarray,
    *,
    max_points: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Cap the number of plotted points so the API payload stays bounded.
    限制散点数量，使 API 载荷大小可控。

    Caches at very high grid tiers (1024+) can contain hundreds of thousands
    of unique buckets; sending all of them would balloon JSON size and slow
    the chart rendering. We take a deterministic uniform stride sample.
    超高档（1024+）缓存可能有数十万独立桶；全量传输会让 JSON 体积失控、图表
    渲染变慢。这里取确定性等距下采样。
    """
    count = rgb.shape[0]
    if max_points <= 0 or count <= max_points:
        return rgb, lab
    indices = np.linspace(0, count - 1, num=max_points, dtype=np.int64)
    return rgb[indices], lab[indices]


def _gamut_cache_key(
    materials: list[MaterialParams],
    layer_count: int,
    layer_height_mm: float,
    substrate: str,
) -> str:
    hasher = hashlib.sha256()
    hasher.update(f"{len(materials)}|{int(layer_count)}|{float(layer_height_mm):.8f}|{substrate}|".encode("utf-8"))
    for mat in materials:
        hasher.update(np.asarray(mat.E, dtype=np.float64).reshape(3).tobytes())
        hasher.update(np.asarray(mat.k, dtype=np.float64).reshape(3).tobytes())
    return hasher.hexdigest()


def _compute_gamut_quality_metrics(lab: np.ndarray) -> dict[str, float]:
    """Compute perceptual hue coverage (36 x 10-deg bins, C*>=10) and peak chroma."""
    if lab.size == 0:
        return {"hue_coverage_pct": 0.0, "chroma_max": 0.0}
    a = lab[:, 1].astype(np.float64)
    b = lab[:, 2].astype(np.float64)
    chroma = np.hypot(a, b)
    chroma_max = float(np.max(chroma)) if chroma.size else 0.0
    chromatic = chroma >= 10.0
    if not np.any(chromatic):
        hue_coverage_pct = 0.0
    else:
        angles = np.degrees(np.arctan2(b[chromatic], a[chromatic])) % 360.0
        bins = np.floor(angles / 10.0).astype(np.int32)
        hue_coverage_pct = float(np.unique(np.clip(bins, 0, 35)).size) / 36.0 * 100.0
    return {
        "hue_coverage_pct": round(hue_coverage_pct, 1),
        "chroma_max": round(chroma_max, 2),
    }


def _expand_linear_layers(
    states: np.ndarray,
    E_arr: np.ndarray,
    decay_arr: np.ndarray,
    steps: int,
) -> np.ndarray:
    """Expand linear RGB states across ``steps`` stacked layers via vectorized broadcast."""
    current = states
    for _ in range(steps):
        # Exact canonical Beer-Lambert step: E + (C - E) * exp(-k * h)
        current = E_arr[None, :, :] + (current[:, None, :] - E_arr[None, :, :]) * decay_arr[None, :, :]
        current = current.reshape(-1, 3)
    return current


def enumerate_material_gamut_with_metrics(
    materials: list[MaterialParams],
    layer_count: int,
    layer_height_mm: float,
    substrate: str,
) -> tuple[int, MaterialSolverCacheDetails, dict[str, Any]]:
    """Enumerate every ordered recipe using prefix-tree expansion + bounded LRU caching."""
    material_count = len(materials)
    recipe_count = material_count ** layer_count
    if not material_count or recipe_count > MAX_GAMUT_RECIPE_COUNT:
        raise ValueError(f"Gamut query supports up to {MAX_GAMUT_RECIPE_COUNT:,} recipes")

    cache_key = _gamut_cache_key(materials, layer_count, layer_height_mm, substrate)
    t0 = time.perf_counter()
    with _GAMUT_CACHE_LOCK:
        cached_entry = _GAMUT_CACHE.get(cache_key)
        if cached_entry is not None:
            _GAMUT_CACHE.move_to_end(cache_key)
            cached_recipes, cached_details, cached_quality = cached_entry
            return (
                cached_recipes,
                cached_details,
                {
                    **cached_quality,
                    "cached": True,
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                },
            )

    substrate_linear = np.full((1, 3), 0.0 if substrate == "black" else 1.0, dtype=np.float64)
    E_arr = np.asarray([np.asarray(m.E, dtype=np.float64).reshape(3) for m in materials], dtype=np.float64)
    k_arr = np.asarray([np.asarray(m.k, dtype=np.float64).reshape(3) for m in materials], dtype=np.float64)
    decay_arr = np.exp(-k_arr * float(layer_height_mm))

    reached_colors = np.zeros(_SRGB_COLOR_COUNT, dtype=np.bool_)

    if material_count == 1 or recipe_count <= _GAMUT_BATCH_SIZE:
        leaf_linear = _expand_linear_layers(substrate_linear, E_arr, decay_arr, layer_count)
        rgb = linear_to_srgb_uint8(leaf_linear).astype(np.uint32)
        packed = (rgb[:, 0] << 16) | (rgb[:, 1] << 8) | rgb[:, 2]
        reached_colors[packed] = True
    else:
        # Choose largest suffix depth whose expansion per prefix fits inside _GAMUT_BATCH_SIZE.
        suffix_layers = 1
        while suffix_layers < layer_count and (material_count ** (suffix_layers + 1)) <= _GAMUT_BATCH_SIZE:
            suffix_layers += 1
        prefix_layers = layer_count - suffix_layers
        suffix_fanout = material_count ** suffix_layers
        prefix_batch = max(1, _GAMUT_BATCH_SIZE // suffix_fanout)

        prefix_states = _expand_linear_layers(substrate_linear, E_arr, decay_arr, prefix_layers)
        total_prefixes = prefix_states.shape[0]
        for start in range(0, total_prefixes, prefix_batch):
            end = min(start + prefix_batch, total_prefixes)
            leaf_linear = _expand_linear_layers(prefix_states[start:end], E_arr, decay_arr, suffix_layers)
            rgb = linear_to_srgb_uint8(leaf_linear).astype(np.uint32)
            packed = (rgb[:, 0] << 16) | (rgb[:, 1] << 8) | rgb[:, 2]
            reached_colors[packed] = True

    colors = np.flatnonzero(reached_colors)
    unique_rgb = np.stack([colors >> 16, (colors >> 8) & 255, colors & 255], axis=1).astype(np.uint8)
    unique_lab = rgb_to_lab(unique_rgb)
    quality = _compute_gamut_quality_metrics(unique_lab)
    details = build_material_cache_details(
        _MaterialDetailsArrayView(
            achieved_srgb=unique_rgb,
            achieved_lab=unique_lab,
            metadata={
                "layer_count": layer_count,
                "layer_height_mm": layer_height_mm,
                "substrate": substrate,
            },
        ),
        palette_hash=cache_key[:16],
        grid_resolution=0,
        max_points=MAX_GAMUT_PLOT_POINTS,
    )

    with _GAMUT_CACHE_LOCK:
        _GAMUT_CACHE[cache_key] = (recipe_count, details, quality)
        _GAMUT_CACHE.move_to_end(cache_key)
        while len(_GAMUT_CACHE) > _GAMUT_CACHE_MAX_ENTRIES:
            _GAMUT_CACHE.popitem(last=False)

    return (
        recipe_count,
        details,
        {
            **quality,
            "cached": False,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        },
    )


def enumerate_material_gamut(
    materials: list[MaterialParams],
    layer_count: int,
    layer_height_mm: float,
    substrate: str,
) -> tuple[int, MaterialSolverCacheDetails]:
    """Enumerate every ordered recipe and deduplicate its display sRGB."""
    recipe_count, details, _ = enumerate_material_gamut_with_metrics(
        materials,
        layer_count,
        layer_height_mm,
        substrate,
    )
    return recipe_count, details


def match_target_color_in_gamut(
    materials: list[MaterialParams],
    *,
    target_rgb: tuple[int, int, int],
    layer_count: int,
    layer_height_mm: float,
    substrate: str,
    top_k: int = 5,
) -> dict[str, Any]:
    """Find the closest achievable colors & exact layer recipes for a target color."""
    material_count = len(materials)
    if material_count == 0:
        raise ValueError("At least one material is required")
    if layer_count < 1 or layer_count > 10:
        raise ValueError("layer_count must be between 1 and 10")
    top_k_clamped = max(1, min(int(top_k), 12))

    target_rgb_arr = np.asarray(target_rgb, dtype=np.uint8).reshape(1, 3)
    target_lab = rgb_to_lab(target_rgb_arr)[0]
    target_hex = "#{:02X}{:02X}{:02X}".format(*target_rgb)

    recipe_count = material_count ** layer_count
    substrate_linear = np.full((1, 3), 0.0 if substrate == "black" else 1.0, dtype=np.float64)
    E_arr = np.asarray([np.asarray(m.E, dtype=np.float64).reshape(3) for m in materials], dtype=np.float64)
    k_arr = np.asarray([np.asarray(m.k, dtype=np.float64).reshape(3) for m in materials], dtype=np.float64)
    decay_arr = np.exp(-k_arr * float(layer_height_mm))

    matches: list[dict[str, Any]] = []
    if recipe_count <= 262_144:
        # Exact direct scan across all recipes using prefix-tree expansion.
        leaf_linear = _expand_linear_layers(substrate_linear, E_arr, decay_arr, layer_count)
        leaf_srgb = linear_to_srgb_uint8(leaf_linear)
        # Deduplicate by packed sRGB, keeping the first (lexicographically earliest) recipe index.
        packed = (
            (leaf_srgb[:, 0].astype(np.uint32) << 16)
            | (leaf_srgb[:, 1].astype(np.uint32) << 8)
            | leaf_srgb[:, 2].astype(np.uint32)
        )
        _, first_indices = np.unique(packed, return_index=True)
        unique_rgb = leaf_srgb[first_indices]
        unique_lab = rgb_to_lab(unique_rgb)
        target_lab_tile = np.broadcast_to(target_lab[None, :], unique_lab.shape)
        de00_all = np.asarray(delta_e_2000(target_lab_tile, unique_lab), dtype=np.float64)

        order = np.argsort(de00_all)[:top_k_clamped]
        place_values = [material_count ** exp for exp in range(layer_count - 1, -1, -1)]
        for idx in order.tolist():
            rec_num = int(first_indices[idx])
            recipe_indices = [(rec_num // pv) % material_count for pv in place_values]
            rgb_list = [int(v) for v in unique_rgb[idx].tolist()]
            lab_list = [round(float(v), 2) for v in unique_lab[idx].tolist()]
            matches.append(
                {
                    "hex": "#{:02X}{:02X}{:02X}".format(*rgb_list),
                    "rgb": rgb_list,
                    "lab": lab_list,
                    "delta_e00": round(float(de00_all[idx]), 2),
                    "recipe_indices": recipe_indices,
                    "recipe_directory_names": [materials[i].directory_name for i in recipe_indices],
                    "recipe_material_names": [materials[i].name for i in recipe_indices],
                }
            )
    else:
        # Large combinatorial space (>262k): use canonical MITM solver (exact/bounded) for fast response.
        suggestions = suggest_colors_for_target(
            target_rgb_arr[0],
            materials,
            layer_count=layer_count,
            layer_height_mm=float(layer_height_mm),
            substrate=substrate,
            top_k=top_k_clamped,
            min_spacing=0.0,
        )
        for suggestion in suggestions:
            rgb_list = [int(v) for v in np.asarray(suggestion.matched_rgb).reshape(3).tolist()]
            lab_vec = rgb_to_lab(np.asarray([rgb_list], dtype=np.uint8))[0]
            de00_val = float(delta_e_2000(target_lab[None, :], lab_vec[None, :])[0])
            recipe_indices = [int(i) for i in np.asarray(suggestion.recipe).tolist()]
            matches.append(
                {
                    "hex": "#{:02X}{:02X}{:02X}".format(*rgb_list),
                    "rgb": rgb_list,
                    "lab": [round(float(v), 2) for v in lab_vec.tolist()],
                    "delta_e00": round(de00_val, 2),
                    "recipe_indices": recipe_indices,
                    "recipe_directory_names": [materials[i].directory_name for i in recipe_indices],
                    "recipe_material_names": [materials[i].name for i in recipe_indices],
                }
            )
        matches.sort(key=lambda item: item["delta_e00"])

    best_de = matches[0]["delta_e00"] if matches else 999.0
    return {
        "target_hex": target_hex,
        "target_rgb": [int(v) for v in target_rgb],
        "target_lab": [round(float(v), 2) for v in target_lab.tolist()],
        "reachable": bool(best_de <= 2.3),
        "best_delta_e00": round(float(best_de), 2),
        "matches": matches,
    }


def build_material_cache_details(
    cache: MaterialSolverCache | _MaterialDetailsArrayView,
    *,
    palette_hash: str,
    grid_resolution: int,
    max_points: int = 8000,
) -> MaterialSolverCacheDetails:
    """Build a LUT-details-shaped visualization payload from a solver cache.
    从求解器缓存生成与 LUT 详情同构的可视化载荷。

    Args:
        cache: Loaded solver cache. (已加载的求解器缓存)
        palette_hash: Opaque cache record ID (historic API field name).
            (调色板规范指纹，用于可追溯性)
        grid_resolution: Effective Lab grid resolution that produced this
            cache; used both for total-cell-count fallback and the response
            metadata. (该缓存对应的 Lab 网格分辨率)
        max_points: Upper bound on plotted scatter points; values above are
            uniformly downsampled. (散点上限，超出时等距下采样)

    Returns:
        :class:`MaterialSolverCacheDetails` ready for API serialization.
        可直接用于 API 序列化的 :class:`MaterialSolverCacheDetails`。
    """
    rgb_full = np.asarray(cache.achieved_srgb, dtype=np.float32)
    lab_full = np.asarray(cache.achieved_lab, dtype=np.float32)
    if rgb_full.size == 0 or lab_full.size == 0:
        # Empty cache: still emit a well-formed payload so the frontend can
        # show a "no points" empty state instead of crashing.
        # 空缓存：仍返回结构正确的载荷，前端按"无数据"空态渲染。
        rgb_full = np.zeros((0, 3), dtype=np.float32)
        lab_full = np.zeros((0, 3), dtype=np.float32)

    rgb, lab = _downsample_points(rgb_full, lab_full, max_points=max_points)

    coverage_stats = LutCoverageStats(
        entry_count=int(rgb_full.shape[0]),
        plotted_point_count=int(rgb.shape[0]),
        l_range=_axis_range(lab_full[:, 0] if lab_full.size else np.empty(0, dtype=np.float32)),
        a_range=_axis_range(lab_full[:, 1] if lab_full.size else np.empty(0, dtype=np.float32)),
        b_range=_axis_range(lab_full[:, 2] if lab_full.size else np.empty(0, dtype=np.float32)),
        r_range=_axis_range(rgb_full[:, 0] if rgb_full.size else np.empty(0, dtype=np.float32)),
        g_range=_axis_range(rgb_full[:, 1] if rgb_full.size else np.empty(0, dtype=np.float32)),
        b_rgb_range=_axis_range(rgb_full[:, 2] if rgb_full.size else np.empty(0, dtype=np.float32)),
    )

    lab_points = tuple(
        LutPlotPoint(
            x=round(float(lab_value[1]), 6),
            y=round(float(lab_value[2]), 6),
            hex_color=_rgb_to_hex(color),
            rgb=(int(color[0]), int(color[1]), int(color[2])),
            label=f"{index + 1}",
        )
        for index, (lab_value, color) in enumerate(zip(lab, rgb, strict=False))
    )
    lab_points_3d = tuple(
        LutPlotPoint3D(
            l=round(float(lab_value[0]), 6),
            a=round(float(lab_value[1]), 6),
            b=round(float(lab_value[2]), 6),
            hex_color=_rgb_to_hex(color),
            rgb=(int(color[0]), int(color[1]), int(color[2])),
            label=f"{index + 1}",
        )
        for index, (lab_value, color) in enumerate(zip(lab, rgb, strict=False))
    )
    rgb_points = tuple(
        LutPlotPoint(
            x=round(float(projected[0]), 6),
            y=round(float(projected[1]), 6),
            hex_color=_rgb_to_hex(color),
            rgb=(int(color[0]), int(color[1]), int(color[2])),
            label=f"{index + 1}",
        )
        for index, (color, projected) in enumerate(
            zip(rgb, _project_rgb_points(rgb), strict=False)
        )
    )

    metadata = cache.metadata if isinstance(cache.metadata, dict) else {}
    layer_count_raw = metadata.get("layer_count")
    layer_count = (
        int(layer_count_raw) if isinstance(layer_count_raw, (int, float)) else 0
    )
    layer_height_raw = metadata.get("layer_height_mm")
    layer_height_mm = (
        float(layer_height_raw)
        if isinstance(layer_height_raw, (int, float))
        else 0.0
    )
    substrate_raw = metadata.get("substrate")
    substrate = str(substrate_raw) if isinstance(substrate_raw, str) else "white"
    total_cells = _coerce_total_cells(metadata, grid_resolution)

    return MaterialSolverCacheDetails(
        palette_hash=palette_hash,
        layer_count=layer_count,
        layer_height_mm=layer_height_mm,
        substrate=substrate,
        grid_resolution=int(grid_resolution),
        valid_cell_count=int(rgb_full.shape[0]),
        total_cell_count=total_cells,
        coverage_stats=coverage_stats,
        lab_points=lab_points,
        lab_points_3d=lab_points_3d,
        lab_hull=_compute_lab_hull(lab_full),
        rgb_points=rgb_points,
    )


def build_material_runtime_details(
    runtime: MaterialCandidateRuntime,
    *,
    max_points: int = 8000,
) -> MaterialSolverRuntimeDetails:
    """Build a LUT-details-shaped payload from a hybrid candidate runtime.
    从 hybrid candidate runtime 生成与 LUT 详情同构的可视化载荷。

    Args:
        runtime: Loaded or newly built candidate runtime. (候选运行时)
        max_points: Upper bound on plotted scatter points; values above are
            uniformly downsampled. (散点数上限)

    Returns:
        MaterialSolverRuntimeDetails: Chart-ready visualization payload.
            (可直接用于图表渲染的可视化载荷)
    """
    metadata = dict(runtime.metadata if isinstance(runtime.metadata, dict) else {})
    candidate_budget = int(
        metadata.get("candidate_budget", runtime.valid_cell_count)
    )
    candidate_count = int(
        metadata.get("candidate_count", runtime.valid_cell_count)
    )
    metadata["total_cell_count"] = candidate_budget
    grid_resolution = int(
        metadata.get("lab_grid_resolution", metadata.get("grid_resolution", 64))
    )
    details = build_material_cache_details(
        _MaterialDetailsArrayView(
            achieved_srgb=np.asarray(runtime.achieved_srgb),
            achieved_lab=np.asarray(runtime.achieved_lab),
            metadata=metadata,
        ),
        palette_hash=runtime.palette_hash,
        grid_resolution=grid_resolution,
        max_points=max_points,
    )
    return MaterialSolverRuntimeDetails(
        palette_hash=details.palette_hash,
        layer_count=details.layer_count,
        layer_height_mm=details.layer_height_mm,
        substrate=details.substrate,
        grid_resolution=details.grid_resolution,
        valid_cell_count=details.valid_cell_count,
        total_cell_count=details.total_cell_count,
        candidate_budget=candidate_budget,
        candidate_count=candidate_count,
        coverage_stats=details.coverage_stats,
        lab_points=details.lab_points,
        lab_points_3d=details.lab_points_3d,
        lab_hull=details.lab_hull,
        rgb_points=details.rgb_points,
    )
