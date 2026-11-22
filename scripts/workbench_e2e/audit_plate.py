#!/usr/bin/env python3
"""Reusable Workbench E2E 3MF + Preset + Layer + Material + Bambu Studio audit tool.

Read-only auditor for Samina Studio exported .3mf files and optional Bambu Studio CLI slice outputs.
Supports:
  - 12-float build transform decomposition (world center, rotation, scale, unrotated WxH, world AABB)
  - Physical Z boundaries (mm & um) and per-object per-Z-slice material attribution
  - Exact vertical ray-casting XY (u, v) stack probing for stack-to-3MF alignment
  - Full preset/material metadata readback (project_settings, model_settings, plate_1.json, layer_config_ranges.xml)
  - Optional Bambu Studio CLI slicing (--slice / --require-slice) or existing slice dir parsing (--slice-dir)
  - Optional declarative expectations verification (--expected spec.json)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np


CORE_NS = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
PROD_NS = "{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}"


# ---------------------------------------------------------------------------
# Bambu Studio dynamic discovery (no hardcoded local paths)
# ---------------------------------------------------------------------------


def _windows_registry_bambu_candidates() -> list[Path]:
    """Query Windows Registry App Paths / Uninstall keys for Bambu Studio."""
    if os.name != "nt":
        return []
    candidates: list[Path] = []
    try:
        import winreg
    except ImportError:
        return candidates

    app_paths_keys = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\bambu-studio.exe"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\bambu-studio.exe"),
    ]
    for hive, subkey in app_paths_keys:
        try:
            with winreg.OpenKey(hive, subkey) as key:
                val, _ = winreg.QueryValueEx(key, None)
                if val:
                    candidates.append(Path(str(val).strip('"')))
        except OSError:
            pass

    uninstall_roots = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    for hive, root_path in uninstall_roots:
        try:
            with winreg.OpenKey(hive, root_path) as root_key:
                idx = 0
                while True:
                    try:
                        name = winreg.EnumKey(root_key, idx)
                    except OSError:
                        break
                    idx += 1
                    try:
                        with winreg.OpenKey(root_key, name) as item_key:
                            disp, _ = winreg.QueryValueEx(item_key, "DisplayName")
                            if "bambu studio" in str(disp).lower():
                                try:
                                    loc, _ = winreg.QueryValueEx(item_key, "InstallLocation")
                                    if loc:
                                        candidates.append(Path(str(loc).strip('"')) / "bambu-studio.exe")
                                except OSError:
                                    pass
                                try:
                                    icon, _ = winreg.QueryValueEx(item_key, "DisplayIcon")
                                    if icon:
                                        candidates.append(Path(str(icon).split(",")[0].strip('"')))
                                except OSError:
                                    pass
                    except OSError:
                        pass
        except OSError:
            pass

    return candidates


def resolve_bambu_exe(explicit: str | None = None) -> str | None:
    """Locate Bambu Studio CLI dynamically, returning None if not installed.

    Raises FileNotFoundError if an explicit ``--bambu-exe`` path was supplied
    and does not exist.
    """
    if explicit and explicit.strip():
        cand = Path(explicit.strip()).expanduser()
        if cand.is_file():
            return str(cand.resolve())
        raise FileNotFoundError(f"Explicit --bambu-exe not found: {explicit}")

    env_val = os.environ.get("LUMINA_BAMBU_STUDIO_EXE", "").strip()
    if env_val:
        cand = Path(env_val).expanduser()
        if cand.is_file():
            return str(cand.resolve())

    for cmd_name in ("bambu-studio", "bambu-studio.exe", "BambuStudio"):
        found = shutil.which(cmd_name)
        if found and Path(found).is_file():
            return str(Path(found).resolve())

    std_candidates: list[Path] = []
    if os.name == "nt":
        for env_key in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"):
            base = os.environ.get(env_key, "").strip()
            if base:
                std_candidates.append(Path(base) / "Bambu Studio" / "bambu-studio.exe")
        local_app = os.environ.get("LOCALAPPDATA", "").strip()
        if local_app:
            std_candidates.append(Path(local_app) / "Programs" / "Bambu Studio" / "bambu-studio.exe")
            std_candidates.append(Path(local_app) / "Bambu Studio" / "bambu-studio.exe")
        std_candidates.extend(_windows_registry_bambu_candidates())
    elif sys.platform == "darwin":
        std_candidates.extend([
            Path("/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"),
            Path.home() / "Applications/BambuStudio.app/Contents/MacOS/BambuStudio",
        ])
    else:
        std_candidates.extend([
            Path("/usr/bin/bambu-studio"),
            Path("/usr/local/bin/bambu-studio"),
            Path("/opt/bambu-studio/bambu-studio"),
        ])

    for cand in std_candidates:
        try:
            if cand.is_file():
                return str(cand.resolve())
        except OSError:
            continue
    return None


# ---------------------------------------------------------------------------
# Transform & geometry helpers
# ---------------------------------------------------------------------------


def parse_3mf_matrix(raw: str | None) -> np.ndarray:
    """Parse 3MF 12-float row-major affine transform into 4x4 row-vector matrix."""
    if not raw or not raw.strip():
        return np.eye(4, dtype=np.float64)
    vals = [float(x) for x in raw.split()]
    if len(vals) != 12:
        raise ValueError(f"Expected 12-element 3MF transform, got {len(vals)}: {raw!r}")
    m = np.eye(4, dtype=np.float64)
    m[0, :3] = vals[0:3]
    m[1, :3] = vals[3:6]
    m[2, :3] = vals[6:9]
    m[3, :3] = vals[9:12]
    return m


def apply_row_transform(pts: np.ndarray, m: np.ndarray) -> np.ndarray:
    if pts.size == 0:
        return pts.reshape(0, 3)
    return pts @ m[:3, :3] + m[3, :3]


def decompose_xy_transform(m: np.ndarray) -> dict[str, Any]:
    """Decompose 2D XY part of row-vector transform v_world = v_local @ M[:3,:3] + M[3,:3]."""
    lin_xy = m[:2, :2]
    sx = float(math.hypot(lin_xy[0, 0], lin_xy[0, 1]))
    sy = float(math.hypot(lin_xy[1, 0], lin_xy[1, 1]))
    sz = float(math.sqrt(float(np.sum(m[2, :3] ** 2))))
    det_xy = float(lin_xy[0, 0] * lin_xy[1, 1] - lin_xy[0, 1] * lin_xy[1, 0])
    rot_rad = math.atan2(float(lin_xy[0, 1]), float(lin_xy[0, 0]))
    rot_deg_360 = float(math.degrees(rot_rad) % 360.0)
    rot_deg_signed = float(math.degrees(rot_rad))
    if rot_deg_signed <= -180.0:
        rot_deg_signed += 360.0
    elif rot_deg_signed > 180.0:
        rot_deg_signed -= 360.0

    ortho_err_deg = 0.0
    if sx > 1e-9 and sy > 1e-9:
        cos_ang = float((lin_xy[0, 0] * lin_xy[1, 0] + lin_xy[0, 1] * lin_xy[1, 1]) / (sx * sy))
        cos_ang = max(-1.0, min(1.0, cos_ang))
        ortho_err_deg = abs(math.degrees(math.acos(cos_ang)) - 90.0)

    return {
        "scale_xy": [round(sx, 6), round(sy, 6)],
        "scale_z": round(sz, 6),
        "rotation_deg": round(rot_deg_360, 4),
        "rotation_deg_signed": round(rot_deg_signed, 4),
        "det_xy": round(det_xy, 6),
        "is_mirrored": det_xy < 0.0,
        "axis_orthogonality_err_deg": round(ortho_err_deg, 4),
    }


def cluster_unique_z(z_values: np.ndarray, tol_mm: float = 1e-4) -> list[float]:
    """Deduplicate float32-jittered Z coordinates into sorted unique mm values."""
    if z_values.size == 0:
        return []
    sorted_z = np.sort(z_values.astype(np.float64))
    clusters: list[float] = []
    cur_sum = float(sorted_z[0])
    cur_cnt = 1
    cur_ref = float(sorted_z[0])
    for z in sorted_z[1:]:
        zf = float(z)
        if abs(zf - cur_ref) <= tol_mm:
            cur_sum += zf
            cur_cnt += 1
        else:
            clusters.append(round(cur_sum / cur_cnt, 4))
            cur_sum = zf
            cur_cnt = 1
            cur_ref = zf
    clusters.append(round(cur_sum / cur_cnt, 4))
    return clusters


@dataclass
class PartMeshRecord:
    part_id: str
    part_name: str | None
    model_path: str
    pid: str | None
    pindex: int | None
    local_vertices: np.ndarray
    world_vertices: np.ndarray
    triangles: np.ndarray


def _parse_basematerials(root: ET.Element) -> dict[str, list[dict[str, str | int | None]]]:
    mats: dict[str, list[dict[str, str | int | None]]] = {}
    for bm in root.findall(f"./{CORE_NS}resources/{CORE_NS}basematerials"):
        bm_id = bm.attrib.get("id", "")
        entries: list[dict[str, str | int | None]] = []
        for idx, base in enumerate(bm.findall(f"{CORE_NS}base")):
            entries.append(
                {
                    "index": idx,
                    "name": base.attrib.get("name"),
                    "displaycolor": base.attrib.get("displaycolor"),
                }
            )
        mats[bm_id] = entries
    return mats


def _extract_part_meshes(
    zf: zipfile.ZipFile,
    model_path: str,
    obj_elem: ET.Element,
    local_m: np.ndarray,
    item_m: np.ndarray,
    part_cache: dict[str, ET.Element],
    out_parts: list[PartMeshRecord],
) -> None:
    mesh = obj_elem.find(f"{CORE_NS}mesh")
    if mesh is not None:
        verts_elem = mesh.find(f"{CORE_NS}vertices")
        tris_elem = mesh.find(f"{CORE_NS}triangles")
        if verts_elem is not None:
            raw_v = [
                [float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"])]
                for v in verts_elem.findall(f"{CORE_NS}vertex")
            ]
            pts = np.asarray(raw_v, dtype=np.float64) if raw_v else np.zeros((0, 3), dtype=np.float64)
        else:
            pts = np.zeros((0, 3), dtype=np.float64)

        if tris_elem is not None:
            raw_t = [
                [int(t.attrib["v1"]), int(t.attrib["v2"]), int(t.attrib["v3"])]
                for t in tris_elem.findall(f"{CORE_NS}triangle")
            ]
            tris = np.asarray(raw_t, dtype=np.int32) if raw_t else np.zeros((0, 3), dtype=np.int32)
        else:
            tris = np.zeros((0, 3), dtype=np.int32)

        local_pts = apply_row_transform(pts, local_m)
        world_pts = apply_row_transform(local_pts, item_m)
        pindex_raw = obj_elem.attrib.get("pindex")
        out_parts.append(
            PartMeshRecord(
                part_id=str(obj_elem.attrib.get("id", "")),
                part_name=obj_elem.attrib.get("name"),
                model_path=model_path,
                pid=obj_elem.attrib.get("pid"),
                pindex=int(pindex_raw) if pindex_raw is not None and pindex_raw.isdigit() else None,
                local_vertices=local_pts,
                world_vertices=world_pts,
                triangles=tris,
            )
        )

    comps = obj_elem.find(f"{CORE_NS}components")
    if comps is not None:
        for comp in comps.findall(f"{CORE_NS}component"):
            comp_m = parse_3mf_matrix(comp.attrib.get("transform"))
            next_local_m = comp_m @ local_m
            target_path = (comp.attrib.get(f"{PROD_NS}path") or model_path).lstrip("/")
            if target_path not in part_cache:
                part_cache[target_path] = ET.fromstring(zf.read(target_path))
            target_root = part_cache[target_path]
            target_id = comp.attrib["objectid"]
            target_obj = target_root.find(f"./{CORE_NS}resources/{CORE_NS}object[@id='{target_id}']")
            if target_obj is not None:
                _extract_part_meshes(
                    zf,
                    target_path,
                    target_obj,
                    next_local_m,
                    item_m,
                    part_cache,
                    out_parts,
                )


# ---------------------------------------------------------------------------
# Metadata parsers
# ---------------------------------------------------------------------------


def _parse_project_settings(zf: zipfile.ZipFile, names: set[str]) -> dict[str, Any]:
    if "Metadata/project_settings.config" not in names:
        return {}
    ps = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))

    colors = list(ps.get("filament_colour") or [])
    multi_colors = list(ps.get("filament_multi_colour") or [])
    types = list(ps.get("filament_type") or [])
    vendors = list(ps.get("filament_vendor") or [])
    presets = list(ps.get("filament_settings_id") or [])
    filament_ids = list(ps.get("filament_ids") or [])
    nozzle_temps = list(ps.get("nozzle_temperature") or [])
    nozzle_temps_init = list(ps.get("nozzle_temperature_initial_layer") or [])

    slot_count = max(len(colors), len(types), len(vendors), len(presets), len(filament_ids), 0)
    filament_slots = []
    for i in range(slot_count):
        filament_slots.append(
            {
                "extruder": i + 1,
                "slot_index_0": i,
                "color": colors[i] if i < len(colors) else None,
                "multi_color": multi_colors[i] if i < len(multi_colors) else None,
                "type": types[i] if i < len(types) else None,
                "vendor": vendors[i] if i < len(vendors) else None,
                "preset": presets[i] if i < len(presets) else None,
                "filament_id": filament_ids[i] if i < len(filament_ids) else None,
                "nozzle_temperature": nozzle_temps[i] if i < len(nozzle_temps) else None,
                "nozzle_temperature_initial_layer": nozzle_temps_init[i] if i < len(nozzle_temps_init) else None,
            }
        )

    return {
        "printer_model": ps.get("printer_model"),
        "printer_settings_id": ps.get("printer_settings_id"),
        "print_settings_id": ps.get("print_settings_id"),
        "curr_bed_type": ps.get("curr_bed_type"),
        "nozzle_diameter": ps.get("nozzle_diameter"),
        "layer_height": ps.get("layer_height"),
        "initial_layer_print_height": ps.get("initial_layer_print_height"),
        "enable_prime_tower": ps.get("enable_prime_tower"),
        "filament_slot_count": slot_count,
        "filament_slots": filament_slots,
        "filament_colour": colors,
        "filament_type": types,
        "filament_vendor": vendors,
        "filament_settings_id": presets,
        "filament_ids": filament_ids,
        "default_filament_profile": ps.get("default_filament_profile"),
    }


def _parse_model_settings(zf: zipfile.ZipFile, names: set[str]) -> dict[str, Any]:
    if "Metadata/model_settings.config" not in names:
        return {"objects": [], "plate": {}, "assemble": []}
    ms_root = ET.fromstring(zf.read("Metadata/model_settings.config"))

    objects = []
    for obj_el in ms_root.findall("./object"):
        obj_meta: dict[str, str] = {}
        face_count: int | None = None
        for meta in obj_el.findall("./metadata"):
            if "key" in meta.attrib and "value" in meta.attrib:
                obj_meta[meta.attrib["key"]] = meta.attrib["value"]
            if "face_count" in meta.attrib:
                try:
                    face_count = int(meta.attrib["face_count"])
                except ValueError:
                    pass

        merged_slots = None
        if "lumina_merged_slots_json" in obj_meta:
            try:
                merged_slots = json.loads(obj_meta["lumina_merged_slots_json"])
            except Exception:
                merged_slots = obj_meta["lumina_merged_slots_json"]

        parts = []
        for part_el in obj_el.findall("./part"):
            pmeta = {
                m.attrib["key"]: m.attrib.get("value")
                for m in part_el.findall("./metadata")
                if "key" in m.attrib
            }
            ext_raw = pmeta.get("extruder")
            ext_int = int(ext_raw) if ext_raw is not None and str(ext_raw).isdigit() else None
            parts.append(
                {
                    "id": part_el.attrib.get("id"),
                    "subtype": part_el.attrib.get("subtype"),
                    "name": pmeta.get("name"),
                    "extruder": ext_int,
                    "source_file": pmeta.get("source_file"),
                    "source_object_id": pmeta.get("source_object_id"),
                    "source_volume_id": pmeta.get("source_volume_id"),
                    "matrix": pmeta.get("matrix"),
                }
            )

        obj_ext_raw = obj_meta.get("extruder")
        objects.append(
            {
                "id": obj_el.attrib.get("id"),
                "name": obj_meta.get("name"),
                "extruder": int(obj_ext_raw) if obj_ext_raw and obj_ext_raw.isdigit() else None,
                "face_count": face_count,
                "lumina_merged_slots": merged_slots,
                "parts": parts,
            }
        )

    plate_info: dict[str, Any] = {}
    plate_el = ms_root.find("./plate")
    if plate_el is not None:
        for meta in plate_el.findall("./metadata"):
            if "key" in meta.attrib:
                plate_info[meta.attrib["key"]] = meta.attrib.get("value")
        instances = []
        for inst_el in plate_el.findall("./model_instance"):
            imeta = {
                m.attrib["key"]: m.attrib.get("value")
                for m in inst_el.findall("./metadata")
                if "key" in m.attrib
            }
            instances.append(imeta)
        plate_info["model_instances"] = instances

    assemble = []
    asm_el = ms_root.find("./assemble")
    if asm_el is not None:
        for item_el in asm_el.findall("./assemble_item"):
            assemble.append(dict(item_el.attrib))

    return {"objects": objects, "plate": plate_info, "assemble": assemble}


def _parse_layer_config_ranges(zf: zipfile.ZipFile, names: set[str]) -> list[dict[str, Any]]:
    if "Metadata/layer_config_ranges.xml" not in names:
        return []
    lr_root = ET.fromstring(zf.read("Metadata/layer_config_ranges.xml"))
    out = []
    for obj_el in lr_root.findall("./object"):
        ranges = []
        for r_el in obj_el.findall("./range"):
            opts: dict[str, str | None] = {}
            for opt_el in r_el.findall("./option"):
                k = opt_el.attrib.get("opt_key")
                if k:
                    opts[k] = (opt_el.text or "").strip()
            for meta_el in r_el.findall("./metadata"):
                k = meta_el.attrib.get("key")
                if k:
                    opts[k] = meta_el.attrib.get("value")
            min_z = float(r_el.attrib["min_z"])
            max_z = float(r_el.attrib["max_z"])
            lh_raw = opts.get("layer_height")
            ext_raw = opts.get("extruder")
            ranges.append(
                {
                    "min_z": round(min_z, 4),
                    "max_z": round(max_z, 4),
                    "min_z_um": int(round(min_z * 1000.0)),
                    "max_z_um": int(round(max_z * 1000.0)),
                    "layer_height": round(float(lh_raw), 4) if lh_raw is not None else None,
                    "extruder": int(ext_raw) if ext_raw is not None and ext_raw.lstrip("-").isdigit() else ext_raw,
                    "options": opts,
                }
            )
        out.append({"object_id": obj_el.attrib.get("id"), "ranges": ranges})
    return out


def _parse_slice_info_config(raw_bytes: bytes) -> dict[str, Any]:
    root = ET.fromstring(raw_bytes)
    header = {
        el.attrib.get("key"): el.attrib.get("value")
        for el in root.findall("./header/header_item")
        if el.attrib.get("key")
    }
    plates = []
    for plate_el in root.findall("./plate"):
        pmeta = {
            el.attrib.get("key"): el.attrib.get("value")
            for el in plate_el.findall("./metadata")
            if el.attrib.get("key")
        }
        filaments = [dict(f.attrib) for f in plate_el.findall("./filament")]
        objects = [dict(o.attrib) for o in plate_el.findall("./object")]
        plates.append({"metadata": pmeta, "filaments": filaments, "objects": objects})
    return {"header": header, "plates": plates}


# ---------------------------------------------------------------------------
# Per-Z-slice material attribution & vertical ray-cast stack probing
# ---------------------------------------------------------------------------


def _resolve_part_material(
    part: PartMeshRecord,
    ms_part: dict[str, Any] | None,
    ms_obj_extruder: int | None,
    filament_slots: list[dict[str, Any]],
    basematerials_by_file: dict[str, dict[str, list[dict[str, Any]]]],
) -> dict[str, Any]:
    extruder: int | None = None
    if ms_part and ms_part.get("extruder") is not None:
        extruder = int(ms_part["extruder"])
    elif ms_obj_extruder is not None:
        extruder = int(ms_obj_extruder)
    elif part.pindex is not None:
        extruder = int(part.pindex) + 1

    slot = None
    if extruder is not None and 1 <= extruder <= len(filament_slots):
        slot = filament_slots[extruder - 1]

    bm_entry = None
    if part.pid is not None and part.pindex is not None:
        bm_list = basematerials_by_file.get(part.model_path, {}).get(part.pid, [])
        if 0 <= part.pindex < len(bm_list):
            bm_entry = bm_list[part.pindex]

    name = (ms_part or {}).get("name") or part.part_name or (bm_entry or {}).get("name")
    color = (slot or {}).get("color") or (bm_entry or {}).get("displaycolor")
    return {
        "part_id": part.part_id,
        "part_name": name,
        "extruder": extruder,
        "color": color,
        "type": (slot or {}).get("type"),
        "vendor": (slot or {}).get("vendor"),
        "preset": (slot or {}).get("preset"),
        "filament_id": (slot or {}).get("filament_id"),
        "basematerial_name": (bm_entry or {}).get("name"),
        "basematerial_color": (bm_entry or {}).get("displaycolor"),
    }


def _compute_z_slices_attribution(
    unique_z_mm: list[float],
    parts: list[PartMeshRecord],
    part_materials: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    slices = []
    eps = 1e-4
    part_tri_z: list[tuple[np.ndarray, np.ndarray]] = []
    for p in parts:
        if p.triangles.size > 0 and p.world_vertices.size > 0:
            tz = p.world_vertices[p.triangles, 2]
            part_tri_z.append((tz.min(axis=1), tz.max(axis=1)))
        else:
            part_tri_z.append((np.zeros(0), np.zeros(0)))

    for idx in range(max(0, len(unique_z_mm) - 1)):
        z_lo = unique_z_mm[idx]
        z_hi = unique_z_mm[idx + 1]
        if z_hi - z_lo <= eps:
            continue
        z_mid = (z_lo + z_hi) / 2.0
        active_parts = []
        for p, mat, (tz_min, tz_max) in zip(parts, part_materials, part_tri_z):
            if tz_min.size == 0:
                continue
            spanning_mask = (tz_min < z_mid - eps) & (tz_max > z_mid + eps)
            span_count = int(np.count_nonzero(spanning_mask))
            if span_count > 0:
                tri_indices = p.triangles[spanning_mask]
                local_xy = p.local_vertices[tri_indices.ravel(), :2]
                lmn = local_xy.min(axis=0)
                lmx = local_xy.max(axis=0)
                active_parts.append(
                    {
                        "part_id": mat["part_id"],
                        "part_name": mat["part_name"],
                        "extruder": mat["extruder"],
                        "color": mat["color"],
                        "type": mat["type"],
                        "vendor": mat["vendor"],
                        "preset": mat["preset"],
                        "spanning_triangles": span_count,
                        "local_xy_bbox": [
                            round(float(lmn[0]), 4),
                            round(float(lmn[1]), 4),
                            round(float(lmx[0]), 4),
                            round(float(lmx[1]), 4),
                        ],
                    }
                )
        active_extruders = sorted({ap["extruder"] for ap in active_parts if ap["extruder"] is not None})
        slices.append(
            {
                "slice_index": len(slices),
                "z_lo_mm": round(z_lo, 4),
                "z_hi_mm": round(z_hi, 4),
                "thickness_mm": round(z_hi - z_lo, 4),
                "z_lo_um": int(round(z_lo * 1000.0)),
                "z_hi_um": int(round(z_hi * 1000.0)),
                "thickness_um": int(round((z_hi - z_lo) * 1000.0)),
                "z_mid_mm": round(z_mid, 4),
                "active_extruders": active_extruders,
                "active_part_names": [ap["part_name"] for ap in active_parts],
                "active_colors": [ap["color"] for ap in active_parts],
                "active_parts": active_parts,
            }
        )
    return slices


def _vertical_ray_intervals_for_part(part: PartMeshRecord, lx: float, ly: float) -> list[tuple[float, float]]:
    if part.triangles.size == 0 or part.local_vertices.size == 0:
        return []
    v_xy = part.local_vertices[part.triangles, :2]
    v_z = part.world_vertices[part.triangles, 2]

    z_span = v_z.max(axis=1) - v_z.min(axis=1)
    horiz_mask = z_span < 1e-3
    if not np.any(horiz_mask):
        return []

    tri_xy = v_xy[horiz_mask]
    tri_z = v_z[horiz_mask].mean(axis=1)

    px = lx + 1.13e-5
    py = ly + 1.73e-5

    x0, y0 = tri_xy[:, 0, 0], tri_xy[:, 0, 1]
    x1, y1 = tri_xy[:, 1, 0], tri_xy[:, 1, 1]
    x2, y2 = tri_xy[:, 2, 0], tri_xy[:, 2, 1]

    in_box = (
        (px >= np.minimum(np.minimum(x0, x1), x2))
        & (px <= np.maximum(np.maximum(x0, x1), x2))
        & (py >= np.minimum(np.minimum(y0, y1), y2))
        & (py <= np.maximum(np.maximum(y0, y1), y2))
    )
    if not np.any(in_box):
        return []

    x0, y0 = x0[in_box], y0[in_box]
    x1, y1 = x1[in_box], y1[in_box]
    x2, y2 = x2[in_box], y2[in_box]
    cand_z = tri_z[in_box]

    d1 = (px - x1) * (y0 - y1) - (x0 - x1) * (py - y1)
    d2 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2)
    d3 = (px - x0) * (y2 - y0) - (x2 - x0) * (py - y0)

    has_neg = (d1 < 0) | (d2 < 0) | (d3 < 0)
    has_pos = (d1 > 0) | (d2 > 0) | (d3 > 0)
    inside = ~(has_neg & has_pos)

    hits_z = np.sort(cand_z[inside])
    if hits_z.size < 2:
        return []

    intervals: list[tuple[float, float]] = []
    for i in range(0, hits_z.size - 1, 2):
        za = float(hits_z[i])
        zb = float(hits_z[i + 1])
        if zb - za > 1e-4:
            intervals.append((za, zb))
    return intervals


def probe_object_stack_uv(
    local_min_xyz: list[float],
    local_max_xyz: list[float],
    unique_z_mm: list[float],
    parts: list[PartMeshRecord],
    part_materials: list[dict[str, Any]],
    u: float,
    v: float,
    image_y_down: bool = False,
    face_down_mirror_x: bool | None = None,
    label: str | None = None,
) -> dict[str, Any]:
    """Probe exact Bottom-to-Top material stack at normalized local (u, v) in [0, 1]^2."""
    mirror_x = image_y_down if face_down_mirror_x is None else bool(face_down_mirror_x)
    u_3mf = (1.0 - u) if mirror_x else u
    v_3mf = (1.0 - v) if image_y_down else v
    lx = local_min_xyz[0] + u_3mf * (local_max_xyz[0] - local_min_xyz[0])
    ly = local_min_xyz[1] + v_3mf * (local_max_xyz[1] - local_min_xyz[1])

    part_intervals = [
        (mat, _vertical_ray_intervals_for_part(part, lx, ly))
        for part, mat in zip(parts, part_materials)
    ]

    stack = []
    overlaps = 0
    voids = 0
    for idx in range(max(0, len(unique_z_mm) - 1)):
        z_lo = unique_z_mm[idx]
        z_hi = unique_z_mm[idx + 1]
        if z_hi - z_lo <= 1e-4:
            continue
        z_mid = (z_lo + z_hi) / 2.0
        hits = []
        for mat, intervals in part_intervals:
            if any(za <= z_mid <= zb for za, zb in intervals):
                hits.append(mat)
        if len(hits) == 0:
            voids += 1
            entry = {
                "slice_index": len(stack),
                "z_lo_mm": round(z_lo, 4),
                "z_hi_mm": round(z_hi, 4),
                "z_lo_um": int(round(z_lo * 1000.0)),
                "z_hi_um": int(round(z_hi * 1000.0)),
                "extruder": None,
                "part_name": None,
                "color": None,
                "overlap_count": 0,
            }
        else:
            if len(hits) > 1:
                overlaps += 1
            primary = hits[0]
            entry = {
                "slice_index": len(stack),
                "z_lo_mm": round(z_lo, 4),
                "z_hi_mm": round(z_hi, 4),
                "z_lo_um": int(round(z_lo * 1000.0)),
                "z_hi_um": int(round(z_hi * 1000.0)),
                "extruder": primary["extruder"],
                "part_name": primary["part_name"],
                "color": primary["color"],
                "type": primary["type"],
                "preset": primary["preset"],
                "overlap_count": len(hits),
                "all_hit_extruders": [h["extruder"] for h in hits],
            }
        stack.append(entry)

    return {
        "label": label or f"uv({u:.4f},{v:.4f})",
        "u": round(u, 6),
        "u_3mf": round(u_3mf, 6),
        "v_input": round(v, 6),
        "v_3mf": round(v_3mf, 6),
        "image_y_down": image_y_down,
        "face_down_mirror_x": mirror_x,
        "local_xy_mm": [round(lx, 4), round(ly, 4)],
        "void_slices": voids,
        "overlap_slices": overlaps,
        "stack_extruders_b2t": [s["extruder"] for s in stack],
        "stack_names_b2t": [s["part_name"] for s in stack],
        "stack_colors_b2t": [s["color"] for s in stack],
        "slices": stack,
    }


# ---------------------------------------------------------------------------
# Core 3MF audit
# ---------------------------------------------------------------------------


def audit_3mf(
    path: Path,
    probe_specs: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    path = Path(path)
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        main_path = "3D/3dmodel.model"
        main_root = ET.fromstring(zf.read(main_path))
        part_cache: dict[str, ET.Element] = {main_path: main_root}

        project_settings = _parse_project_settings(zf, names)
        model_settings = _parse_model_settings(zf, names)
        layer_config_ranges = _parse_layer_config_ranges(zf, names)

        plate_1_json = (
            json.loads(zf.read("Metadata/plate_1.json").decode("utf-8"))
            if "Metadata/plate_1.json" in names
            else None
        )
        wipe_tower_json = (
            json.loads(zf.read("Metadata/lumina_wipe_tower_placement.json").decode("utf-8"))
            if "Metadata/lumina_wipe_tower_placement.json" in names
            else None
        )
        filament_sequence_json = (
            json.loads(zf.read("Metadata/filament_sequence.json").decode("utf-8"))
            if "Metadata/filament_sequence.json" in names
            else None
        )
        slice_info = (
            _parse_slice_info_config(zf.read("Metadata/slice_info.config"))
            if "Metadata/slice_info.config" in names
            else None
        )

        ms_obj_map = {str(o["id"]): o for o in model_settings.get("objects", [])}
        resources = {
            obj.attrib["id"]: obj
            for obj in main_root.findall(f"./{CORE_NS}resources/{CORE_NS}object")
        }
        items = main_root.findall(f"./{CORE_NS}build/{CORE_NS}item")

        filament_slots = project_settings.get("filament_slots") or []
        basematerials_by_file: dict[str, dict[str, list[dict[str, Any]]]] = {
            main_path: _parse_basematerials(main_root)
        }

        build_objects: list[dict[str, Any]] = []
        raw_parts_by_build_idx: list[tuple[list[PartMeshRecord], list[dict[str, Any]]]] = []
        all_world_pts_list: list[np.ndarray] = []

        for idx, item in enumerate(items):
            obj_id = item.attrib["objectid"]
            obj_elem = resources[obj_id]
            raw_tf = item.attrib.get("transform")
            item_m = parse_3mf_matrix(raw_tf)
            tf_decomp = decompose_xy_transform(item_m)

            parts: list[PartMeshRecord] = []
            _extract_part_meshes(
                zf,
                main_path,
                obj_elem,
                np.eye(4, dtype=np.float64),
                item_m,
                part_cache,
                parts,
            )

            for mpath, mroot in part_cache.items():
                if mpath not in basematerials_by_file:
                    basematerials_by_file[mpath] = _parse_basematerials(mroot)

            ms_obj = ms_obj_map.get(str(obj_id), {})
            ms_parts_by_id = {str(p["id"]): p for p in ms_obj.get("parts", [])}
            ms_obj_extruder = ms_obj.get("extruder")

            part_materials = [
                _resolve_part_material(
                    p,
                    ms_parts_by_id.get(str(p.part_id)),
                    ms_obj_extruder,
                    filament_slots,
                    basematerials_by_file,
                )
                for p in parts
            ]

            local_chunks = [p.local_vertices for p in parts if p.local_vertices.size > 0]
            world_chunks = [p.world_vertices for p in parts if p.world_vertices.size > 0]
            local_pts = np.vstack(local_chunks) if local_chunks else np.zeros((0, 3), dtype=np.float64)
            world_pts = np.vstack(world_chunks) if world_chunks else np.zeros((0, 3), dtype=np.float64)
            if world_pts.size > 0:
                all_world_pts_list.append(world_pts)
                lmn = local_pts.min(axis=0)
                lmx = local_pts.max(axis=0)
                lcenter = (lmn + lmx) / 2.0
                tcenter = apply_row_transform(lcenter.reshape(1, 3), item_m)[0]
                wmn = world_pts.min(axis=0)
                wmx = world_pts.max(axis=0)
                waabb_center = (wmn + wmx) / 2.0
                unique_z_mm = cluster_unique_z(world_pts[:, 2])
            else:
                lmn = lmx = tcenter = wmn = wmx = waabb_center = np.zeros(3, dtype=np.float64)
                unique_z_mm = []

            sx, sy = tf_decomp["scale_xy"]
            local_size = lmx - lmn
            scaled_unrotated_xy = [round(float(local_size[0] * sx), 4), round(float(local_size[1] * sy), 4)]
            unique_z_um = [int(round(z * 1000.0)) for z in unique_z_mm]

            part_summaries = []
            total_tris = 0
            for p, mat in zip(parts, part_materials):
                total_tris += int(len(p.triangles))
                if p.world_vertices.size > 0:
                    pwmn = p.world_vertices.min(axis=0)
                    pwmx = p.world_vertices.max(axis=0)
                    plmn = p.local_vertices.min(axis=0)
                    plmx = p.local_vertices.max(axis=0)
                    p_uz = cluster_unique_z(p.world_vertices[:, 2])
                else:
                    pwmn = pwmx = plmn = plmx = np.zeros(3)
                    p_uz = []
                part_summaries.append(
                    {
                        **mat,
                        "vertex_count": int(len(p.world_vertices)),
                        "triangle_count": int(len(p.triangles)),
                        "z_min_mm": round(float(pwmn[2]), 4),
                        "z_max_mm": round(float(pwmx[2]), 4),
                        "unique_z_mm": p_uz,
                        "local_bbox_xyz": [
                            [round(float(v), 4) for v in plmn],
                            [round(float(v), 4) for v in plmx],
                        ],
                        "world_bbox_xyz": [
                            [round(float(v), 4) for v in pwmn],
                            [round(float(v), 4) for v in pwmx],
                        ],
                    }
                )

            z_slices = _compute_z_slices_attribution(unique_z_mm, parts, part_materials)
            used_extruders = sorted({m["extruder"] for m in part_materials if m["extruder"] is not None})

            obj_record = {
                "index": idx,
                "object_id": str(obj_id),
                "name": obj_elem.attrib.get("name") or ms_obj.get("name") or "",
                "printable": item.attrib.get("printable"),
                "transform": [float(v) for v in raw_tf.split()] if raw_tf else [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
                **tf_decomp,
                "local_min_xyz": [round(float(v), 4) for v in lmn],
                "local_max_xyz": [round(float(v), 4) for v in lmx],
                "local_size_xyz": [round(float(v), 4) for v in local_size],
                "scaled_unrotated_size_xy": scaled_unrotated_xy,
                "world_min_xyz": [round(float(v), 4) for v in wmn],
                "world_max_xyz": [round(float(v), 4) for v in wmx],
                "world_aabb_size_xy": [round(float(wmx[0] - wmn[0]), 4), round(float(wmx[1] - wmn[1]), 4)],
                "world_aabb_center_xy": [round(float(waabb_center[0]), 4), round(float(waabb_center[1]), 4)],
                "transformed_local_center_xy": [round(float(tcenter[0]), 4), round(float(tcenter[1]), 4)],
                "world_center_xy": [round(float(tcenter[0]), 4), round(float(tcenter[1]), 4)],
                "z_min_mm": round(float(wmn[2]), 4),
                "z_max_mm": round(float(wmx[2]), 4),
                "z_height_mm": round(float(wmx[2] - wmn[2]), 4),
                "unique_z_boundaries_mm": unique_z_mm,
                "unique_z_boundaries_um": unique_z_um,
                "vertex_count": int(len(world_pts)),
                "triangle_count": total_tris,
                "part_count": len(parts),
                "used_extruders_1based": used_extruders,
                "parts": part_summaries,
                "z_slices": z_slices,
                "region_probes": [],
            }
            build_objects.append(obj_record)
            raw_parts_by_build_idx.append((parts, part_materials))

        if probe_specs:
            for spec in probe_specs:
                target_idx = _match_build_object_index(build_objects, spec)
                if target_idx is None:
                    continue
                obj_rec = build_objects[target_idx]
                parts, part_materials = raw_parts_by_build_idx[target_idx]
                probe_z_mm = spec.get("probe_z_boundaries_mm") or obj_rec["unique_z_boundaries_mm"]
                probe_res = probe_object_stack_uv(
                    local_min_xyz=obj_rec["local_min_xyz"],
                    local_max_xyz=obj_rec["local_max_xyz"],
                    unique_z_mm=[float(z) for z in probe_z_mm],
                    parts=parts,
                    part_materials=part_materials,
                    u=float(spec["u"]),
                    v=float(spec["v"]),
                    image_y_down=bool(spec.get("image_y_down", False)),
                    face_down_mirror_x=spec.get("face_down_mirror_x"),
                    label=spec.get("label"),
                )
                obj_rec["region_probes"].append(probe_res)

        if all_world_pts_list:
            all_pts = np.vstack(all_world_pts_list)
            plate_min = [round(float(v), 4) for v in all_pts.min(axis=0)]
            plate_max = [round(float(v), 4) for v in all_pts.max(axis=0)]
            plate_unique_z_mm = cluster_unique_z(all_pts[:, 2])
        else:
            plate_min = [0.0, 0.0, 0.0]
            plate_max = [0.0, 0.0, 0.0]
            plate_unique_z_mm = []

        return {
            "path": str(path),
            "size_bytes": path.stat().st_size,
            "archive_entries": sorted(names),
            "object_count": len(build_objects),
            "plate_world_aabb_xyz": [plate_min, plate_max],
            "plate_unique_z_boundaries_mm": plate_unique_z_mm,
            "plate_unique_z_boundaries_um": [int(round(z * 1000.0)) for z in plate_unique_z_mm],
            "build_objects": build_objects,
            "project_settings": project_settings,
            "model_settings": model_settings,
            "plate_1_json": plate_1_json,
            "layer_config_ranges": layer_config_ranges,
            "wipe_tower_placement": wipe_tower_json,
            "filament_sequence": filament_sequence_json,
            "slice_info": slice_info,
            "basematerials": basematerials_by_file,
        }


def _match_build_object_index(build_objects: list[dict[str, Any]], selector: dict[str, Any]) -> int | None:
    if "index" in selector and selector["index"] is not None:
        idx = int(selector["index"])
        return idx if 0 <= idx < len(build_objects) else None
    if "object_id" in selector and selector["object_id"] is not None:
        oid = str(selector["object_id"])
        for i, o in enumerate(build_objects):
            if str(o["object_id"]) == oid:
                return i
    if "name_contains" in selector and selector["name_contains"]:
        needle = str(selector["name_contains"]).lower()
        for i, o in enumerate(build_objects):
            if needle in str(o.get("name") or "").lower():
                return i
    if "selector" in selector and selector["selector"] is not None:
        raw = str(selector["selector"])
        if raw.isdigit():
            val = int(raw)
            if 0 <= val < len(build_objects):
                return val
            for i, o in enumerate(build_objects):
                if str(o["object_id"]) == raw:
                    return i
        for i, o in enumerate(build_objects):
            if raw.lower() in str(o.get("name") or "").lower():
                return i
    return None


# ---------------------------------------------------------------------------
# Bambu Studio CLI slicing & output parsing
# ---------------------------------------------------------------------------


def parse_gcode_metrics(gcode_path: Path) -> dict[str, Any]:
    text = gcode_path.read_text(encoding="utf-8", errors="replace")

    total_layers = None
    m = re.search(r";\s*total layer number\s*:\s*(\d+)", text)
    if m:
        total_layers = int(m.group(1))

    max_z = None
    m = re.search(r";\s*max_z_height\s*:\s*([0-9.]+)", text)
    if m:
        max_z = float(m.group(1))

    header_filaments: list[int] = []
    m = re.search(r"^;\s*filament\s*:\s*([0-9,\s]+)$", text, flags=re.MULTILINE)
    if m:
        header_filaments = [int(tok.strip()) for tok in m.group(1).split(",") if tok.strip().isdigit()]

    z_heights: list[float] = []
    layer_heights: list[float] = []
    in_layer_header = False
    got_lh_for_layer = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped == "; CHANGE_LAYER":
            in_layer_header = True
            got_lh_for_layer = False
        elif in_layer_header and stripped.startswith("; Z_HEIGHT:"):
            val = stripped.split(":", 1)[1].strip()
            try:
                z_heights.append(round(float(val), 4))
            except ValueError:
                pass
        elif in_layer_header and not got_lh_for_layer and stripped.startswith("; LAYER_HEIGHT:"):
            val = stripped.split(":", 1)[1].strip()
            try:
                layer_heights.append(round(float(val), 4))
                got_lh_for_layer = True
            except ValueError:
                pass
        elif in_layer_header and stripped and not stripped.startswith(";"):
            in_layer_header = False

    tool_cmds = [int(tok) for tok in re.findall(r"^T(\d+)\b", text, flags=re.MULTILINE)]
    normal_tools = [t for t in tool_cmds if t < 100]
    used_tools_0 = sorted(set(normal_tools))
    used_tools_1 = [t + 1 for t in used_tools_0]
    tool_switches = 0
    prev_t = None
    for t in normal_tools:
        if prev_t is not None and t != prev_t:
            tool_switches += 1
        prev_t = t

    return {
        "gcode_path": str(gcode_path),
        "size_bytes": gcode_path.stat().st_size,
        "total_layer_number": total_layers,
        "max_z_height_mm": max_z,
        "z_heights_mm": z_heights,
        "layer_heights_mm": layer_heights,
        "header_filaments_1based": header_filaments,
        "used_tools_0based": used_tools_0,
        "used_tools_1based": used_tools_1,
        "filament_change_count_gcode": tool_switches,
        "tool_commands_sample": tool_cmds[:30],
    }


def parse_bambu_slice_dir(out_dir: Path) -> dict[str, Any]:
    out_dir = Path(out_dir)
    files = sorted(str(p.relative_to(out_dir)) for p in out_dir.rglob("*") if p.is_file())
    summary: dict[str, Any] = {
        "skipped": False,
        "slice_dir": str(out_dir),
        "output_files": files[:80],
        "result_json": None,
        "gcode": None,
        "sliced_export_plate_1_json": None,
        "sliced_export_slice_info": None,
    }

    result_json_path = out_dir / "result.json"
    if result_json_path.is_file():
        rj = json.loads(result_json_path.read_text(encoding="utf-8"))
        plate0 = (rj.get("sliced_plates") or [{}])[0]
        filaments = plate0.get("filaments") or []
        summary["result_json"] = {
            "return_code": rj.get("return_code"),
            "error_string": rj.get("error_string"),
            "layer_height": rj.get("layer_height"),
            "peak_rss_mb": rj.get("peak_rss_mb"),
            "filament_change_times": plate0.get("filament_change_times"),
            "used_extruders_1based": sorted(int(f["id"]) for f in filaments if "id" in f),
            "filaments": filaments,
            "objects": plate0.get("objects"),
            "main_predication": plate0.get("main_predication"),
        }

    gcode_candidates = list(out_dir.glob("plate_1.gcode")) + list(out_dir.rglob("plate_1.gcode"))
    if gcode_candidates:
        summary["gcode"] = parse_gcode_metrics(gcode_candidates[0])

    sliced_3mf = out_dir / "sliced_export.3mf"
    if sliced_3mf.is_file():
        with zipfile.ZipFile(sliced_3mf) as zf:
            znames = set(zf.namelist())
            if "Metadata/plate_1.json" in znames:
                summary["sliced_export_plate_1_json"] = json.loads(
                    zf.read("Metadata/plate_1.json").decode("utf-8")
                )
            if "Metadata/slice_info.config" in znames:
                summary["sliced_export_slice_info"] = _parse_slice_info_config(
                    zf.read("Metadata/slice_info.config")
                )

    return summary


def run_bambu_slice(exe_path: str, input_3mf: Path, out_dir: Path, timeout_s: int = 180) -> dict[str, Any]:
    out_dir_abs = out_dir.resolve()
    out_dir_abs.mkdir(parents=True, exist_ok=True)
    cmd = [
        exe_path,
        "--slice", "0",
        "--outputdir", str(out_dir_abs),
        "--export-3mf", "sliced_export.3mf",
        "--export-slicedata", "slicedata",
        "--debug", "2",
        str(input_3mf.resolve()),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s)
    parsed = parse_bambu_slice_dir(out_dir_abs)
    return {
        "cmd": cmd,
        "returncode": proc.returncode,
        "stdout_tail": proc.stdout.splitlines()[-30:],
        "stderr_tail": proc.stderr.splitlines()[-30:],
        **parsed,
    }


# ---------------------------------------------------------------------------
# Declarative expectation verification (--expected spec.json)
# ---------------------------------------------------------------------------


def _angle_diff_deg(a: float, b: float) -> float:
    d = (a - b + 180.0) % 360.0 - 180.0
    return abs(d)


def evaluate_expectations(
    audit: dict[str, Any],
    slicer: dict[str, Any] | None,
    expected: dict[str, Any],
    *,
    require_slice: bool = False,
) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []

    def record(name: str, ok: bool, expected_val: Any, actual_val: Any, note: str = "") -> None:
        checks.append(
            {
                "name": name,
                "passed": bool(ok),
                "expected": expected_val,
                "actual": actual_val,
                **({"note": note} if note else {}),
            }
        )

    if "object_count" in expected:
        record("object_count", audit["object_count"] == expected["object_count"], expected["object_count"], audit["object_count"])

    if "plate_unique_z_boundaries_mm" in expected:
        z_tol = float(expected.get("z_tol_mm", 0.005))
        exp_z = expected["plate_unique_z_boundaries_mm"]
        act_z = audit["plate_unique_z_boundaries_mm"]
        ok = len(exp_z) == len(act_z) and all(abs(a - b) <= z_tol for a, b in zip(act_z, exp_z))
        record("plate_unique_z_boundaries_mm", ok, exp_z, act_z, f"tol={z_tol}")

    if "plate_z_plan_mm" in expected:
        z_tol = float(expected.get("z_tol_mm", 0.005))
        plan_z = [float(z) for z in expected["plate_z_plan_mm"]]
        act_z = audit["plate_unique_z_boundaries_mm"]
        ok = (
            len(act_z) >= 2
            and abs(act_z[0] - plan_z[0]) <= z_tol
            and abs(act_z[-1] - plan_z[-1]) <= z_tol
            and all(any(abs(a - p) <= z_tol for p in plan_z) for a in act_z)
        )
        record("plate_z_plan_mm_aligned", ok, plan_z, act_z, f"mesh Z boundaries subset of plan (tol={z_tol})")

    for i, obj_exp in enumerate(expected.get("objects") or []):
        idx = _match_build_object_index(audit["build_objects"], obj_exp)
        tag = obj_exp.get("label") or obj_exp.get("name_contains") or f"obj[{i}]"
        if idx is None:
            record(f"{tag}.found", False, obj_exp, None, "Build object not matched")
            continue
        obj = audit["build_objects"][idx]
        xy_tol = float(obj_exp.get("xy_tol_mm", 0.25))
        size_tol = float(obj_exp.get("size_tol_mm", 0.25))
        rot_tol = float(obj_exp.get("rot_tol_deg", 0.5))
        scale_tol = float(obj_exp.get("scale_tol", 0.01))
        z_tol = float(obj_exp.get("z_tol_mm", 0.005))

        if "world_center_xy" in obj_exp:
            ec = obj_exp["world_center_xy"]
            ac = obj["world_center_xy"]
            ok = abs(ac[0] - ec[0]) <= xy_tol and abs(ac[1] - ec[1]) <= xy_tol
            record(f"{tag}.world_center_xy", ok, ec, ac, f"tol={xy_tol}")

        if "rotation_deg" in obj_exp:
            er = float(obj_exp["rotation_deg"])
            ar = float(obj["rotation_deg"])
            ok = _angle_diff_deg(ar, er) <= rot_tol
            record(f"{tag}.rotation_deg", ok, er, ar, f"tol={rot_tol}")

        if "scale_xy" in obj_exp:
            es = obj_exp["scale_xy"]
            asc = obj["scale_xy"]
            ok = abs(asc[0] - es[0]) <= scale_tol and abs(asc[1] - es[1]) <= scale_tol
            record(f"{tag}.scale_xy", ok, es, asc, f"tol={scale_tol}")

        if "scaled_unrotated_size_xy" in obj_exp:
            es = obj_exp["scaled_unrotated_size_xy"]
            asz = obj["scaled_unrotated_size_xy"]
            ok = abs(asz[0] - es[0]) <= size_tol and abs(asz[1] - es[1]) <= size_tol
            record(f"{tag}.scaled_unrotated_size_xy", ok, es, asz, f"tol={size_tol}")

        if "world_aabb_size_xy" in obj_exp:
            es = obj_exp["world_aabb_size_xy"]
            asz = obj["world_aabb_size_xy"]
            ok = abs(asz[0] - es[0]) <= size_tol and abs(asz[1] - es[1]) <= size_tol
            record(f"{tag}.world_aabb_size_xy", ok, es, asz, f"tol={size_tol}")

        if "z_min_mm" in obj_exp:
            ez = float(obj_exp["z_min_mm"])
            az = float(obj["z_min_mm"])
            record(f"{tag}.z_min_mm", abs(az - ez) <= z_tol, ez, az, f"tol={z_tol}")

        if "z_max_mm" in obj_exp:
            ez = float(obj_exp["z_max_mm"])
            az = float(obj["z_max_mm"])
            record(f"{tag}.z_max_mm", abs(az - ez) <= z_tol, ez, az, f"tol={z_tol}")

        if "unique_z_boundaries_mm" in obj_exp:
            ez = obj_exp["unique_z_boundaries_mm"]
            az = obj["unique_z_boundaries_mm"]
            ok = len(ez) == len(az) and all(abs(a - b) <= z_tol for a, b in zip(az, ez))
            record(f"{tag}.unique_z_boundaries_mm", ok, ez, az, f"tol={z_tol}")

        if "used_extruders_1based" in obj_exp:
            ee = sorted(obj_exp["used_extruders_1based"])
            ae = obj["used_extruders_1based"]
            record(f"{tag}.used_extruders_1based", ae == ee, ee, ae)

        for p_exp in obj_exp.get("region_probes") or []:
            plabel = p_exp.get("label")
            matched_probe = next((pr for pr in obj["region_probes"] if pr["label"] == plabel), None)
            if matched_probe is None:
                record(f"{tag}.probe[{plabel}].found", False, plabel, None)
                continue
            if "expected_stack_extruders" in p_exp:
                ee = p_exp["expected_stack_extruders"]
                ae = matched_probe["stack_extruders_b2t"]
                record(f"{tag}.probe[{plabel}].extruders", ae == ee, ee, ae)
            if "expected_stack_colors" in p_exp:
                ec = [c.upper() if isinstance(c, str) else c for c in p_exp["expected_stack_colors"]]
                ac = [c.upper() if isinstance(c, str) else c for c in matched_probe["stack_colors_b2t"]]
                record(f"{tag}.probe[{plabel}].colors", ac == ec, ec, ac)
            if "expected_stack_names" in p_exp:
                en = p_exp["expected_stack_names"]
                an = matched_probe["stack_names_b2t"]
                record(f"{tag}.probe[{plabel}].names", an == en, en, an)

    ps_exp = expected.get("project_settings") or {}
    ps_act = audit.get("project_settings") or {}
    for key in ("printer_model", "printer_settings_id", "print_settings_id", "layer_height", "initial_layer_print_height", "enable_prime_tower"):
        if key in ps_exp:
            record(f"project_settings.{key}", str(ps_act.get(key)) == str(ps_exp[key]), ps_exp[key], ps_act.get(key))
    if "exact_filament_slots" in ps_exp:
        record("project_settings.filament_slot_count", ps_act.get("filament_slot_count") == ps_exp["exact_filament_slots"], ps_exp["exact_filament_slots"], ps_act.get("filament_slot_count"))
    if "min_filament_slots" in ps_exp:
        act_n = ps_act.get("filament_slot_count", 0)
        record("project_settings.min_filament_slots", act_n >= ps_exp["min_filament_slots"], ps_exp["min_filament_slots"], act_n)
    for arr_key in ("filament_type", "filament_vendor", "filament_settings_id", "filament_colour"):
        if arr_key in ps_exp:
            record(f"project_settings.{arr_key}", ps_act.get(arr_key) == ps_exp[arr_key], ps_exp[arr_key], ps_act.get(arr_key))

    if "layer_config_ranges_count" in expected:
        act_n = len(audit.get("layer_config_ranges") or [])
        record("layer_config_ranges.object_count", act_n == expected["layer_config_ranges_count"], expected["layer_config_ranges_count"], act_n)

    sl_exp = expected.get("slicer") or {}
    if sl_exp:
        if slicer is None:
            record("slicer.present", False, "slicer results", None, "Pass --slice or --slice-dir")
        elif slicer.get("skipped"):
            ok = not require_slice
            record(
                "slicer.skipped",
                ok,
                "executed" if require_slice else "skipped_gracefully",
                slicer,
                str(slicer.get("reason") or "skipped"),
            )
        else:
            rj = slicer.get("result_json") or {}
            gc = slicer.get("gcode") or {}
            if "return_code" in sl_exp:
                record("slicer.return_code", rj.get("return_code") == sl_exp["return_code"], sl_exp["return_code"], rj.get("return_code"))
            if "total_layer_number" in sl_exp:
                record("slicer.total_layer_number", gc.get("total_layer_number") == sl_exp["total_layer_number"], sl_exp["total_layer_number"], gc.get("total_layer_number"))
            if "max_z_height_mm" in sl_exp:
                z_tol = float(sl_exp.get("z_tol_mm", 0.01))
                az = gc.get("max_z_height_mm")
                ok = az is not None and abs(float(az) - float(sl_exp["max_z_height_mm"])) <= z_tol
                record("slicer.max_z_height_mm", ok, sl_exp["max_z_height_mm"], az, f"tol={z_tol}")
            if "z_heights_mm" in sl_exp:
                z_tol = float(sl_exp.get("z_tol_mm", 0.01))
                ez = sl_exp["z_heights_mm"]
                az = gc.get("z_heights_mm") or []
                ok = len(ez) == len(az) and all(abs(a - b) <= z_tol for a, b in zip(az, ez))
                record("slicer.z_heights_mm", ok, ez, az, f"tol={z_tol}")
            if "min_filament_changes" in sl_exp:
                act_fc = rj.get("filament_change_times")
                ok = act_fc is not None and int(act_fc) >= int(sl_exp["min_filament_changes"])
                record("slicer.min_filament_changes", ok, sl_exp["min_filament_changes"], act_fc)
            if "used_extruders_1based" in sl_exp:
                ee = sorted(sl_exp["used_extruders_1based"])
                ae = rj.get("used_extruders_1based")
                record("slicer.used_extruders_1based", ae == ee, ee, ae)

    failed = [c for c in checks if not c["passed"]]
    return {
        "all_passed": len(failed) == 0,
        "total_checks": len(checks),
        "passed_count": len(checks) - len(failed),
        "failed_count": len(failed),
        "failed_checks": failed,
        "checks": checks,
    }


def audit_and_optionally_slice(
    threemf_path: Path,
    *,
    expected_spec: dict[str, Any] | None = None,
    slice_mode: str = "auto",
    slice_outdir: Path | None = None,
    slice_dir: Path | None = None,
    bambu_exe: str | None = None,
    report_path: Path | None = None,
) -> tuple[int, dict[str, Any]]:
    """Run full 3MF audit + optional Bambu Studio slicing + declarative verification."""
    probe_specs: list[dict[str, Any]] = []
    if expected_spec is not None:
        default_probe_z = expected_spec.get("plate_z_plan_mm")
        for obj_exp in expected_spec.get("objects") or []:
            for pr in obj_exp.get("region_probes") or []:
                merged_pr = dict(pr)
                if default_probe_z and "probe_z_boundaries_mm" not in merged_pr:
                    merged_pr["probe_z_boundaries_mm"] = default_probe_z
                for sel_key in ("index", "object_id", "name_contains", "selector"):
                    if sel_key in obj_exp and sel_key not in merged_pr:
                        merged_pr[sel_key] = obj_exp[sel_key]
                probe_specs.append(merged_pr)

    audit_result = audit_3mf(threemf_path, probe_specs=probe_specs)

    slicer_result: dict[str, Any] | None = None
    require_slice = slice_mode == "require"
    if slice_dir is not None:
        slicer_result = parse_bambu_slice_dir(slice_dir)
    elif slice_mode in ("auto", "require"):
        try:
            resolved_exe = resolve_bambu_exe(bambu_exe)
        except FileNotFoundError as exc:
            slicer_result = {"skipped": False, "reason": "explicit_bambu_exe_missing", "error": str(exc)}
            report = {"audit": audit_result, "slicer": slicer_result}
            if report_path:
                report_path.parent.mkdir(parents=True, exist_ok=True)
                report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return 2, report

        if resolved_exe is None:
            slicer_result = {"skipped": True, "reason": "bambu_studio_not_installed"}
            if require_slice:
                report = {"audit": audit_result, "slicer": slicer_result}
                if expected_spec is not None:
                    report["verification"] = evaluate_expectations(
                        audit_result, slicer_result, expected_spec, require_slice=True
                    )
                if report_path:
                    report_path.parent.mkdir(parents=True, exist_ok=True)
                    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                return 2, report
        else:
            s_out = slice_outdir or (threemf_path.parent / f"{threemf_path.stem}_bambu_slice")
            slicer_result = run_bambu_slice(resolved_exe, threemf_path, s_out)
    else:
        slicer_result = {"skipped": True, "reason": "disabled_by_flag"}

    report: dict[str, Any] = {
        "audit": audit_result,
        "slicer": slicer_result,
    }
    exit_code = 0
    if expected_spec is not None:
        verification = evaluate_expectations(
            audit_result, slicer_result, expected_spec, require_slice=require_slice
        )
        report["verification"] = verification
        if not verification["all_passed"]:
            exit_code = 1

    if report_path is not None:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return exit_code, report


# ---------------------------------------------------------------------------
# CLI entrypoint
# ---------------------------------------------------------------------------


def _parse_probe_arg(raw: str) -> dict[str, Any]:
    parts = raw.split(":")
    if len(parts) < 3:
        raise ValueError(f"Invalid --probe-uv spec {raw!r}; expected selector:u:v[:label[:img]]")
    spec: dict[str, Any] = {
        "selector": parts[0],
        "u": float(parts[1]),
        "v": float(parts[2]),
    }
    if len(parts) >= 4 and parts[3]:
        spec["label"] = parts[3]
    if len(parts) >= 5 and parts[4].lower() in ("img", "image", "y_down", "true", "1"):
        spec["image_y_down"] = True
    return spec


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Workbench E2E 3MF + Preset + Layer + Material + Bambu Studio Auditor")
    parser.add_argument("--3mf", dest="threemf", required=True, help="Path to exported .3mf file")
    parser.add_argument("--expected", default="", help="Optional path to expected spec JSON for assertions")
    slice_grp = parser.add_mutually_exclusive_group()
    slice_grp.add_argument("--slice", action="store_true", help="Invoke Bambu Studio CLI to slice if installed (skip gracefully if missing)")
    slice_grp.add_argument("--no-slice", action="store_true", help="Skip Bambu Studio CLI slicing")
    parser.add_argument("--require-slice", action="store_true", help="Fail if Bambu Studio CLI is not installed")
    parser.add_argument("--bambu-exe", default="", help="Explicit path to Bambu Studio executable")
    parser.add_argument("--slice-outdir", default="", help="Output dir when slicing (default: sibling *_bambu_slice)")
    parser.add_argument("--slice-dir", default="", help="Existing Bambu Studio slice output dir to parse without re-slicing")
    parser.add_argument("--probe-uv", action="append", default=[], help="Probe object local UV stack: selector:u:v[:label[:img]]")
    parser.add_argument("--out", default="", help="Optional output JSON report path")
    parser.add_argument("--quiet", action="store_true", help="Suppress stdout JSON dump")
    args = parser.parse_args(argv)

    threemf_path = Path(args.threemf)
    if not threemf_path.is_file():
        print(f"ERROR: 3MF file not found: {threemf_path}", file=sys.stderr)
        return 2

    if args.no_slice and args.require_slice:
        print("ERROR: --no-slice and --require-slice cannot be combined", file=sys.stderr)
        return 2

    expected_spec: dict[str, Any] | None = None
    if args.expected:
        expected_spec = json.loads(Path(args.expected).read_text(encoding="utf-8"))

    # Merge any CLI --probe-uv arguments with expected_spec probes
    cli_probes = [_parse_probe_arg(p) for p in args.probe_uv]
    if cli_probes:
        if expected_spec is None:
            expected_spec = {}
        # Run audit directly if only --probe-uv was provided without expected assertions
        if not args.expected:
            audit_result = audit_3mf(threemf_path, probe_specs=cli_probes)
            slicer_result: dict[str, Any] | None = None
            if args.slice_dir:
                slicer_result = parse_bambu_slice_dir(Path(args.slice_dir))
            elif args.slice or args.require_slice:
                try:
                    exe = resolve_bambu_exe(args.bambu_exe or None)
                except FileNotFoundError as exc:
                    print(f"ERROR: {exc}", file=sys.stderr)
                    return 2
                if exe is None:
                    slicer_result = {"skipped": True, "reason": "bambu_studio_not_installed"}
                    if args.require_slice:
                        return 2
                else:
                    s_out = Path(args.slice_outdir) if args.slice_outdir else threemf_path.parent / f"{threemf_path.stem}_bambu_slice"
                    slicer_result = run_bambu_slice(exe, threemf_path, s_out)
            report = {"audit": audit_result, "slicer": slicer_result}
            payload = json.dumps(report, ensure_ascii=False, indent=2)
            if args.out:
                out_path = Path(args.out)
                out_path.parent.mkdir(parents=True, exist_ok=True)
                out_path.write_text(payload + "\n", encoding="utf-8")
            if not args.quiet:
                print(payload)
            return 0

    if args.require_slice:
        slice_mode = "require"
    elif args.slice:
        slice_mode = "auto"
    else:
        slice_mode = "none"

    exit_code, report = audit_and_optionally_slice(
        threemf_path,
        expected_spec=expected_spec,
        slice_mode=slice_mode,
        slice_outdir=Path(args.slice_outdir) if args.slice_outdir else None,
        slice_dir=Path(args.slice_dir) if args.slice_dir else None,
        bambu_exe=args.bambu_exe or None,
        report_path=Path(args.out) if args.out else None,
    )
    if not args.quiet:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
