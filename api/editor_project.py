"""Portable encoding of the existing authoritative editor checkpoint.

将现有权威编辑快照编码为可携带的项目素材，不携带会话路径或可执行对象。
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import gzip
import hashlib
from io import BytesIO
import json
import math
from typing import Any
import zlib

import numpy as np
from PIL import Image, UnidentifiedImageError

from api.preview_cache_artifacts import hydrate_preview_cache_for_worker
from api.replacement_history import (
    REPLACEMENT_CACHE_METADATA_FIELDS, REPLACEMENT_SESSION_FIELDS,
    snapshot_replacement_state,
)
from api.schemas.converter import MIN_TARGET_WIDTH_MM
from api.selection_state import pack_applied_region_mask, resolve_recipe_override_masks
from api.session_value_codec import decode_session_value, encode_session_value
from config import ModelingMode, PrinterConfig, SVG_PIXELS_PER_MM_DEFAULT
from core.material_lut_synthesis import infer_material_archive_base_channel_idx

EDITOR_PROJECT_MAX_BYTES = 512 * 1024 * 1024
_VALID_ROTATION_DEGREES = frozenset({0, 90, 180, 270})
_RECIPE_OVERRIDE_BASE_ARRAY_FIELDS = frozenset({
    "recipe_override_base_matched_rgb",
    "recipe_override_base_material_matrix",
    "recipe_override_base_quantized_image",
})
_ARRAY_FIELDS = frozenset({
    "matched_rgb", "material_matrix", "mask_solid", "quantized_image",
    "height_identity_rgb", "original_matched_rgb", "original_material_matrix",
    "original_quantized_image",
    "recipe_override_base_matched_rgb",
    "recipe_override_base_material_matrix",
    "recipe_override_base_quantized_image",
})
_RGB_ARRAY_FIELDS = frozenset({
    "matched_rgb", "quantized_image", "height_identity_rgb",
    "original_matched_rgb", "original_quantized_image",
    "recipe_override_base_matched_rgb",
    "recipe_override_base_quantized_image",
})
_MATERIAL_ARRAY_FIELDS = frozenset({
    "material_matrix", "original_material_matrix",
    "recipe_override_base_material_matrix",
})
_METADATA_FIELDS = REPLACEMENT_CACHE_METADATA_FIELDS
_NEIGHBOR_OFFSETS_3X3: tuple[tuple[int, int], ...] = (
    (-1, 0), (1, 0), (0, -1), (0, 1),
    (-1, -1), (-1, 1), (1, -1), (1, 1),
)


@dataclass(frozen=True)
class EditorProjectTransformResult:
    """Result of migrating a portable editor checkpoint across crop / 90° rotation."""

    payload: bytes
    has_surviving_edits: bool
    retained_recipe_overrides: int
    clipped_recipe_overrides: int
    pruned_recipe_overrides: int
    selection_retained: bool
    width: int
    height: int
    target_width_mm: float


def _cache(session: dict[str, Any]) -> dict[str, Any]:
    cache = session.get("preview_cache")
    if not isinstance(cache, dict):
        raise ValueError("Preview data is unavailable; run preview before saving project edits")
    return hydrate_preview_cache_for_worker(cache, mmap=False)


def get_working_source_sha256(session: dict[str, Any]) -> str:
    """Hash the current working upload without exposing its filesystem path."""
    # image_path is the working upload: crops and rotations replace its content.
    # Only the digest travels with the checkpoint, never a filename/session path.
    source_path = session.get("image_path")
    if source_path:
        try:
            with open(source_path, "rb") as source:
                return hashlib.file_digest(source, "sha256").hexdigest()
        except OSError as exc:
            raise ValueError("Project edit source image is unavailable; run preview again") from exc
    raise ValueError("Project edit source image is unavailable; run preview again")


def get_working_raster_coordinates(session: dict[str, Any]) -> dict[str, Any]:
    """Describe the untransposed, full raster extent used by preview matching."""
    path = session.get("image_path")
    if (
        not path or str(path).lower().endswith(".svg")
        or session.get("surface_source_image_path")
        or session.get("surface_model_file_id")
    ):
        raise ValueError("This preview has no full-extent raster coordinate mapping")
    try:
        with Image.open(path) as image:
            width, height = image.size
            orientation = image.getexif().get(274, 1)
            if type(orientation) is not int or orientation not in range(1, 9):
                raise ValueError("Working image EXIF orientation is invalid")
            if width <= 0 or height <= 0:
                raise ValueError("Working image dimensions are invalid")
    except (OSError, TypeError, SyntaxError) as exc:
        raise ValueError("Working raster coordinates are unavailable; run preview again") from exc
    return {
        "source_width": width, "source_height": height,
        "source_orientation": orientation,
        "coordinate_space": "raster-full-extent-v1",
    }


def _binding(session: dict[str, Any], cache: dict[str, Any]) -> dict[str, Any]:
    metadata = cache.get("lut_metadata")
    metadata = metadata.to_dict() if hasattr(metadata, "to_dict") else metadata or {}
    selected_materials = session.get("selected_materials") or []
    if session.get("material_source") == "material_archive":
        # Recipe editing adds LUTMetadata to material caches. Bind both the
        # fresh preview and edited checkpoint to the original material channels.
        slot_names = list(cache.get("slot_names") or selected_materials)[:len(selected_materials)]
        base_index = session.get("material_backing_material_index")
        if base_index is None:
            base_index = infer_material_archive_base_channel_idx(
                selected_materials, slot_names, cache.get("preview_colors") or {},
            )
        metadata = {
            "palette": {
                str(slot): {"material": str(material)}
                for slot, material in zip(slot_names, selected_materials, strict=True)
            },
            "base_channel_idx": int(base_index),
            "layer_order": "Top2Bottom",
        }
    resolved_versions = (
        session.get("resolved_material_versions")
        if isinstance(session.get("resolved_material_versions"), dict)
        else cache.get("resolved_material_versions")
    )
    selected_versions = (
        session.get("selected_material_versions")
        if isinstance(session.get("selected_material_versions"), dict)
        else cache.get("selected_material_versions")
    )
    color_allocation_mode = str(
        cache.get("color_allocation_mode")
        or session.get("color_allocation_mode")
        or "detail_hue_priority"
    )
    color_budget = (
        cache.get("color_budget")
        if "color_budget" in cache
        else session.get("color_budget")
    )
    return {
        "source_sha256": get_working_source_sha256(session),
        "width": cache.get("target_w"),
        "height": cache.get("target_h"),
        "target_width_mm": cache.get("target_width_mm"),
        "pixel_scale": cache.get("pixel_scale"),
        "modeling_mode": cache.get("modeling_mode", session.get("modeling_mode")),
        "material_source": session.get("material_source", "lut"),
        "selected_materials": selected_materials,
        "lut_source_kind": session.get("lut_source_kind", "legacy_single"),
        "palette": metadata.get("palette", {}),
        "base_channel_idx": metadata.get("base_channel_idx", 0),
        "layer_order": metadata.get("layer_order", "Top2Bottom"),
        "color_allocation_mode": color_allocation_mode,
        "color_budget": color_budget,
        "selected_material_versions": (
            dict(selected_versions)
            if isinstance(selected_versions, dict) and selected_versions
            else None
        ),
        "resolved_material_versions": (
            dict(resolved_versions)
            if isinstance(resolved_versions, dict) and resolved_versions
            else None
        ),
    }


def _bindings_compatible(saved: dict[str, Any], current: dict[str, Any]) -> bool:
    """Compare bindings while falling back safely when new keys are absent in legacy checkpoints."""
    optional_defaults: dict[str, Any] = {
        "color_allocation_mode": "detail_hue_priority",
        "color_budget": None,
        "selected_material_versions": None,
        "resolved_material_versions": None,
    }
    for key in set(saved) | set(current):
        if key in optional_defaults:
            if key not in saved:
                if key == "resolved_material_versions":
                    continue
                if current.get(key) != optional_defaults[key]:
                    return False
                continue
            if saved.get(key) != current.get(key):
                return False
        elif (key in saved) != (key in current) or saved.get(key) != current.get(key):
            return False
    return True


def _validate_codec(value: Any) -> None:
    """Allow the existing data codec, excluding its trusted-storage pickle escape."""
    if isinstance(value, list):
        for item in value:
            _validate_codec(item)
    elif isinstance(value, dict):
        kind = value.get("__lumina_session_type__")
        if kind == "pickle":
            raise ValueError("Project edit assets cannot contain executable objects")
        if kind == "ndarray" and np.dtype(value["dtype"]).kind not in "biuf":
            raise ValueError("Project edit assets require numeric arrays")
        for item in value.values():
            _validate_codec(item)


def _validate_checkpoint(checkpoint: dict[str, Any], shape: tuple[int, int]) -> None:
    fields = checkpoint["session_fields"]
    arrays = checkpoint["preview_cache_arrays"]
    if not isinstance(fields, dict) or not set(fields).issubset(REPLACEMENT_SESSION_FIELDS):
        raise ValueError("Project edit fields are invalid")
    if not isinstance(arrays, dict) or not set(arrays).issubset(_ARRAY_FIELDS | _METADATA_FIELDS):
        raise ValueError("Project edit arrays are invalid")
    for name, value in arrays.items():
        if name in _METADATA_FIELDS:
            continue
        if not isinstance(value, np.ndarray) or value.dtype.hasobject:
            raise ValueError(f"Project edit array is invalid: {name}")
        if value.shape[:2] != shape:
            raise ValueError(f"Project edit coordinates do not match: {name}")
        if name in _MATERIAL_ARRAY_FIELDS:
            valid = value.ndim == 3 and value.dtype.kind in "iu"
        elif name == "mask_solid":
            valid = value.ndim == 2 and value.dtype == np.bool_
        else:
            valid = value.ndim == 3 and value.shape[2] == 3 and value.dtype == np.uint8
        if not valid:
            raise ValueError(f"Project edit array shape or dtype is invalid: {name}")
    if not {"matched_rgb", "material_matrix", "mask_solid"}.issubset(arrays):
        raise ValueError("Project edit asset is missing editable image/material data")
    selection = fields.get("editor_selection_mask")
    if selection is not None and (
        not isinstance(selection, np.ndarray) or selection.shape != shape or selection.dtype != np.bool_
    ):
        raise ValueError("Project selection mask does not match the image")
    for field_name in (
        "global_replacement_base_matched_rgb",
        "global_replacement_base_material_matrix",
        "gradient_region_id_map",
    ):
        value = fields.get(field_name)
        if value is None:
            continue
        if not isinstance(value, np.ndarray) or value.dtype.hasobject:
            raise ValueError(f"Project edit session array is invalid: {field_name}")
        if value.shape[:2] != shape:
            raise ValueError(f"Project edit coordinates do not match: {field_name}")
        if field_name == "global_replacement_base_matched_rgb":
            valid = value.ndim == 3 and value.shape[2] == 3 and value.dtype == np.uint8
        elif field_name == "global_replacement_base_material_matrix":
            valid = value.ndim == 3 and value.dtype.kind in "iu"
        else:
            valid = value.ndim == 2 and value.dtype.kind in "iu"
        if not valid:
            raise ValueError(f"Project edit session array shape or dtype is invalid: {field_name}")
    resolved = resolve_recipe_override_masks(fields, fields.get("recipe_overrides"), shape)
    fields["recipe_override_count"] = len(fields.get("recipe_overrides") or [])
    fields["recipe_override_applied_masks"] = {
        region: pack_applied_region_mask(mask) for region, mask in resolved.items()
    }


def _read_checkpoint_document(payload: bytes) -> dict[str, Any]:
    if not payload:
        raise ValueError("Project edit asset is empty")
    if len(payload) > EDITOR_PROJECT_MAX_BYTES:
        raise ValueError("Project edit asset is too large")
    with gzip.GzipFile(fileobj=BytesIO(payload)) as compressed:
        raw = compressed.read(EDITOR_PROJECT_MAX_BYTES + 1)
    if len(raw) > EDITOR_PROJECT_MAX_BYTES:
        raise ValueError("Project edit asset expands beyond the size limit")
    document = json.loads(raw)
    if (
        not isinstance(document, dict)
        or document.get("format") != "lumina-editor-checkpoint"
        or document.get("version") != 1
        or not isinstance(document.get("binding"), dict)
    ):
        raise ValueError("Unsupported project edit asset")
    return document


def _serialize_checkpoint_document(binding: dict[str, Any], checkpoint: dict[str, Any]) -> bytes:
    encoded = encode_session_value(checkpoint)
    _validate_codec(encoded)
    document = {
        "format": "lumina-editor-checkpoint",
        "version": 1,
        "binding": binding,
        "checkpoint": encoded,
    }
    raw = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(raw) > EDITOR_PROJECT_MAX_BYTES:
        raise ValueError("Project edit data exceeds the 512 MiB asset limit")
    return gzip.compress(raw, mtime=0)


def build_editor_project(session: dict[str, Any]) -> bytes:
    """Encode current editable pixels, materials and spatial masks without paths.

    使用既有快照与编解码机制保存可编辑像素、材料和空间掩码，不保存会话路径。

    Args:
        session: Authoritative editor session. 权威编辑会话。

    Returns:
        Compressed, path-free checkpoint data. 不含路径的压缩快照数据。
    """
    cache = _cache(session)
    checkpoint = snapshot_replacement_state(session, label="project", include_preview_cache=False)
    checkpoint = {
        "session_fields": checkpoint["session_fields"],
        "preview_cache_arrays": {
            key: value for key, value in cache.items()
            if key in _ARRAY_FIELDS | _METADATA_FIELDS
        },
    }
    _validate_checkpoint(checkpoint, np.asarray(cache["mask_solid"]).shape)
    return _serialize_checkpoint_document(_binding(session, cache), checkpoint)


def decode_editor_project(payload: bytes, session: dict[str, Any]) -> dict[str, Any]:
    """Validate a portable checkpoint and bind it to a fresh source preview.

    校验可携带快照并绑定新会话的原始预览；保留新会话资源身份，不信任旧路径。

    Args:
        payload: Embedded compressed checkpoint. 内嵌压缩快照。
        session: Newly generated source preview. 新生成的原始预览会话。

    Returns:
        Validated checkpoint using the fresh session's cache resources.
        复用新会话缓存资源的已校验快照。
    """
    try:
        document = _read_checkpoint_document(payload)
        cache = _cache(session)
        if not _bindings_compatible(document["binding"], _binding(session, cache)):
            raise ValueError("Project edit source or coordinates do not match the current preview")
        _validate_codec(document["checkpoint"])
        checkpoint = decode_session_value(document["checkpoint"])
        shape = np.asarray(cache["mask_solid"]).shape
        _validate_checkpoint(checkpoint, shape)
        if not np.array_equal(checkpoint["preview_cache_arrays"]["mask_solid"], cache["mask_solid"]):
            raise ValueError("Project edit image footprint does not match the current preview")
    except (OSError, EOFError, zlib.error, UnicodeError, json.JSONDecodeError, KeyError, TypeError, RecursionError) as exc:
        raise ValueError("Project edit asset is damaged or unsupported") from exc
    return {
        "label": "project", "kind": "content",
        "session_fields": checkpoint["session_fields"],
        "preview_cache_arrays": {**deepcopy(cache), **checkpoint["preview_cache_arrays"]},
    }


def decode_editor_project_rematch(
    payload: bytes, session: dict[str, Any], *, source_sha256: str,
) -> dict[str, Any]:
    """Move proven spatial constraints onto a fresh match, never old pixels.

    The caller explicitly identifies the old working source. All other binding
    fields and the printable footprint must still match. Color edits in legacy
    checkpoints have no committed masks or cross-tool order and cannot replay.
    """
    try:
        document = _read_checkpoint_document(payload)
        saved_binding = document["binding"]
        if not isinstance(source_sha256, str) or len(source_sha256) != 64 or source_sha256 != saved_binding.get("source_sha256"):
            raise ValueError("Rematch requires the original checkpoint source_sha256")
        cache = _cache(session)
        current_binding = _binding(session, cache)
        current_binding["source_sha256"] = source_sha256
        if not _bindings_compatible(saved_binding, current_binding):
            raise ValueError("Project edit material binding or coordinates do not match the current preview")
        if str(current_binding.get("modeling_mode")) == ModelingMode.VECTOR.value:
            raise ValueError("Rematch migration requires a full-extent raster preview")
        get_working_raster_coordinates(session)
        _validate_codec(document["checkpoint"])
        checkpoint = decode_session_value(document["checkpoint"])
        shape = np.asarray(cache["mask_solid"]).shape
        _validate_checkpoint(checkpoint, shape)
        if not np.array_equal(checkpoint["preview_cache_arrays"]["mask_solid"], cache["mask_solid"]):
            raise ValueError("Project edit image footprint does not match the current preview")
        saved_fields = checkpoint["session_fields"]
        if saved_fields.get("region_replacement_count") or saved_fields.get("replacement_regions"):
            raise ValueError("Cannot rematch legacy target-color edits: committed target-color masks and cross-tool application order are missing; keep the existing checkpoint unchanged")
        overrides = saved_fields.get("recipe_overrides") or []
        ids = [str(item["region_id"]) for item in overrides]
        if len(ids) != len(set(ids)):
            raise ValueError("Cannot rematch recipe history with duplicate region identities and ambiguous committed masks")
        saved_depth = checkpoint["preview_cache_arrays"]["material_matrix"].shape[2]
        for entry in overrides:
            for name in ("recipe", "print_recipe_top_to_bottom"):
                recipe = entry.get(name)
                if recipe is not None and (
                    not isinstance(recipe, list) or not recipe or len(recipe) > saved_depth
                    or any(type(channel) is not int or channel < 0 for channel in recipe)
                ):
                    raise ValueError("Committed recipe does not match the saved print stack")
            layers = entry.get("color_layers")
            if layers is not None and (type(layers) is not int or not 1 <= layers <= saved_depth):
                raise ValueError("Committed recipe depth does not match the saved print stack")
        fields = {key: None for key in REPLACEMENT_SESSION_FIELDS}
        for key in (
            "recipe_overrides", "recipe_override_applied_masks", "recipe_override_count",
            "editor_selection_mask", "editor_selection_revision", "editor_selection_content_generation",
        ):
            fields[key] = deepcopy(saved_fields.get(key))
        fields.update(replacement_regions=[], region_replacement_count=0, free_color_set=set())
    except (OSError, EOFError, zlib.error, UnicodeError, json.JSONDecodeError, KeyError, TypeError, RecursionError) as exc:
        raise ValueError("Project edit asset is damaged or unsupported") from exc
    return {
        "label": "project", "kind": "content", "session_fields": fields,
        "preview_cache_arrays": deepcopy(cache),
    }


def _resolve_raster_preview_grid(
    new_working_image: bytes,
    *,
    expected_size: tuple[int, int],
    new_target_width_mm: float,
    modeling_mode: object,
    material_source: str,
) -> tuple[int, int, np.ndarray, np.ndarray]:
    """Compute exact preview grid dimensions and ``mask_solid`` for a raster image.

    Matches :func:`core.pipeline.p03_core_processing._run_material_archive_branch`
    and :meth:`core.image_processing.LuminaImageProcessor._calc_dimensions` so the
    migrated checkpoint passes ``decode_editor_project`` without 1-px drift.
    """
    mode_value = str(getattr(modeling_mode, "value", modeling_mode) or ModelingMode.HIGH_FIDELITY.value).strip().lower()
    if mode_value == ModelingMode.VECTOR.value:
        raise ValueError("Vector (SVG) editor checkpoints cannot be pixel-transformed; create a bitmap copy first")
    if not new_working_image:
        raise ValueError("Transformed working image is empty")
    try:
        with Image.open(BytesIO(new_working_image)) as opened:
            img = opened.convert("RGBA")
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError("Transformed working image is damaged or unsupported") from exc
    if img.size != expected_size:
        raise ValueError(
            f"Transformed working image dimensions {img.size[0]}x{img.size[1]} do not match "
            f"crop dimensions {expected_size[0]}x{expected_size[1]}"
        )
    if material_source == "material_archive":
        target_w = max(1, int(new_target_width_mm * SVG_PIXELS_PER_MM_DEFAULT))
    elif mode_value == ModelingMode.HIGH_FIDELITY.value:
        target_w = max(1, int(new_target_width_mm * 10))
    else:
        target_w = max(1, int(new_target_width_mm / PrinterConfig.NOZZLE_WIDTH))
    target_h = max(1, int(target_w * img.height / img.width))
    resized = img.resize((target_w, target_h), Image.Resampling.NEAREST)
    resized_arr = np.asarray(resized, dtype=np.uint8)
    mask_solid = np.ascontiguousarray(resized_arr[:, :, 3] >= 10, dtype=np.bool_)
    resized_rgb = np.ascontiguousarray(resized_arr[:, :, :3], dtype=np.uint8)
    return target_w, target_h, mask_solid, resized_rgb


def _build_inverse_grid_map(
    old_shape: tuple[int, int],
    new_shape: tuple[int, int],
    *,
    source_width_px: int,
    source_height_px: int,
    rotation_deg: int,
    crop_x_px: int,
    crop_y_px: int,
    crop_width_px: int,
    crop_height_px: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Build exact nearest-neighbor inverse index maps ``(src_y, src_x)``."""
    old_h, old_w = old_shape
    new_h, new_w = new_shape
    swapped = rotation_deg in (90, 270)
    geom_w = source_height_px if swapped else source_width_px
    geom_h = source_width_px if swapped else source_height_px

    u_crop = (np.arange(new_w, dtype=np.float64) + 0.5) / float(new_w)
    v_crop = (np.arange(new_h, dtype=np.float64) + 0.5) / float(new_h)
    u_rot = (float(crop_x_px) + u_crop * float(crop_width_px)) / float(geom_w)
    v_rot = (float(crop_y_px) + v_crop * float(crop_height_px)) / float(geom_h)

    if rotation_deg == 0:
        src_x_1d = np.clip(np.floor(u_rot * old_w).astype(np.intp), 0, old_w - 1)
        src_y_1d = np.clip(np.floor(v_rot * old_h).astype(np.intp), 0, old_h - 1)
        src_y = np.broadcast_to(src_y_1d[:, None], (new_h, new_w))
        src_x = np.broadcast_to(src_x_1d[None, :], (new_h, new_w))
    elif rotation_deg == 180:
        src_x_1d = np.clip(np.floor((1.0 - u_rot) * old_w).astype(np.intp), 0, old_w - 1)
        src_y_1d = np.clip(np.floor((1.0 - v_rot) * old_h).astype(np.intp), 0, old_h - 1)
        src_y = np.broadcast_to(src_y_1d[:, None], (new_h, new_w))
        src_x = np.broadcast_to(src_x_1d[None, :], (new_h, new_w))
    elif rotation_deg == 90:
        # 90° CW: u_src = v_rot (indexed by oy), v_src = 1 - u_rot (indexed by ox)
        src_x_by_oy = np.clip(np.floor(v_rot * old_w).astype(np.intp), 0, old_w - 1)
        src_y_by_ox = np.clip(np.floor((1.0 - u_rot) * old_h).astype(np.intp), 0, old_h - 1)
        src_y = np.broadcast_to(src_y_by_ox[None, :], (new_h, new_w))
        src_x = np.broadcast_to(src_x_by_oy[:, None], (new_h, new_w))
    else:
        # 270° (90° CCW): u_src = 1 - v_rot (indexed by oy), v_src = u_rot (indexed by ox)
        src_x_by_oy = np.clip(np.floor((1.0 - v_rot) * old_w).astype(np.intp), 0, old_w - 1)
        src_y_by_ox = np.clip(np.floor(u_rot * old_h).astype(np.intp), 0, old_h - 1)
        src_y = np.broadcast_to(src_y_by_ox[None, :], (new_h, new_w))
        src_x = np.broadcast_to(src_x_by_oy[:, None], (new_h, new_w))
    return src_y, src_x


