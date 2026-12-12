"""Build an ordered, layout-locked 3MF from generated plates' source objects.

This boundary owns canvas transforms, slot reconciliation and writing. The
router retains session locking, worker scheduling and temporary-file lifetime.
"""

from __future__ import annotations

import re
from copy import deepcopy
from pathlib import Path
from typing import NamedTuple

import numpy as np
from fastapi import HTTPException

from api.errors import to_http_exception
from api.preview_cache_artifacts import get_preview_cache_metadata
from api.schemas.converter import ConvertGenerateRequest, PlateGenerateRequest, PlateObjectPlacement
from core.errors import CoreValidationError, NativeMaterialSelectionError, WipeTowerLayoutError
from core.plate_z_plan import resolve_flat_print_face
from utils.bambu_3mf_writer import read_wipe_tower_placement_warnings
from utils.fatcat_metadata import MetadataTarget
from utils.lut_manager import LUTManager
from utils.merged_bambu_3mf_writer import (
    MergedBambu3MFWriter,
    MergedItem,
    MergedWriteError,
    MaterialSlot as WriterMaterialSlot,
    build_centered_layout_transform,
    read_layout_source,
)


class GeneratedPlateItem(NamedTuple):
    """Inputs frozen for one source object in request order."""

    placement: PlateObjectPlacement
    request: ConvertGenerateRequest
    session_data: dict[str, object]
    threemf_path: str
    x_mirrored: object


class _ObjectCanvas(NamedTuple):
    width_mm: float
    height_mm: float
    scale: float
    metadata: dict[str, object]


def resolve_effective_plate_material_versions(
    session_data: dict[str, object],
    request: ConvertGenerateRequest,
) -> dict[str, str]:
    """Return effective material version map for a plate object."""
    effective: dict[str, str] = {}
    for raw_map in (
        session_data.get("selected_material_versions"),
        session_data.get("resolved_material_versions"),
    ):
        if isinstance(raw_map, dict):
            for k, v in raw_map.items():
                if k is not None and v is not None:
                    effective[str(k)] = str(v)
    if request.selected_material_versions is not None:
        for k, v in request.selected_material_versions.items():
            if k is not None and v is not None:
                effective[str(k)] = str(v)
    return effective


def resolve_effective_plate_pinned_snapshots(
    session_data: dict[str, object],
    request: ConvertGenerateRequest,
) -> dict[str, dict]:
    """Return effective pinned optical snapshot map for a plate object."""
    effective: dict[str, dict] = {}
    raw_session = session_data.get("pinned_material_snapshots")
    if isinstance(raw_session, dict):
        effective.update(deepcopy(raw_session))
    if request.pinned_material_snapshots is not None:
        effective.update(deepcopy(request.pinned_material_snapshots))
    return effective


_GENERIC_SLOT_NAME_RE = re.compile(r"^Slot\s+\d+$", re.IGNORECASE)


def _is_generic_slot_name(name: str) -> bool:
    return bool(_GENERIC_SLOT_NAME_RE.match(name.strip()))


def _resolve_plate_canonical_base_slot_names(
    session_data: dict[str, object],
    params: ConvertGenerateRequest,
) -> list[str]:
    """Resolve the authoritative ordered base palette slot names for a plate's shared source."""
    from config import ColorSystem
    from core.material_lut_provider import load_materials
    from core.material_lut_synthesis import build_material_slot_names
    from core.pipeline.preview_color_utils import build_palette_preview_colors

    material_source = str(session_data.get("material_source") or "lut")
    if material_source == "material_archive":
        selected_materials = list(session_data.get("selected_materials") or [])  # type: ignore[arg-type]
        if not selected_materials:
            return []
        effective_versions = resolve_effective_plate_material_versions(session_data, params)
        effective_snapshots = resolve_effective_plate_pinned_snapshots(session_data, params)
        try:
            materials = load_materials(
                selected_materials,
                material_versions=effective_versions or None,
                pinned_optical_snapshots=effective_snapshots or None,
            )
            return list(build_material_slot_names(materials))
        except Exception:
            return []

    raw_cache = session_data.get("preview_cache")
    cache_meta = (
        get_preview_cache_metadata(raw_cache)
        if isinstance(raw_cache, dict)
        else {}
    )
    lut_metadata = cache_meta.get("lut_metadata")
    if lut_metadata is None:
        lut_path = str(session_data.get("lut_path") or "").strip()
        if lut_path and Path(lut_path).exists():
            try:
                _, _, lut_metadata = LUTManager.load_lut_with_metadata(lut_path)
            except Exception:
                lut_metadata = None
    colour_config = ColorSystem.get(str(params.color_mode.value))
    palette = getattr(lut_metadata, "palette", None) or []
    if palette:
        names, _ = build_palette_preview_colors(palette, colour_config)
        return list(names)
    return list(colour_config["slots"])


