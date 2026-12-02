"""Pluggable secondary calibration (TD + sRGB) adapter interface and registry.
耗材参数二校（TD 透光距离 + 校准色值）可插拔适配器接口与注册表。

Enforces ``plan.md`` §12:
- Preserves Stage A black/white gradient-card fitting as the required multi-channel base.
- Requires ``td_mm`` to be a finite positive float (``> 0``).
- Adapts linear equilibrium color ``E`` toward ``srgb_to_linear(calibrated_srgb)`` in ``[0, 1]``
  and scales ``k`` by a documented, bounded, invertible relative factor preserving Stage A
  channel ratios ``k_r : k_g : k_b``.
- Never claims ``k = const / TD`` physical ground truth; records adapter version,
  confidence level, and explicit approximation disclosure.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, Sequence, runtime_checkable

import numpy as np

from core.material_color_solver import srgb_to_linear

DEFAULT_TD_ADAPTER_ID: str = "td_srgb_constrained_v1"
DEFAULT_TD_ADAPTER_VERSION: str = "1.0.0"
KUBELKA_MUNK_SECONDARY_ADAPTER_ID: str = "kubelka_munk_secondary_v2"
KUBELKA_MUNK_SECONDARY_ADAPTER_VERSION: str = "2.0.0"
KUBELKA_MUNK_SECONDARY_CONFIDENCE_LEVEL: str = "physics_bounded_km_v2"
KUBELKA_MUNK_SECONDARY_DISCLOSURE: str = (
    "Physics-grounded Kubelka-Munk secondary calibration (kubelka_munk_secondary_v2): "
    "anchors to the measured Stage A gradient-card baseline (E_real, k_real), preserves "
    "75% of Stage A spectral channel anisotropy while applying bounded Fresnel-boundary "
    "Kubelka-Munk scattering/attenuation adjustment toward (calibrated_srgb, td_mm)."
)
DEFAULT_TD_CONFIDENCE_LEVEL: str = "approximate_pending_sample_validation"
DEFAULT_APPROXIMATION_DISCLOSURE: str = (
    "Constrained relative Stage A adaptation (td_srgb_constrained_v1): "
    "preserve Stage A channel attenuation ratios k_r:k_g:k_b and substrate C0 "
    "while adapting equilibrium color E and relative attenuation scale from "
    "single-scalar TD and sRGB inputs. Physical accuracy validation awaits "
    "measured multi-thickness gradient samples across white and black substrates."
)

_HEX_COLOR_RE = re.compile(r"^#?(?P<hex>[0-9a-fA-F]{6})$")
_ALLOWED_SOURCE_TYPES: tuple[str, ...] = ("vendor", "instrument")


def _validate_td_mm(value: Any) -> float:
    """Validate that ``td_mm`` is a finite float strictly ``> 0.0``."""
    if isinstance(value, (bool, np.bool_)) or not isinstance(
        value, (int, float, np.integer, np.floating)
    ):
        raise ValueError("TD must be a finite positive number in mm (> 0)")
    td_float = float(value)
    if not math.isfinite(td_float) or td_float <= 0.0:
        raise ValueError("TD must be a finite positive number in mm (> 0)")
    return td_float


def _parse_hex_color(raw_hex: Any) -> tuple[str, tuple[int, int, int]]:
    """Validate a ``#RRGGBB`` hex color string and return ``(#RRGGBB, (r, g, b))``."""
    if not isinstance(raw_hex, str):
        raise ValueError("calibrated_hex must be a #RRGGBB hex string")
    cleaned = raw_hex.strip()
    match = _HEX_COLOR_RE.match(cleaned)
    if match is None:
        raise ValueError(f"calibrated_hex must be a valid #RRGGBB string, got {raw_hex!r}")
    digits = match.group("hex").upper()
    rgb = (
        int(digits[0:2], 16),
        int(digits[2:4], 16),
        int(digits[4:6], 16),
    )
    return f"#{digits}", rgb


