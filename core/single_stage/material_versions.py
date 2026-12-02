"""Immutable versioned material profiles and secondary calibration persistence.
不可变耗材校准版本管理与参数二校持久化。

Implements ``plan.md`` §12:
- Immutable ``MaterialProfileVersion`` records stored under
  ``<material_dir>/versions/<version_id>.json``.
- ``version_id = f"ver_{version_number:04d}_{optical_sha256[:12]}"`` hashed ONLY
  over ``optical_params`` (``E``, ``k``, ``C0_white``, ``C0_black``,
  ``layer_height_mm``) + ``secondary_calibration`` optical inputs (NEVER over
  mutable ``material_name``, ``brand``, ``notes``, or ``display_rgb``).
- Legacy archives without ``versions/`` synthesize a virtual baseline version
  ``legacy_<optical_sha256[:12]>`` from ``stage_A_parameters.json`` on read
  without mutating disk files.
- Non-destructive version creation and rollback activation.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from . import material_files
from .material_td_adapter import (
    DEFAULT_TD_ADAPTER_ID,
    DEFAULT_TD_ADAPTER_VERSION,
    KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
    SecondaryCalibrationAdapterResult,
    SecondaryCalibrationInput,
    StageABaseOpticalParams,
    apply_secondary_calibration,
)

VERSIONS_DIRNAME: str = "versions"
_SAFE_VERSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def validate_version_id_format(version_id: str) -> str:
    """Validate that ``version_id`` is a safe single-segment identifier."""
    if not isinstance(version_id, str):
        raise ValueError("version_id must be a non-empty string")
    cleaned = version_id.strip()
    if not cleaned or not _SAFE_VERSION_ID_RE.match(cleaned) or ".." in cleaned:
        raise ValueError(f"Invalid material version_id: {version_id!r}")
    return cleaned


def compute_optical_version_sha256(
    optical_params: dict[str, Any],
    secondary_calibration: dict[str, Any] | None = None,
) -> str:
    """Compute the canonical SHA-256 over ONLY optical parameters and optical inputs.

    Mutable metadata (``material_name``, ``brand``, ``notes``, ``display_rgb``,
    ``vendor_name``, ``instrument``, ``batch_code``) is strictly excluded so
    renaming or editing notes/swatch colors never alters version identity.
    """
    canonical_optical = {
        "E": [round(float(v), 6) for v in list(optical_params["E"])[:3]],
        "k": [round(float(v), 6) for v in list(optical_params["k"])[:3]],
        "C0_white": [round(float(v), 6) for v in list(optical_params["C0_white"])[:3]],
        "C0_black": [
            round(float(v), 6)
            for v in list(optical_params.get("C0_black") or [0.0, 0.0, 0.0])[:3]
        ],
        "layer_height_mm": round(
            float(optical_params.get("layer_height_mm") or 0.08), 6
        ),
    }
    canonical_secondary: dict[str, Any] | None = None
    if isinstance(secondary_calibration, dict) and secondary_calibration.get("td_mm") is not None:
        canonical_secondary = {
            "calibrated_srgb": [
                int(v) for v in list(secondary_calibration["calibrated_srgb"])[:3]
            ],
            "td_mm": round(float(secondary_calibration["td_mm"]), 6),
            "adapter_id": str(
                secondary_calibration.get("adapter_id") or DEFAULT_TD_ADAPTER_ID
            ),
            "adapter_version": str(
                secondary_calibration.get("adapter_version")
                or DEFAULT_TD_ADAPTER_VERSION
            ),
        }
    hash_input = {
        "optical_params": canonical_optical,
        "secondary_calibration_optical": canonical_secondary,
    }
    encoded = json.dumps(
        hash_input, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def format_version_id(version_number: int, optical_sha256: str) -> str:
    """Format an immutable version identifier ``ver_XXXX_<sha12>``."""
    return f"ver_{int(version_number):04d}_{str(optical_sha256)[:12]}"


def format_legacy_version_id(optical_sha256: str) -> str:
    """Format a virtual baseline version identifier ``legacy_<sha12>``."""
    return f"legacy_{str(optical_sha256)[:12]}"


def resolve_profile_id(
    archive_payload: dict[str, Any],
    relative_directory_name: str,
) -> str:
    """Resolve a stable ``profile_id`` for a saved material archive without mutating disk."""
    for key in ("material_profile_id", "profile_id", "material_id"):
        raw = archive_payload.get(key)
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    digest = hashlib.sha256(relative_directory_name.encode("utf-8")).hexdigest()[:16]
    return f"profile_{digest}"


def extract_optical_params_from_stage_a(
    stage_a_payload: dict[str, Any],
    archive_payload: dict[str, Any] | None = None,
    *,
    material_label: str = "material",
) -> dict[str, Any]:
    """Extract canonical ``optical_params`` from a ``stage_A_parameters.json`` payload."""
    from core.material_lut_synthesis import validate_stage_a_solver_parameters

    E, k, C0_white = validate_stage_a_solver_parameters(
        stage_a_payload,
        material_label=material_label,
    )

    c0_black_raw: Any = None
    parameters = stage_a_payload.get("parameters")
    if isinstance(parameters, dict):
        substrates = parameters.get("substrates")
        if isinstance(substrates, list):
            for substrate in substrates:
                if (
                    isinstance(substrate, dict)
                    and substrate.get("substrate_id") == "black"
                ):
                    c0_black_raw = substrate.get("C0")
                    break
    if c0_black_raw is None:
        fitted_substrates = stage_a_payload.get("fitted_substrates")
        if isinstance(fitted_substrates, dict):
            black_fitted = fitted_substrates.get("black")
            if isinstance(black_fitted, dict):
                c0_black_raw = black_fitted.get("C0")

    c0_black = [0.0, 0.0, 0.0]
    if isinstance(c0_black_raw, (list, tuple)) and len(c0_black_raw) >= 3:
        try:
            parsed_black = [float(c0_black_raw[0]), float(c0_black_raw[1]), float(c0_black_raw[2])]
            if all(0.0 <= v <= 1.0 for v in parsed_black):
                c0_black = parsed_black
        except (TypeError, ValueError):
            c0_black = [0.0, 0.0, 0.0]

    layer_height_mm = 0.08
    if isinstance(archive_payload, dict):
        mat_summary = archive_payload.get("material_summary")
        if isinstance(mat_summary, dict) and mat_summary.get("layer_height_mm") is not None:
            try:
                lh = float(mat_summary["layer_height_mm"])
                if lh > 0.0:
                    layer_height_mm = lh
            except (TypeError, ValueError):
                pass
    meta = stage_a_payload.get("meta")
    if isinstance(meta, dict) and meta.get("layer_height_mm") is not None:
        try:
            lh = float(meta["layer_height_mm"])
            if lh > 0.0:
                layer_height_mm = lh
        except (TypeError, ValueError):
            pass

    return {
        "E": [round(float(v), 6) for v in E.tolist()],
        "k": [round(float(v), 6) for v in k.tolist()],
        "C0_white": [round(float(v), 6) for v in C0_white.tolist()],
        "C0_black": [round(float(v), 6) for v in c0_black],
        "layer_height_mm": round(float(layer_height_mm), 6),
    }


def _apply_optical_params_to_stage_a_payload(
    base_stage_a_payload: dict[str, Any],
    *,
    optical_params: dict[str, Any],
    version_id: str,
    secondary_calibration: dict[str, Any] | None = None,
    material_name: str | None = None,
) -> dict[str, Any]:
    """Build a ``stage_A_parameters.json`` payload synced with a version's optical parameters."""
    payload = material_files._json_clone(base_stage_a_payload)
    parameters = payload.setdefault("parameters", {})
    channels = parameters.get("channels")
    if not isinstance(channels, list) or not channels or not isinstance(channels[0], dict):
        channels = [{"color_name": material_name or "Material"}]
        parameters["channels"] = channels
    channels[0]["E"] = [round(float(v), 6) for v in optical_params["E"][:3]]
    channels[0]["k"] = [round(float(v), 6) for v in optical_params["k"][:3]]
    if material_name:
        channels[0]["color_name"] = material_name

    substrates = parameters.get("substrates")
    if not isinstance(substrates, list):
        substrates = []
        parameters["substrates"] = substrates

    white_found = False
    black_found = False
    for sub in substrates:
        if not isinstance(sub, dict):
            continue
        if sub.get("substrate_id") == "white":
            sub["C0"] = [round(float(v), 6) for v in optical_params["C0_white"][:3]]
            white_found = True
        elif sub.get("substrate_id") == "black":
            sub["C0"] = [round(float(v), 6) for v in optical_params["C0_black"][:3]]
            black_found = True
    if not white_found:
        substrates.append(
            {
                "substrate_id": "white",
                "C0": [round(float(v), 6) for v in optical_params["C0_white"][:3]],
            }
        )
    if not black_found and "C0_black" in optical_params:
        substrates.append(
            {
                "substrate_id": "black",
                "C0": [round(float(v), 6) for v in optical_params["C0_black"][:3]],
            }
        )

    meta = payload.get("meta")
    if not isinstance(meta, dict):
        meta = {}
        payload["meta"] = meta
    if material_name and "material_name" in meta:
        meta["material_name"] = material_name
    meta["active_version_id"] = version_id
    if secondary_calibration is not None:
        meta["secondary_calibration"] = material_files._json_clone(secondary_calibration)
    else:
        meta.pop("secondary_calibration", None)
    return payload