def _align_plate_material_slots(
    raw_slots_per_object: list[list[dict[str, object]]],
    *,
    canonical_base_names: list[str] | None = None,
    preserve_template_slots: bool = False,
    used_slot_indices_per_object: list[set[int] | None] | None = None,
) -> list[tuple[WriterMaterialSlot, ...]]:
    """Assign consistent global slot IDs across plate objects while keeping source_slot_index.

    Anchors shared base-palette slots by canonical palette index so unused-slot
    ``"Slot N"`` fallbacks from disjoint color subsets never split shared filaments,
    while deduplicating active extra slots (coating, virtual materials) and omitting
    unused trailing native-capacity / template placeholder slots so they never
    collide with active slots or push fixed-toolhead machines past capacity.
    """
    base_names = list(canonical_base_names or [])
    known_name_by_pos: dict[tuple[int, str, str], str] = {}
    for obj_idx, raw_slots in enumerate(raw_slots_per_object):
        used_set = (
            used_slot_indices_per_object[obj_idx]
            if used_slot_indices_per_object is not None
            and obj_idx < len(used_slot_indices_per_object)
            else None
        )
        for s in raw_slots:
            source_idx = int(s["slot_id"])  # type: ignore[arg-type]
            if (
                source_idx >= len(base_names)
                and used_set is not None
                and source_idx not in used_set
            ):
                continue
            slot_name = str(s["slot_name"])
            preview_color = str(s["preview_color"]).upper()
            material_id = str(s["material_id"])
            pos_key = (source_idx, material_id, preview_color)
            if not _is_generic_slot_name(slot_name) and pos_key not in known_name_by_pos:
                known_name_by_pos[pos_key] = slot_name

    global_slots_by_key: dict[tuple[object, ...], int] = {}
    aligned: list[tuple[WriterMaterialSlot, ...]] = []
    for obj_idx, raw_slots in enumerate(raw_slots_per_object):
        used_set = (
            used_slot_indices_per_object[obj_idx]
            if used_slot_indices_per_object is not None
            and obj_idx < len(used_slot_indices_per_object)
            else None
        )
        item_slots: list[WriterMaterialSlot] = []
        seen_ids: set[int] = set()
        extra_key_occurrences: dict[tuple[object, ...], int] = {}
        for s in raw_slots:
            source_idx = int(s["slot_id"])  # type: ignore[arg-type]
            if (
                source_idx >= len(base_names)
                and used_set is not None
                and source_idx not in used_set
            ):
                # Omit unused trailing native-capacity / template placeholder slots.
                continue
            raw_name = str(s["slot_name"])
            preview_color = str(s["preview_color"])
            color_upper = preview_color.upper()
            material_id = str(s["material_id"])
            pos_key = (source_idx, material_id, color_upper)

            if 0 <= source_idx < len(base_names):
                if preserve_template_slots:
                    resolved_name = (
                        known_name_by_pos.get(pos_key)
                        or (raw_name if not _is_generic_slot_name(raw_name) else base_names[source_idx])
                    )
                else:
                    resolved_name = base_names[source_idx]
                key: tuple[object, ...] = ("base", source_idx, material_id, color_upper)
            else:
                resolved_name = (
                    raw_name
                    if not _is_generic_slot_name(raw_name)
                    else known_name_by_pos.get(pos_key, raw_name)
                )
                if not _is_generic_slot_name(resolved_name):
                    base_extra_key: tuple[object, ...] = ("extra", resolved_name, material_id, color_upper)
                else:
                    base_extra_key = ("extra_idx", source_idx, material_id, color_upper)
                occurrence = extra_key_occurrences.get(base_extra_key, 0)
                extra_key_occurrences[base_extra_key] = occurrence + 1
                key = base_extra_key if occurrence == 0 else (*base_extra_key, occurrence)

            global_id = global_slots_by_key.get(key)
            if global_id is None:
                global_id = len(global_slots_by_key)
                global_slots_by_key[key] = global_id
            if global_id in seen_ids:
                continue
            seen_ids.add(global_id)
            item_slots.append(
                WriterMaterialSlot(
                    slot_id=global_id,
                    slot_name=resolved_name,
                    preview_color=preview_color,
                    material_id=material_id,
                    source_slot_index=source_idx,
                )
            )
        if not item_slots and raw_slots:
            first = raw_slots[0]
            first_idx = int(first["slot_id"])  # type: ignore[arg-type]
            first_name = str(first["slot_name"])
            first_color = str(first["preview_color"])
            first_mat = str(first["material_id"])
            fallback_key = ("fallback", first_idx, first_mat, first_color.upper())
            fallback_id = global_slots_by_key.setdefault(fallback_key, len(global_slots_by_key))
            item_slots.append(
                WriterMaterialSlot(
                    slot_id=fallback_id,
                    slot_name=first_name,
                    preview_color=first_color,
                    material_id=first_mat,
                    source_slot_index=first_idx,
                )
            )
        aligned.append(tuple(item_slots))
    return aligned