def _parse_srgb_triplet(raw_srgb: Any) -> tuple[int, int, int]:
    """Validate an sRGB triplet of 3 integers in ``[0, 255]``."""
    if isinstance(raw_srgb, (str, bytes)) or not isinstance(raw_srgb, Sequence):
        raise ValueError("calibrated_srgb must be a 3-element sequence of integers in [0, 255]")
    if len(raw_srgb) != 3:
        raise ValueError("calibrated_srgb must contain exactly 3 channels in [0, 255]")
    channels: list[int] = []
    for channel in raw_srgb:
        if isinstance(channel, (bool, np.bool_)):
            raise ValueError("calibrated_srgb channels must be integers in [0, 255]")
        if isinstance(channel, (float, np.floating)):
            if not math.isfinite(float(channel)) or not float(channel).is_integer():
                raise ValueError("calibrated_srgb channels must be integers in [0, 255]")
            channel_int = int(channel)
        elif isinstance(channel, (int, np.integer)):
            channel_int = int(channel)
        else:
            raise ValueError("calibrated_srgb channels must be integers in [0, 255]")
        if not 0 <= channel_int <= 255:
            raise ValueError("calibrated_srgb channels must be integers in [0, 255]")
        channels.append(channel_int)
    return (channels[0], channels[1], channels[2])


def _clean_optional_text(value: Any, *, field_name: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field_name} must be a string or None")
    cleaned = value.strip()
    return cleaned or None


@dataclass(frozen=True)
class SecondaryCalibrationInput:
    """Validated user/instrument input for filament secondary calibration.
    耗材参数二校的已验证输入数据。

    Attributes:
        calibrated_srgb: Calibrated color as ``(R, G, B)`` in ``[0, 255]``.
        calibrated_hex: Canonical uppercase ``#RRGGBB`` hex color.
        td_mm: Transmission distance in millimeters (strictly ``> 0``).
        source_type: Measurement source category (``"vendor"`` or ``"instrument"``).
        vendor_name: Optional vendor/brand name providing the TD value.
        instrument: Optional measurement instrument label (e.g. ``"TD-1"``).
        batch_code: Optional filament spool/batch code.
        notes: Optional user notes for this calibration entry.
    """

    calibrated_srgb: tuple[int, int, int] | Sequence[int] | None = None  # type: ignore[assignment]
    calibrated_hex: str | None = None  # type: ignore[assignment]
    td_mm: float = 0.0
    source_type: Literal["vendor", "instrument"] = "vendor"
    vendor_name: str | None = None
    instrument: str | None = None
    batch_code: str | None = None
    notes: str | None = None

    def __post_init__(self) -> None:
        validated_td = _validate_td_mm(self.td_mm)

        raw_srgb = self.calibrated_srgb
        raw_hex = self.calibrated_hex
        if raw_srgb is None and raw_hex is None:
            raise ValueError("Either calibrated_srgb or calibrated_hex must be provided")

        parsed_srgb: tuple[int, int, int] | None = None
        parsed_hex: str | None = None
        hex_srgb: tuple[int, int, int] | None = None

        if raw_srgb is not None:
            parsed_srgb = _parse_srgb_triplet(raw_srgb)
        if raw_hex is not None:
            parsed_hex, hex_srgb = _parse_hex_color(raw_hex)

        if parsed_srgb is not None and hex_srgb is not None and parsed_srgb != hex_srgb:
            raise ValueError(
                f"calibrated_srgb {parsed_srgb} does not match calibrated_hex {parsed_hex}"
            )

        final_srgb = parsed_srgb if parsed_srgb is not None else hex_srgb
        assert final_srgb is not None
        final_hex = (
            parsed_hex
            if parsed_hex is not None
            else "#{:02X}{:02X}{:02X}".format(*final_srgb)
        )

        if not isinstance(self.source_type, str):
            raise ValueError("source_type must be 'vendor' or 'instrument'")
        cleaned_source = self.source_type.strip().lower()
        if cleaned_source not in _ALLOWED_SOURCE_TYPES:
            raise ValueError(
                f"source_type must be 'vendor' or 'instrument', got {self.source_type!r}"
            )

        object.__setattr__(self, "calibrated_srgb", final_srgb)
        object.__setattr__(self, "calibrated_hex", final_hex)
        object.__setattr__(self, "td_mm", validated_td)
        object.__setattr__(self, "source_type", cleaned_source)
        object.__setattr__(
            self,
            "vendor_name",
            _clean_optional_text(self.vendor_name, field_name="vendor_name"),
        )
        object.__setattr__(
            self,
            "instrument",
            _clean_optional_text(self.instrument, field_name="instrument"),
        )
        object.__setattr__(
            self,
            "batch_code",
            _clean_optional_text(self.batch_code, field_name="batch_code"),
        )
        object.__setattr__(
            self,
            "notes",
            _clean_optional_text(self.notes, field_name="notes"),
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "calibrated_srgb": list(self.calibrated_srgb),
            "calibrated_hex": self.calibrated_hex,
            "td_mm": float(self.td_mm),
            "source_type": str(self.source_type),
            "vendor_name": self.vendor_name,
            "instrument": self.instrument,
            "batch_code": self.batch_code,
            "notes": self.notes,
        }


