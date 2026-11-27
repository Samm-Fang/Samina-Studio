"""Native SVG tiling API endpoint for Samina Studio (P11 / R18 / A10)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, UploadFile
from starlette.concurrency import run_in_threadpool

from api.errors import to_http_exception
from core.errors import CoreValidationError
from core.svg_native_tiling import MAX_SVG_TILE_INPUT_BYTES, split_svg_into_native_tiles

router = APIRouter()


@router.post("/split-svg-tiles")
async def post_split_svg_tiles(
    image: UploadFile = File(...),
    total_width_mm: float = Form(...),
    total_height_mm: float | None = Form(None),
    tile_width_mm: float = Form(...),
    tile_height_mm: float = Form(...),
) -> dict[str, Any]:
    """Slice an SVG file strictly in native vector coordinate domain into standalone tile SVGs."""
    svg_bytes = await image.read(MAX_SVG_TILE_INPUT_BYTES + 1)
    source_basename = Path(image.filename or "vector.svg").stem
    try:
        if len(svg_bytes) > MAX_SVG_TILE_INPUT_BYTES:
            raise CoreValidationError(
                f"SVG file exceeds the {MAX_SVG_TILE_INPUT_BYTES // (1024 * 1024)} MiB native tiling limit."
            )
        return await run_in_threadpool(
            split_svg_into_native_tiles,
            svg_bytes,
            total_width_mm=total_width_mm,
            total_height_mm=total_height_mm,
            tile_width_mm=tile_width_mm,
            tile_height_mm=tile_height_mm,
            source_basename=source_basename,
        )
    except CoreValidationError as exc:
        raise to_http_exception(exc, "native SVG tiling") from exc
