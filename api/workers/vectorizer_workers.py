"""Top-level worker functions for vectorizer CPU tasks.

Runs Samina's zero-pinhole planar-graph vectorizer (``core.svg_vectorizer``)
inside the ProcessPoolExecutor worker process. All arguments are picklable
scalars/dicts and file paths, and input temp files are always cleaned up.
"""

from __future__ import annotations

from typing import Any


def worker_vectorize(image_path: str, params: dict[str, Any]) -> dict[str, Any]:
    """Execute zero-pinhole planar image vectorization in a worker process.

    Args:
        image_path: Path to the input image file (any Pillow-supported format,
            including Unicode Windows paths, PNG, JPEG, WebP, TIFF).
        params: Scalar parameter dict matching ``PlanarVectorizeConfig``.

    Returns:
        Dict with ``svg_path``, ``width``, ``height``, ``num_shapes``,
        ``num_colors``, and ``palette`` (list of ``#rrggbb`` strings).
    """
    import os
    import tempfile

    from api.structured_logging import get_logger
    from config import TEMP_DIR
    from core.svg_vectorizer import PlanarVectorizeConfig, vectorize_image_to_svg

    log = get_logger(__name__)

    try:
        cfg_fields = PlanarVectorizeConfig.__dataclass_fields__.keys()
        cfg_kwargs = {k: v for k, v in params.items() if k in cfg_fields}
        config = PlanarVectorizeConfig(**cfg_kwargs)

        log.info(
            "Worker vectorization started",
            extra={
                "event": "worker_vectorize_started",
                "image_path": image_path,
                "color_mode": config.color_mode,
                "color_delta_e": config.color_delta_e,
                "num_colors": config.num_colors,
                "detail_level": config.detail_level,
                "smoothness": config.smoothness,
                "denoise": config.denoise,
            },
        )

        result = vectorize_image_to_svg(image_path, config)

        fd, svg_path = tempfile.mkstemp(suffix=".svg", dir=TEMP_DIR)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(result.svg_content)
        except BaseException:
            os.unlink(svg_path)
            raise

        return {
            "svg_path": svg_path,
            "width": result.width,
            "height": result.height,
            "num_shapes": result.num_shapes,
            "num_colors": result.num_colors,
            "palette": result.palette,
        }
    finally:
        if image_path and os.path.exists(image_path):
            os.unlink(image_path)