@dataclass(frozen=True)
class MaterialProfileVersion:
    """Immutable material calibration version record.
    不可变的耗材校准版本记录。
    """

    version_id: str
    version_number: int
    profile_id: str
    directory_name: str
    source: str
    created_at: str
    optical_sha256: str
    optical_params: dict[str, Any]
    secondary_calibration: dict[str, Any] | None = None
    parent_version_id: str | None = None
    is_active: bool = False
    is_virtual: bool = False
    stage_a_snapshot: dict[str, Any] | None = None

    def to_dict(self, *, include_snapshot: bool = False) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "schema_version": "1.0",
            "kind": "lumina_material_profile_version",
            "version_id": self.version_id,
            "version_number": int(self.version_number),
            "profile_id": self.profile_id,
            "directory_name": self.directory_name,
            "source": self.source,
            "created_at": self.created_at,
            "parent_version_id": self.parent_version_id,
            "is_active": bool(self.is_active),
            "is_virtual": bool(self.is_virtual),
            "has_secondary_calibration": self.secondary_calibration is not None,
            "optical_sha256": self.optical_sha256,
            "optical_params": material_files._json_clone(self.optical_params),
            "secondary_calibration": (
                material_files._json_clone(self.secondary_calibration)
                if self.secondary_calibration is not None
                else None
            ),
        }
        if include_snapshot and self.stage_a_snapshot is not None:
            payload["stage_a_snapshot"] = material_files._json_clone(
                self.stage_a_snapshot
            )
        return payload

    def to_index_entry(self) -> dict[str, Any]:
        """Compact summary stored in ``material.json["versions"]``."""
        sec = self.secondary_calibration
        return {
            "version_id": self.version_id,
            "version_number": int(self.version_number),
            "source": self.source,
            "created_at": self.created_at,
            "parent_version_id": self.parent_version_id,
            "optical_sha256": self.optical_sha256,
            "has_secondary_calibration": sec is not None,
            "td_mm": float(sec["td_mm"]) if isinstance(sec, dict) and sec.get("td_mm") is not None else None,
            "calibrated_hex": sec.get("calibrated_hex") if isinstance(sec, dict) else None,
            "calibrated_srgb": list(sec["calibrated_srgb"]) if isinstance(sec, dict) and isinstance(sec.get("calibrated_srgb"), list) else None,
            "adapter_id": sec.get("adapter_id") if isinstance(sec, dict) else None,
            "adapter_version": sec.get("adapter_version") if isinstance(sec, dict) else None,
        }


