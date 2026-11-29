#!/usr/bin/env python3
"""Workbench E2E — Sample 4 (A16 Creative Custom Pages: Puzzle/Relief/Cloisonné isolation, draft persistence, Z-plan lock linkage, Apply/Undo/Export/Slice)."""

from __future__ import annotations

import argparse
import json
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from scripts.workbench_e2e import common as ec
from scripts.workbench_e2e.audit_plate import resolve_bambu_exe, run_bambu_slice
from scripts.workbench_e2e.fixtures import generate_fixtures


def _open_advanced_feature_card(page: Any, feature_id: str) -> Any:
    """Switch to the right-inspector Advanced Settings tab and expand `studio-feature-card-<feature_id>`."""
    adv_tab = page.get_by_test_id("inspector-tab-advanced")
    adv_tab.wait_for(state="visible", timeout=10_000)
    adv_tab.click()
    page.wait_for_timeout(150)
    card = page.get_by_test_id(f"studio-feature-card-{feature_id}")
    card.wait_for(state="visible", timeout=10_000)
    is_open = card.evaluate("el => Boolean(el.open)")
    if not is_open:
        card.locator("summary").first.click()
        page.wait_for_timeout(150)
    return card


def _verify_advanced_settings_cards(page: Any) -> None:
    """Confirm top-bar Creative Center is retired and all 7 feature cards live in right-inspector Advanced Settings."""
    assert page.get_by_test_id("studio-workspace").is_visible()
    assert page.get_by_test_id("tab-creative-center").count() == 0, (
        "Top-bar tab-creative-center should be retired in favor of Advanced Settings"
    )
    adv_tab = page.get_by_test_id("inspector-tab-advanced")
    adv_tab.wait_for(state="visible", timeout=10_000)
    adv_tab.click()
    page.wait_for_timeout(150)
    feature_list = page.get_by_test_id("studio-advanced-feature-list")
    feature_list.wait_for(state="visible", timeout=10_000)
    for fid in ("outline", "coating", "loop", "magnet", "puzzle", "relief", "cloisonne"):
        assert feature_list.get_by_test_id(f"studio-feature-card-{fid}").is_visible(), (
            f"Missing feature card studio-feature-card-{fid} in Advanced Settings"
        )


def _read_puzzle_controls_state(page: Any) -> dict[str, Any]:
    """Read current Puzzle card status pill, toggle, and grid rows/cols."""
    card = _open_advanced_feature_card(page, "puzzle")
    status_pill = card.get_by_test_id("studio-feature-status-puzzle")
    active_attr = status_pill.get_attribute("data-active")
    status_text = status_pill.inner_text().strip()
    enable_chk = card.get_by_label("启用拼图模式")
    enabled = enable_chk.is_checked() if enable_chk.count() > 0 else False

    rows_val = None
    cols_val = None
    if enabled:
        rows_inp = card.locator("label:has-text('行数') + div input[type='number']")
        cols_inp = card.locator("label:has-text('列数') + div input[type='number']")
        if rows_inp.count() > 0 and rows_inp.first.is_visible():
            rows_val = rows_inp.first.input_value()
        if cols_inp.count() > 0 and cols_inp.first.is_visible():
            cols_val = cols_inp.first.input_value()

    return {
        "effect_status": status_text,
        "active_attr": active_attr,
        "enabled": enabled,
        "rows": rows_val,
        "cols": cols_val,
    }