def _validate_vector3(
    raw: Any,
    *,
    field_name: str,
    bounded_unit: bool = False,
    positive: bool = False,
) -> tuple[float, float, float]:
    if isinstance(raw, (str, bytes)) or not hasattr(raw, "__len__") or len(raw) != 3:
        raise ValueError(f"{field_name} must contain exactly 3 finite numbers")
    values: list[float] = []
    for item in raw:
        if isinstance(item, (bool, np.bool_)) or not isinstance(
            item, (int, float, np.integer, np.floating)
        ):
            raise ValueError(f"{field_name} must contain exactly 3 finite numbers")
        val = float(item)
        if not math.isfinite(val):
            raise ValueError(f"{field_name} must contain exactly 3 finite numbers")
        if bounded_unit and not (0.0 <= val <= 1.0):
            raise ValueError(f"{field_name} must contain numbers in [0, 1]")
        if positive and not (val > 0.0):
            raise ValueError(f"{field_name} must contain positive numbers (> 0)")
        values.append(val)
    return (values[0], values[1], values[2])


@dataclass(frozen=True)
class StageABaseOpticalParams:
    """Existing Stage A base optical parameters required for secondary adaptation.
    二校适配器所需的既有 Stage A 基础光学参数。
    """

    E: tuple[float, float, float] | Sequence[float]
    k: tuple[float, float, float] | Sequence[float]
    C0_white: tuple[float, float, float] | Sequence[float]
    C0_black: tuple[float, float, float] | Sequence[float] = (0.0, 0.0, 0.0)
    layer_height_mm: float = 0.08

    def __post_init__(self) -> None:
        e_vec = _validate_vector3(self.E, field_name="E", bounded_unit=True)
        k_vec = _validate_vector3(self.k, field_name="k", positive=True)
        c0w_vec = _validate_vector3(
            self.C0_white, field_name="C0_white", bounded_unit=True
        )
        c0b_vec = _validate_vector3(
            self.C0_black, field_name="C0_black", bounded_unit=True
        )
        if isinstance(self.layer_height_mm, (bool, np.bool_)) or not isinstance(
            self.layer_height_mm, (int, float, np.integer, np.floating)
        ):
            raise ValueError("layer_height_mm must be a finite positive number")
        lh = float(self.layer_height_mm)
        if not math.isfinite(lh) or lh <= 0.0:
            raise ValueError("layer_height_mm must be a finite positive number")

        object.__setattr__(self, "E", e_vec)
        object.__setattr__(self, "k", k_vec)
        object.__setattr__(self, "C0_white", c0w_vec)
        object.__setattr__(self, "C0_black", c0b_vec)
        object.__setattr__(self, "layer_height_mm", lh)

    def to_dict(self) -> dict[str, Any]:
        return {
            "E": [round(float(v), 6) for v in self.E],
            "k": [round(float(v), 6) for v in self.k],
            "C0_white": [round(float(v), 6) for v in self.C0_white],
            "C0_black": [round(float(v), 6) for v in self.C0_black],
            "layer_height_mm": round(float(self.layer_height_mm), 6),
        }