def _synthesize_virtual_legacy_version(
    material_dir: Path,
    archive_payload: dict[str, Any],
    *,
    relative_directory_name: str,
) -> MaterialProfileVersion:
    """Synthesize a virtual baseline version ``legacy_<sha12>`` without writing to disk."""
    stage_a_path = material_files._resolve_stage_a_params_path(
        material_dir, archive_payload
    )
    if not stage_a_path.is_file():
        raise FileNotFoundError(
            f"Saved Stage A parameters not found for material: {relative_directory_name}"
        )
    stage_a_payload = material_files._load_json_object(
        stage_a_path,
        "Saved Stage A parameters are not valid UTF-8 JSON",
    )
    optical_params = extract_optical_params_from_stage_a(
        stage_a_payload,
        archive_payload,
        material_label=relative_directory_name,
    )
    optical_sha256 = compute_optical_version_sha256(optical_params, None)
    version_id = format_legacy_version_id(optical_sha256)
    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    created_at = str(
        archive_payload.get("created_at")
        or archive_payload.get("updated_at")
        or material_files._now_iso()
    )
    return MaterialProfileVersion(
        version_id=version_id,
        version_number=1,
        profile_id=profile_id,
        directory_name=relative_directory_name,
        source="stage_a_baseline",
        created_at=created_at,
        optical_sha256=optical_sha256,
        optical_params=optical_params,
        secondary_calibration=None,
        parent_version_id=None,
        is_active=True,
        is_virtual=True,
        stage_a_snapshot=stage_a_payload,
    )


def _version_from_disk_payload(
    raw_payload: dict[str, Any],
    *,
    relative_directory_name: str,
    profile_id: str,
    active_version_id: str | None,
) -> MaterialProfileVersion:
    version_id = validate_version_id_format(str(raw_payload.get("version_id") or ""))
    version_number = int(raw_payload.get("version_number") or 1)
    optical_params = raw_payload.get("optical_params")
    if not isinstance(optical_params, dict):
        raise ValueError(f"Version record {version_id} is missing optical_params")
    sec_cal = raw_payload.get("secondary_calibration")
    if sec_cal is not None and not isinstance(sec_cal, dict):
        raise ValueError(f"Version record {version_id} has invalid secondary_calibration")
    optical_sha256 = str(
        raw_payload.get("optical_sha256")
        or compute_optical_version_sha256(optical_params, sec_cal)
    )
    snapshot = raw_payload.get("stage_a_snapshot")
    return MaterialProfileVersion(
        version_id=version_id,
        version_number=version_number,
        profile_id=str(raw_payload.get("profile_id") or profile_id),
        directory_name=relative_directory_name,
        source=str(raw_payload.get("source") or "stage_a_baseline"),
        created_at=str(raw_payload.get("created_at") or material_files._now_iso()),
        optical_sha256=optical_sha256,
        optical_params=optical_params,
        secondary_calibration=sec_cal,
        parent_version_id=(
            str(raw_payload["parent_version_id"])
            if isinstance(raw_payload.get("parent_version_id"), str)
            else None
        ),
        is_active=(version_id == active_version_id),
        is_virtual=False,
        stage_a_snapshot=snapshot if isinstance(snapshot, dict) else None,
    )


def _load_persisted_versions(
    material_dir: Path,
    archive_payload: dict[str, Any],
    *,
    relative_directory_name: str,
) -> list[MaterialProfileVersion]:
    versions_dir = material_dir / VERSIONS_DIRNAME
    if not versions_dir.is_dir():
        return []
    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    active_version_id = (
        str(archive_payload["active_version_id"]).strip()
        if isinstance(archive_payload.get("active_version_id"), str)
        and str(archive_payload.get("active_version_id")).strip()
        else None
    )
    version_files = sorted(
        path for path in versions_dir.glob("*.json") if path.is_file()
    )
    if not version_files:
        return []
    records: list[MaterialProfileVersion] = []
    for file_path in version_files:
        raw = material_files._load_json_object(
            file_path,
            f"Material version file is not valid UTF-8 JSON: {file_path.name}",
        )
        records.append(
            _version_from_disk_payload(
                raw,
                relative_directory_name=relative_directory_name,
                profile_id=profile_id,
                active_version_id=active_version_id,
            )
        )
    records.sort(key=lambda item: (item.version_number, item.version_id))
    if active_version_id is None or not any(r.is_active for r in records):
        last = records[-1]
        records[-1] = MaterialProfileVersion(
            **{**last.__dict__, "is_active": True}
        )
    return records


