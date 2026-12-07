"""Single-stage calibration request schemas."""

from __future__ import annotations

import math
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from api.schemas.lut import PaletteEntrySchema
from config import DEFAULT_PRINTER_ID, DEFAULT_SLICER_ID
from core.single_stage.material_td_adapter import (
    DEFAULT_TD_ADAPTER_ID,
    KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
    SecondaryCalibrationInput,
)


class SingleStageKitGenerateRequest(BaseModel):
    """Request model for generating a single-stage kit."""

    palette: list[PaletteEntrySchema] = Field(
        ...,
        min_length=1,
        description="Palette entries to generate one single-stage job per color.",
    )
    substrate_id: str = Field("white", description="Stable substrate identifier")
    substrate_display_name: str = Field(
        "White",
        description="User-facing substrate display name",
    )
    material_default: str = Field(
        "PLA Basic",
        description="Default material label used when palette entries omit material",
    )
    layer_height_mm: float = Field(
        0.04,
        ge=0.04,
        le=0.3,
        description="Layer height in millimeters for generated single-stage jobs",
    )
    printer_id: str = Field(DEFAULT_PRINTER_ID, description="Printer profile ID.")
    slicer: str = Field(DEFAULT_SLICER_ID, description="Slicer software ID.")
    custom_3mf_template_id: str | None = None
    nozzle_size: str = Field("0.4", description="Nozzle size.")
    device_profile_id: str | None = Field(None, description="Machine registry device profile ID.")
    build_plate_id: str | None = Field(None, description="Native slicer build plate ID.")


class StageAFitRequest(BaseModel):
    """Request model for fitting Stage A from a stored extraction session."""

    session_id: str | None = Field(
        None,
        description="Extraction session id carrying a stage JSON output",
    )

    @model_validator(mode="after")
    def validate_any_source(self) -> "StageAFitRequest":
        if self.session_id is not None and not str(self.session_id).strip():
            raise ValueError("session_id cannot be blank")
        return self