def _resolve_plate_object_declared_canvas_mm(
    *,
    placement: PlateObjectPlacement,
    bounds_xyz: tuple[float, float, float, float, float, float],
    session_data: dict[str, object],
) -> _ObjectCanvas:
    """Return (canvas_w_mm, canvas_h_mm, gen_ratio, cache_meta) for the generated 3MF."""
    min_x, max_x, min_y, max_y, _min_z, _max_z = bounds_xyz
    src_w = float(max_x) - float(min_x)
    src_h = float(max_y) - float(min_y)

    raw_cache = session_data.get("preview_cache")
    cache_meta = (
        get_preview_cache_metadata(raw_cache)
        if isinstance(raw_cache, dict)
        else {}
    )
    gen_w = float(getattr(placement.params, "target_width_mm", 0.0) or 0.0)
    base_canvas_w = float(cache_meta.get("canvas_width_mm") or 0.0)
    base_canvas_h = float(cache_meta.get("canvas_height_mm") or 0.0)
    if not (base_canvas_w > 0.0 and base_canvas_h > 0.0):
        cache_w = float(cache_meta.get("target_w") or 0.0)
        cache_h = float(cache_meta.get("target_h") or 0.0)
        base_target_w = float(cache_meta.get("target_width_mm") or gen_w or 0.0)
        if cache_w > 0.0 and cache_h > 0.0 and base_target_w > 0.0:
            base_canvas_w = base_target_w
            base_canvas_h = base_target_w * (cache_h / cache_w)

    if base_canvas_w > 0.0 and base_canvas_h > 0.0:
        gen_ratio = (gen_w / base_canvas_w) if gen_w > 0.0 else 1.0
        canvas_w_mm = base_canvas_w * gen_ratio
        canvas_h_mm = base_canvas_h * gen_ratio
    else:
        gen_ratio = 1.0
        canvas_w_mm = gen_w if gen_w > 0.0 else src_w
        canvas_h_mm = src_h
    return _ObjectCanvas(canvas_w_mm, canvas_h_mm, gen_ratio, cache_meta)


