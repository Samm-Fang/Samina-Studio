"""Vectorizer domain Pydantic schemas.

Defines intuitive request/response models for Samina's zero-pinhole planar
bitmap-to-SVG vectorization API (``core.svg_vectorizer``), while remaining
backward-compatible with legacy 23-field payloads via ``extra="ignore"`` and
automatic field normalization.
"""

from __future__ import annotations

from typing import Any, List, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class VectorizeParams(BaseModel):
    """Intuitive parameters for zero-pinhole planar SVG vectorization."""

    model_config = ConfigDict(extra="ignore")

    # Core (4 intuitive controls + background removal)
    color_mode: Literal["auto", "fixed"] = Field(
        "auto",
        description="配色模式：auto（按 ΔE 容差自动分配）或 fixed（指定颜色数）",
    )
    color_delta_e: float = Field(
        8.0,
        ge=2.0,
        le=35.0,
        description="自动配色 CIELAB ΔE 容差（越小颜色越细腻，越大色块越简洁）",
    )
    num_colors: int = Field(
        16,
        ge=0,
        le=64,
        description="固定配色模式下的目标颜色数（兼容旧参数 0=自动）",
    )
    detail_level: float = Field(
        0.6,
        ge=-1.0,
        le=1.0,
        description="细节保真度 [0, 1]（兼容旧参数 -1 映射到默认 0.6）",
    )
    smoothness: float = Field(
        0.5,
        ge=0.0,
        le=1.0,
        description="边缘平滑度 [0, 1]（自动保护锐利拐角）",
    )
    denoise: Literal["none", "light", "medium", "strong"] = Field(
        "light",
        description="保边去噪强度（抑制压缩噪点与渐变条纹）",
    )
    remove_background: bool = Field(
        False,
        description="去除四角连通纯色背景（默认关闭，保留原图 Alpha 轮廓）",
    )
    background_tolerance: float = Field(
        12.0,
        ge=2.0,
        le=40.0,
        description="去背景色彩容差 (CIELAB ΔE)",
    )

    # Collapsible Advanced Tweaks (4 clear physical parameters)
    min_region_area: int | None = Field(
        None,
        ge=0,
        le=100_000,
        description="最小色块面积 (像素²，留空则随细节保真度自动计算；小块会并入邻近色块而非删成孔洞)",
    )
    curve_fit_error: float | None = Field(
        None,
        ge=0.1,
        le=5.0,
        description="曲线拟合误差 (像素，留空则随细节/平滑度自动计算)",
    )
    max_working_pixels: int = Field(
        2_000_000,
        ge=100_000,
        le=16_000_000,
        description="最大工作像素数",
    )
    anti_seam_stroke: bool = Field(
        False,
        description="导出时叠加极细同色防缝描边（仅用于 2D 浏览器/AI 消除抗锯齿发丝缝；3D 打印请保持关闭）",
    )
    anti_seam_stroke_width: float = Field(
        0.35,
        ge=0.1,
        le=2.0,
        description="防缝描边宽度 (px)",
    )

    @model_validator(mode="before")
    @classmethod
    def _normalize_legacy_payload(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        payload = dict(data)
        # Legacy callers sent num_colors=0 for auto and num_colors>0 for fixed without color_mode
        if "color_mode" not in payload and "num_colors" in payload:
            try:
                nc = int(payload["num_colors"])
            except (TypeError, ValueError):
                nc = 0
            if nc == 0:
                payload["color_mode"] = "auto"
                payload["num_colors"] = 16
            elif nc > 0:
                payload["color_mode"] = "fixed"
                payload["num_colors"] = min(nc, 64)
        # Legacy detail_level=-1 meant "disabled/default"
        if "detail_level" in payload:
            try:
                dl = float(payload["detail_level"])
            except (TypeError, ValueError):
                dl = 0.6
            if dl < 0.0:
                payload["detail_level"] = 0.6
        return payload

    @model_validator(mode="after")
    def _clamp_post_validation(self) -> "VectorizeParams":
        if self.color_mode == "fixed" and self.num_colors < 2:
            self.num_colors = 2
        if self.detail_level < 0.0:
            self.detail_level = 0.6
        return self


class VectorizeResponse(BaseModel):
    """Response model for vectorization result."""

    status: str = Field("ok", description="操作状态")
    message: str = Field("", description="状态消息")
    svg_url: str = Field(..., description="SVG 文件下载 URL")
    width: int = Field(..., description="图像宽度 (像素)")
    height: int = Field(..., description="图像高度 (像素)")
    num_shapes: int = Field(..., description="形状数量")
    num_colors: int = Field(..., description="颜色数量")
    palette: List[str] = Field(default_factory=list, description="调色板 (hex 列表)")


class VectorizeDefaultsResponse(BaseModel):
    """Response model returning default vectorization parameters."""

    defaults: VectorizeParams = Field(default_factory=VectorizeParams)