@dataclass(frozen=True)
class SecondaryCalibrationAdapterResult:
    """Output of a secondary calibration adapter pass.
    参数二校适配器的输出结果。
    """

    adapter_id: str
    adapter_version: str
    confidence_level: str
    approximation_disclosure: str
    adapted_E: tuple[float, float, float]
    adapted_k: tuple[float, float, float]
    C0_white: tuple[float, float, float]
    C0_black: tuple[float, float, float]
    layer_height_mm: float
    k_scale_factor: float
    e_blend_weight: float
    reference_td_mm: float
    diagnostics: dict[str, Any] = field(default_factory=dict)

    def optical_params_dict(self) -> dict[str, Any]:
        return {
            "E": [round(float(v), 6) for v in self.adapted_E],
            "k": [round(float(v), 6) for v in self.adapted_k],
            "C0_white": [round(float(v), 6) for v in self.C0_white],
            "C0_black": [round(float(v), 6) for v in self.C0_black],
            "layer_height_mm": round(float(self.layer_height_mm), 6),
        }


@runtime_checkable
class SecondaryCalibrationAdapter(Protocol):
    """Protocol for versioned secondary calibration (TD + sRGB) adapters."""

    @property
    def adapter_id(self) -> str: ...

    @property
    def adapter_version(self) -> str: ...

    @property
    def confidence_level(self) -> str: ...

    def adapt(
        self,
        base: StageABaseOpticalParams,
        calibration_input: SecondaryCalibrationInput,
    ) -> SecondaryCalibrationAdapterResult: ...