class GradientCardMaterialUpdateRequest(BaseModel):
    """Request model for updating saved material metadata."""

    material_name: str = Field(
        ...,
        description="Updated user-facing material name.",
    )
    brand: str | None = Field(
        None,
        description="Updated optional brand label.",
    )
    estimated_rgb: list[int] | None = Field(
        None,
        description=(
            "Optional user-overridden display sRGB [R, G, B] triplet in [0, 255]. "
            "Leave null or omit to keep the previously stored display color."
        ),
    )
    display_rgb: list[int] | None = Field(
        None,
        description=(
            "Optional UI display swatch sRGB [R, G, B] triplet in [0, 255]. "
            "Decoupled from optical E/k parameters."
        ),
    )
    notes: str | None = Field(
        None,
        description="Optional mutable user notes for this material archive.",
    )
    material_type: str | None = Field(
        None,
        max_length=64,
        description="Optional filament polymer/type label (e.g. PLA, PETG, ABS).",
    )

    @field_validator("material_name")
    @classmethod
    def validate_material_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("material_name is required")
        return cleaned

    @field_validator("brand", "material_type")
    @classmethod
    def normalize_brand(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("estimated_rgb", "display_rgb")
    @classmethod
    def validate_estimated_rgb(cls, value: list[int] | None) -> list[int] | None:
        if value is None:
            return None
        if len(value) != 3:
            raise ValueError("estimated_rgb must contain exactly 3 channels")
        normalized: list[int] = []
        for channel in value:
            try:
                channel_int = int(channel)
            except (TypeError, ValueError) as exc:
                raise ValueError(
                    "estimated_rgb channels must be integers in [0, 255]"
                ) from exc
            if not 0 <= channel_int <= 255:
                raise ValueError(
                    "estimated_rgb channels must be integers in [0, 255]"
                )
            normalized.append(channel_int)
        return normalized


class MaterialRecipePreviewRequest(BaseModel):
    """Forward-simulate the predicted color of a stacked-material recipe.
    正向模拟选定耗材按顺序叠层的预测颜色。

    Each entry in ``directory_names`` is one print layer (bottom -> top relative
    to the substrate). The endpoint loads the corresponding Stage A parameters
    and runs a Beer-Lambert forward pass; no LUT is consulted. The recipe
    length is intentionally unconstrained beyond a sane upper bound so users
    can preview any layer count, not just the 5-layer presets the inverse
    solver requires.

    每个 ``directory_names`` 元素代表一层打印（从基底向外）。后端会加载对应
    Stage A 参数，使用 Beer-Lambert 正向模型求解叠层颜色；不依赖任何 LUT。
    层数上限设得宽松，以便用户预览任意层数。
    """

    directory_names: list[str] = Field(
        ...,
        min_length=1,
        max_length=64,
        description=(
            "Saved material directory names, in stacking order from substrate "
            "(index 0) to outermost visible layer (index -1)."
        ),
    )
    layer_height_mm: float = Field(
        0.08,
        gt=0.0,
        le=1.0,
        description="Per-layer thickness in millimeters used by the forward model.",
    )
    substrate: str = Field(
        "white",
        description="Substrate identifier; only 'white' is supported in v1.",
    )

    @field_validator("directory_names")
    @classmethod
    def validate_directory_names(cls, value: list[str]) -> list[str]:
        cleaned = [name.strip() for name in value if isinstance(name, str) and name.strip()]
        if len(cleaned) != len(value) or not cleaned:
            raise ValueError("directory_names must contain non-empty strings")
        return cleaned

    @field_validator("substrate")
    @classmethod
    def validate_substrate(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if cleaned not in ("white", "black"):
            raise ValueError("substrate must be 'white' or 'black'")
        return cleaned


class MaterialGamutRequest(BaseModel):
    """An exact query at the specified layer count, height, and substrate."""

    directory_names: list[str] = Field(min_length=1, max_length=64)
    layer_count: int = Field(default=5, ge=1, le=10)
    layer_height_mm: float = Field(default=0.08, gt=0, le=1)
    substrate: Literal["white", "black"] = "white"

    @field_validator("directory_names")
    @classmethod
    def validate_palette(cls, values: list[str]) -> list[str]:
        cleaned = [value.strip() for value in values]
        if not all(cleaned) or len(set(cleaned)) != len(cleaned):
            raise ValueError("Select distinct non-empty material directories")
        return cleaned


class VirtualMaterialInput(BaseModel):
    """User-provided optical inputs and full library metadata for one virtual filament."""

    hex_color: str = Field(pattern=r"^#?[0-9a-fA-F]{6}$")
    td_mm: float = Field(gt=0, le=100.0, allow_inf_nan=False, strict=True)
    material_name: str | None = Field(default=None, max_length=120)
    brand: str | None = Field(default=None, max_length=80)
    material_type: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=500)
    layer_height_mm: float = Field(default=0.08, gt=0.0, le=1.0)
    model: Literal["saunderson_km_td_v3", "kubelka_munk_td_v2", "neutral_attenuation_v1"] = "saunderson_km_td_v3"

    @field_validator("brand", "material_type", "notes")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class VirtualMaterialBatchRequest(BaseModel):
    materials: list[VirtualMaterialInput] = Field(min_length=1, max_length=50)


class MaterialGamutMatchRequest(BaseModel):
    """Find the closest achievable colors & recipes for a target color within a palette."""

    directory_names: list[str] = Field(min_length=1, max_length=64)
    target_hex: str = Field(pattern=r"^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$")
    layer_count: int = Field(default=5, ge=1, le=10)
    layer_height_mm: float = Field(default=0.08, gt=0, le=1)
    substrate: Literal["white", "black"] = "white"
    top_k: int = Field(default=5, ge=1, le=12)

    @field_validator("directory_names")
    @classmethod
    def validate_palette(cls, values: list[str]) -> list[str]:
        cleaned = [value.strip() for value in values]
        if not all(cleaned) or len(set(cleaned)) != len(cleaned):
            raise ValueError("Select distinct non-empty material directories")
        return cleaned


class MaterialTdFitCompareRequest(BaseModel):
    """Read-only comparison of a saved material's fitted optics against reference Hex + TD."""

    hex_color: str = Field(pattern=r"^#?[0-9a-fA-F]{6}$")
    td_mm: float = Field(gt=0, le=100.0, allow_inf_nan=False)
    layer_height_mm: float | None = Field(default=None, gt=0.0, le=1.0)
    max_layers: int = Field(default=10, ge=1, le=20)
    model: Literal["saunderson_km_td_v3", "kubelka_munk_td_v2", "neutral_attenuation_v1"] = "saunderson_km_td_v3"

    @field_validator("td_mm", mode="before")
    @classmethod
    def reject_bool_td(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("td_mm must be a finite positive number")
        return value


class RawMaterialTdFitCompareRequest(MaterialTdFitCompareRequest):
    """Read-only comparison for an unsaved extraction session or raw Stage A (E, k)."""

    session_id: str | None = Field(default=None)
    e_values: list[float] | None = Field(default=None, min_length=3, max_length=3)
    k_values: list[float] | None = Field(default=None, min_length=3, max_length=3)
    c0_white: list[float] | None = Field(default=None, min_length=3, max_length=3)
    c0_black: list[float] | None = Field(default=None, min_length=3, max_length=3)


class MaterialRecipeSwatchItemRequest(BaseModel):
    """Single material-archive recipe for swatch generation.
    单个耗材档案配方，用于色块 3MF 生成。
    """

    directory_names: list[str] = Field(
        ...,
        min_length=1,
        max_length=64,
        description="Material directory names in stacking order (substrate → top).",
    )
    result_hex: str = Field(..., description="Predicted blended hex color.")
    layer_height_mm: float = Field(0.08, gt=0.0, le=1.0, description="Layer height (mm).")
    substrate: str = Field("white", description="Substrate identifier.")


class MaterialRecipeSwatchRequest(BaseModel):
    """Batch request for generating a 3MF swatch file from material-archive recipes.
    耗材档案配方批量色块 3MF 生成请求。
    """

    recipes: list[MaterialRecipeSwatchItemRequest] = Field(
        ..., min_length=1, max_length=100, description="Recipe list."
    )
    block_size_mm: float = Field(15.0, ge=5.0, le=50.0, description="Block size (mm).")
    gap_mm: float = Field(2.0, ge=0.5, le=10.0, description="Grid gap (mm).")
    cols: int = Field(0, ge=0, le=20, description="Columns per row; 0 = auto.")
    structure_mode: str = Field("Single-sided", description="Single-sided / Double-sided.")
    printer_id: str = Field("bambu-h2d", description="Printer profile ID.")
    slicer: str = Field("BambuStudio", description="Slicer software ID.")
    custom_3mf_template_id: str | None = None
    nozzle_size: str = Field("0.4", description="Nozzle size.")
    device_profile_id: str | None = Field(None, description="Machine registry device profile ID.")
    build_plate_id: str | None = Field(None, description="Native slicer build plate ID.")


class MaterialRecipeSwatchResponse(BaseModel):
    """Response for material-archive swatch generation.
    耗材档案色块 3MF 生成响应。
    """

    status: str = Field(..., description="Status.")
    message: str = Field(..., description="Status message.")
    download_url: str = Field(..., description="3MF download URL.")
    preview_url: str | None = Field(None, description="Legend preview URL.")
    recipe_count: int = Field(..., description="Number of generated recipes.")


class MaterialLibraryBulkExportRequest(BaseModel):
    """Request model for exporting multiple saved material archives."""

    directory_names: list[str] = Field(
        ...,
        min_length=1,
        description="Saved material directory names to export as one ZIP archive.",
    )

    @field_validator("directory_names")
    @classmethod
    def validate_directory_names(cls, value: list[str]) -> list[str]:
        cleaned = [name.strip() for name in value if isinstance(name, str) and name.strip()]
        if len(cleaned) != len(value) or not cleaned:
            raise ValueError("directory_names must contain non-empty strings")
        return cleaned


class MaterialSyncRollbackRequest(BaseModel):
    """Request model for rolling a synced material back to an earlier revision."""

    material_id: str = Field(..., description="Stable material identity.")
    revision_id: str = Field(..., description="Revision to make current again.")

    @field_validator("material_id", "revision_id")
    @classmethod
    def validate_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("value cannot be blank")
        return cleaned


class MaterialRegistryInstallRequest(BaseModel):
    """Request model for installing one selected Registry package."""

    package_url: str = Field(..., description="Registry package URL from catalog.")
    package_sha256: str = Field(..., description="Expected ZIP SHA-256.")
    material_id: str = Field(..., description="Stable material identity.")
    revision_id: str = Field(..., description="Selected material revision.")

    @field_validator("package_url", "package_sha256", "material_id", "revision_id")
    @classmethod
    def validate_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("value cannot be blank")
        return cleaned


class MaterialRegistryApproveRequest(BaseModel):
    """Request model for approving one Registry package into official channel."""

    official_password: str = Field(..., description="Server-side official approval password.")

    @field_validator("official_password")
    @classmethod
    def validate_official_password(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("official_password cannot be blank")
        return cleaned


class MaterialRegistryLocalUploadRequest(BaseModel):
    """Request model for uploading one local saved material into the Registry.
    将一个本地已保存耗材上传到 Registry 待审核队列的请求模型。
    """

    directory_name: str = Field(
        ...,
        description="Saved material directory name to export and upload.",
    )

    @field_validator("directory_name")
    @classmethod
    def validate_directory_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("directory_name cannot be blank")
        return cleaned


class MaterialSecondaryCalibrationRequest(BaseModel):
    """Request model for creating a new secondary-calibration material version.
    创建新的耗材参数二校版本请求模型。
    """

    calibrated_srgb: list[int] | None = Field(
        None,
        description="Calibrated color as [R, G, B] integers in [0, 255].",
    )
    calibrated_hex: str | None = Field(
        None,
        description="Calibrated color as #RRGGBB hex string.",
    )
    td_mm: float = Field(
        ...,
        description="Transmission distance (TD) in millimeters; must be finite and > 0.",
    )
    source_type: str = Field(
        "vendor",
        description="Source category: 'vendor' or 'instrument'.",
    )
    vendor_name: str | None = Field(
        None,
        description="Optional vendor/brand providing the TD specification.",
    )
    instrument: str | None = Field(
        None,
        description="Optional measurement instrument identifier (e.g. 'TD-1').",
    )
    batch_code: str | None = Field(
        None,
        description="Optional spool/batch code.",
    )
    notes: str | None = Field(
        None,
        description="Optional calibration notes.",
    )
    adapter_id: str = Field(
        DEFAULT_TD_ADAPTER_ID,
        description="Secondary calibration adapter ID.",
    )
    adapter_version: str | None = Field(
        None,
        description="Optional explicit adapter version.",
    )

    @field_validator("td_mm", mode="before")
    @classmethod
    def validate_td_mm(cls, value: Any) -> float:
        if isinstance(value, bool):
            raise ValueError("TD must be a finite positive number in mm (> 0)")
        try:
            td_float = float(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("TD must be a finite positive number in mm (> 0)") from exc
        if not math.isfinite(td_float) or td_float <= 0.0:
            raise ValueError("TD must be a finite positive number in mm (> 0)")
        return td_float

    @model_validator(mode="after")
    def validate_calibration_input(self) -> "MaterialSecondaryCalibrationRequest":
        validated = SecondaryCalibrationInput(
            calibrated_srgb=self.calibrated_srgb,  # type: ignore[arg-type]
            calibrated_hex=self.calibrated_hex,
            td_mm=self.td_mm,
            source_type=self.source_type,  # type: ignore[arg-type]
            vendor_name=self.vendor_name,
            instrument=self.instrument,
            batch_code=self.batch_code,
            notes=self.notes,
        )
        self.calibrated_srgb = list(validated.calibrated_srgb)
        self.calibrated_hex = validated.calibrated_hex
        self.td_mm = validated.td_mm
        self.source_type = validated.source_type
        self.vendor_name = validated.vendor_name
        self.instrument = validated.instrument
        self.batch_code = validated.batch_code
        self.notes = validated.notes
        return self


class MaterialProfileVersionResponse(BaseModel):
    """Public representation of one immutable MaterialProfileVersion record."""

    schema_version: str = "1.0"
    kind: str = "lumina_material_profile_version"
    version_id: str
    version_number: int
    profile_id: str
    directory_name: str
    source: str
    created_at: str
    parent_version_id: str | None = None
    is_active: bool = False
    is_virtual: bool = False
    has_secondary_calibration: bool = False
    optical_sha256: str
    optical_params: dict[str, Any]
    secondary_calibration: dict[str, Any] | None = None


class MaterialVersionListResponse(BaseModel):
    """Response for listing material calibration versions."""

    status: str
    message: str
    profile_id: str
    directory_name: str
    active_version_id: str
    versions: list[MaterialProfileVersionResponse] = Field(default_factory=list)


class MaterialSecondaryCalibrationResponse(BaseModel):
    """Response for creating and activating a secondary calibration version."""

    status: str
    message: str
    profile_id: str
    directory_name: str
    active_version_id: str
    created_version: MaterialProfileVersionResponse
    versions: list[MaterialProfileVersionResponse] = Field(default_factory=list)
    material: dict[str, Any]


class MaterialVersionActivateResponse(BaseModel):
    """Response for activating an existing material calibration version."""

    status: str
    message: str
    profile_id: str
    directory_name: str
    active_version_id: str
    active_version: MaterialProfileVersionResponse
    versions: list[MaterialProfileVersionResponse] = Field(default_factory=list)
    material: dict[str, Any]


class MaterialSecondaryCalibrationPreviewRequest(MaterialSecondaryCalibrationRequest):
    """Read-only preview request for comparing Stage A baseline vs secondary calibration."""

    adapter_id: str = Field(
        KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
        description="Secondary calibration adapter ID (defaults to kubelka_munk_secondary_v2).",
    )
    max_layers: int = Field(
        10,
        ge=1,
        le=20,
        description="Number of simulated layers for white/black comparison strips.",
    )


class MaterialSecondaryCalibrationPreviewLayer(BaseModel):
    layer: int
    thickness_mm: float
    original_white_srgb: list[int]
    original_white_hex: str
    adapted_white_srgb: list[int]
    adapted_white_hex: str
    white_delta_e00: float
    original_black_srgb: list[int]
    original_black_hex: str
    adapted_black_srgb: list[int]
    adapted_black_hex: str
    black_delta_e00: float


class MaterialSecondaryCalibrationPreviewResponse(BaseModel):
    """Read-only 1..N layer comparison preview for secondary calibration."""

    status: str
    directory_name: str
    material_name: str
    adapter_id: str
    adapter_version: str
    confidence_level: str
    approximation_disclosure: str
    layer_height_mm: float
    max_layers: int
    original_optical_params: dict[str, Any]
    adapted_optical_params: dict[str, Any]
    k_scale_factor: float
    e_blend_weight: float
    reference_td_mm: float
    mean_delta_e00: float
    max_delta_e00: float
    white_mean_delta_e00: float
    black_mean_delta_e00: float
    layers: list[MaterialSecondaryCalibrationPreviewLayer] = Field(default_factory=list)
    diagnostics: dict[str, Any] = Field(default_factory=dict)


class PromoteVirtualMaterialRequest(BaseModel):
    """Promote an existing virtual filament archive to a measured Stage A version."""

    session_id: str | None = Field(
        None,
        description="Active gradient-card Stage A extraction session ID.",
    )
    stage_a_params: dict[str, Any] | None = Field(
        None,
        description="Direct Stage A parameters JSON payload (alternative to session_id).",
    )
    notes: str | None = Field(
        None,
        description="Optional promotion notes.",
    )

    @model_validator(mode="after")
    def validate_source(self) -> "PromoteVirtualMaterialRequest":
        has_session = bool(self.session_id and self.session_id.strip())
        has_params = isinstance(self.stage_a_params, dict) and len(self.stage_a_params) > 0
        if not has_session and not has_params:
            raise ValueError("Either session_id or stage_a_params must be provided")
        return self


class PromoteVirtualMaterialResponse(BaseModel):
    """Response for promoting a virtual filament archive to a measured Stage A version."""

    status: str
    message: str
    profile_id: str
    directory_name: str
    active_version_id: str
    promoted_from_version_id: str
    created_version: MaterialProfileVersionResponse
    versions: list[MaterialProfileVersionResponse] = Field(default_factory=list)
    material: dict[str, Any]