def _resolve_plate_object_scales(
    *,
    placement: PlateObjectPlacement,
    bounds_xyz: tuple[float, float, float, float, float, float],
    canvas: _ObjectCanvas,
) -> tuple[float, float]:
    """Resolve XY layout scales directly from declared canvas dimensions."""
    min_x, max_x, min_y, max_y, _min_z, _max_z = bounds_xyz
    src_w = float(max_x) - float(min_x)
    src_h = float(max_y) - float(min_y)
    req_w = float(placement.width_mm)
    req_h = float(placement.height_mm)
    if src_w <= 0.0 or src_h <= 0.0 or req_w <= 0.0 or req_h <= 0.0:
        return 1.0, 1.0

    canvas_w_mm, canvas_h_mm = canvas.width_mm, canvas.height_mm
    if canvas_w_mm <= 0.0 or canvas_h_mm <= 0.0:
        return 1.0, 1.0

    scale_x = req_w / canvas_w_mm
    scale_y = req_h / canvas_h_mm
    if abs(scale_x - 1.0) <= 1e-4:
        scale_x = 1.0
    if abs(scale_y - 1.0) <= 1e-4:
        scale_y = 1.0
    return scale_x, scale_y


def _resolve_plate_object_content_center_offset_xy(
    *,
    placement: PlateObjectPlacement,
    canvas: _ObjectCanvas,
    x_mirrored: object = None,
) -> tuple[float, float]:
    """Return (ox, oy) = (content_center - canvas_center) in source local 3D XY frame."""
    if bool(getattr(placement.params, "add_loop", False)):
        return (0.0, 0.0)

    canvas_w_mm, canvas_h_mm, gen_ratio, cache_meta = canvas
    if canvas_w_mm <= 0.0 or canvas_h_mm <= 0.0 or gen_ratio <= 0.0:
        return (0.0, 0.0)

    required_keys = (
        "content_min_x_mm",
        "content_max_x_mm",
        "content_min_y_mm",
        "content_max_y_mm",
    )
    if not all(k in cache_meta for k in required_keys):
        return (0.0, 0.0)

    base_canvas_w = canvas_w_mm / gen_ratio
    base_canvas_h = canvas_h_mm / gen_ratio
    content_min_x = float(cache_meta["content_min_x_mm"])
    content_max_x = float(cache_meta["content_max_x_mm"])
    content_min_y = float(cache_meta["content_min_y_mm"])
    content_max_y = float(cache_meta["content_max_y_mm"])

    content_cx = (content_min_x + content_max_x) * 0.5
    content_cy = (content_min_y + content_max_y) * 0.5
    canvas_cx = base_canvas_w * 0.5
    canvas_cy = base_canvas_h * 0.5

    ox_unmirrored = (content_cx - canvas_cx) * gen_ratio
    oy_3d = (canvas_cy - content_cy) * gen_ratio

    if isinstance(x_mirrored, bool):
        is_mirrored = x_mirrored
    else:
        sm = str(
            getattr(
                placement.params.structure_mode,
                "value",
                placement.params.structure_mode,
            )
            or "\u5355\u9762"
        )
        cm = str(
            getattr(
                placement.params.color_mode,
                "value",
                placement.params.color_mode,
            )
            or ""
        )
        is_material_archive_obj = (
            str(getattr(placement.params, "material_source", "") or "lut")
            == "material_archive"
        )
        is_mirrored = (
            ("\u5355\u9762" in sm or "Single" in sm)
            and resolve_flat_print_face(
                sm, five_color=not is_material_archive_obj and "5-Color Extended" in cm,
            ) == "down"
            and not bool(getattr(placement.params, "enable_relief", False))
        )

    ox_3d = -ox_unmirrored if is_mirrored else ox_unmirrored
    if abs(ox_3d) <= 1e-6:
        ox_3d = 0.0
    if abs(oy_3d) <= 1e-6:
        oy_3d = 0.0
    return (ox_3d, oy_3d)