def _build_old_in_crop_mask(
    old_shape: tuple[int, int],
    *,
    source_width_px: int,
    source_height_px: int,
    rotation_deg: int,
    crop_x_px: int,
    crop_y_px: int,
    crop_width_px: int,
    crop_height_px: int,
) -> np.ndarray | None:
    """Return bool mask of old-grid pixels whose centers fall inside the crop rect."""
    swapped = rotation_deg in (90, 270)
    geom_w = source_height_px if swapped else source_width_px
    geom_h = source_width_px if swapped else source_height_px
    if crop_x_px == 0 and crop_y_px == 0 and crop_width_px == geom_w and crop_height_px == geom_h:
        return None
    old_h, old_w = old_shape
    u_src = (np.arange(old_w, dtype=np.float64) + 0.5) / float(old_w)
    v_src = (np.arange(old_h, dtype=np.float64) + 0.5) / float(old_h)
    x0 = float(crop_x_px) / float(geom_w)
    x1 = float(crop_x_px + crop_width_px) / float(geom_w)
    y0 = float(crop_y_px) / float(geom_h)
    y1 = float(crop_y_px + crop_height_px) / float(geom_h)

    if rotation_deg == 0:
        in_x = (u_src >= x0) & (u_src < x1)
        in_y = (v_src >= y0) & (v_src < y1)
        return np.outer(in_y, in_x)
    if rotation_deg == 180:
        u_rot = 1.0 - u_src
        v_rot = 1.0 - v_src
        in_x = (u_rot >= x0) & (u_rot < x1)
        in_y = (v_rot >= y0) & (v_rot < y1)
        return np.outer(in_y, in_x)
    if rotation_deg == 90:
        # u_rot = 1 - v_src (axis 0), v_rot = u_src (axis 1)
        in_x_by_row = ((1.0 - v_src) >= x0) & ((1.0 - v_src) < x1)
        in_y_by_col = (u_src >= y0) & (u_src < y1)
        return np.outer(in_x_by_row, in_y_by_col)
    # 270°: u_rot = v_src (axis 0), v_rot = 1 - u_src (axis 1)
    in_x_by_row = (v_src >= x0) & (v_src < x1)
    in_y_by_col = ((1.0 - u_src) >= y0) & ((1.0 - u_src) < y1)
    return np.outer(in_x_by_row, in_y_by_col)