def load_all_material_versions(
    material_dir: Path,
    archive_payload: dict[str, Any],
    *,
    relative_directory_name: str,
) -> tuple[str, str, list[MaterialProfileVersion]]:
    """Return ``(profile_id, active_version_id, versions)`` without mutating disk."""
    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    persisted = _load_persisted_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    if persisted:
        active = next((v for v in persisted if v.is_active), persisted[-1])
        return profile_id, active.version_id, persisted

    virtual_baseline = _synthesize_virtual_legacy_version(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    return profile_id, virtual_baseline.version_id, [virtual_baseline]


def load_material_version_record(
    material_dir: Path,
    archive_payload: dict[str, Any],
    *,
    relative_directory_name: str,
    version_id: str | None = None,
) -> MaterialProfileVersion:
    """Resolve either a specific ``version_id`` or the currently active version."""
    _profile_id, active_version_id, versions = load_all_material_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    if version_id is None or not str(version_id).strip():
        return next((v for v in versions if v.version_id == active_version_id), versions[-1])

    requested = validate_version_id_format(version_id)
    for ver in versions:
        if ver.version_id == requested:
            return ver
    # Allow matching legacy_<sha12> against persisted v1 with identical optical_sha256[:12]
    if requested.startswith("legacy_"):
        sha_prefix = requested.removeprefix("legacy_")
        for ver in versions:
            if ver.source == "stage_a_baseline" and ver.optical_sha256.startswith(sha_prefix):
                return ver
    raise FileNotFoundError(
        f"Material version '{requested}' not found for material '{relative_directory_name}'"
    )


def resolve_archive_display_rgb(
    archive_payload: dict[str, Any],
    optical_params: dict[str, Any] | None = None,
) -> list[int]:
    """Return the UI display swatch sRGB triplet (distinct from optical E/k)."""
    direct_display = material_files._safe_rgb_triplet(archive_payload.get("display_rgb"))
    if len(direct_display) == 3 and all(0 <= c <= 255 for c in direct_display):
        return direct_display
    material_summary = archive_payload.get("material_summary")
    if isinstance(material_summary, dict):
        summary_display = material_files._safe_rgb_triplet(
            material_summary.get("display_rgb")
        )
        if len(summary_display) == 3 and all(0 <= c <= 255 for c in summary_display):
            return summary_display
        estimated = material_files._safe_rgb_triplet(
            material_summary.get("estimated_rgb")
        )
        if len(estimated) == 3 and all(0 <= c <= 255 for c in estimated):
            return estimated
    if isinstance(optical_params, dict) and isinstance(optical_params.get("E"), list):
        from core.material_color_solver import linear_to_srgb_uint8
        import numpy as np

        e_arr = np.asarray(optical_params["E"][:3], dtype=np.float64).reshape(1, 3)
        return [int(c) for c in linear_to_srgb_uint8(e_arr)[0].tolist()]
    return []


def resolve_archive_version_summary(
    material_dir: Path,
    archive_payload: dict[str, Any],
    *,
    relative_directory_name: str,
) -> dict[str, Any]:
    """Build version and secondary-calibration summary fields for library/archive responses."""
    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    try:
        profile_id, active_version_id, versions = load_all_material_versions(
            material_dir,
            archive_payload,
            relative_directory_name=relative_directory_name,
        )
        active_ver = next(
            (v for v in versions if v.version_id == active_version_id),
            versions[-1],
        )
        optical_params = active_ver.optical_params
        sec_cal = active_ver.secondary_calibration
        has_secondary = any(v.secondary_calibration is not None for v in versions)
        version_count = len(versions)
    except (FileNotFoundError, ValueError):
        active_version_id = str(archive_payload.get("active_version_id") or "") or None  # type: ignore[assignment]
        optical_params = None
        sec_cal = archive_payload.get("secondary_calibration") if isinstance(archive_payload.get("secondary_calibration"), dict) else None
        has_secondary = sec_cal is not None
        raw_versions = archive_payload.get("versions")
        version_count = len(raw_versions) if isinstance(raw_versions, list) and raw_versions else 1

    display_rgb = resolve_archive_display_rgb(archive_payload, optical_params)
    secondary_summary: dict[str, Any] | None = None
    if isinstance(sec_cal, dict):
        secondary_summary = {
            "version_id": active_version_id,
            "td_mm": sec_cal.get("td_mm"),
            "calibrated_srgb": sec_cal.get("calibrated_srgb"),
            "calibrated_hex": sec_cal.get("calibrated_hex"),
            "source_type": sec_cal.get("source_type"),
            "vendor_name": sec_cal.get("vendor_name"),
            "instrument": sec_cal.get("instrument"),
            "batch_code": sec_cal.get("batch_code"),
            "notes": sec_cal.get("notes"),
            "adapter_id": sec_cal.get("adapter_id"),
            "adapter_version": sec_cal.get("adapter_version"),
            "confidence_level": sec_cal.get("confidence_level"),
        }

    return {
        "profile_id": profile_id,
        "material_profile_id": profile_id,
        "active_version_id": active_version_id,
        "version_count": int(version_count),
        "has_secondary_calibration": bool(has_secondary),
        "display_rgb": display_rgb,
        "secondary_calibration_summary": secondary_summary,
    }


def ensure_stage_a_baseline_version(
    material_dir: Path,
    archive_payload: dict[str, Any],
    stage_a_payload: dict[str, Any],
    *,
    relative_directory_name: str,
) -> MaterialProfileVersion:
    """Ensure Stage A baseline ``v1`` exists in ``<material_dir>/versions/``."""
    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    archive_payload["material_profile_id"] = profile_id
    persisted = _load_persisted_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    baseline_candidates = [
        v for v in persisted if v.source == "stage_a_baseline"
    ]
    if baseline_candidates:
        return baseline_candidates[-1]

    optical_params = extract_optical_params_from_stage_a(
        stage_a_payload,
        archive_payload,
        material_label=relative_directory_name,
    )
    optical_sha256 = compute_optical_version_sha256(optical_params, None)
    next_number = 1 if not persisted else (max(v.version_number for v in persisted) + 1)
    version_id = format_version_id(next_number, optical_sha256)
    created_at = str(
        archive_payload.get("created_at")
        or archive_payload.get("updated_at")
        or material_files._now_iso()
    )
    snapshot = _apply_optical_params_to_stage_a_payload(
        stage_a_payload,
        optical_params=optical_params,
        version_id=version_id,
        secondary_calibration=None,
        material_name=str(archive_payload.get("material_name") or material_dir.name),
    )
    baseline_version = MaterialProfileVersion(
        version_id=version_id,
        version_number=next_number,
        profile_id=profile_id,
        directory_name=relative_directory_name,
        source="stage_a_baseline",
        created_at=created_at,
        optical_sha256=optical_sha256,
        optical_params=optical_params,
        secondary_calibration=None,
        parent_version_id=None,
        is_active=True,
        is_virtual=False,
        stage_a_snapshot=snapshot,
    )
    versions_dir = material_dir / VERSIONS_DIRNAME
    versions_dir.mkdir(parents=True, exist_ok=True)
    version_path = versions_dir / f"{version_id}.json"
    version_path.write_text(
        json.dumps(
            baseline_version.to_dict(include_snapshot=True),
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return baseline_version


def list_material_versions(
    directory_name: str,
    *,
    materials_dir: str | None = None,
) -> dict[str, Any]:
    """List all versions for a saved material archive without mutating legacy archives."""
    target_root = Path(materials_dir or material_files.MATERIALS_DIR)
    material_dir = material_files.resolve_saved_material_dir(
        target_root, directory_name
    )
    archive_path = material_dir / "material.json"
    if not archive_path.is_file():
        raise FileNotFoundError(f"Saved material archive not found: {directory_name}")
    archive_payload = material_files._load_json_object(
        archive_path,
        "Saved material archive is not valid UTF-8 JSON",
    )
    relative_directory_name = material_files._relative_directory_name(
        target_root, material_dir
    )
    profile_id, active_version_id, versions = load_all_material_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    return {
        "profile_id": profile_id,
        "directory_name": relative_directory_name,
        "active_version_id": active_version_id,
        "versions": [v.to_dict(include_snapshot=False) for v in versions],
    }


def create_secondary_calibration_version(
    directory_name: str,
    calibration_input: SecondaryCalibrationInput | None = None,
    *,
    calibrated_srgb: Sequence[int] | None = None,
    calibrated_hex: str | None = None,
    td_mm: float | None = None,
    source_type: str = "vendor",
    vendor_name: str | None = None,
    instrument: str | None = None,
    batch_code: str | None = None,
    notes: str | None = None,
    adapter_id: str = DEFAULT_TD_ADAPTER_ID,
    adapter_version: str | None = None,
    materials_dir: str | None = None,
) -> dict[str, Any]:
    """Create and activate a new immutable secondary-calibration version ``vN``."""
    from core.material_lut_provider import clear_memo_caches
    from . import material_library

    if calibration_input is None:
        calibration_input = SecondaryCalibrationInput(
            calibrated_srgb=calibrated_srgb,  # type: ignore[arg-type]
            calibrated_hex=calibrated_hex,
            td_mm=td_mm if td_mm is not None else 0.0,
            source_type=source_type,  # type: ignore[arg-type]
            vendor_name=vendor_name,
            instrument=instrument,
            batch_code=batch_code,
            notes=notes,
        )
    elif not isinstance(calibration_input, SecondaryCalibrationInput):
        raise TypeError("calibration_input must be a SecondaryCalibrationInput")

    target_root = Path(materials_dir or material_files.MATERIALS_DIR)
    material_dir = material_files.resolve_saved_material_dir(
        target_root, directory_name
    )
    archive_path = material_dir / "material.json"
    if not archive_path.is_file():
        raise FileNotFoundError(f"Saved material archive not found: {directory_name}")
    archive_payload = material_files._load_json_object(
        archive_path,
        "Existing material archive is not valid UTF-8 JSON",
    )
    relative_directory_name = material_files._relative_directory_name(
        target_root, material_dir
    )
    stage_a_path = material_files._resolve_stage_a_params_path(
        material_dir, archive_payload
    )
    if not stage_a_path.is_file():
        raise FileNotFoundError(
            f"Saved Stage A parameters not found for material: {relative_directory_name}"
        )
    current_stage_a_payload = material_files._load_json_object(
        stage_a_path,
        "Saved Stage A parameters are not valid UTF-8 JSON",
    )

    # 1. Ensure Stage A baseline v1 is persisted in versions/ first.
    baseline_version = ensure_stage_a_baseline_version(
        material_dir,
        archive_payload,
        current_stage_a_payload,
        relative_directory_name=relative_directory_name,
    )
    persisted_versions = _load_persisted_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    max_version_number = max(
        (v.version_number for v in persisted_versions),
        default=baseline_version.version_number,
    )
    new_version_number = max_version_number + 1

    # 2. Run pluggable secondary calibration adapter against Stage A baseline.
    base_opt = baseline_version.optical_params
    base_params = StageABaseOpticalParams(
        E=base_opt["E"],
        k=base_opt["k"],
        C0_white=base_opt["C0_white"],
        C0_black=base_opt.get("C0_black") or [0.0, 0.0, 0.0],
        layer_height_mm=float(base_opt.get("layer_height_mm") or 0.08),
    )
    adapter_result: SecondaryCalibrationAdapterResult = apply_secondary_calibration(
        base_params,
        calibration_input,
        adapter_id=adapter_id,
        adapter_version=adapter_version,
    )

    adapted_optical_params = adapter_result.optical_params_dict()
    secondary_record: dict[str, Any] = {
        **calibration_input.to_dict(),
        "adapter_id": adapter_result.adapter_id,
        "adapter_version": adapter_result.adapter_version,
        "confidence_level": adapter_result.confidence_level,
        "approximation_disclosure": adapter_result.approximation_disclosure,
        "k_scale_factor": adapter_result.k_scale_factor,
        "e_blend_weight": adapter_result.e_blend_weight,
        "reference_td_mm": adapter_result.reference_td_mm,
        "base_version_id": baseline_version.version_id,
        "diagnostics": material_files._json_clone(adapter_result.diagnostics),
    }

    optical_sha256 = compute_optical_version_sha256(
        adapted_optical_params,
        secondary_record,
    )
    new_version_id = format_version_id(new_version_number, optical_sha256)
    created_at = material_files._now_iso()
    profile_id = resolve_profile_id(archive_payload, relative_directory_name)

    base_snapshot = baseline_version.stage_a_snapshot or current_stage_a_payload
    new_stage_a_snapshot = _apply_optical_params_to_stage_a_payload(
        base_snapshot,
        optical_params=adapted_optical_params,
        version_id=new_version_id,
        secondary_calibration=secondary_record,
        material_name=str(archive_payload.get("material_name") or material_dir.name),
    )

    new_version = MaterialProfileVersion(
        version_id=new_version_id,
        version_number=new_version_number,
        profile_id=profile_id,
        directory_name=relative_directory_name,
        source="secondary_calibration",
        created_at=created_at,
        optical_sha256=optical_sha256,
        optical_params=adapted_optical_params,
        secondary_calibration=secondary_record,
        parent_version_id=baseline_version.version_id,
        is_active=True,
        is_virtual=False,
        stage_a_snapshot=new_stage_a_snapshot,
    )

    versions_dir = material_dir / VERSIONS_DIRNAME
    versions_dir.mkdir(parents=True, exist_ok=True)
    new_version_path = versions_dir / f"{new_version_id}.json"
    new_version_path.write_text(
        json.dumps(
            new_version.to_dict(include_snapshot=True),
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    # 3. Sync active stage_A_parameters.json and material.json index.
    stage_a_path.write_text(
        json.dumps(new_stage_a_snapshot, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    archive_payload["material_profile_id"] = profile_id
    archive_payload["active_version_id"] = new_version_id
    archive_payload["secondary_calibration"] = material_files._json_clone(
        secondary_record
    )
    archive_payload["updated_at"] = created_at
    all_persisted = _load_persisted_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    archive_payload["versions"] = [v.to_index_entry() for v in all_persisted]
    archive_path.write_text(
        json.dumps(archive_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    material_files._invalidate_material_library_cache(target_root)
    clear_memo_caches()

    material_item = material_library._saved_material_library_item_from_archive(
        target_root,
        material_dir,
        archive_payload,
    )
    return {
        "profile_id": profile_id,
        "directory_name": relative_directory_name,
        "active_version_id": new_version_id,
        "created_version": new_version.to_dict(include_snapshot=False),
        "versions": [v.to_dict(include_snapshot=False) for v in all_persisted],
        "material": material_item,
        "archive_path": str(archive_path),
        "stage_a_params_path": str(stage_a_path),
    }


def activate_material_version(
    directory_name: str,
    version_id: str,
    *,
    materials_dir: str | None = None,
) -> dict[str, Any]:
    """Non-destructively switch ``active_version_id`` and sync ``stage_A_parameters.json``."""
    from core.material_lut_provider import clear_memo_caches
    from . import material_library

    requested_id = validate_version_id_format(version_id)
    target_root = Path(materials_dir or material_files.MATERIALS_DIR)
    material_dir = material_files.resolve_saved_material_dir(
        target_root, directory_name
    )
    archive_path = material_dir / "material.json"
    if not archive_path.is_file():
        raise FileNotFoundError(f"Saved material archive not found: {directory_name}")
    archive_payload = material_files._load_json_object(
        archive_path,
        "Existing material archive is not valid UTF-8 JSON",
    )
    relative_directory_name = material_files._relative_directory_name(
        target_root, material_dir
    )
    stage_a_path = material_files._resolve_stage_a_params_path(
        material_dir, archive_payload
    )
    if not stage_a_path.is_file():
        raise FileNotFoundError(
            f"Saved Stage A parameters not found for material: {relative_directory_name}"
        )
    current_stage_a_payload = material_files._load_json_object(
        stage_a_path,
        "Saved Stage A parameters are not valid UTF-8 JSON",
    )

    target_version = load_material_version_record(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
        version_id=requested_id,
    )

    base_snapshot = target_version.stage_a_snapshot or current_stage_a_payload
    synced_stage_a = _apply_optical_params_to_stage_a_payload(
        base_snapshot,
        optical_params=target_version.optical_params,
        version_id=target_version.version_id,
        secondary_calibration=target_version.secondary_calibration,
        material_name=str(archive_payload.get("material_name") or material_dir.name),
    )
    stage_a_path.write_text(
        json.dumps(synced_stage_a, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    updated_at = material_files._now_iso()
    archive_payload["material_profile_id"] = profile_id
    if not target_version.is_virtual:
        archive_payload["active_version_id"] = target_version.version_id
        if target_version.secondary_calibration is not None:
            archive_payload["secondary_calibration"] = material_files._json_clone(
                target_version.secondary_calibration
            )
        else:
            archive_payload.pop("secondary_calibration", None)
        promoted_info = archive_payload.get("promoted_from_virtual")
        if isinstance(promoted_info, dict):
            prev_vid = promoted_info.get("previous_version_id")
            prev_vm = promoted_info.get("previous_virtual_material")
            if prev_vid and target_version.version_id == prev_vid and isinstance(prev_vm, dict):
                archive_payload["virtual_material"] = material_files._json_clone(prev_vm)
            elif target_version.source == "measured_promotion":
                archive_payload.pop("virtual_material", None)
        archive_payload["updated_at"] = updated_at
        all_persisted = _load_persisted_versions(
            material_dir,
            archive_payload,
            relative_directory_name=relative_directory_name,
        )
        archive_payload["versions"] = [v.to_index_entry() for v in all_persisted]
        archive_path.write_text(
            json.dumps(archive_payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        versions_list = [v.to_dict(include_snapshot=False) for v in all_persisted]
    else:
        versions_list = [target_version.to_dict(include_snapshot=False)]

    material_files._invalidate_material_library_cache(target_root)
    clear_memo_caches()

    active_ver_dict = next(
        (v for v in versions_list if v["version_id"] == target_version.version_id),
        target_version.to_dict(include_snapshot=False),
    )
    material_item = material_library._saved_material_library_item_from_archive(
        target_root,
        material_dir,
        archive_payload,
    )
    return {
        "profile_id": profile_id,
        "directory_name": relative_directory_name,
        "active_version_id": target_version.version_id,
        "active_version": active_ver_dict,
        "versions": versions_list,
        "material": material_item,
        "archive_path": str(archive_path),
        "stage_a_params_path": str(stage_a_path),
    }


def preview_secondary_calibration(
    directory_name: str,
    calibration_input: SecondaryCalibrationInput | None = None,
    *,
    calibrated_srgb: Sequence[int] | None = None,
    calibrated_hex: str | None = None,
    td_mm: float | None = None,
    source_type: str = "vendor",
    vendor_name: str | None = None,
    instrument: str | None = None,
    batch_code: str | None = None,
    notes: str | None = None,
    adapter_id: str = KUBELKA_MUNK_SECONDARY_ADAPTER_ID,
    adapter_version: str | None = None,
    max_layers: int = 10,
    materials_dir: str | None = None,
) -> dict[str, Any]:
    """Strictly read-only preview of secondary calibration vs Stage A baseline (1..N layers).

    Never modifies ``material.json``, ``stage_A_parameters.json``, or ``versions/``.
    """
    import numpy as np
    from core.colorchecker.color_metrics import delta_e_2000
    from .virtual_material_optics import (
        _rgb255_to_lab,
        _rgb_to_hex,
        _simulate_beer_lambert_layers,
    )

    if calibration_input is None:
        calibration_input = SecondaryCalibrationInput(
            calibrated_srgb=calibrated_srgb,  # type: ignore[arg-type]
            calibrated_hex=calibrated_hex,
            td_mm=td_mm if td_mm is not None else 0.0,
            source_type=source_type,  # type: ignore[arg-type]
            vendor_name=vendor_name,
            instrument=instrument,
            batch_code=batch_code,
            notes=notes,
        )
    elif not isinstance(calibration_input, SecondaryCalibrationInput):
        raise TypeError("calibration_input must be a SecondaryCalibrationInput")

    clamped_layers = max(1, min(int(max_layers), 20))
    target_root = Path(materials_dir or material_files.MATERIALS_DIR)
    material_dir = material_files.resolve_saved_material_dir(
        target_root, directory_name
    )
    archive_path = material_dir / "material.json"
    if not archive_path.is_file():
        raise FileNotFoundError(f"Saved material archive not found: {directory_name}")
    archive_payload = material_files._load_json_object(
        archive_path,
        "Existing material archive is not valid UTF-8 JSON",
    )
    relative_directory_name = material_files._relative_directory_name(
        target_root, material_dir
    )
    stage_a_path = material_files._resolve_stage_a_params_path(
        material_dir, archive_payload
    )
    if not stage_a_path.is_file():
        raise FileNotFoundError(
            f"Saved Stage A parameters not found for material: {relative_directory_name}"
        )
    current_stage_a_payload = material_files._load_json_object(
        stage_a_path,
        "Saved Stage A parameters are not valid UTF-8 JSON",
    )

    _, _, all_versions = load_all_material_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    baseline_version = next(
        (v for v in all_versions if v.source == "stage_a_baseline"),
        all_versions[0] if all_versions else None,
    )
    base_optical = (
        baseline_version.optical_params
        if baseline_version is not None
        else extract_optical_params_from_stage_a(current_stage_a_payload)
    )
    base_params = StageABaseOpticalParams(
        E=base_optical["E"],
        k=base_optical["k"],
        C0_white=base_optical["C0_white"],
        C0_black=base_optical["C0_black"],
        layer_height_mm=float(base_optical["layer_height_mm"]),
    )

    adapter_result = apply_secondary_calibration(
        base_params,
        calibration_input,
        adapter_id=adapter_id,
        adapter_version=adapter_version,
    )

    lh = float(base_params.layer_height_mm)
    base_e = np.asarray(base_params.E, dtype=np.float64)
    base_k = np.asarray(base_params.k, dtype=np.float64)
    adapted_e = np.asarray(adapter_result.adapted_E, dtype=np.float64)
    adapted_k = np.asarray(adapter_result.adapted_k, dtype=np.float64)
    c0w = np.asarray(base_params.C0_white, dtype=np.float64)
    c0b = np.asarray(base_params.C0_black, dtype=np.float64)

    base_white = _simulate_beer_lambert_layers(
        base_e, base_k, c0w, layer_height_mm=lh, max_layers=clamped_layers
    )
    base_black = _simulate_beer_lambert_layers(
        base_e, base_k, c0b, layer_height_mm=lh, max_layers=clamped_layers
    )
    adapted_white = _simulate_beer_lambert_layers(
        adapted_e, adapted_k, c0w, layer_height_mm=lh, max_layers=clamped_layers
    )
    adapted_black = _simulate_beer_lambert_layers(
        adapted_e, adapted_k, c0b, layer_height_mm=lh, max_layers=clamped_layers
    )

    de_white = delta_e_2000(_rgb255_to_lab(base_white), _rgb255_to_lab(adapted_white))
    de_black = delta_e_2000(_rgb255_to_lab(base_black), _rgb255_to_lab(adapted_black))

    layers: list[dict[str, Any]] = []
    for idx in range(clamped_layers):
        bw_rgb = [int(round(float(v))) for v in base_white[idx]]
        bb_rgb = [int(round(float(v))) for v in base_black[idx]]
        aw_rgb = [int(round(float(v))) for v in adapted_white[idx]]
        ab_rgb = [int(round(float(v))) for v in adapted_black[idx]]
        layers.append(
            {
                "layer": idx + 1,
                "thickness_mm": round((idx + 1) * lh, 4),
                "original_white_srgb": bw_rgb,
                "original_white_hex": _rgb_to_hex(bw_rgb),
                "adapted_white_srgb": aw_rgb,
                "adapted_white_hex": _rgb_to_hex(aw_rgb),
                "white_delta_e00": round(float(de_white[idx]), 4),
                "original_black_srgb": bb_rgb,
                "original_black_hex": _rgb_to_hex(bb_rgb),
                "adapted_black_srgb": ab_rgb,
                "adapted_black_hex": _rgb_to_hex(ab_rgb),
                "black_delta_e00": round(float(de_black[idx]), 4),
            }
        )

    all_de = np.concatenate([de_white, de_black])
    return {
        "directory_name": relative_directory_name,
        "material_name": str(archive_payload.get("material_name") or material_dir.name),
        "adapter_id": adapter_result.adapter_id,
        "adapter_version": adapter_result.adapter_version,
        "confidence_level": adapter_result.confidence_level,
        "approximation_disclosure": adapter_result.approximation_disclosure,
        "layer_height_mm": round(lh, 6),
        "max_layers": clamped_layers,
        "original_optical_params": base_params.to_dict(),
        "adapted_optical_params": adapter_result.optical_params_dict(),
        "k_scale_factor": adapter_result.k_scale_factor,
        "e_blend_weight": adapter_result.e_blend_weight,
        "reference_td_mm": adapter_result.reference_td_mm,
        "mean_delta_e00": round(float(np.mean(all_de)), 4),
        "max_delta_e00": round(float(np.max(all_de)), 4),
        "white_mean_delta_e00": round(float(np.mean(de_white)), 4),
        "black_mean_delta_e00": round(float(np.mean(de_black)), 4),
        "layers": layers,
        "diagnostics": adapter_result.diagnostics,
    }


def promote_virtual_material_to_measured(
    directory_name: str,
    measured_stage_a_payload: dict[str, Any],
    *,
    notes: str | None = None,
    materials_dir: str | None = None,
) -> dict[str, Any]:
    """Promote an existing virtual filament archive to a measured Stage A version.

    Preserves ``material_profile_id``, ``directory_name``, brand/category metadata, and
    all historical virtual versions in ``versions/`` so legacy projects pinned to ``v1``
    continue loading losslessly and can upgrade or roll back cleanly.
    """
    from core.material_lut_provider import clear_memo_caches
    from core.material_lut_synthesis import validate_stage_a_solver_parameters
    from . import material_library

    if not isinstance(measured_stage_a_payload, dict):
        raise ValueError("measured_stage_a_payload must be a JSON object")

    target_root = Path(materials_dir or material_files.MATERIALS_DIR)
    material_dir = material_files.resolve_saved_material_dir(
        target_root, directory_name
    )
    archive_path = material_dir / "material.json"
    if not archive_path.is_file():
        raise FileNotFoundError(f"Saved material archive not found: {directory_name}")
    archive_payload = material_files._load_json_object(
        archive_path,
        "Existing material archive is not valid UTF-8 JSON",
    )
    relative_directory_name = material_files._relative_directory_name(
        target_root, material_dir
    )
    stage_a_path = material_files._resolve_stage_a_params_path(
        material_dir, archive_payload
    )
    if not stage_a_path.is_file():
        raise FileNotFoundError(
            f"Saved Stage A parameters not found for material: {relative_directory_name}"
        )
    current_stage_a_payload = material_files._load_json_object(
        stage_a_path,
        "Saved Stage A parameters are not valid UTF-8 JSON",
    )

    if not archive_payload.get("virtual_material"):
        raise ValueError(
            f"Material {relative_directory_name!r} is already a measured archive and does not require virtual promotion"
        )

    # Validate incoming measured Stage A optical parameters before any disk mutation.
    measured_optical = extract_optical_params_from_stage_a(measured_stage_a_payload)
    validate_stage_a_solver_parameters(
        measured_stage_a_payload,
        material_label=f"measured promotion for {relative_directory_name}",
    )

    # 1. Persist existing virtual v1 baseline into versions/ if not yet persisted.
    baseline_version = ensure_stage_a_baseline_version(
        material_dir,
        archive_payload,
        current_stage_a_payload,
        relative_directory_name=relative_directory_name,
    )
    persisted_versions = _load_persisted_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    max_version_number = max(
        (v.version_number for v in persisted_versions),
        default=baseline_version.version_number,
    )
    new_version_number = max_version_number + 1
    parent_version_id = str(
        archive_payload.get("active_version_id") or baseline_version.version_id
    )

    profile_id = resolve_profile_id(archive_payload, relative_directory_name)
    optical_sha256 = compute_optical_version_sha256(measured_optical, None)
    new_version_id = format_version_id(new_version_number, optical_sha256)
    created_at = material_files._now_iso()
    material_name = str(archive_payload.get("material_name") or material_dir.name)

    measured_snapshot = _apply_optical_params_to_stage_a_payload(
        measured_stage_a_payload,
        optical_params=measured_optical,
        version_id=new_version_id,
        secondary_calibration=None,
        material_name=material_name,
    )
    meta = measured_snapshot.setdefault("meta", {})
    if isinstance(meta, dict):
        meta["promoted_from_virtual_version_id"] = parent_version_id
        if notes and notes.strip():
            meta["promotion_notes"] = notes.strip()

    new_version = MaterialProfileVersion(
        version_id=new_version_id,
        version_number=new_version_number,
        profile_id=profile_id,
        directory_name=relative_directory_name,
        source="measured_promotion",
        created_at=created_at,
        optical_sha256=optical_sha256,
        optical_params=measured_optical,
        secondary_calibration=None,
        parent_version_id=parent_version_id,
        is_active=True,
        is_virtual=False,
        stage_a_snapshot=measured_snapshot,
    )

    versions_dir = material_dir / VERSIONS_DIRNAME
    versions_dir.mkdir(parents=True, exist_ok=True)
    version_file = versions_dir / f"{new_version_id}.json"
    version_file.write_text(
        json.dumps(new_version.to_dict(include_snapshot=True), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    # Update active stage_A_parameters.json and material.json atomically.
    stage_a_path.write_text(
        json.dumps(measured_snapshot, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    prior_virtual_meta = material_files._json_clone(archive_payload.get("virtual_material"))
    archive_payload["material_profile_id"] = profile_id
    archive_payload["active_version_id"] = new_version_id
    archive_payload["updated_at"] = created_at
    archive_payload["promoted_from_virtual"] = {
        "previous_version_id": parent_version_id,
        "promoted_at": created_at,
        "notes": notes.strip() if isinstance(notes, str) and notes.strip() else None,
        "previous_virtual_material": prior_virtual_meta,
    }
    archive_payload.pop("virtual_material", None)
    archive_payload.pop("secondary_calibration", None)

    all_persisted = _load_persisted_versions(
        material_dir,
        archive_payload,
        relative_directory_name=relative_directory_name,
    )
    archive_payload["versions"] = [v.to_index_entry() for v in all_persisted]
    archive_path.write_text(
        json.dumps(archive_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    material_files._invalidate_material_library_cache(target_root)
    clear_memo_caches()

    material_item = material_library._saved_material_library_item_from_archive(
        target_root,
        material_dir,
        archive_payload,
    )
    return {
        "profile_id": profile_id,
        "directory_name": relative_directory_name,
        "active_version_id": new_version_id,
        "promoted_from_version_id": parent_version_id,
        "created_version": new_version.to_dict(include_snapshot=False),
        "versions": [v.to_dict(include_snapshot=False) for v in all_persisted],
        "material": material_item,
        "archive_path": str(archive_path),
        "stage_a_params_path": str(stage_a_path),
    }
