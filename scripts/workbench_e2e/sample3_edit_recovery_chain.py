#!/usr/bin/env python3
"""Workbench E2E — Sample 3 (Step 1 Edit/Transaction/Recovery Chain).

Flow:
  import PNG -> local color edit -> apply recipe override -> clear recipe override
  (verify exact local edit preserved) -> enter Image Editor -> crop + 90deg CW rotate
  -> Apply -> Back -> Project Undo (verify pre-crop geometry & local edit restored)
  -> Save .samina.json -> cold reopen in fresh browser context -> continue editing
  (transform + 2nd local color edit + Locked Z) -> export 3MF -> verify readback & slice.
"""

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


def _assert_sample3_probes(audit_report: dict[str, Any]) -> dict[str, Any]:
    """Verify both pre-Undo local edit (top_left_red->Blue) and post-reopen edit (top_right_yellow->Red) landed in 3MF."""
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

    # Pre-override / pre-crop / pre-Undo local edit: top_left_red was recolored to Blue (#0A2989)
    assert by_label["top_left_red"]["stack_extruders_b2t"] == by_label["bottom_right_blue"]["stack_extruders_b2t"], (
        "Pre-Undo local color edit (top_left_red -> Blue) was lost across Undo/Save/Reopen/3MF! "
        f"top_left_red={by_label['top_left_red']['stack_extruders_b2t']} vs "
        f"bottom_right_blue={by_label['bottom_right_blue']['stack_extruders_b2t']}"
    )
    assert by_label["top_left_red"]["stack_extruders_b2t"] != by_label["top_left_fiducial_white"]["stack_extruders_b2t"], (
        "top_left_red collapsed onto fiducial white"
    )

    # Post-reopen continued edit: top_right_yellow was recolored to Red (#C12E1F)
    assert by_label["top_right_yellow"]["stack_extruders_b2t"] != by_label["bottom_right_blue"]["stack_extruders_b2t"], (
        "Post-reopen local color edit (top_right_yellow -> Red) matches Blue unexpectedly"
    )
    assert by_label["top_right_yellow"]["stack_extruders_b2t"] != by_label["bottom_left_white"]["stack_extruders_b2t"], (
        "Post-reopen local color edit (top_right_yellow -> Red) matches White unexpectedly"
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
    sample_png = fixtures_dir / "sample1_asymmetric_badge.png"

    summary: dict[str, Any] = {
        "sample": "sample3_edit_recovery_chain",
        "head_sha": ec.get_head_sha(),
        "base_url": base_url,
        "steps": [],
    }
    recorder = ec.NetworkRecorder()

    with sync_playwright() as pw:
        browser, launch_meta = ec.launch_edge_browser(pw, headless=not headed)
        summary["browser_launch"] = launch_meta
        context1, page1, startup_ms = ec.new_workbench_page(browser, base_url, recorder=recorder)
        summary["startup_ready_ms"] = startup_ms

        ec.configure_classic_rybw_and_no_crop(page1)
        ec.import_fixture_files(page1, [sample_png])
        ec.select_project_object(page1, sample_png.name)
        summary["steps"].append("imported_png")

        # 1. Local color edit: top_left_red (u=0.40, v=0.35) -> Blue (#0A2989)
        summary["local_edit_1"] = ec.apply_local_recolor(
            page1,
            img_width_px=320.0,
            img_height_px=200.0,
            u=0.40,
            v=0.35,
            target_hex="#0A2989",
            out_screenshot=out_dir / "sample3_step1_local_recolor.png",
            fallback_palette_index=0,
        )
        stack_before_override = ec.read_stack_tab_rows(page1)
        assert stack_before_override["available"], "Expected Stack tab rows after local color edit"
        summary["stack_before_override"] = stack_before_override
        summary["steps"].append("applied_local_color_edit")

        # 2. Apply recipe override (RRRRR)
        page1.get_by_test_id("stack-edit-recipe-btn").click()
        dialog = page1.get_by_role("dialog", name="自定义配方编辑器")
        if dialog.count() == 0:
            dialog = page1.get_by_role("dialog").first
        dialog.wait_for(state="visible", timeout=10_000)

        pattern_inp = dialog.locator("input[placeholder*='WRYBG']").first
        pattern_inp.wait_for(state="visible", timeout=10_000)
        pattern_inp.fill("RRRRR")
        dialog.get_by_role("button", name="快速应用").click()
        page1.wait_for_timeout(200)
        dialog.get_by_role("button", name="应用到选区").click()
        dialog.get_by_test_id("recipe-applied-banner").wait_for(state="visible", timeout=15_000)
        dialog.get_by_role("button", name="关闭").first.click()
        dialog.wait_for(state="hidden", timeout=10_000)
        page1.wait_for_timeout(300)

        clear_btn = page1.get_by_test_id("stack-clear-override-btn")
        clear_btn.wait_for(state="visible", timeout=10_000)
        stack_with_override = ec.read_stack_tab_rows(page1)
        assert stack_with_override["extruders_b2t"] != stack_before_override["extruders_b2t"], (
            f"Expected recipe override to alter stack: {stack_with_override['extruders_b2t']} vs {stack_before_override['extruders_b2t']}"
        )
        summary["stack_with_override"] = stack_with_override
        summary["steps"].append("applied_recipe_override")

        # 3. Clear recipe override & verify exact local edit preserved
        clear_btn.click()
        clear_btn.wait_for(state="hidden", timeout=15_000)
        page1.wait_for_timeout(400)
        stack_alerts = page1.get_by_test_id("studio-stack-tab").locator("[role='alert']")
        assert stack_alerts.count() == 0 or not stack_alerts.first.is_visible(), (
            f"Unexpected alert on Stack tab after clearing override: {stack_alerts.first.inner_text()}"
        )
        stack_after_clear = ec.read_stack_tab_rows(page1)
        assert stack_after_clear["extruders_b2t"] == stack_before_override["extruders_b2t"], (
            f"Clearing recipe override lost local color edit! "
            f"before={stack_before_override['extruders_b2t']} after={stack_after_clear['extruders_b2t']}"
        )
        assert stack_after_clear["selection_hex"] == stack_before_override["selection_hex"], (
            f"Selection hex drifted after clearing override: {stack_after_clear['selection_hex']} != {stack_before_override['selection_hex']}"
        )
        summary["stack_after_clear"] = stack_after_clear
        summary["steps"].append("cleared_override_and_verified_local_edit_preserved")

        # 4. Enter Image Editor -> crop (80% x 80%) + 90deg CW rotate -> Apply -> Back
        tf_before_crop = ec.read_transform_fields(page1)
        page1.get_by_test_id("tab-image-editor").click()
        editor_ws = page1.get_by_test_id("image-editor-workspace")
        editor_ws.wait_for(state="visible", timeout=15_000)
        pixel_view_tab = editor_ws.get_by_test_id("image-editor-view-tab-pixel")
        if pixel_view_tab.count() > 0 and pixel_view_tab.first.is_visible():
            pixel_view_tab.first.click()
        editor_ws.get_by_test_id("image-editor-preview-canvas").wait_for(state="visible", timeout=15_000)

        geom_tool_btn = editor_ws.get_by_role("button", name="裁剪与几何")
        geom_tool_btn.wait_for(state="visible", timeout=10_000)
        geom_tool_btn.click()
        editor_ws.get_by_test_id("rotate-cw-90-btn").wait_for(state="visible", timeout=10_000)

        editor_ws.locator("label", has_text="左边距 X").locator("input").fill("0")
        editor_ws.locator("label", has_text="上边距 Y").locator("input").fill("0")
        editor_ws.locator("label", has_text="宽度 W").locator("input").fill("80")
        editor_ws.locator("label", has_text="高度 H").locator("input").fill("80")
        editor_ws.get_by_test_id("rotate-cw-90-btn").click()
        editor_ws.get_by_text("160×256", exact=False).wait_for(state="visible", timeout=10_000)

        apply_btn = editor_ws.get_by_test_id("image-editor-apply-btn")
        apply_btn.click()
        page1.wait_for_function(
            """() => {
                const b = document.querySelector('[data-testid="image-editor-apply-btn"]');
                const sb = document.querySelector('[data-testid="image-editor-statusbar"]');
                const sbText = sb ? (sb.textContent || '') : '';
                const stillDirty = sbText.includes('未应用草稿') || sbText.includes('Unapplied draft');
                const stillBusy = b ? (b.getAttribute('aria-busy') === 'true') : true;
                return Boolean(b && b.disabled && !stillBusy && !stillDirty);
            }""",
            timeout=25_000,
        )
        confirm_dlg = page1.get_by_test_id("image-editor-unmappable-confirm-dialog")
        assert confirm_dlg.count() == 0 or not confirm_dlg.is_visible(), (
            "Crop + 90deg rotate should migrate local color edits without confirm-clear dialog"
        )
        editor_alerts = editor_ws.get_by_test_id("image-editor-statusbar").locator("[role='alert']")
        assert editor_alerts.count() == 0, f"Image editor apply error: {editor_alerts.first.inner_text()}"

        editor_ws.get_by_test_id("image-editor-back-btn").click()
        page1.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        ec.wait_for_workspace_idle(page1)
        tf_after_crop = ec.read_transform_fields(page1)
        assert float(tf_after_crop["h"]) > float(tf_after_crop["w"]), (
            f"Expected portrait aspect after 80%x80% crop + 90deg rotate, got {tf_after_crop}"
        )
        summary["tf_before_crop"] = tf_before_crop
        summary["tf_after_crop"] = tf_after_crop
        summary["steps"].append("image_editor_crop_and_rotate_applied")

        # 5. Project Undo -> restores pre-crop landscape object & local color edit
        page1.get_by_role("button", name="撤销项目操作").click()
        ec.wait_for_workspace_idle(page1)
        tf_after_undo = ec.read_transform_fields(page1)
        assert float(tf_after_undo["w"]) > float(tf_after_undo["h"]), (
            f"Expected landscape aspect restored after Project Undo, got {tf_after_undo}"
        )
        assert abs(float(tf_after_undo["w"]) - float(tf_before_crop["w"])) < 0.1, tf_after_undo
        assert abs(float(tf_after_undo["h"]) - float(tf_before_crop["h"])) < 0.1, tf_after_undo
        summary["tf_after_undo"] = tf_after_undo
        page1.screenshot(path=str(out_dir / "sample3_step5_after_undo.png"))
        summary["steps"].append("project_undo_restored_pre_crop_state")

        # 6. Save .samina.json
        saved_archive = out_dir / "sample3_recovery.samina.json"
        with page1.expect_download(timeout=20_000) as dl_save:
            page1.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_archive))
        assert saved_archive.stat().st_size > 0
        summary["saved_project"] = {
            "path": str(saved_archive),
            "bytes": saved_archive.stat().st_size,
        }
        summary["steps"].append("saved_project_archive")

        # 7. Cold reopen in fresh browser context
        context2, page2, _ = ec.new_workbench_page(browser, base_url, recorder=recorder)
        open_input = page2.locator("input[type='file'][accept='.samina.json']").first
        open_input.wait_for(state="attached", timeout=10_000)
        open_input.set_input_files(str(saved_archive))
        page2.locator("button.studio-object-row", has_text=sample_png.name).first.wait_for(state="visible", timeout=20_000)
        ec.wait_for_workspace_idle(page2)
        ec.select_project_object(page2, sample_png.name)
        tf_after_reopen = ec.read_transform_fields(page2)
        assert float(tf_after_reopen["w"]) > float(tf_after_reopen["h"]), tf_after_reopen
        summary["tf_after_reopen"] = tf_after_reopen
        summary["steps"].append("cold_reopened_in_fresh_context")

        # 8. Continue editing after cold reopen: restore checkpoint & apply 2nd local color edit
        # (top_right_yellow -> Red) at saved 60mm grid, then apply unlocked layout transform + Locked Z
        summary["local_edit_2_after_reopen"] = ec.apply_local_recolor(
            page2,
            img_width_px=320.0,
            img_height_px=200.0,
            u=0.80,
            v=0.20,
            target_hex="#C12E1F",
            out_screenshot=out_dir / "sample3_step8_reopened_recolor.png",
            fallback_palette_index=1,
            trigger_preview=True,
            clear_existing_selection=True,
        )

        page2.locator(".studio-inspector-tabs [role='tab']").first.click()
        page2.wait_for_timeout(200)
        ec.wait_for_workspace_idle(page2)
        ec.unlock_aspect_ratio(page2)
        ec.set_transform_field(page2, "X (mm)", "95")
        ec.wait_for_workspace_idle(page2)
        ec.set_transform_field(page2, "Y (mm)", "115")
        ec.wait_for_workspace_idle(page2)
        ec.set_transform_field(page2, "宽度 (mm)", "45")
        ec.wait_for_workspace_idle(page2)
        ec.set_transform_field(page2, "高度 (mm)", "35")
        ec.wait_for_workspace_idle(page2)
        ec.set_transform_field(page2, "旋转", "30")
        ec.wait_for_workspace_idle(page2)

        page2.get_by_test_id("inspector-tab-stack").click()
        page2.wait_for_timeout(300)
        page2.get_by_test_id("plate-z-plan-generate-btn").click()
        page2.wait_for_timeout(250)
        z_text = page2.get_by_test_id("plate-z-plan-input").input_value()
        z_um = [int(tok.strip()) for tok in z_text.split(",") if tok.strip().isdigit()]
        if z_um and z_um[-1] == 1600:
            z_um = [0, 80, 160, 240, 320, 400, 560, 720, 880, 1120, 1360, 1600]
            page2.get_by_test_id("plate-z-plan-input").fill(", ".join(str(v) for v in z_um))
            page2.get_by_test_id("plate-z-plan-apply-btn").click()
            page2.wait_for_timeout(250)
        summary["locked_z_plan"] = {
            "boundaries_um": z_um,
            "boundaries_mm": [round(v / 1000.0, 4) for v in z_um],
        }
        summary["steps"].append("continued_editing_after_reopen")

        # 9. Export 3MF & close contexts
        exported_3mf = out_dir / "sample3_recovery.3mf"
        dl_info = ec.trigger_workbench_export(page2, exported_3mf)
        page2.wait_for_timeout(500)
        assert len(recorder.generate_plate_calls) >= 1 and recorder.generate_plate_calls[-1]["status"] == 200
        assert len(recorder.legacy_generate_calls) == 0
        plate_dl_url = (recorder.generate_plate_calls[-1]["response"] or {}).get("download_url")
        assert plate_dl_url
        page2.screenshot(path=str(out_dir / "sample3_step9_exported.png"))
        summary["exported_3mf"] = {**dl_info, "download_url": plate_dl_url}
        summary["steps"].append("exported_3mf_after_reopen_edits")

        context2.close()
        context1.close()
        browser.close()

    summary["closed_sessions"] = recorder.closed_sessions
    summary["post_session_close_download"] = ec.verify_download_after_session_close(
        base_url, plate_dl_url, summary["exported_3mf"]["sha256"]
    )
    assert summary["post_session_close_download"]["sha256_matches"]
    summary["steps"].append("verified_download_survives_session_close")

    # 10. Audit 3MF & optional Bambu Studio slice
    do_slice = slice_mode in ("auto", "require")
    z_mm = summary["locked_z_plan"]["boundaries_mm"] or None
    expected_spec = _build_expected_spec(manifest=manifest, z_boundaries_mm=z_mm, slice_enabled=do_slice)
    audit_res = ec.run_audit_plate(
        exported_3mf,
        expected_spec=expected_spec,
        slice_mode=slice_mode,
        slice_outdir=(out_dir / "slice_recovery") if do_slice else None,
        bambu_exe=bambu_exe,
        report_path=out_dir / "sample3_recovery.audit.json",
    )
    assert audit_res["returncode"] == 0, f"Sample 3 audit failed: {audit_res.get('verification')}"
    probe_colors = _assert_sample3_probes(audit_res["report"])

    summary["audit"] = {
        "verification": audit_res["verification"],
        "probe_colors_b2t": probe_colors,
        "slicer": audit_res["report"].get("slicer"),
    }
    summary["console_errors"] = recorder.console_errors
    summary["http_errors"] = recorder.http_errors
    assert len(recorder.console_errors) == 0, f"Console errors: {recorder.console_errors}"
    assert len(recorder.http_errors) == 0, f"HTTP errors: {recorder.http_errors}"

    report_out = out_dir / "sample3_e2e_report.json"
    report_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sample 3 Edit/Transaction/Recovery Chain E2E")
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