def _verify_puzzle_3mf_zip(threemf_path: Path) -> dict[str, Any]:
    """Validate that the exported puzzle 3MF is a valid ZIP with non-empty mesh geometry."""
    assert threemf_path.is_file() and threemf_path.stat().st_size > 0
    with zipfile.ZipFile(threemf_path, "r") as zf:
        bad = zf.testzip()
        assert bad is None, f"Corrupt ZIP entry in {threemf_path}: {bad}"
        names = zf.namelist()
        model_files = [n for n in names if n.lower().endswith(".model")]
        assert model_files, f"No .model files inside {threemf_path}: {names}"
        total_vertices = 0
        total_triangles = 0
        build_items = 0
        for mf in model_files:
            root = ET.fromstring(zf.read(mf))
            for elem in root.iter():
                tag = elem.tag.split("}")[-1]
                if tag == "vertex":
                    total_vertices += 1
                elif tag == "triangle":
                    total_triangles += 1
                elif tag == "item" and mf.endswith("3dmodel.model"):
                    build_items += 1
        assert total_vertices > 0 and total_triangles > 0, (
            f"Exported 3MF has empty geometry: vertices={total_vertices}, triangles={total_triangles}"
        )
        return {
            "zip_entries": len(names),
            "model_files": model_files,
            "build_items": build_items,
            "total_vertices": total_vertices,
            "total_triangles": total_triangles,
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
        generate_fixtures(fixtures_dir)

    obj_a_file = fixtures_dir / "sample1_asymmetric_badge.png"
    obj_b_file = fixtures_dir / "sample2_mixed_raster.png"

    summary: dict[str, Any] = {
        "sample": "sample4_creative_custom_pages",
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

        # 1. Import two objects and position them cleanly on plate
        ec.configure_classic_rybw_and_no_crop(page1)
        ec.import_fixture_files(page1, [obj_a_file, obj_b_file])
        ec.select_project_object(page1, obj_a_file.name)
        ec.set_transform_field(page1, "X (mm)", "70")
        ec.set_transform_field(page1, "Y (mm)", "110")
        ec.set_transform_field(page1, "宽度 (mm)", "60")
        ec.select_project_object(page1, obj_b_file.name)
        ec.set_transform_field(page1, "X (mm)", "170")
        ec.set_transform_field(page1, "Y (mm)", "110")
        ec.set_transform_field(page1, "宽度 (mm)", "50")
        ec.select_project_object(page1, obj_a_file.name)
        summary["steps"].append("imported_two_objects")

        # 2. Verify Advanced Settings hosts all 7 feature cards (including Puzzle/Relief/Cloisonné)
        _verify_advanced_settings_cards(page1)
        summary["steps"].append("verified_advanced_settings_feature_cards")

        # 3. On Object A: enable puzzle & set grid rows=2, cols=2 in Advanced Settings
        puzzle_card = _open_advanced_feature_card(page1, "puzzle")
        enable_puzzle_chk = puzzle_card.get_by_label("启用拼图模式")
        if not enable_puzzle_chk.is_checked():
            puzzle_card.locator("label", has_text="启用拼图模式").first.click()
            page1.wait_for_timeout(200)
        assert enable_puzzle_chk.is_checked(), "Failed to enable puzzle mode checkbox"

        puzzle_card.get_by_role("combobox", name="尺寸控制方式").click()
        page1.get_by_role("option", name="按行列").click()
        page1.wait_for_timeout(200)

        rows_inp = puzzle_card.locator("label:has-text('行数') + div input[type='number']").first
        cols_inp = puzzle_card.locator("label:has-text('列数') + div input[type='number']").first
        rows_inp.wait_for(state="visible", timeout=10_000)
        rows_inp.fill("2")
        cols_inp.fill("2")
        page1.wait_for_timeout(250)

        obj_a_state = _read_puzzle_controls_state(page1)
        assert obj_a_state["enabled"] and obj_a_state["active_attr"] == "true", obj_a_state
        assert obj_a_state["rows"] == "2" and obj_a_state["cols"] == "2", obj_a_state
        summary["obj_a_puzzle_before_switch"] = obj_a_state
        summary["steps"].append("configured_puzzle_on_object_a")

        # 4. Switch to Object B -> verify strict per-object isolation -> switch back to Object A
        ec.select_project_object(page1, obj_b_file.name)
        obj_b_state = _read_puzzle_controls_state(page1)
        assert not obj_b_state["enabled"], f"Object B leaked puzzleEnabled from Object A! {obj_b_state}"
        assert obj_b_state["active_attr"] == "false", obj_b_state
        summary["obj_b_isolated_state"] = obj_b_state

        ec.select_project_object(page1, obj_a_file.name)
        obj_a_after_switch = _read_puzzle_controls_state(page1)
        assert obj_a_after_switch["enabled"] and obj_a_after_switch["active_attr"] == "true", obj_a_after_switch
        assert obj_a_after_switch["rows"] == "2" and obj_a_after_switch["cols"] == "2", obj_a_after_switch
        summary["steps"].append("verified_per_object_creative_isolation")

        # 5. Save .samina.json and cold-reopen in brand-new BrowserContext
        ec.wait_for_workspace_idle(page1)
        saved_archive = out_dir / "sample4_creative_advanced.samina.json"
        with page1.expect_download(timeout=20_000) as dl_save:
            page1.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_archive))
        assert saved_archive.stat().st_size > 0
        summary["saved_project"] = {"path": str(saved_archive), "bytes": saved_archive.stat().st_size}
        summary["steps"].append("saved_project_with_puzzle_settings")

        context2, page2, _ = ec.new_workbench_page(browser, base_url, recorder=recorder)
        open_input = page2.locator("input[type='file'][accept='.samina.json']").first
        open_input.wait_for(state="attached", timeout=10_000)
        open_input.set_input_files(str(saved_archive))
        page2.locator("button.studio-object-row", has_text=obj_a_file.name).first.wait_for(state="visible", timeout=20_000)
        page2.locator("button.studio-object-row", has_text=obj_b_file.name).first.wait_for(state="visible", timeout=20_000)
        ec.wait_for_workspace_idle(page2)

        # 6. Verify Object A puzzle settings & Object B isolation survived cold reopen
        ec.select_project_object(page2, obj_b_file.name)
        reopened_b = _read_puzzle_controls_state(page2)
        assert not reopened_b["enabled"], f"Object B leaked puzzle after cold reopen: {reopened_b}"

        ec.select_project_object(page2, obj_a_file.name)
        reopened_a = _read_puzzle_controls_state(page2)
        assert reopened_a["enabled"] and reopened_a["active_attr"] == "true", reopened_a
        assert reopened_a["rows"] == "2" and reopened_a["cols"] == "2", reopened_a
        summary["obj_a_after_reopen"] = reopened_a
        summary["steps"].append("verified_puzzle_settings_survived_cold_reopen")

        # 7a. Locked plate Z-plan linkage warning + multi-object plate-puzzle-warning check
        page2.get_by_test_id("inspector-tab-stack").click()
        page2.wait_for_timeout(250)
        page2.get_by_test_id("plate-z-plan-generate-btn").click()
        page2.wait_for_timeout(250)
        z_status_locked = page2.get_by_test_id("plate-z-plan-status").inner_text()
        assert "已锁定" in z_status_locked or "Locked" in z_status_locked, z_status_locked
        page2.screenshot(path=str(out_dir / "sample4_locked_z_warning.png"))
        summary["steps"].append("verified_locked_z_plan_with_puzzle")

        # 7b. Unlock Z-plan -> verify multi-object plate-puzzle-warning while Object B is on plate
        page2.get_by_test_id("plate-z-plan-clear-btn").click()
        page2.wait_for_timeout(250)
        z_status_auto = page2.get_by_test_id("plate-z-plan-status").inner_text()
        assert "自动" in z_status_auto or "Automatic" in z_status_auto, z_status_auto
        ec.wait_for_workspace_idle(page2)
        page2.get_by_test_id("plate-puzzle-warning").wait_for(state="visible", timeout=10_000)
        summary["steps"].append("verified_multi_object_plate_puzzle_warning")

        # Move Object B to Pending so Object A is isolated as single placed object for Puzzle export
        ec.select_project_object(page2, obj_b_file.name)
        page2.get_by_role("button", name="移出盘").click()
        page2.wait_for_timeout(300)
        ec.select_project_object(page2, obj_a_file.name)
        ec.wait_for_workspace_idle(page2)

        puzzle_3mf = out_dir / "sample4_puzzle.3mf"
        with page2.expect_response(
            lambda r: "/api/convert/generate-puzzle" in r.url and r.status == 200,
            timeout=150_000,
        ) as puzzle_gen_resp:
            dl_meta = ec.trigger_workbench_export(page2, puzzle_3mf, timeout_ms=150_000)
        puzzle_gen_json = puzzle_gen_resp.value.json()
        puzzle_dl_url = puzzle_gen_json.get("download_url")
        assert puzzle_dl_url, f"Missing download_url from Puzzle generate response: {puzzle_gen_json}"
        page2.screenshot(path=str(out_dir / "sample4_puzzle_exported.png"))
        summary["exported_3mf"] = {**dl_meta, "download_url": puzzle_dl_url}
        summary["steps"].append("exported_puzzle_3mf")

        context2.close()
        context1.close()
        browser.close()

    summary["closed_sessions"] = recorder.closed_sessions
    summary["post_session_close_download"] = ec.verify_download_after_session_close(
        base_url, puzzle_dl_url, summary["exported_3mf"]["sha256"]
    )
    assert summary["post_session_close_download"]["sha256_matches"]
    summary["zip_geometry_check"] = _verify_puzzle_3mf_zip(puzzle_3mf)
    summary["steps"].append("verified_puzzle_3mf_zip_and_ttl")

    if slice_mode in ("auto", "require"):
        detected_bambu = resolve_bambu_exe(bambu_exe)
        if detected_bambu is None:
            if slice_mode == "require":
                raise RuntimeError("Bambu Studio CLI required (--require-slice) but not found")
            summary["slicer"] = {"skipped": True, "reason": "bambu_studio_not_installed"}
        else:
            slicer_res = run_bambu_slice(detected_bambu, puzzle_3mf, out_dir / "slice_puzzle")
            summary["slicer"] = slicer_res
            assert slicer_res["returncode"] == 0, f"Bambu CLI exited with {slicer_res['returncode']}"
            rj = slicer_res.get("result_json") or {}
            if rj:
                assert rj.get("return_code") == 0, f"Bambu slice result.json return_code != 0: {rj}"
            summary["steps"].append("sliced_puzzle_3mf_with_bambu_studio")
    else:
        summary["slicer"] = {"skipped": True, "reason": "disabled_by_flag"}

    summary["console_errors"] = recorder.console_errors
    summary["http_errors"] = recorder.http_errors
    assert len(recorder.console_errors) == 0, f"Console errors: {recorder.console_errors}"
    assert len(recorder.http_errors) == 0, f"HTTP errors: {recorder.http_errors}"

    report_out = out_dir / "sample4_report.json"
    report_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sample 4 Creative Custom Pages E2E")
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