class ConstrainedTdSrgbAdapterV1:
    """Default constrained relative adapter (``td_srgb_constrained_v1``, ``1.0.0``).

    Design and constraints:
    - Requires an existing Stage A base ``(E, k, C0_white, C0_black, layer_height_mm)``.
    - Converts ``calibrated_srgb`` to linear RGB via canonical ``srgb_to_linear``
      and blends ``base.E`` toward that linear target with bounded weight
      ``e_blend_weight = 0.85``, keeping ``adapted_E`` strictly in ``[0, 1]``.
    - Derives a baseline reference optical depth from Stage A luminance-weighted
      attenuation ``k_luma_base = 0.2126*k_r + 0.7152*k_g + 0.0722*k_b`` using
      reference optical depth ``tau_ref = ln(10) ≈ 2.302585`` (90% Beer-Lambert
      attenuation depth): ``reference_td_mm = tau_ref / k_luma_base``.
    - Computes a bounded, invertible relative scaling factor
      ``k_scale_factor = clip((reference_td_mm / td_mm) ** exponent, min_scale, max_scale)``
      with ``exponent = 0.85`` and bounds ``[0.20, 5.00]``, then scales all three
      channels uniformly ``adapted_k = base.k * k_scale_factor`` so the Stage A
      channel ratios ``k_r : k_g : k_b`` are preserved exactly.
    - Explicitly discloses that a single scalar TD and sRGB color cannot uniquely
      identify three independent multi-thickness spectral channels without gradient
      samples.
    """

    adapter_id: str = DEFAULT_TD_ADAPTER_ID
    adapter_version: str = DEFAULT_TD_ADAPTER_VERSION
    confidence_level: str = DEFAULT_TD_CONFIDENCE_LEVEL
    approximation_disclosure: str = DEFAULT_APPROXIMATION_DISCLOSURE

    TAU_REFERENCE: float = math.log(10.0)
    E_BLEND_WEIGHT: float = 0.85
    K_RATIO_EXPONENT: float = 0.85
    MIN_K_SCALE: float = 0.20
    MAX_K_SCALE: float = 5.00
    MIN_K_CHANNEL: float = 1e-4
    MAX_K_CHANNEL: float = 200.0

    def invert_k_scale_to_td_mm(
        self,
        k_scale_factor: float,
        reference_td_mm: float,
    ) -> float:
        """Invert an interior ``k_scale_factor`` back to ``td_mm``."""
        if k_scale_factor <= 0.0 or reference_td_mm <= 0.0:
            raise ValueError("k_scale_factor and reference_td_mm must be positive")
        return float(reference_td_mm) * (
            float(k_scale_factor) ** (-1.0 / self.K_RATIO_EXPONENT)
        )

    def adapt(
        self,
        base: StageABaseOpticalParams,
        calibration_input: SecondaryCalibrationInput,
    ) -> SecondaryCalibrationAdapterResult:
        if not isinstance(base, StageABaseOpticalParams):
            base = StageABaseOpticalParams(
                E=base.E,
                k=base.k,
                C0_white=base.C0_white,
                C0_black=getattr(base, "C0_black", (0.0, 0.0, 0.0)),
                layer_height_mm=getattr(base, "layer_height_mm", 0.08),
            )
        if not isinstance(calibration_input, SecondaryCalibrationInput):
            raise TypeError("calibration_input must be a SecondaryCalibrationInput")

        base_e = np.asarray(base.E, dtype=np.float64)
        base_k = np.asarray(base.k, dtype=np.float64)

        target_srgb_arr = np.asarray(calibration_input.calibrated_srgb, dtype=np.uint8)
        target_linear = srgb_to_linear(target_srgb_arr).astype(np.float64)

        w = float(self.E_BLEND_WEIGHT)
        adapted_e_arr = np.clip((1.0 - w) * base_e + w * target_linear, 0.0, 1.0)

        luma_weights = np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float64)
        k_luma_base = float(np.dot(base_k, luma_weights))
        if k_luma_base <= 0.0:
            k_luma_base = float(np.mean(base_k))
        reference_td_mm = float(self.TAU_REFERENCE / max(k_luma_base, 1e-6))

        raw_ratio = reference_td_mm / float(calibration_input.td_mm)
        unclamped_scale = float(raw_ratio ** self.K_RATIO_EXPONENT)
        k_scale_factor = float(
            np.clip(unclamped_scale, self.MIN_K_SCALE, self.MAX_K_SCALE)
        )

        adapted_k_arr = np.clip(
            base_k * k_scale_factor,
            self.MIN_K_CHANNEL,
            self.MAX_K_CHANNEL,
        )

        adapted_E = (
            round(float(adapted_e_arr[0]), 6),
            round(float(adapted_e_arr[1]), 6),
            round(float(adapted_e_arr[2]), 6),
        )
        adapted_k = (
            round(float(adapted_k_arr[0]), 6),
            round(float(adapted_k_arr[1]), 6),
            round(float(adapted_k_arr[2]), 6),
        )

        base_ratios = (base_k / max(float(base_k[0]), 1e-9)).tolist()
        adapted_ratios = (adapted_k_arr / max(float(adapted_k_arr[0]), 1e-9)).tolist()

        return SecondaryCalibrationAdapterResult(
            adapter_id=self.adapter_id,
            adapter_version=self.adapter_version,
            confidence_level=self.confidence_level,
            approximation_disclosure=self.approximation_disclosure,
            adapted_E=adapted_E,
            adapted_k=adapted_k,
            C0_white=tuple(round(float(v), 6) for v in base.C0_white),  # type: ignore[arg-type]
            C0_black=tuple(round(float(v), 6) for v in base.C0_black),  # type: ignore[arg-type]
            layer_height_mm=round(float(base.layer_height_mm), 6),
            k_scale_factor=round(k_scale_factor, 6),
            e_blend_weight=round(w, 6),
            reference_td_mm=round(reference_td_mm, 6),
            diagnostics={
                "base_E": [round(float(v), 6) for v in base.E],
                "base_k": [round(float(v), 6) for v in base.k],
                "target_linear_rgb": [round(float(v), 6) for v in target_linear.tolist()],
                "k_luma_base": round(k_luma_base, 6),
                "reference_td_mm": round(reference_td_mm, 6),
                "unclamped_k_scale": round(unclamped_scale, 6),
                "clamped": bool(unclamped_scale != k_scale_factor),
                "channel_ratio_r_g_b_base": [round(float(v), 6) for v in base_ratios],
                "channel_ratio_r_g_b_adapted": [round(float(v), 6) for v in adapted_ratios],
            },
        )