def _reconcile_alpha_edges(
    arrays: dict[str, Any],
    session_fields: dict[str, Any],
    *,
    mapped_old_solid: np.ndarray,
    new_mask_solid: np.ndarray,
    fallback_rgb: np.ndarray,
    base_channel_idx: int,
) -> None:
    """Align remapped spatial arrays with ``new_mask_solid`` without leaving air in solid pixels."""
    new_h, new_w = new_mask_solid.shape
    air_mask = ~new_mask_solid

    rgb_targets: list[np.ndarray] = [
        arrays[key] for key in _RGB_ARRAY_FIELDS if isinstance(arrays.get(key), np.ndarray)
    ]
    mat_targets: list[np.ndarray] = [
        arrays[key] for key in _MATERIAL_ARRAY_FIELDS if isinstance(arrays.get(key), np.ndarray)
    ]
    if isinstance(session_fields.get("global_replacement_base_matched_rgb"), np.ndarray):
        rgb_targets.append(session_fields["global_replacement_base_matched_rgb"])
    if isinstance(session_fields.get("global_replacement_base_material_matrix"), np.ndarray):
        mat_targets.append(session_fields["global_replacement_base_material_matrix"])

    orphan_solid = new_mask_solid & ~mapped_old_solid
    if np.any(orphan_solid):
        remaining = orphan_solid.copy()
        for dy, dx in _NEIGHBOR_OFFSETS_3X3:
            if not np.any(remaining):
                break
            dst_y0 = max(0, dy)
            dst_y1 = min(new_h, new_h + dy)
            dst_x0 = max(0, dx)
            dst_x1 = min(new_w, new_w + dx)
            if dst_y0 >= dst_y1 or dst_x0 >= dst_x1:
                continue
            src_y0 = dst_y0 - dy
            src_y1 = dst_y1 - dy
            src_x0 = dst_x0 - dx
            src_x1 = dst_x1 - dx
            fill_mask = remaining[dst_y0:dst_y1, dst_x0:dst_x1] & mapped_old_solid[src_y0:src_y1, src_x0:src_x1]
            if not np.any(fill_mask):
                continue
            for arr in rgb_targets:
                arr[dst_y0:dst_y1, dst_x0:dst_x1][fill_mask] = arr[src_y0:src_y1, src_x0:src_x1][fill_mask]
            for arr in mat_targets:
                arr[dst_y0:dst_y1, dst_x0:dst_x1][fill_mask] = arr[src_y0:src_y1, src_x0:src_x1][fill_mask]
            remaining[dst_y0:dst_y1, dst_x0:dst_x1] &= ~fill_mask

        if np.any(remaining):
            for arr in rgb_targets:
                arr[remaining] = fallback_rgb[remaining]
            for arr in mat_targets:
                arr[remaining] = int(base_channel_idx)

    if np.any(air_mask):
        for arr in rgb_targets:
            arr[air_mask] = 0
        for arr in mat_targets:
            arr[air_mask] = -1


