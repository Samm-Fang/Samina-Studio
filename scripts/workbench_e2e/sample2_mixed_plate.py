#!/usr/bin/env python3
"""Workbench E2E — Sample 2 (Mixed PNG + SVG + Pending + Local Recolor + Undo/Redo + Stack UI Parity + Cold Reopen)."""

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
    z_boundaries_mm: list[float],
    slice_enabled: bool,
) -> dict[str, Any]:
    s2_png = manifest["fixtures"]["sample2_png"]
    s2_svg = manifest["fixtures"]["sample2_svg"]

    png_probes = [
        {
            "label": reg["label"],
            "u": reg["probe_uv_img"][0],
            "v": reg["probe_uv_img"][1],
            "image_y_down": True,
        }
        for reg in s2_png["regions"]
    ]
    svg_probes = [
        {
            "label": reg["label"],
            "u": reg["probe_uv_img"][0],
            "v": reg["probe_uv_img"][1],
            "image_y_down": True,
        }
        for reg in s2_svg["regions"]
    ]

    spec: dict[str, Any] = {
        "object_count": 2,
        "plate_z_plan_mm": z_boundaries_mm,
        "layer_config_ranges_count": 2,
        "project_settings": {
            "printer_model": "Bambu Lab H2D",
            "print_settings_id": "0.08mm Extra Fine @BBL H2D",
            "min_filament_slots": 4,
        },
        "objects": [
            {
                "name_contains": "sample2_mixed_raster",
                "world_center_xy": [75.0, 110.0],
                "rotation_deg": 25.0,
                "scaled_unrotated_size_xy": [50.0, 36.0],
                "z_min_mm": z_boundaries_mm[0],
                "z_max_mm": z_boundaries_mm[-1],
                "xy_tol_mm": 0.35,
                "size_tol_mm": 0.35,
                "rot_tol_deg": 0.6,
                "region_probes": png_probes,
            },
            {
                "name_contains": "sample2_mixed_vector",
                "world_center_xy": [170.0, 110.0],
                "rotation_deg": 15.0,
                "scaled_unrotated_size_xy": [48.0, 32.0],
                "z_min_mm": z_boundaries_mm[0],
                "z_max_mm": z_boundaries_mm[-1],
                "xy_tol_mm": 0.35,
                "size_tol_mm": 0.35,
                "rot_tol_deg": 0.6,
                "region_probes": svg_probes,
            },
        ],
    }
    if slice_enabled:
        spec["slicer"] = {
            "return_code": 0,
            "total_layer_number": len(z_boundaries_mm) - 1,
            "max_z_height_mm": z_boundaries_mm[-1],
            "z_heights_mm": z_boundaries_mm[1:],
            "min_filament_changes": 1,
        }
    return spec


