#!/usr/bin/env python3
"""Workbench E2E — Sample 1 (Single PNG: Auto-Z vs Locked-Z, stale download invalidation, TTL, 3MF audit & slice)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from scripts.workbench_e2e import common as ec
from scripts.workbench_e2e.fixtures import generate_fixtures


def _build_expected_spec(
    *,
    manifest: dict[str, Any],
    z_boundaries_mm: list[float] | None,
    slice_enabled: bool,
) -> dict[str, Any]:
    sample1_meta = manifest["fixtures"]["sample1_png"]
    probes = [
        {
            "label": reg["label"],
            "u": reg["probe_uv_img"][0],
            "v": reg["probe_uv_img"][1],
            "image_y_down": True,
        }
        for reg in sample1_meta["regions"]
    ]
    obj_spec: dict[str, Any] = {
        "index": 0,
        "name_contains": "sample1_asymmetric_badge",
        "world_center_xy": [95.0, 115.0],
        "rotation_deg": 30.0,
        "scaled_unrotated_size_xy": [45.0, 35.0],
        "xy_tol_mm": 0.35,
        "size_tol_mm": 0.35,
        "rot_tol_deg": 0.6,
        "region_probes": probes,
    }
    if z_boundaries_mm is not None:
        obj_spec["z_min_mm"] = z_boundaries_mm[0]
        obj_spec["z_max_mm"] = z_boundaries_mm[-1]

    spec: dict[str, Any] = {
        "object_count": 1,
        "objects": [obj_spec],
        "project_settings": {
            "printer_model": "Bambu Lab H2D",
            "print_settings_id": "0.08mm Extra Fine @BBL H2D",
            "min_filament_slots": 4,
        },
        "layer_config_ranges_count": 1,
    }
    if z_boundaries_mm is not None:
        spec["plate_z_plan_mm"] = z_boundaries_mm
    if slice_enabled:
        slicer_spec: dict[str, Any] = {"return_code": 0}
        if z_boundaries_mm is not None:
            slicer_spec["max_z_height_mm"] = z_boundaries_mm[-1]
            slicer_spec["total_layer_number"] = len(z_boundaries_mm) - 1
            slicer_spec["z_heights_mm"] = z_boundaries_mm[1:]
        spec["slicer"] = slicer_spec
    return spec


def _assert_sample1_probes(audit_report: dict[str, Any]) -> dict[str, Any]:
    """Verify the 5 asymmetric Sample 1 regions have clean non-void stacks & distinct colors."""
    obj = audit_report["audit"]["build_objects"][0]
    by_label = {p["label"]: p for p in obj["region_probes"]}
    assert set(by_label.keys()) >= {
        "top_left_red",
        "top_left_fiducial_white",
        "top_right_yellow",
        "bottom_right_blue",
        "bottom_left_white",
    }, f"Missing expected probes: {list(by_label.keys())}"

    for label, pr in by_label.items():
        assert pr["void_slices"] == 0, f"{label} has void slices: {pr}"
        assert pr["overlap_slices"] == 0, f"{label} has overlap slices: {pr}"

    assert by_label["top_left_red"]["stack_extruders_b2t"] != by_label["top_left_fiducial_white"]["stack_extruders_b2t"], (
        "top_left_red and top_left_fiducial_white collapsed to identical stack"
    )
    assert by_label["top_right_yellow"]["stack_extruders_b2t"] != by_label["bottom_right_blue"]["stack_extruders_b2t"], (
        "top_right_yellow and bottom_right_blue collapsed to identical stack"
    )
    return {label: pr["stack_colors_b2t"] for label, pr in by_label.items()}


def run_sample(
    base_url: str,
    fixtures_dir: Path,
    out_dir: Path,
    *,
    slice_mode: str = "auto",
    bambu_exe: str | None = None,
    headed: bool = False,
) -> dict[str, Any]:
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    fixtures_dir = Path(fixtures_dir).resolve()
    manifest_path = fixtures_dir / "manifest.json"
    if not manifest_path.is_file():
        manifest = generate_fixtures(fixtures_dir)
    else:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    sample1_png = fixtures_dir / "sample1_asymmetric_badge.png"

    summary: dict[str, Any] = {
        "sample": "sample1_single_object_auto_vs_locked_z",
        "head_sha": ec.get_head_sha(),
        "base_url": base_url,
        "steps": [],
    }
    recorder = ec.NetworkRecorder()

    with sync_playwright() as pw:
        browser, launch_meta = ec.launch_edge_browser(pw, headless=not headed)
        summary["browser_launch"] = launch_meta
        context, page, startup_ms = ec.new_workbench_page(browser, base_url, recorder=recorder)
        summary["startup_ready_ms"] = startup_ms

        ec.configure_classic_rybw_and_no_crop(page)
        ec.import_fixture_files(page, [sample1_png])
        ec.select_project_object(page, sample1_png.name)
        summary["steps"].append("imported_sample1")

        ec.unlock_aspect_ratio(page)
        ec.set_transform_field(page, "X (mm)", "95")
        ec.set_transform_field(page, "Y (mm)", "115")
        ec.set_transform_field(page, "宽度 (mm)", "45")
        ec.set_transform_field(page, "高度 (mm)", "35")
        ec.set_transform_field(page, "旋转", "30")
        summary["configured_transform"] = ec.read_transform_fields(page)
        summary["steps"].append("configured_transform")

        page.get_by_test_id("inspector-tab-stack").click()
        page.wait_for_timeout(200)
        z_status_auto = page.get_by_test_id("plate-z-plan-status").inner_text()
        assert "自动" in z_status_auto or "Automatic" in z_status_auto, f"Expected Auto Z status, got: {z_status_auto}"
        summary["auto_z_status_text"] = z_status_auto

        btn_before_auto = ec.read_output_button_state(page)
        assert btn_before_auto["is_generate_mode"], f"Expected generate button before export, got: {btn_before_auto}"

        auto_3mf = out_dir / "sample1_auto_z.3mf"
        auto_dl = ec.trigger_workbench_export(page, auto_3mf)
        page.wait_for_timeout(400)
        assert len(recorder.generate_plate_calls) == 1, (
            f"Expected 1 generate-plate call in Auto-Z single-object mode, got {len(recorder.generate_plate_calls)}"
        )
        assert recorder.generate_plate_calls[-1]["status"] == 200
        assert len(recorder.legacy_generate_calls) == 0, (
            f"Single-object Auto-Z must NOT bypass generate-plate via /api/convert/generate! calls={recorder.legacy_generate_calls}"
        )
        auto_z_dl_url = (recorder.generate_plate_calls[-1]["response"] or {}).get("download_url")
        assert auto_z_dl_url, "Missing download_url from Auto-Z generate-plate response"

        btn_after_auto = ec.read_output_button_state(page)
        assert not btn_after_auto["is_generate_mode"], (
            f"Expected ready-to-download/open state after Auto-Z export, got: {btn_after_auto}"
        )
        summary["auto_z_export"] = {
            **auto_dl,
            "download_url": auto_z_dl_url,
            "button_before": btn_before_auto,
            "button_after": btn_after_auto,
        }
        page.screenshot(path=str(out_dir / "sample1_auto_z_exported.png"))
        summary["steps"].append("auto_z_exported_via_generate_plate")

        page.get_by_test_id("plate-z-plan-generate-btn").click()
        page.wait_for_timeout(250)
        generated_z_text = page.get_by_test_id("plate-z-plan-input").input_value()
        generated_um = [int(tok.strip()) for tok in generated_z_text.split(",") if tok.strip().isdigit()]
        if generated_um and generated_um[-1] == 1600:
            custom_locked_um = [0, 80, 160, 240, 320, 400, 560, 720, 880, 1120, 1360, 1600]
            page.get_by_test_id("plate-z-plan-input").fill(", ".join(str(v) for v in custom_locked_um))
            page.get_by_test_id("plate-z-plan-apply-btn").click()
            page.wait_for_timeout(250)
        else:
            custom_locked_um = generated_um

        z_err = page.get_by_test_id("plate-z-plan-error")
        assert z_err.count() == 0 or not z_err.is_visible(), f"Unexpected Z plan error: {z_err.inner_text()}"
        z_status_locked = page.get_by_test_id("plate-z-plan-status").inner_text()
        assert "已锁定" in z_status_locked or "Locked" in z_status_locked, f"Expected Locked Z status, got: {z_status_locked}"

        btn_after_lock = ec.read_output_button_state(page)
        assert btn_after_lock["is_generate_mode"], (
            f"Expected stale Auto-Z download to invalidate button back to Generate mode, got: {btn_after_lock}"
        )
        summary["locked_z_plan"] = {
            "boundaries_um": custom_locked_um,
            "boundaries_mm": [round(v / 1000.0, 4) for v in custom_locked_um],
            "status_text": z_status_locked,
            "button_after_lock": btn_after_lock,
        }
        summary["steps"].append("locked_z_and_verified_stale_invalidation")

        locked_3mf = out_dir / "sample1_locked_z.3mf"
        locked_dl = ec.trigger_workbench_export(page, locked_3mf)
        page.wait_for_timeout(400)
        assert len(recorder.generate_plate_calls) == 2, (
            f"Expected 2nd generate-plate call after Locked Z, got {len(recorder.generate_plate_calls)}"
        )
        assert recorder.generate_plate_calls[-1]["status"] == 200
        assert len(recorder.legacy_generate_calls) == 0
        locked_z_dl_url = (recorder.generate_plate_calls[-1]["response"] or {}).get("download_url")
        assert locked_z_dl_url and locked_z_dl_url != auto_z_dl_url

        saved_project_path = out_dir / "sample1_project.samina.json"
        with page.expect_download(timeout=20_000) as dl_save:
            page.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_project_path))
        page.screenshot(path=str(out_dir / "sample1_locked_z_exported.png"))
        summary["locked_z_export"] = {
            **locked_dl,
            "download_url": locked_z_dl_url,
            "saved_project_path": str(saved_project_path),
            "saved_project_bytes": saved_project_path.stat().st_size,
        }
        summary["steps"].append("locked_z_exported_and_project_saved")

        context.close()
        browser.close()

    summary["closed_sessions"] = recorder.closed_sessions
    summary["post_session_close_auto_z"] = ec.verify_download_after_session_close(
        base_url, auto_z_dl_url, summary["auto_z_export"]["sha256"]
    )
    summary["post_session_close_locked_z"] = ec.verify_download_after_session_close(
        base_url, locked_z_dl_url, summary["locked_z_export"]["sha256"]
    )
    assert summary["post_session_close_auto_z"]["sha256_matches"]
    assert summary["post_session_close_locked_z"]["sha256_matches"]
    summary["steps"].append("verified_downloads_survive_session_close")

    do_slice = slice_mode in ("auto", "require")
    auto_spec = _build_expected_spec(manifest=manifest, z_boundaries_mm=None, slice_enabled=do_slice)
    auto_audit = ec.run_audit_plate(
        auto_3mf,
        expected_spec=auto_spec,
        slice_mode=slice_mode,
        slice_outdir=(out_dir / "slice_auto_z") if do_slice else None,
        bambu_exe=bambu_exe,
        report_path=out_dir / "sample1_auto_z.audit.json",
    )
    assert auto_audit["returncode"] == 0, f"Auto-Z audit failed: {auto_audit.get('verification')}"
    auto_probe_colors = _assert_sample1_probes(auto_audit["report"])

    locked_z_mm = summary["locked_z_plan"]["boundaries_mm"]
    locked_spec = _build_expected_spec(manifest=manifest, z_boundaries_mm=locked_z_mm, slice_enabled=do_slice)
    locked_audit = ec.run_audit_plate(
        locked_3mf,
        expected_spec=locked_spec,
        slice_mode=slice_mode,
        slice_outdir=(out_dir / "slice_locked_z") if do_slice else None,
        bambu_exe=bambu_exe,
        report_path=out_dir / "sample1_locked_z.audit.json",
    )
    assert locked_audit["returncode"] == 0, f"Locked-Z audit failed: {locked_audit.get('verification')}"
    locked_probe_colors = _assert_sample1_probes(locked_audit["report"])

    summary["audits"] = {
        "auto_z": {
            "verification": auto_audit["verification"],
            "probe_colors_b2t": auto_probe_colors,
            "slicer": auto_audit["report"].get("slicer"),
        },
        "locked_z": {
            "verification": locked_audit["verification"],
            "probe_colors_b2t": locked_probe_colors,
            "slicer": locked_audit["report"].get("slicer"),
        },
    }
    summary["console_errors"] = recorder.console_errors
    summary["http_errors"] = recorder.http_errors
    assert len(recorder.console_errors) == 0, f"Console errors: {recorder.console_errors}"
    assert len(recorder.http_errors) == 0, f"HTTP errors: {recorder.http_errors}"

    report_out = out_dir / "sample1_e2e_report.json"
    report_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sample 1 Single-Object Auto-Z vs Locked-Z E2E")
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--fixtures-dir", required=True)
    parser.add_argument("--out-dir", required=True)
    slice_grp = parser.add_mutually_exclusive_group()
    slice_grp.add_argument("--slice", action="store_true", help="Slice with Bambu Studio if installed (skip gracefully if missing)")
    slice_grp.add_argument("--no-slice", action="store_true", help="Skip Bambu Studio CLI slicing")
    parser.add_argument("--require-slice", action="store_true", help="Fail if Bambu Studio CLI is missing")
    parser.add_argument("--bambu-exe", default="", help="Optional Bambu Studio CLI path")
    parser.add_argument("--headed", action="store_true", help="Run browser non-headless")
    args = parser.parse_args(argv)

    if args.no_slice and args.require_slice:
        raise SystemExit("--no-slice and --require-slice cannot be combined")
    slice_mode = "require" if args.require_slice else ("none" if args.no_slice else "auto")

    summary = run_sample(
        args.base_url,
        Path(args.fixtures_dir),
        Path(args.out_dir),
        slice_mode=slice_mode,
        bambu_exe=args.bambu_exe or None,
        headed=args.headed,
    )
    print(json.dumps({"ok": True, "sample": summary["sample"], "steps": summary["steps"]}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