_ADAPTER_REGISTRY: dict[tuple[str, str], SecondaryCalibrationAdapter] = {}
_LATEST_ADAPTER_VERSION_BY_ID: dict[str, str] = {}


def register_secondary_calibration_adapter(
    adapter: SecondaryCalibrationAdapter,
) -> None:
    """Register a pluggable secondary calibration adapter by ``(adapter_id, adapter_version)``."""
    adapter_id = str(getattr(adapter, "adapter_id", "")).strip()
    adapter_version = str(getattr(adapter, "adapter_version", "")).strip()
    if not adapter_id or not adapter_version:
        raise ValueError("Adapter must define non-empty adapter_id and adapter_version")
    _ADAPTER_REGISTRY[(adapter_id, adapter_version)] = adapter
    _LATEST_ADAPTER_VERSION_BY_ID[adapter_id] = adapter_version


def get_secondary_calibration_adapter(
    adapter_id: str = DEFAULT_TD_ADAPTER_ID,
    adapter_version: str | None = None,
) -> SecondaryCalibrationAdapter:
    """Look up a registered secondary calibration adapter."""
    cleaned_id = str(adapter_id or DEFAULT_TD_ADAPTER_ID).strip()
    if not cleaned_id:
        raise ValueError("adapter_id cannot be empty")
    resolved_version = (
        str(adapter_version).strip()
        if adapter_version is not None and str(adapter_version).strip()
        else _LATEST_ADAPTER_VERSION_BY_ID.get(cleaned_id)
    )
    if not resolved_version or (cleaned_id, resolved_version) not in _ADAPTER_REGISTRY:
        raise ValueError(
            f"Unknown secondary calibration adapter: {cleaned_id!r} "
            f"(version={adapter_version!r})"
        )
    return _ADAPTER_REGISTRY[(cleaned_id, resolved_version)]


def list_secondary_calibration_adapters() -> list[tuple[str, str]]:
    """Return sorted ``(adapter_id, adapter_version)`` pairs in the registry."""
    return sorted(_ADAPTER_REGISTRY.keys())


def apply_secondary_calibration(
    base: StageABaseOpticalParams,
    calibration_input: SecondaryCalibrationInput,
    *,
    adapter_id: str = DEFAULT_TD_ADAPTER_ID,
    adapter_version: str | None = None,
) -> SecondaryCalibrationAdapterResult:
    """Run the requested secondary calibration adapter against a Stage A base."""
    adapter = get_secondary_calibration_adapter(
        adapter_id=adapter_id,
        adapter_version=adapter_version,
    )
    return adapter.adapt(base, calibration_input)