def _verify_mixed_plate_semantics(
    audit_report: dict[str, Any],
    ui_stack: dict[str, Any],
) -> dict[str, Any]:
    """Check shared slot deduplication, cutout voids, pending exclusion, and UI-to-3MF stack alignment."""
    audit = audit_report["audit"]
    names = [o["name"] for o in audit["build_objects"]]
    assert not any("sample1_asymmetric_badge" in n for n in names), f"Pending object leaked into 3MF: {names}"

    slots = audit["project_settings"]["filament_slots"]
    sig_counts: dict[tuple[Any, ...], int] = {}
    for s in slots:
        sig = (
            (s["color"] or "").upper(),
            s["type"],
            s["vendor"],
            s["preset"],
        )
        sig_counts[sig] = sig_counts.get(sig, 0) + 1
    duplicates = {str(k): v for k, v in sig_counts.items() if v > 1}
    assert not duplicates, f"Duplicate shared filament slots detected across PNG+SVG: {duplicates}"

    png_obj = next(o for o in audit["build_objects"] if "sample2_mixed_raster" in o["name"])
    svg_obj = next(o for o in audit["build_objects"] if "sample2_mixed_vector" in o["name"])
    png_probes = {p["label"]: p for p in png_obj["region_probes"]}
    svg_probes = {p["label"]: p for p in svg_obj["region_probes"]}

    assert png_probes["bottom_right_void"]["void_slices"] == len(png_probes["bottom_right_void"]["slices"]), (
        f"PNG transparent cutout was filled! {png_probes['bottom_right_void']}"
    )
    assert svg_probes["top_left_void"]["void_slices"] == len(svg_probes["top_left_void"]["slices"]), (
        f"SVG open notch was filled! {svg_probes['top_left_void']}"
    )
    for solid_label in ("top_left_red", "top_right_yellow", "bottom_left_blue", "bottom_middle_white"):
        assert png_probes[solid_label]["void_slices"] == 0, f"PNG {solid_label} unexpected voids"
    for solid_label in ("top_right_blue", "bottom_left_yellow", "bottom_middle_red", "bottom_right_white"):
        assert svg_probes[solid_label]["void_slices"] == 0, f"SVG {solid_label} unexpected voids"

    recolored_probe = png_probes["bottom_left_blue"]
    stack_alignment: dict[str, Any] = {
        "ui_available": ui_stack.get("available", False),
        "ui_extruders_b2t": ui_stack.get("extruders_b2t"),
        "threemf_extruders_b2t": recolored_probe["stack_extruders_b2t"],
        "threemf_colors_b2t": recolored_probe["stack_colors_b2t"],
        "threemf_names_b2t": recolored_probe["stack_names_b2t"],
    }
    if ui_stack.get("available") and all(e is not None for e in ui_stack["extruders_b2t"]):
        assert len(ui_stack["extruders_b2t"]) == len(recolored_probe["stack_extruders_b2t"]), (
            f"Stack slice count mismatch UI={len(ui_stack['extruders_b2t'])} vs 3MF={len(recolored_probe['stack_extruders_b2t'])}"
        )
        assert ui_stack["extruders_b2t"] == recolored_probe["stack_extruders_b2t"], (
            f"Stack-to-3MF extruder sequence mismatch: UI={ui_stack['extruders_b2t']} vs 3MF={recolored_probe['stack_extruders_b2t']}"
        )
        stack_alignment["exact_match"] = True
    else:
        stack_alignment["exact_match"] = False

    return {
        "filament_slot_count": len(slots),
        "duplicate_slots": duplicates,
        "stack_alignment": stack_alignment,
    }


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

    sample2_png = fixtures_dir / "sample2_mixed_raster.png"
    sample2_svg = fixtures_dir / "sample2_mixed_vector.svg"
    pending_png = fixtures_dir / "sample1_asymmetric_badge.png"

    summary: dict[str, Any] = {
        "sample": "sample2_mixed_png_svg_full_lifecycle",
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
        ec.import_fixture_files(page, [sample2_png, sample2_svg, pending_png])
        summary["steps"].append("imported_3_objects")

        ec.select_project_object(page, pending_png.name)
        page.get_by_role("button", name="移出盘").click()
        page.wait_for_timeout(300)
        on_plate_rows = page.locator(".studio-object-section > .studio-object-list button.studio-object-row")
        assert on_plate_rows.count() == 2, f"Expected 2 on-plate objects, got {on_plate_rows.count()}"
        pending_summary_text = page.locator(".studio-pending-section summary").inner_text()
        assert "1" in pending_summary_text, f"Expected 1 pending object, got {pending_summary_text!r}"
        summary["steps"].append("moved_3rd_object_to_pending")

        ec.select_project_object(page, sample2_png.name)
        ec.unlock_aspect_ratio(page)
        ec.set_transform_field(page, "X (mm)", "75")
        ec.set_transform_field(page, "Y (mm)", "110")
        ec.set_transform_field(page, "宽度 (mm)", "50")
        ec.set_transform_field(page, "高度 (mm)", "36")
        ec.set_transform_field(page, "旋转", "25")

        ec.select_project_object(page, sample2_svg.name)
        ec.unlock_aspect_ratio(page)
        ec.set_transform_field(page, "X (mm)", "170")
        ec.set_transform_field(page, "Y (mm)", "110")
        ec.set_transform_field(page, "宽度 (mm)", "48")
        ec.set_transform_field(page, "高度 (mm)", "32")
        ec.set_transform_field(page, "旋转", "45")
        ec.set_transform_field(page, "旋转", "15")

        page.get_by_role("button", name="撤销项目操作").click()
        page.wait_for_timeout(300)
        rot_after_undo = ec.read_transform_fields(page)["rot"]
        assert abs(float(rot_after_undo) - 45.0) < 0.01, f"Expected Undo rot=45, got {rot_after_undo}"
        page.get_by_role("button", name="重做项目操作").click()
        page.wait_for_timeout(300)
        rot_after_redo = ec.read_transform_fields(page)["rot"]
        assert abs(float(rot_after_redo) - 15.0) < 0.01, f"Expected Redo rot=15, got {rot_after_redo}"
        summary["undo_redo"] = {"rot_after_undo": rot_after_undo, "rot_after_redo": rot_after_redo}
        summary["steps"].append("configured_transforms_and_verified_undo_redo")

        ec.select_project_object(page, sample2_png.name)
        summary["local_recolor"] = ec.apply_local_recolor(
            page,
            img_width_px=300.0,
            img_height_px=180.0,
            u=0.18,
            v=0.80,
            target_hex="#FFD400",
            out_screenshot=out_dir / "sample2_recolor_overlay.png",
        )
        summary["steps"].append("applied_local_recolor")

        page.get_by_test_id("inspector-tab-stack").click()
        page.wait_for_timeout(300)
        page.get_by_test_id("plate-z-plan-generate-btn").click()
        page.wait_for_timeout(250)
        z_text = page.get_by_test_id("plate-z-plan-input").input_value()
        z_um = [int(tok.strip()) for tok in z_text.split(",") if tok.strip().isdigit()]
        if z_um and z_um[-1] == 1600:
            z_um = [0, 80, 160, 240, 320, 400, 560, 720, 880, 1120, 1360, 1600]
            page.get_by_test_id("plate-z-plan-input").fill(", ".join(str(v) for v in z_um))
            page.get_by_test_id("plate-z-plan-apply-btn").click()
            page.wait_for_timeout(300)

        z_input_before = page.get_by_test_id("plate-z-plan-input").input_value()
        z_status_before = page.get_by_test_id("plate-z-plan-status").inner_text()
        assert "已锁定" in z_status_before or "Locked" in z_status_before

        ui_stack_before_save = ec.read_stack_tab_rows(page)
        assert ui_stack_before_save["available"], "Expected Stack tab rows to be available for recolored PNG region"
        summary["z_plan_before_save"] = {
            "boundaries_um": z_um,
            "boundaries_mm": [round(v / 1000.0, 4) for v in z_um],
            "input": z_input_before,
            "status": z_status_before,
        }
        summary["ui_stack_before_save"] = ui_stack_before_save
        page.screenshot(path=str(out_dir / "sample2_before_save.png"))
        summary["steps"].append("locked_z_plan_and_captured_stack")

        saved_archive = out_dir / "sample2_mixed.samina.json"
        with page.expect_download(timeout=20_000) as dl_save:
            page.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_archive))
        summary["saved_project"] = {
            "path": str(saved_archive),
            "bytes": saved_archive.stat().st_size,
        }
        summary["steps"].append("saved_project_archive")

        context2, page2, _ = ec.new_workbench_page(browser, base_url, recorder=recorder)
        open_input = page2.locator("input[type='file'][accept='.samina.json']").first
        open_input.wait_for(state="attached", timeout=10_000)
        open_input.set_input_files(str(saved_archive))
        page2.locator("button.studio-object-row", has_text=sample2_png.name).first.wait_for(state="visible", timeout=20_000)
        page2.locator("button.studio-object-row", has_text=sample2_svg.name).first.wait_for(state="visible", timeout=20_000)
        ec.wait_for_workspace_idle(page2)

        on_plate_after = page2.locator(".studio-object-section > .studio-object-list button.studio-object-row").count()
        pending_text_after = page2.locator(".studio-pending-section summary").inner_text()
        assert on_plate_after == 2, f"Expected 2 placed after reopen, got {on_plate_after}"
        assert "1" in pending_text_after, f"Expected 1 pending after reopen, got {pending_text_after!r}"

        ec.select_project_object(page2, sample2_png.name)
        tf_png = ec.read_transform_fields(page2)
        ec.select_project_object(page2, sample2_svg.name)
        tf_svg = ec.read_transform_fields(page2)
        assert abs(float(tf_png["x"]) - 75.0) < 0.05 and abs(float(tf_png["w"]) - 50.0) < 0.05 and abs(float(tf_png["h"]) - 36.0) < 0.05 and abs(float(tf_png["rot"]) - 25.0) < 0.05, tf_png
        assert abs(float(tf_svg["x"]) - 170.0) < 0.05 and abs(float(tf_svg["w"]) - 48.0) < 0.05 and abs(float(tf_svg["h"]) - 32.0) < 0.05 and abs(float(tf_svg["rot"]) - 15.0) < 0.05, tf_svg

        page2.get_by_test_id("inspector-tab-stack").click()
        page2.wait_for_timeout(300)
        z_input_after = page2.get_by_test_id("plate-z-plan-input").input_value()
        z_status_after = page2.get_by_test_id("plate-z-plan-status").inner_text()
        assert z_input_after == z_input_before, f"Z plan input mismatch after reopen: {z_input_after!r} != {z_input_before!r}"
        summary["restored_after_reopen"] = {
            "on_plate_count": on_plate_after,
            "pending_summary": pending_text_after,
            "png_transform": tf_png,
            "svg_transform": tf_svg,
            "z_input": z_input_after,
            "z_status": z_status_after,
        }
        page2.screenshot(path=str(out_dir / "sample2_after_reopen.png"))
        summary["steps"].append("cold_reopened_and_verified_state")

        exported_3mf = out_dir / "sample2_mixed.3mf"
        dl_info = ec.trigger_workbench_export(page2, exported_3mf)
        page2.wait_for_timeout(500)
        assert len(recorder.generate_plate_calls) >= 1 and recorder.generate_plate_calls[-1]["status"] == 200
        assert len(recorder.legacy_generate_calls) == 0
        plate_dl_url = (recorder.generate_plate_calls[-1]["response"] or {}).get("download_url")
        assert plate_dl_url
        page2.screenshot(path=str(out_dir / "sample2_after_export.png"))
        summary["exported_3mf"] = {**dl_info, "download_url": plate_dl_url}
        summary["steps"].append("exported_mixed_plate_3mf")

        context2.close()
        context.close()
        browser.close()

    summary["closed_sessions"] = recorder.closed_sessions
    summary["post_session_close_download"] = ec.verify_download_after_session_close(
        base_url, plate_dl_url, summary["exported_3mf"]["sha256"]
    )
    assert summary["post_session_close_download"]["sha256_matches"]
    summary["steps"].append("verified_download_survives_session_close")

    do_slice = slice_mode in ("auto", "require")
    z_mm = summary["z_plan_before_save"]["boundaries_mm"]
    expected_spec = _build_expected_spec(manifest=manifest, z_boundaries_mm=z_mm, slice_enabled=do_slice)
    audit_res = ec.run_audit_plate(
        exported_3mf,
        expected_spec=expected_spec,
        slice_mode=slice_mode,
        slice_outdir=(out_dir / "slice_mixed") if do_slice else None,
        bambu_exe=bambu_exe,
        report_path=out_dir / "sample2_mixed.audit.json",
    )
    assert audit_res["returncode"] == 0, f"Sample 2 audit failed: {audit_res.get('verification')}"
    semantics = _verify_mixed_plate_semantics(audit_res["report"], summary["ui_stack_before_save"])

    summary["audit"] = {
        "verification": audit_res["verification"],
        "semantics": semantics,
        "slicer": audit_res["report"].get("slicer"),
    }
    summary["console_errors"] = recorder.console_errors
    summary["http_errors"] = recorder.http_errors
    assert len(recorder.console_errors) == 0, f"Console errors: {recorder.console_errors}"
    assert len(recorder.http_errors) == 0, f"HTTP errors: {recorder.http_errors}"

    report_out = out_dir / "sample2_e2e_report.json"
    report_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sample 2 Mixed PNG+SVG Full-Lifecycle E2E")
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