def write_generated_plate(
    body: PlateGenerateRequest,
    first_params: ConvertGenerateRequest,
    metadata_target: MetadataTarget,
    generated_items: list[GeneratedPlateItem],
    merged_3mf_path: Path,
) -> list[str]:
    """Parse and merge this request's source projects in one background job."""
    raw_slots_per_object: list[list[dict[str, object]]] = []
    used_slot_indices_per_object: list[set[int] | None] = []
    build_transforms: list[tuple[float, ...]] = []
    source_assemblies = []
    tolerance_mm = 1e-4

    for index, entry in enumerate(generated_items):
        placement = entry.placement
        try:
            assembly = read_layout_source(
                entry.threemf_path, metadata_target=metadata_target, item_index=index,
            )
            bounds_xyz = assembly.bounds_xyz
            min_x, max_x, min_y, max_y, min_z, max_z = bounds_xyz
            canvas = _resolve_plate_object_declared_canvas_mm(
                placement=placement, bounds_xyz=bounds_xyz, session_data=entry.session_data,
            )
            scale_x, scale_y = _resolve_plate_object_scales(
                placement=placement, bounds_xyz=bounds_xyz, canvas=canvas,
            )
            content_center_offset_xy = _resolve_plate_object_content_center_offset_xy(
                placement=placement, canvas=canvas, x_mirrored=entry.x_mirrored,
            )
            transform_12 = build_centered_layout_transform(
                min_x=min_x,
                max_x=max_x,
                min_y=min_y,
                max_y=max_y,
                min_z=min_z,
                x_mm=placement.x_mm,
                y_mm=placement.y_mm,
                rotation_deg=placement.rotation_deg,
                scale_x=scale_x,
                scale_y=scale_y,
                content_center_offset_xy=content_center_offset_xy,
            )
        except MergedWriteError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        corners = np.asarray(
            [
                (x, y, z)
                for x in (min_x, max_x)
                for y in (min_y, max_y)
                for z in (min_z, max_z)
            ],
            dtype=np.float64,
        )
        matrix = np.asarray(transform_12, dtype=np.float64)
        world_corners = corners @ matrix[:9].reshape(3, 3) + matrix[9:12]
        w_min_x = float(world_corners[:, 0].min())
        w_max_x = float(world_corners[:, 0].max())
        w_min_y = float(world_corners[:, 1].min())
        w_max_y = float(world_corners[:, 1].max())
        if (
            w_min_x < -tolerance_mm
            or w_min_y < -tolerance_mm
            or w_max_x > float(body.plate_width_mm) + tolerance_mm
            or w_max_y > float(body.plate_depth_mm) + tolerance_mm
        ):
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Object '{placement.name}' extends outside the build plate "
                    f"({body.plate_width_mm:g} × {body.plate_depth_mm:g} mm)."
                ),
            )

        raw_slots_per_object.append(assembly.slots)
        used_slot_indices_per_object.append(assembly.used_slot_indices)
        build_transforms.append(transform_12)
        source_assemblies.append(assembly)

    canonical_base_names = _resolve_plate_canonical_base_slot_names(
        generated_items[0].session_data,
        first_params,
    )
    aligned_slots = _align_plate_material_slots(
        raw_slots_per_object,
        canonical_base_names=canonical_base_names,
        preserve_template_slots=bool(first_params.custom_3mf_template_id),
        used_slot_indices_per_object=used_slot_indices_per_object,
    )
    merged_items = [
        MergedItem(
            source_filename=entry.placement.name,
            source_3mf_path=Path(entry.threemf_path),
            slots=slots,
            tx_mm=0.0,
            ty_mm=0.0,
        )
        for entry, slots in zip(generated_items, aligned_slots)
    ]

    try:
        MergedBambu3MFWriter().write_layout(
            merged_items,
            merged_3mf_path,
            build_transforms=build_transforms,
            overview_png_bytes=None,
            metadata_target=metadata_target,
            printer_id=first_params.printer_id,
            nozzle_size=first_params.nozzle_size,
            device_profile_id=first_params.device_profile_id,
            build_plate_id=first_params.build_plate_id,
            enable_wipe_tower_auto_placement=first_params.enable_wipe_tower_auto_placement,
            source_assemblies=source_assemblies,
        )
    except (WipeTowerLayoutError, NativeMaterialSelectionError, CoreValidationError) as exc:
        raise to_http_exception(exc, "plate 3MF layout") from exc
    except ValueError as exc:
        raise to_http_exception(CoreValidationError(str(exc)), "plate 3MF layout") from exc
    except MergedWriteError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return read_wipe_tower_placement_warnings(str(merged_3mf_path))
