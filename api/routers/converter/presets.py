"""Export process presets and effective export parameters API router (P10 / A12)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from api.errors import to_http_exception
from config import PrinterConfig
from core.effective_export_params import (
    EffectiveExportParamsError,
    list_builtin_process_presets,
    resolve_effective_export_params,
)

router = APIRouter()


class EffectiveExportParamsRequest(BaseModel):
    """Input payload for resolving effective 3MF export parameters and provenance."""

    model_config = ConfigDict(extra="ignore")

    printer_id: str = Field(default="bambu-h2d")
    slicer: str = Field(default="BambuStudio")
    nozzle_size: str = Field(default="0.4")
    process_preset_id: str | None = Field(default=None)
    process_preset_name: str | None = Field(default=None)
    process_preset_settings: dict[str, str] | None = Field(default=None)
    user_overrides: dict[str, str] | None = Field(default=None)
    calibrated_layer_height_mm: float | None = Field(default=None)
    plate_z_boundaries_um: list[int] | None = Field(default=None)
    enable_relief: bool = Field(default=False)
    backing_infill_density_percent: int = Field(default=PrinterConfig.BACKING_INFILL_DENSITY_DEFAULT_PERCENT)


@router.get("/process-presets")
def get_builtin_process_presets() -> dict[str, Any]:
    """Return all built-in read-only process presets."""
    return {
        "status": "ok",
        "presets": list_builtin_process_presets(),
    }


@router.post("/effective-export-params")
def post_effective_export_params(body: EffectiveExportParamsRequest) -> dict[str, Any]:
    """Resolve effective 3MF export parameters using the canonical backend resolver."""
    try:
        resolved = resolve_effective_export_params(
            printer_id=body.printer_id,
            slicer_id=body.slicer,
            nozzle_size=body.nozzle_size,
            process_preset_id=body.process_preset_id,
            process_preset_name=body.process_preset_name,
            process_preset_settings=body.process_preset_settings,
            user_overrides=body.user_overrides,
            calibrated_layer_height_mm=body.calibrated_layer_height_mm,
            plate_z_boundaries_um=body.plate_z_boundaries_um,
            enable_relief=body.enable_relief,
            backing_infill_density_percent=body.backing_infill_density_percent,
            strict=False,
        )
    except EffectiveExportParamsError as exc:
        raise to_http_exception(exc, "effective export params") from exc
    return {
        "status": "ok",
        **resolved.to_dict(),
    }