class KubelkaMunkSecondaryAdapterV2:
    """Physics-grounded Kubelka-Munk secondary adapter (``kubelka_munk_secondary_v2``, ``2.0.0``).

    Unifies P08 secondary calibration with the Fresnel-boundary Kubelka-Munk optical model
    validated in ``virtual_material_optics.py``:
    - Keeps the measured Stage A gradient-card ``(E_real, k_real, C0_white, C0_black)``
      as the authoritative multi-channel baseline.
    - Blends equilibrium reflectance ``E`` toward ``srgb_to_linear(calibrated_srgb)`` with
      weight ``E_BLEND_WEIGHT = 0.90``, strictly bounded in ``[0, 1]``.
    - Solves the exact Kubelka-Munk scattering ``S_target`` and projected per-channel
      Beer-Lambert attenuation ``k_km_target`` for ``(adapted_E, td_mm)``.
    - Preserves Stage A channel anisotropy (75% measured shape + 25% KM spectral shape)
      while scaling luminance attenuation monotonically with bounded ``k_scale_factor``
      in ``[0.20, 5.00]``.
    """

    adapter_id: str = KUBELKA_MUNK_SECONDARY_ADAPTER_ID
    adapter_version: str = KUBELKA_MUNK_SECONDARY_ADAPTER_VERSION
    confidence_level: str = KUBELKA_MUNK_SECONDARY_CONFIDENCE_LEVEL
    approximation_disclosure: str = KUBELKA_MUNK_SECONDARY_DISCLOSURE

    E_BLEND_WEIGHT: float = 0.90
    ANISOTROPY_KM_BLEND: float = 0.25
    MIN_K_SCALE: float = 0.20
    MAX_K_SCALE: float = 5.00
    MIN_K_CHANNEL: float = 1e-4
    MAX_K_CHANNEL: float = 200.0

    @staticmethod
    def _estimate_baseline_km_td_mm(
        base_e: np.ndarray,
        k_luma_base: float,
        layer_height_mm: float,
    ) -> float:
        """Invert Stage A baseline ``(base_e, k_luma_base)`` to an equivalent KM TD (mm)."""
        from core.single_stage.virtual_material_optics import (
            project_km_to_beer_lambert_k,
            solve_km_scattering_from_td,
        )

        luma_weights = np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float64)
        lo_td, hi_td = 0.05, 60.0
        for _ in range(28):
            mid_td = 0.5 * (lo_td + hi_td)
            s_mid = solve_km_scattering_from_td(base_e, mid_td)
            k_mid = project_km_to_beer_lambert_k(
                base_e,
                s_mid,
                layer_height_mm=layer_height_mm,
                reference_layers=10,
            )
            k_luma_mid = float(np.dot(k_mid, luma_weights))
            # Larger TD -> smaller k_luma
            if k_luma_mid > k_luma_base:
                lo_td = mid_td
            else:
                hi_td = mid_td
        return 0.5 * (lo_td + hi_td)

    def adapt(
        self,
        base: StageABaseOpticalParams,
        calibration_input: SecondaryCalibrationInput,
    ) -> SecondaryCalibrationAdapterResult:
        from core.single_stage.virtual_material_optics import (
            project_km_to_beer_lambert_k,
            solve_km_scattering_from_td,
        )

        if not isinstance(base, StageABaseOpticalParams):
            base = StageABaseOpticalParams(
                E=base.E,
                k=base.k,
                C0_white=base.C0_white,
                C0_black=getattr(base, "C0_black", (0.0, 0.0, 0.0)),
                layer_height_mm=getattr(base, "layer_height_mm", 0.08),
            )
        if not isinstance(calibration_input, SecondaryCalibrationInput):
            raise TypeError("calibration_input must be a SecondaryCalibrationInput")

        base_e = np.asarray(base.E, dtype=np.float64)
        base_k = np.asarray(base.k, dtype=np.float64)
        luma_weights = np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float64)

        target_srgb_arr = np.asarray(calibration_input.calibrated_srgb, dtype=np.uint8)
        target_linear = srgb_to_linear(target_srgb_arr).astype(np.float64)

        w_e = float(self.E_BLEND_WEIGHT)
        adapted_e_arr = np.clip((1.0 - w_e) * base_e + w_e * target_linear, 0.0, 1.0)

        # Solve exact Kubelka-Munk target (S, k_km) at calibrated (E, td_mm)
        s_target = float(solve_km_scattering_from_td(adapted_e_arr, float(calibration_input.td_mm)))
        k_km_target = project_km_to_beer_lambert_k(
            adapted_e_arr,
            s_target,
            layer_height_mm=float(base.layer_height_mm),
            reference_layers=10,
        )

        k_luma_base = max(float(np.dot(base_k, luma_weights)), 1e-6)
        k_luma_km = max(float(np.dot(k_km_target, luma_weights)), 1e-6)

        unclamped_scale = float(k_luma_km / k_luma_base)
        k_scale_factor = float(
            np.clip(unclamped_scale, self.MIN_K_SCALE, self.MAX_K_SCALE)
        )

        # Preserve measured Stage A spectral anisotropy while blending gently toward KM shape
        shape_base = base_k / k_luma_base
        shape_km = k_km_target / k_luma_km
        alpha_aniso = float(self.ANISOTROPY_KM_BLEND)
        blended_shape = (1.0 - alpha_aniso) * shape_base + alpha_aniso * shape_km
        # Renormalize blended shape so dot(blended_shape, luma_weights) == 1.0
        shape_luma = max(float(np.dot(blended_shape, luma_weights)), 1e-6)
        blended_shape = blended_shape / shape_luma

        adapted_k_arr = np.clip(
            k_luma_base * k_scale_factor * blended_shape,
            self.MIN_K_CHANNEL,
            self.MAX_K_CHANNEL,
        )

        reference_td_mm = self._estimate_baseline_km_td_mm(
            base_e,
            k_luma_base,
            float(base.layer_height_mm),
        )

        adapted_E = (
            round(float(adapted_e_arr[0]), 6),
            round(float(adapted_e_arr[1]), 6),
            round(float(adapted_e_arr[2]), 6),
        )
        adapted_k = (
            round(float(adapted_k_arr[0]), 6),
            round(float(adapted_k_arr[1]), 6),
            round(float(adapted_k_arr[2]), 6),
        )

        base_ratios = (base_k / max(float(base_k[0]), 1e-9)).tolist()
        adapted_ratios = (adapted_k_arr / max(float(adapted_k_arr[0]), 1e-9)).tolist()

        return SecondaryCalibrationAdapterResult(
            adapter_id=self.adapter_id,
            adapter_version=self.adapter_version,
            confidence_level=self.confidence_level,
            approximation_disclosure=self.approximation_disclosure,
            adapted_E=adapted_E,
            adapted_k=adapted_k,
            C0_white=tuple(round(float(v), 6) for v in base.C0_white),  # type: ignore[arg-type]
            C0_black=tuple(round(float(v), 6) for v in base.C0_black),  # type: ignore[arg-type]
            layer_height_mm=round(float(base.layer_height_mm), 6),
            k_scale_factor=round(k_scale_factor, 6),
            e_blend_weight=round(w_e, 6),
            reference_td_mm=round(reference_td_mm, 6),
            diagnostics={
                "base_E": [round(float(v), 6) for v in base.E],
                "base_k": [round(float(v), 6) for v in base.k],
                "target_linear_rgb": [round(float(v), 6) for v in target_linear.tolist()],
                "km_scattering_s": round(s_target, 6),
                "km_target_k": [round(float(v), 6) for v in k_km_target.tolist()],
                "k_luma_base": round(k_luma_base, 6),
                "k_luma_km": round(k_luma_km, 6),
                "reference_td_mm": round(reference_td_mm, 6),
                "unclamped_k_scale": round(unclamped_scale, 6),
                "anisotropy_km_blend": round(alpha_aniso, 6),
                "clamped": bool(unclamped_scale != k_scale_factor),
                "channel_ratio_r_g_b_base": [round(float(v), 6) for v in base_ratios],
                "channel_ratio_r_g_b_adapted": [round(float(v), 6) for v in adapted_ratios],
            },
        )


register_secondary_calibration_adapter(ConstrainedTdSrgbAdapterV1())
register_secondary_calibration_adapter(KubelkaMunkSecondaryAdapterV2())