def transform_editor_project(
    payload: bytes,
    new_working_image: bytes,
    *,
    source_width_px: int,
    source_height_px: int,
    rotation_deg: int,
    crop_x_px: int,
    crop_y_px: int,
    crop_width_px: int,
    crop_height_px: int,
    new_target_width_mm: float,
) -> EditorProjectTransformResult:
    """Migrate a portable editor checkpoint across orthogonal rotation and/or pixel crop.

    将便携编辑快照沿正交 90° 旋转与精确像素裁剪迁移到新的工作图网格，保证
    迁移后的快照可通过 ``decode_editor_project`` 的全部绑定与足迹校验。
    """
    if isinstance(rotation_deg, bool) or rotation_deg not in _VALID_ROTATION_DEGREES:
        raise ValueError("Rotation must be an orthogonal multiple of 90 degrees (0, 90, 180, 270)")
    if (
        isinstance(source_width_px, bool) or isinstance(source_height_px, bool)
        or int(source_width_px) <= 0 or int(source_height_px) <= 0
    ):
        raise ValueError("Source image pixel dimensions must be positive integers")
    source_width_px = int(source_width_px)
    source_height_px = int(source_height_px)
    swapped = rotation_deg in (90, 270)
    geom_w = source_height_px if swapped else source_width_px
    geom_h = source_width_px if swapped else source_height_px

    if (
        any(isinstance(v, bool) for v in (crop_x_px, crop_y_px, crop_width_px, crop_height_px))
        or crop_x_px < 0 or crop_y_px < 0
        or crop_width_px <= 0 or crop_height_px <= 0
        or crop_x_px + crop_width_px > geom_w
        or crop_y_px + crop_height_px > geom_h
    ):
        raise ValueError(
            f"Crop rectangle ({crop_x_px}, {crop_y_px}, {crop_width_px}, {crop_height_px}) "
            f"exceeds rotated image bounds ({geom_w}x{geom_h})"
        )
    if (
        isinstance(new_target_width_mm, bool)
        or not math.isfinite(float(new_target_width_mm))
        or float(new_target_width_mm) < MIN_TARGET_WIDTH_MM
    ):
        raise ValueError(
            f"Target physical width must be a finite number >= {MIN_TARGET_WIDTH_MM:g} mm"
        )
    resolved_target_width_mm = float(new_target_width_mm)

    try:
        document = _read_checkpoint_document(payload)
        binding = deepcopy(document["binding"])
        _validate_codec(document["checkpoint"])
        checkpoint = decode_session_value(document["checkpoint"])
        if not isinstance(checkpoint, dict) or "preview_cache_arrays" not in checkpoint or "session_fields" not in checkpoint:
            raise ValueError("Project edit asset is damaged or unsupported")
        old_arrays = checkpoint["preview_cache_arrays"]
        old_fields = checkpoint["session_fields"]
        if not isinstance(old_arrays, dict) or not isinstance(old_arrays.get("mask_solid"), np.ndarray):
            raise ValueError("Project edit asset is missing editable image/material data")
        old_shape = tuple(int(dim) for dim in old_arrays["mask_solid"].shape[:2])
        _validate_checkpoint(checkpoint, old_shape)
    except (OSError, EOFError, zlib.error, UnicodeError, json.JSONDecodeError, KeyError, TypeError, RecursionError) as exc:
        raise ValueError("Project edit asset is damaged or unsupported") from exc

    new_target_w, new_target_h, new_mask_solid, resized_rgb = _resolve_raster_preview_grid(
        new_working_image,
        expected_size=(int(crop_width_px), int(crop_height_px)),
        new_target_width_mm=resolved_target_width_mm,
        modeling_mode=binding.get("modeling_mode"),
        material_source=str(binding.get("material_source") or "lut"),
    )
    new_shape = (new_target_h, new_target_w)
    src_y, src_x = _build_inverse_grid_map(
        old_shape,
        new_shape,
        source_width_px=source_width_px,
        source_height_px=source_height_px,
        rotation_deg=int(rotation_deg),
        crop_x_px=int(crop_x_px),
        crop_y_px=int(crop_y_px),
        crop_width_px=int(crop_width_px),
        crop_height_px=int(crop_height_px),
    )

    # Remap preview_cache_arrays
    new_arrays: dict[str, Any] = {}
    mapped_old_solid = np.ascontiguousarray(old_arrays["mask_solid"][src_y, src_x], dtype=np.bool_)
    for key, value in old_arrays.items():
        if key in _METADATA_FIELDS:
            new_arrays[key] = deepcopy(value)
        elif key == "mask_solid":
            new_arrays[key] = new_mask_solid
        elif isinstance(value, np.ndarray):
            new_arrays[key] = np.ascontiguousarray(value[src_y, src_x])
        else:
            new_arrays[key] = deepcopy(value)

    # Remap session_fields
    new_fields = deepcopy(old_fields)
    for key in ("global_replacement_base_matched_rgb", "global_replacement_base_material_matrix"):
        value = old_fields.get(key)
        if isinstance(value, np.ndarray):
            new_fields[key] = np.ascontiguousarray(value[src_y, src_x])
    new_fields["gradient_region_id_map"] = None
    new_fields["gradient_groups"] = None

    base_channel_idx = int(binding.get("base_channel_idx") or 0)
    _reconcile_alpha_edges(
        new_arrays,
        new_fields,
        mapped_old_solid=mapped_old_solid,
        new_mask_solid=new_mask_solid,
        fallback_rgb=resized_rgb,
        base_channel_idx=base_channel_idx,
    )

    # Remap editor_selection_mask
    old_selection = old_fields.get("editor_selection_mask")
    selection_retained = False
    if isinstance(old_selection, np.ndarray):
        mapped_selection = np.ascontiguousarray(old_selection[src_y, src_x] & new_mask_solid, dtype=np.bool_)
        if np.any(mapped_selection):
            new_fields["editor_selection_mask"] = mapped_selection
            selection_retained = True
        else:
            new_fields["editor_selection_mask"] = None
    else:
        new_fields["editor_selection_mask"] = None

    # Remap recipe_overrides and recipe_override_applied_masks
    old_overrides = old_fields.get("recipe_overrides") or []
    resolved_old_masks = resolve_recipe_override_masks(old_fields, old_overrides, old_shape)
    in_crop_old_mask = _build_old_in_crop_mask(
        old_shape,
        source_width_px=source_width_px,
        source_height_px=source_height_px,
        rotation_deg=int(rotation_deg),
        crop_x_px=int(crop_x_px),
        crop_y_px=int(crop_y_px),
        crop_width_px=int(crop_width_px),
        crop_height_px=int(crop_height_px),
    )

    kept_overrides: list[dict[str, Any]] = []
    new_applied_masks: dict[str, dict[str, object]] = {}
    retained_recipe_overrides = 0
    clipped_recipe_overrides = 0
    pruned_recipe_overrides = 0

    for item in old_overrides:
        region_id = str(item.get("region_id") or "")
        old_mask = resolved_old_masks[region_id]
        mapped_mask = np.ascontiguousarray(old_mask[src_y, src_x] & new_mask_solid, dtype=np.bool_)
        if not np.any(mapped_mask):
            pruned_recipe_overrides += 1
            continue
        kept_overrides.append(deepcopy(item))
        new_applied_masks[region_id] = pack_applied_region_mask(mapped_mask)
        if in_crop_old_mask is not None and bool(np.any(old_mask & ~in_crop_old_mask)):
            clipped_recipe_overrides += 1
        else:
            retained_recipe_overrides += 1

    new_fields["recipe_overrides"] = kept_overrides
    new_fields["recipe_override_count"] = len(kept_overrides)
    new_fields["recipe_override_applied_masks"] = new_applied_masks
    if not kept_overrides:
        for base_key in _RECIPE_OVERRIDE_BASE_ARRAY_FIELDS:
            new_arrays.pop(base_key, None)

    # Check whether local pixel diffs survived inside the transformed solid area
    has_pixel_diff = False
    if np.any(new_mask_solid):
        orig_rgb = new_arrays.get("original_matched_rgb")
        if isinstance(orig_rgb, np.ndarray) and bool(np.any(new_arrays["matched_rgb"][new_mask_solid] != orig_rgb[new_mask_solid])):
            has_pixel_diff = True
        if not has_pixel_diff:
            orig_mat = new_arrays.get("original_material_matrix")
            if isinstance(orig_mat, np.ndarray) and (
                orig_mat.shape != new_arrays["material_matrix"].shape
                or bool(np.any(new_arrays["material_matrix"][new_mask_solid] != orig_mat[new_mask_solid]))
            ):
                has_pixel_diff = True

    if not has_pixel_diff and int(new_fields.get("region_replacement_count") or 0) > 0:
        new_fields["region_replacement_count"] = 0

    has_surviving_edits = bool(
        kept_overrides
        or selection_retained
        or has_pixel_diff
        or new_fields.get("replacement_regions")
        or new_fields.get("free_color_set")
    )

    new_binding = {
        **binding,
        "source_sha256": hashlib.sha256(new_working_image).hexdigest(),
        "width": new_target_w,
        "height": new_target_h,
        "target_width_mm": resolved_target_width_mm,
    }
    new_checkpoint = {
        "session_fields": new_fields,
        "preview_cache_arrays": new_arrays,
    }
    _validate_checkpoint(new_checkpoint, new_shape)
    transformed_payload = _serialize_checkpoint_document(new_binding, new_checkpoint)
    return EditorProjectTransformResult(
        payload=transformed_payload,
        has_surviving_edits=has_surviving_edits,
        retained_recipe_overrides=retained_recipe_overrides,
        clipped_recipe_overrides=clipped_recipe_overrides,
        pruned_recipe_overrides=pruned_recipe_overrides,
        selection_retained=selection_retained,
        width=new_target_w,
        height=new_target_h,
        target_width_mm=resolved_target_width_mm,
    )
