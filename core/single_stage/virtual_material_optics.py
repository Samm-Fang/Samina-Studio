"""Physics-grounded Kubelka-Munk optical estimation for virtual filaments and TD fit comparison.

This module bridges single-scalar filament Transmission Distance (TD, mm) and sRGB color
into the canonical Stage A Beer-Lambert reflection parameters ``(E, k)`` used across
Lumina / Samina Studio:

    C_next = E + (C_prev - E) * exp(-k * t)

Key optical principles (``kubelka_munk_td_v2``):
1. Equilibrium reflectance ``E`` is derived directly from sRGB via ``srgb_to_linear`` so
   optically thick layers match the target sRGB color with zero equilibrium shift.
2. Internal bulk reflectance is bounded to ``[0.03, 0.94]`` (Fresnel / Saunderson polymer
   surface boundary for refractive index n ~ 1.46) when computing Kubelka-Munk absorption
   to scattering ratios ``K/S = (1 - E_km)^2 / (2 * E_km)``.
3. Given nominal Transmission Distance ``td_mm`` (defined as the thickness blocking 99%
   of incident luminance, ``T_luma(td_mm) = 0.01``), the single scalar scattering
   coefficient ``S`` is solved monotonically via exact Kubelka-Munk transmittance.
4. Exact Kubelka-Munk reflectance curves over white (Rg=1) and black (Rg=0) substrates
   across 1..10 layers are projected onto per-channel Beer-Lambert attenuation ``k_c``
   so virtual filaments exhibit realistic spectral channel anisotropy (absorbed channels
   attenuate faster than reflected channels) while remaining 100% compatible with the
   canonical Stage A solver, gamut enumerator, and 3MF pipeline.

All real-material TD comparison helpers in this module are strictly read-only and never
modify persisted material archives.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Sequence

import cv2
import numpy as np

from core.colorchecker.color_metrics import delta_e_2000, delta_e_76
from core.material_color_solver import (
    beer_lambert_layer,
    linear_to_srgb_float,
    srgb_to_linear,
)
from core.single_stage.material_td_adapter import ConstrainedTdSrgbAdapterV1


def _parse_hex_srgb(raw_hex: str) -> tuple[str, tuple[int, int, int]]:
    if not isinstance(raw_hex, str):
        raise ValueError("hex_color must be a #RRGGBB string")
    cleaned = raw_hex.strip().lstrip("#").upper()
    if len(cleaned) == 3:
        cleaned = "".join(ch * 2 for ch in cleaned)
    if len(cleaned) != 6 or any(ch not in "0123456789ABCDEF" for ch in cleaned):
        raise ValueError(f"hex_color must be #RRGGBB, got {raw_hex!r}")
    rgb = (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))
    return f"#{cleaned}", rgb

VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3 = "saunderson_km_td_v3"
VIRTUAL_OPTICS_MODEL_KM_V2 = "kubelka_munk_td_v2"
VIRTUAL_OPTICS_MODEL_NEUTRAL_V1 = "neutral_attenuation_v1"

KM_REFLECTANCE_MIN = 0.03
KM_REFLECTANCE_MAX = 0.94
KM_TD_TRANSMITTANCE_THRESHOLD = 0.01

# Saunderson polymer-air interface constants for PLA (n ~ 1.46):
# r_e ~ 0.04 (Fresnel external specular reflectance),
# r_i = 1 - (1 - r_e) / n^2 ~ 0.596 (diffuse internal total reflection).
SAUNDERSON_EXTERNAL_REFLECTANCE = 0.04
SAUNDERSON_INTERNAL_REFLECTANCE = 0.596
SAUNDERSON_TWO_PASS_TD_SCALE = 2.08
SAUNDERSON_KM_REFLECTANCE_MIN = 0.10
SAUNDERSON_KM_REFLECTANCE_MAX = 0.863
SAUNDERSON_CHROMATIC_K_SATURATION = 25.0
SAUNDERSON_SUBSTRATE_WHITE_INT = 0.96
SAUNDERSON_SUBSTRATE_BLACK_INT = 0.01

MAX_VIRTUAL_TD_MM = 100.0
MIN_K_ATTENUATION = 0.02
MAX_K_ATTENUATION = 160.0

_LUMA_WEIGHTS = np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)
_COARSE_K_GRID = np.geomspace(MIN_K_ATTENUATION, MAX_K_ATTENUATION, 180, dtype=np.float64)


@dataclass(frozen=True)
class VirtualOpticsResult:
    """Derived optical parameters for a virtual filament."""

    hex_color: str
    srgb: tuple[int, int, int]
    E: tuple[float, float, float]
    k: tuple[float, float, float]
    td_mm: float
    scattering_s: float | None
    model: str
    layer_height_mm: float


def _rgb255_to_lab(rgb_arr: np.ndarray) -> np.ndarray:
    arr = np.clip(np.asarray(rgb_arr, dtype=np.float32), 0.0, 255.0) / 255.0
    lab = cv2.cvtColor(arr.reshape(-1, 1, 3), cv2.COLOR_RGB2LAB).reshape(-1, 3)
    return lab.astype(np.float64)


def _rgb_to_hex(rgb: Sequence[int]) -> str:
    r, g, b = (int(np.clip(round(float(v)), 0, 255)) for v in rgb)
    return f"#{r:02X}{g:02X}{b:02X}"


def _km_reflectance(E_km: np.ndarray, S: float, thicknesses_mm: np.ndarray, rg: float) -> np.ndarray:
    """Exact Kubelka-Munk reflectance R(t) for shape (3,) E_km and (N,) thicknesses."""
    b = (1.0 - E_km * E_km) / (2.0 * E_km)
    x = np.minimum(b[:, None] * S * thicknesses_mm[None, :], 300.0)
    em2x = np.exp(-2.0 * x)
    Ec = E_km[:, None]
    num = Ec * (1.0 - rg * Ec) - (Ec - rg) * em2x
    den = (1.0 - rg * Ec) - Ec * (Ec - rg) * em2x
    return np.clip(num / np.maximum(den, 1e-12), 0.0, 1.0)


def _km_transmittance(E_km: np.ndarray, S: float, thickness_mm: float) -> np.ndarray:
    """Exact Kubelka-Munk transmittance T(t) for shape (3,) E_km at scalar thickness."""
    b = (1.0 - E_km * E_km) / (2.0 * E_km)
    x = np.minimum(b * S * thickness_mm, 300.0)
    emx = np.exp(-x)
    em2x = emx * emx
    num = (1.0 - E_km * E_km) * emx
    den = np.maximum(1.0 - E_km * E_km * em2x, 1e-12)
    return np.clip(num / den, 0.0, 1.0)


def _saunderson_forward(
    R_km: np.ndarray,
    r_e: float = SAUNDERSON_EXTERNAL_REFLECTANCE,
    r_i: float = SAUNDERSON_INTERNAL_REFLECTANCE,
) -> np.ndarray:
    """Map internal Kubelka-Munk reflectance to external measured reflectance."""
    return r_e + (1.0 - r_e) * (1.0 - r_i) * R_km / np.maximum(1.0 - r_i * R_km, 1e-12)


def _saunderson_inverse(
    R_meas: np.ndarray,
    r_e: float = SAUNDERSON_EXTERNAL_REFLECTANCE,
    r_i: float = SAUNDERSON_INTERNAL_REFLECTANCE,
) -> np.ndarray:
    """Invert Saunderson surface reflection from measured reflectance to internal bulk reflectance."""
    R_m = np.clip(np.asarray(R_meas, dtype=np.float64), r_e + 1e-4, 0.995)
    num = R_m - r_e
    den = (1.0 - r_e) * (1.0 - r_i) + r_i * num
    return np.clip(num / np.maximum(den, 1e-12), 0.01, 0.995)


def _saunderson_km_transmittance(
    E_int: np.ndarray,
    S: float,
    thickness_mm: float,
    *,
    r_e: float = SAUNDERSON_EXTERNAL_REFLECTANCE,
    r_i: float = SAUNDERSON_INTERNAL_REFLECTANCE,
) -> np.ndarray:
    """Two-interface Saunderson-corrected Kubelka-Munk transmittance T_ext(t)."""
    T_km = _km_transmittance(E_int, S, thickness_mm)
    R0_km = _km_reflectance(E_int, S, np.array([thickness_mm], dtype=np.float64), 0.0)[:, 0]
    num = (1.0 - r_e) * (1.0 - r_i) * T_km
    den = np.maximum((1.0 - r_i * R0_km) ** 2 - (r_i * T_km) ** 2, 1e-12)
    return np.clip(num / den, 0.0, 1.0)


def solve_saunderson_km_scattering_from_td(
    E_linear: np.ndarray,
    td_mm: float,
    *,
    threshold: float = KM_TD_TRANSMITTANCE_THRESHOLD,
) -> float:
    """Solve scalar Saunderson-KM scattering S (1/mm) so T_ext_luma(td_eff; S) == threshold."""
    if not math.isfinite(td_mm) or td_mm <= 0.0 or td_mm > MAX_VIRTUAL_TD_MM:
        raise ValueError(
            f"TD must be a finite number in (0, {MAX_VIRTUAL_TD_MM:g}] mm, got {td_mm!r}"
        )
    E_int = np.clip(
        _saunderson_inverse(np.asarray(E_linear, dtype=np.float64).reshape(3)),
        SAUNDERSON_KM_REFLECTANCE_MIN,
        SAUNDERSON_KM_REFLECTANCE_MAX,
    )
    eff_td = float(td_mm) / SAUNDERSON_TWO_PASS_TD_SCALE
    lo, hi = 1e-4, 500.0
    while float(np.dot(_LUMA_WEIGHTS, _saunderson_km_transmittance(E_int, hi, eff_td))) > threshold and hi < 1e6:
        hi *= 4.0
    for _ in range(52):
        mid = 0.5 * (lo + hi)
        t_luma = float(np.dot(_LUMA_WEIGHTS, _saunderson_km_transmittance(E_int, mid, eff_td)))
        if t_luma > threshold:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def solve_saunderson_km_td_from_scattering(
    E_linear: np.ndarray,
    scattering_s: float,
    *,
    threshold: float = KM_TD_TRANSMITTANCE_THRESHOLD,
) -> float:
    """Solve nominal TD (mm) corresponding to Saunderson-KM scattering S."""
    E_int = np.clip(
        _saunderson_inverse(np.asarray(E_linear, dtype=np.float64).reshape(3)),
        SAUNDERSON_KM_REFLECTANCE_MIN,
        SAUNDERSON_KM_REFLECTANCE_MAX,
    )
    lo, hi = 1e-4, MAX_VIRTUAL_TD_MM * 2.0
    for _ in range(52):
        mid = 0.5 * (lo + hi)
        eff_mid = mid / SAUNDERSON_TWO_PASS_TD_SCALE
        t_luma = float(np.dot(_LUMA_WEIGHTS, _saunderson_km_transmittance(E_int, scattering_s, eff_mid)))
        if t_luma > threshold:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def project_saunderson_km_to_beer_lambert_k(
    E_linear: np.ndarray,
    scattering_s: float,
    *,
    layer_height_mm: float = 0.08,
    reference_layers: int = 10,
) -> np.ndarray:
    """Project Saunderson-KM (E, S) curves over white/black substrates onto per-channel Beer-Lambert k."""
    E_int = np.clip(
        _saunderson_inverse(np.asarray(E_linear, dtype=np.float64).reshape(3)),
        SAUNDERSON_KM_REFLECTANCE_MIN,
        SAUNDERSON_KM_REFLECTANCE_MAX,
    )
    t = np.arange(1, reference_layers + 1, dtype=np.float64) * float(layer_height_mm)
    rw_ext = _saunderson_forward(_km_reflectance(E_int, scattering_s, t, SAUNDERSON_SUBSTRATE_WHITE_INT))
    rb_ext = _saunderson_forward(_km_reflectance(E_int, scattering_s, t, SAUNDERSON_SUBSTRATE_BLACK_INT))
    E_ext = _saunderson_forward(E_int)
    c0_w = _saunderson_forward(np.full(3, SAUNDERSON_SUBSTRATE_WHITE_INT, dtype=np.float64))
    c0_b = _saunderson_forward(np.full(3, SAUNDERSON_SUBSTRATE_BLACK_INT, dtype=np.float64))
    ex_coarse = np.exp(-_COARSE_K_GRID[:, None] * t[None, :])

    k_out = np.zeros(3, dtype=np.float64)
    for ch in range(3):
        ec = float(E_ext[ch])
        err = np.sum(
            (ec + (float(c0_w[ch]) - ec) * ex_coarse - rw_ext[ch][None, :]) ** 2
            + (ec + (float(c0_b[ch]) - ec) * ex_coarse - rb_ext[ch][None, :]) ** 2,
            axis=1,
        )
        best_idx = int(np.argmin(err))
        lo_k = _COARSE_K_GRID[max(0, best_idx - 1)]
        hi_k = _COARSE_K_GRID[min(len(_COARSE_K_GRID) - 1, best_idx + 1)]
        fine_grid = np.linspace(lo_k, hi_k, 40, dtype=np.float64)
        ex_fine = np.exp(-fine_grid[:, None] * t[None, :])
        err_fine = np.sum(
            (ec + (float(c0_w[ch]) - ec) * ex_fine - rw_ext[ch][None, :]) ** 2
            + (ec + (float(c0_b[ch]) - ec) * ex_fine - rb_ext[ch][None, :]) ** 2,
            axis=1,
        )
        k_out[ch] = float(fine_grid[int(np.argmin(err_fine))])

    # Polychromatic RGB passband soft saturation on chromatic absorption excess:
    # prevents thin white-substrate layers (L1-L3) from clipping absorbed channels to 0
    # ("fluorescent/overexposed" artifact) while leaving neutral black/white untouched
    # and preserving strict 1/TD monotonicity across all channels.
    k_min = float(np.min(k_out))
    delta_k = np.maximum(k_out - k_min, 0.0)
    k_sat = SAUNDERSON_CHROMATIC_K_SATURATION + 1.5 * k_min
    k_out = k_min + delta_k / (1.0 + delta_k / k_sat)
    return np.clip(k_out, MIN_K_ATTENUATION, MAX_K_ATTENUATION)


def solve_km_scattering_from_td(
    E_linear: np.ndarray,
    td_mm: float,
    *,
    threshold: float = KM_TD_TRANSMITTANCE_THRESHOLD,
) -> float:
    """Solve scalar Kubelka-Munk scattering S (1/mm) so T_luma(td_mm; S) == threshold."""
    if not math.isfinite(td_mm) or td_mm <= 0.0 or td_mm > MAX_VIRTUAL_TD_MM:
        raise ValueError(
            f"TD must be a finite number in (0, {MAX_VIRTUAL_TD_MM:g}] mm, got {td_mm!r}"
        )
    E_km = np.clip(np.asarray(E_linear, dtype=np.float64).reshape(3), KM_REFLECTANCE_MIN, KM_REFLECTANCE_MAX)
    lo, hi = 1e-4, 500.0
    # Expand upper bound defensively for ultra-small TD values.
    while float(np.dot(_LUMA_WEIGHTS, _km_transmittance(E_km, hi, td_mm))) > threshold and hi < 1e6:
        hi *= 4.0
    for _ in range(52):
        mid = 0.5 * (lo + hi)
        t_luma = float(np.dot(_LUMA_WEIGHTS, _km_transmittance(E_km, mid, td_mm)))
        if t_luma > threshold:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def solve_km_td_from_scattering(
    E_linear: np.ndarray,
    scattering_s: float,
    *,
    threshold: float = KM_TD_TRANSMITTANCE_THRESHOLD,
) -> float:
    """Solve nominal TD (mm) where T_luma(td_mm; S) == threshold."""
    E_km = np.clip(np.asarray(E_linear, dtype=np.float64).reshape(3), KM_REFLECTANCE_MIN, KM_REFLECTANCE_MAX)
    lo, hi = 1e-4, MAX_VIRTUAL_TD_MM * 2.0
    for _ in range(52):
        mid = 0.5 * (lo + hi)
        t_luma = float(np.dot(_LUMA_WEIGHTS, _km_transmittance(E_km, scattering_s, mid)))
        if t_luma > threshold:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def project_km_to_beer_lambert_k(
    E_linear: np.ndarray,
    scattering_s: float,
    *,
    layer_height_mm: float = 0.08,
    reference_layers: int = 10,
) -> np.ndarray:
    """Project Kubelka-Munk (E, S) onto optimal per-channel Beer-Lambert k vector."""
    E_km = np.clip(np.asarray(E_linear, dtype=np.float64).reshape(3), KM_REFLECTANCE_MIN, KM_REFLECTANCE_MAX)
    t = np.arange(1, reference_layers + 1, dtype=np.float64) * float(layer_height_mm)
    rw = _km_reflectance(E_km, scattering_s, t, 1.0)
    rb = _km_reflectance(E_km, scattering_s, t, 0.0)
    ex_coarse = np.exp(-_COARSE_K_GRID[:, None] * t[None, :])

    k_out = np.zeros(3, dtype=np.float64)
    for ch in range(3):
        ec = float(E_km[ch])
        err = np.sum(
            (ec + (1.0 - ec) * ex_coarse - rw[ch][None, :]) ** 2
            + (ec - ec * ex_coarse - rb[ch][None, :]) ** 2,
            axis=1,
        )
        best_idx = int(np.argmin(err))
        lo_k = _COARSE_K_GRID[max(0, best_idx - 1)]
        hi_k = _COARSE_K_GRID[min(len(_COARSE_K_GRID) - 1, best_idx + 1)]
        fine_grid = np.linspace(lo_k, hi_k, 40, dtype=np.float64)
        ex_fine = np.exp(-fine_grid[:, None] * t[None, :])
        err_fine = np.sum(
            (ec + (1.0 - ec) * ex_fine - rw[ch][None, :]) ** 2
            + (ec - ec * ex_fine - rb[ch][None, :]) ** 2,
            axis=1,
        )
        k_out[ch] = float(fine_grid[int(np.argmin(err_fine))])

    # Polychromatic RGB passband soft saturation on chromatic absorption excess:
    # prevents thin white-substrate layers (L1-L3) from clipping absorbed channels to 0
    # ("fluorescent/overexposed" artifact) while leaving neutral black/white untouched
    # and preserving strict 1/TD monotonicity across all channels.
    k_min = float(np.min(k_out))
    delta_k = np.maximum(k_out - k_min, 0.0)
    k_sat = SAUNDERSON_CHROMATIC_K_SATURATION + 1.5 * k_min
    k_out = k_min + delta_k / (1.0 + delta_k / k_sat)
    return np.clip(k_out, MIN_K_ATTENUATION, MAX_K_ATTENUATION)


def derive_virtual_material_optics(
    hex_color: str,
    td_mm: float,
    *,
    layer_height_mm: float = 0.08,
    model: str = VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3,
) -> VirtualOpticsResult:
    """Derive canonical Stage A (E, k) parameters from equilibrium sRGB hex and TD (mm)."""
    if isinstance(td_mm, bool) or not isinstance(td_mm, (int, float)):
        raise ValueError("TD must be a finite positive number in mm (> 0)")
    td_val = float(td_mm)
    if not math.isfinite(td_val) or td_val <= 0.0 or td_val > MAX_VIRTUAL_TD_MM:
        raise ValueError(
            f"TD is outside the representable optical range (0, {MAX_VIRTUAL_TD_MM:g}] mm"
        )
    if not math.isfinite(layer_height_mm) or layer_height_mm <= 0.0 or layer_height_mm > 1.0:
        raise ValueError("layer_height_mm must be within (0, 1.0] mm")

    canonical_hex, srgb = _parse_hex_srgb(hex_color)
    E_linear = srgb_to_linear(np.asarray(srgb, dtype=np.uint8)).astype(np.float64)

    if model == VIRTUAL_OPTICS_MODEL_NEUTRAL_V1:
        attenuation = round(ConstrainedTdSrgbAdapterV1.TAU_REFERENCE / td_val, 6)
        if not math.isfinite(attenuation) or attenuation <= 0.0:
            raise ValueError("TD is outside the representable optical range")
        k_vec = np.array([attenuation, attenuation, attenuation], dtype=np.float64)
        scattering_s: float | None = None
    elif model == VIRTUAL_OPTICS_MODEL_KM_V2:
        scattering_s = solve_km_scattering_from_td(E_linear, td_val)
        k_vec = project_km_to_beer_lambert_k(
            E_linear,
            scattering_s,
            layer_height_mm=float(layer_height_mm),
            reference_layers=10,
        )
        k_vec = np.round(k_vec, 6)
        scattering_s = round(float(scattering_s), 6)
    elif model == VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3:
        scattering_s = solve_saunderson_km_scattering_from_td(E_linear, td_val)
        k_vec = project_saunderson_km_to_beer_lambert_k(
            E_linear,
            scattering_s,
            layer_height_mm=float(layer_height_mm),
            reference_layers=10,
        )
        k_vec = np.round(k_vec, 6)
        scattering_s = round(float(scattering_s), 6)
    else:
        raise ValueError(f"Unsupported virtual optical model: {model!r}")

    if not np.all(np.isfinite(k_vec)) or np.any(k_vec <= 0.0):
        raise ValueError("Derived optical attenuation is outside the representable range")

    return VirtualOpticsResult(
        hex_color=canonical_hex,
        srgb=(int(srgb[0]), int(srgb[1]), int(srgb[2])),
        E=(float(E_linear[0]), float(E_linear[1]), float(E_linear[2])),
        k=(float(k_vec[0]), float(k_vec[1]), float(k_vec[2])),
        td_mm=td_val,
        scattering_s=scattering_s,
        model=model,
        layer_height_mm=float(layer_height_mm),
    )


def _simulate_beer_lambert_layers(
    E: np.ndarray,
    k: np.ndarray,
    c0: np.ndarray,
    *,
    layer_height_mm: float,
    max_layers: int,
) -> np.ndarray:
    """Return shape (max_layers, 3) sRGB float values in [0, 255]."""
    c = np.asarray(c0, dtype=np.float64).reshape(3).copy()
    E_arr = np.asarray(E, dtype=np.float64).reshape(3)
    k_arr = np.asarray(k, dtype=np.float64).reshape(3)
    out = np.zeros((max_layers, 3), dtype=np.float64)
    for idx in range(max_layers):
        c = beer_lambert_layer(c, E_arr, k_arr, layer_height_mm)
        out[idx] = np.clip(linear_to_srgb_float(c) * 255.0, 0.0, 255.0)
    return out


def estimate_effective_km_td_mm(
    E_real: np.ndarray,
    k_real: np.ndarray,
    *,
    C0_white: np.ndarray | None = None,
    C0_black: np.ndarray | None = None,
    layer_height_mm: float = 0.08,
    max_layers: int = 10,
    model: str = VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3,
) -> tuple[float, float, float]:
    """Invert Kubelka-Munk to estimate the effective TD (mm) of a real fitted material.

    Returns ``(estimated_td_mm, best_scattering_s, best_fit_mean_delta_e00)``.
    """
    E_arr = np.asarray(E_real, dtype=np.float64).reshape(3)
    k_arr = np.asarray(k_real, dtype=np.float64).reshape(3)
    c0_w = np.ones(3, dtype=np.float64) if C0_white is None else np.asarray(C0_white, dtype=np.float64).reshape(3)
    c0_b = np.zeros(3, dtype=np.float64) if C0_black is None else np.asarray(C0_black, dtype=np.float64).reshape(3)

    real_w = _simulate_beer_lambert_layers(E_arr, k_arr, c0_w, layer_height_mm=layer_height_mm, max_layers=max_layers)
    real_b = _simulate_beer_lambert_layers(E_arr, k_arr, c0_b, layer_height_mm=layer_height_mm, max_layers=max_layers)
    real_lab = _rgb255_to_lab(np.vstack([real_w, real_b]))

    use_saunderson = model == VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3
    project_fn = project_saunderson_km_to_beer_lambert_k if use_saunderson else project_km_to_beer_lambert_k
    solve_td_fn = solve_saunderson_km_td_from_scattering if use_saunderson else solve_km_td_from_scattering

    s_coarse = np.geomspace(0.08, 80.0, 72, dtype=np.float64)
    best_de = float("inf")
    best_s = 2.0
    for cand_s in s_coarse:
        k_cand = project_fn(
            E_arr,
            float(cand_s),
            layer_height_mm=layer_height_mm,
            reference_layers=max_layers,
        )
        pred_w = _simulate_beer_lambert_layers(E_arr, k_cand, c0_w, layer_height_mm=layer_height_mm, max_layers=max_layers)
        pred_b = _simulate_beer_lambert_layers(E_arr, k_cand, c0_b, layer_height_mm=layer_height_mm, max_layers=max_layers)
        de = float(np.mean(delta_e_2000(real_lab, _rgb255_to_lab(np.vstack([pred_w, pred_b])))))
        if de < best_de:
            best_de = de
            best_s = float(cand_s)

    # Local refinement around coarse best S
    lo_s = max(0.02, best_s / 1.35)
    hi_s = best_s * 1.35
    for cand_s in np.linspace(lo_s, hi_s, 21, dtype=np.float64):
        k_cand = project_fn(
            E_arr,
            float(cand_s),
            layer_height_mm=layer_height_mm,
            reference_layers=max_layers,
        )
        pred_w = _simulate_beer_lambert_layers(E_arr, k_cand, c0_w, layer_height_mm=layer_height_mm, max_layers=max_layers)
        pred_b = _simulate_beer_lambert_layers(E_arr, k_cand, c0_b, layer_height_mm=layer_height_mm, max_layers=max_layers)
        de = float(np.mean(delta_e_2000(real_lab, _rgb255_to_lab(np.vstack([pred_w, pred_b])))))
        if de < best_de:
            best_de = de
            best_s = float(cand_s)

    estimated_td = solve_td_fn(E_arr, best_s)
    return round(float(estimated_td), 3), round(float(best_s), 4), round(float(best_de), 3)


def _grade_fit(mean_delta_e00: float) -> str:
    if mean_delta_e00 <= 3.0:
        return "excellent"
    if mean_delta_e00 <= 6.0:
        return "good"
    if mean_delta_e00 <= 12.0:
        return "fair"
    return "divergent"


def compare_material_with_td_reference(
    *,
    E_real: Sequence[float],
    k_real: Sequence[float],
    reference_hex: str,
    reference_td_mm: float,
    C0_white: Sequence[float] | None = None,
    C0_black: Sequence[float] | None = None,
    layer_height_mm: float = 0.08,
    max_layers: int = 10,
    model: str = VIRTUAL_OPTICS_MODEL_SAUNDERSON_KM_V3,
) -> dict[str, Any]:
    """Read-only comparison between a real fitted material and a reference (Hex, TD).

    Never mutates any archive files; evaluates both optical curves side-by-side over
    white and black substrates for 1..max_layers.
    """
    layers = int(max_layers)
    if layers < 1 or layers > 20:
        raise ValueError("max_layers must be between 1 and 20")
    lh = float(layer_height_mm)
    if not math.isfinite(lh) or lh <= 0.0 or lh > 1.0:
        raise ValueError("layer_height_mm must be within (0, 1.0] mm")

    E_arr = np.asarray(E_real, dtype=np.float64).reshape(3)
    k_arr = np.asarray(k_real, dtype=np.float64).reshape(3)
    c0_w = np.ones(3, dtype=np.float64) if C0_white is None else np.asarray(C0_white, dtype=np.float64).reshape(3)
    c0_b = np.zeros(3, dtype=np.float64) if C0_black is None else np.asarray(C0_black, dtype=np.float64).reshape(3)

    ref_optics = derive_virtual_material_optics(
        reference_hex,
        reference_td_mm,
        layer_height_mm=lh,
        model=model,
    )
    E_ref = np.asarray(ref_optics.E, dtype=np.float64)
    k_ref = np.asarray(ref_optics.k, dtype=np.float64)

    real_eq_rgb_f = np.clip(linear_to_srgb_float(E_arr) * 255.0, 0.0, 255.0)
    real_eq_rgb = [int(round(v)) for v in real_eq_rgb_f.tolist()]
    real_eq_hex = _rgb_to_hex(real_eq_rgb)
    ref_eq_rgb = list(ref_optics.srgb)
    ref_eq_hex = ref_optics.hex_color

    eq_lab_real = _rgb255_to_lab(real_eq_rgb_f[None, :])
    eq_lab_ref = _rgb255_to_lab(np.asarray(ref_eq_rgb, dtype=np.float64)[None, :])
    eq_de00 = float(delta_e_2000(eq_lab_real, eq_lab_ref)[0])
    eq_de76 = float(delta_e_76(eq_lab_real, eq_lab_ref)[0])

    real_w = _simulate_beer_lambert_layers(E_arr, k_arr, c0_w, layer_height_mm=lh, max_layers=layers)
    real_b = _simulate_beer_lambert_layers(E_arr, k_arr, c0_b, layer_height_mm=lh, max_layers=layers)
    ref_w = _simulate_beer_lambert_layers(E_ref, k_ref, c0_w, layer_height_mm=lh, max_layers=layers)
    ref_b = _simulate_beer_lambert_layers(E_ref, k_ref, c0_b, layer_height_mm=lh, max_layers=layers)

    de_w = np.asarray(delta_e_2000(_rgb255_to_lab(real_w), _rgb255_to_lab(ref_w)), dtype=np.float64)
    de_b = np.asarray(delta_e_2000(_rgb255_to_lab(real_b), _rgb255_to_lab(ref_b)), dtype=np.float64)
    de_all = np.concatenate([de_w, de_b])

    def _build_layer_rows(real_arr: np.ndarray, ref_arr: np.ndarray, de_arr: np.ndarray) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for idx in range(layers):
            r_rgb = [int(round(v)) for v in real_arr[idx].tolist()]
            v_rgb = [int(round(v)) for v in ref_arr[idx].tolist()]
            rows.append(
                {
                    "layer": idx + 1,
                    "thickness_mm": round((idx + 1) * lh, 4),
                    "real_rgb": r_rgb,
                    "real_hex": _rgb_to_hex(r_rgb),
                    "reference_rgb": v_rgb,
                    "reference_hex": _rgb_to_hex(v_rgb),
                    "delta_e00": round(float(de_arr[idx]), 2),
                }
            )
        return rows

    estimated_td_mm, estimated_s, km_intrinsic_de00 = estimate_effective_km_td_mm(
        E_arr,
        k_arr,
        C0_white=c0_w,
        C0_black=c0_b,
        layer_height_mm=lh,
        max_layers=layers,
        model=model,
    )

    mean_de00 = float(np.mean(de_all))
    max_de00 = float(np.max(de_all))
    real_aniso = float(np.max(k_arr) / max(float(np.min(k_arr)), 1e-6))
    ref_aniso = float(np.max(k_ref) / max(float(np.min(k_ref)), 1e-6))

    return {
        "model": model,
        "layer_height_mm": lh,
        "max_layers": layers,
        "real_equilibrium_rgb": real_eq_rgb,
        "real_equilibrium_hex": real_eq_hex,
        "reference_rgb": ref_eq_rgb,
        "reference_hex": ref_eq_hex,
        "equilibrium_delta_e00": round(eq_de00, 2),
        "equilibrium_delta_e76": round(eq_de76, 2),
        "real_k": [round(float(v), 4) for v in k_arr.tolist()],
        "reference_k": [round(float(v), 4) for v in k_ref.tolist()],
        "real_anisotropy_ratio": round(real_aniso, 2),
        "reference_anisotropy_ratio": round(ref_aniso, 2),
        "input_td_mm": round(float(ref_optics.td_mm), 3),
        "estimated_td_mm": estimated_td_mm,
        "td_ratio": round(estimated_td_mm / max(float(ref_optics.td_mm), 1e-6), 3),
        "estimated_scattering_s": estimated_s,
        "reference_scattering_s": ref_optics.scattering_s,
        "km_intrinsic_delta_e00": km_intrinsic_de00,
        "mean_delta_e00": round(mean_de00, 2),
        "max_delta_e00": round(max_de00, 2),
        "white_mean_delta_e00": round(float(np.mean(de_w)), 2),
        "black_mean_delta_e00": round(float(np.mean(de_b)), 2),
        "fit_grade": _grade_fit(mean_de00),
        "white_layers": _build_layer_rows(real_w, ref_w, de_w),
        "black_layers": _build_layer_rows(real_b, ref_b, de_b),
    }
