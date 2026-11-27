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


def _verify_main_workbench_has_no_inline_creative_controls(page: Any) -> None:
    """Confirm Puzzle/Relief/Cloisonné sliders/toggles are absent from the main workbench."""
    assert page.get_by_test_id("studio-workspace").is_visible()
    assert page.get_by_test_id("creative-custom-page").count() == 0

    inspector_tabs = page.locator(".studio-inspector-tabs [role='tab']")
    tab_count = inspector_tabs.count()
    assert tab_count >= 3, f"Expected inspector tabs on main workbench, got {tab_count}"
    for idx in range(tab_count):
        inspector_tabs.nth(idx).click()
        page.wait_for_timeout(120)
        for text in ("启用拼图模式", "启用浮雕", "启用掐丝珐琅"):
            matches = page.get_by_test_id("studio-workspace").get_by_text(text, exact=False)
            assert matches.count() == 0, (
                f"Main workbench must NOT expose inline creative control {text!r}"
            )
    inspector_tabs.first.click()
    page.wait_for_timeout(120)


def _open_creative_page_via_dropdown(page: Any, tool: str) -> Any:
    """Navigate via top-bar Creative Center dropdown to `creative-puzzle|relief|cloisonne`."""
    creative_btn = page.get_by_test_id("tab-creative-center")
    creative_btn.wait_for(state="visible", timeout=10_000)
    creative_btn.click()
    menu = page.get_by_test_id("creative-center-menu")
    menu.wait_for(state="visible", timeout=10_000)
    for item_id in ("creative-puzzle", "creative-relief", "creative-cloisonne"):
        assert menu.get_by_test_id(f"creative-menu-{item_id}").is_visible(), (
            f"Missing dropdown item creative-menu-{item_id}"
        )
    menu.get_by_test_id(f"creative-menu-{tool}").click()
    custom_page = page.get_by_test_id("creative-custom-page")
    custom_page.wait_for(state="visible", timeout=15_000)
    expected_attr = tool.removeprefix("creative-")
    page.wait_for_function(
        "(expected) => document.querySelector('[data-testid=\"creative-custom-page\"]')?.getAttribute('data-creative-tool') === expected",
        arg=expected_attr,
        timeout=10_000,
    )
    return custom_page


def _select_creative_target_object(page: Any, filename_substr: str) -> str:
    """Switch `#creative-target-object-select` to the object matching `filename_substr`."""
    sel = page.locator("#creative-target-object-select")
    sel.wait_for(state="visible", timeout=10_000)
    target_val = page.evaluate(
        """(needle) => {
            const s = document.getElementById('creative-target-object-select');
            if (!s) return null;
            const opt = Array.from(s.options).find(o => (o.textContent || '').includes(needle));
            return opt ? opt.value : null;
        }""",
        filename_substr,
    )
    assert target_val, f"Could not find option matching {filename_substr!r} in #creative-target-object-select"
    if sel.input_value() != target_val:
        sel.select_option(target_val)
        page.wait_for_function(
            """(val) => {
                const s = document.getElementById('creative-target-object-select');
                return Boolean(s && !s.disabled && s.value === val);
            }""",
            arg=target_val,
            timeout=15_000,
        )
        page.wait_for_timeout(300)
    return str(target_val)


def _read_puzzle_controls_state(custom_page: Any) -> dict[str, Any]:
    """Read current Puzzle toggle, dirty badge, status text, and grid rows/cols."""
    params_panel = custom_page.get_by_test_id("creative-parameters-panel")
    status_text = params_panel.get_by_test_id("creative-effect-status").inner_text().strip()
    dirty_badge = custom_page.get_by_test_id("creative-draft-dirty-badge")
    dirty = dirty_badge.count() > 0 and dirty_badge.is_visible()
    enable_chk = params_panel.get_by_label("启用拼图模式")
    enabled = enable_chk.is_checked() if enable_chk.count() > 0 else False

    rows_val = None
    cols_val = None
    if enabled:
        rows_inp = params_panel.locator("label:has-text('行数') + div input[type='number']")
        cols_inp = params_panel.locator("label:has-text('列数') + div input[type='number']")
        if rows_inp.count() > 0 and rows_inp.first.is_visible():
            rows_val = rows_inp.first.input_value()
        if cols_inp.count() > 0 and cols_inp.first.is_visible():
            cols_val = cols_inp.first.input_value()

    return {
        "effect_status": status_text,
        "dirty": dirty,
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

        # 2. Verify main workbench exposes NO inline creative sliders; navigate via Creative Center dropdown
        _verify_main_workbench_has_no_inline_creative_controls(page1)
        _open_creative_page_via_dropdown(page1, "creative-relief")
        _open_creative_page_via_dropdown(page1, "creative-cloisonne")
        custom_page = _open_creative_page_via_dropdown(page1, "creative-puzzle")
        summary["steps"].append("verified_workbench_clean_and_creative_dropdown_navigation")

        # 3. On Object A in Puzzle page: enable puzzle & set grid rows=2, cols=2 (leave unapplied draft!)
        _select_creative_target_object(page1, obj_a_file.name)
        params_panel = custom_page.get_by_test_id("creative-parameters-panel")
        enable_puzzle_chk = params_panel.get_by_label("启用拼图模式")
        if not enable_puzzle_chk.is_checked():
            params_panel.locator("label", has_text="启用拼图模式").first.click()
            page1.wait_for_timeout(200)
        assert enable_puzzle_chk.is_checked(), "Failed to enable puzzle mode checkbox"

        params_panel.get_by_role("combobox", name="尺寸控制方式").click()
        page1.get_by_role("option", name="按行列").click()
        page1.wait_for_timeout(200)

        rows_inp = params_panel.locator("label:has-text('行数') + div input[type='number']").first
        cols_inp = params_panel.locator("label:has-text('列数') + div input[type='number']").first
        rows_inp.wait_for(state="visible", timeout=10_000)
        rows_inp.fill("2")
        cols_inp.fill("2")
        page1.wait_for_timeout(250)

        custom_page.get_by_test_id("creative-draft-dirty-badge").wait_for(state="visible", timeout=10_000)
        obj_a_draft_state = _read_puzzle_controls_state(custom_page)
        assert obj_a_draft_state["enabled"] and obj_a_draft_state["dirty"], obj_a_draft_state
        assert obj_a_draft_state["rows"] == "2" and obj_a_draft_state["cols"] == "2", obj_a_draft_state
        summary["obj_a_draft_before_switch"] = obj_a_draft_state
        summary["steps"].append("created_unapplied_puzzle_draft_on_object_a")

        # 4. Switch to Object B -> verify strict per-object isolation -> switch back to Object A
        _select_creative_target_object(page1, obj_b_file.name)
        obj_b_state = _read_puzzle_controls_state(custom_page)
        assert not obj_b_state["enabled"], f"Object B leaked puzzleEnabled from Object A! {obj_b_state}"
        assert not obj_b_state["dirty"], f"Object B unexpectedly dirty: {obj_b_state}"
        assert "未启用" in obj_b_state["effect_status"] or "Disabled" in obj_b_state["effect_status"], obj_b_state
        summary["obj_b_isolated_state"] = obj_b_state

        _select_creative_target_object(page1, obj_a_file.name)
        obj_a_after_switch = _read_puzzle_controls_state(custom_page)
        assert obj_a_after_switch["enabled"] and obj_a_after_switch["dirty"], obj_a_after_switch
        assert obj_a_after_switch["rows"] == "2" and obj_a_after_switch["cols"] == "2", obj_a_after_switch
        summary["steps"].append("verified_per_object_creative_isolation")

        # 5. Back to workbench, save .samina.json, cold-reopen in brand-new BrowserContext
        custom_page.get_by_role("button", name="返回工作台").click()
        page1.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        ec.wait_for_workspace_idle(page1)

        saved_archive = out_dir / "sample4_creative_draft.samina.json"
        with page1.expect_download(timeout=20_000) as dl_save:
            page1.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_archive))
        assert saved_archive.stat().st_size > 0
        summary["saved_project"] = {"path": str(saved_archive), "bytes": saved_archive.stat().st_size}
        summary["steps"].append("saved_project_with_unapplied_creative_draft")

        context2, page2, _ = ec.new_workbench_page(browser, base_url, recorder=recorder)
        open_input = page2.locator("input[type='file'][accept='.samina.json']").first
        open_input.wait_for(state="attached", timeout=10_000)
        open_input.set_input_files(str(saved_archive))
        page2.locator("button.studio-object-row", has_text=obj_a_file.name).first.wait_for(state="visible", timeout=20_000)
        page2.locator("button.studio-object-row", has_text=obj_b_file.name).first.wait_for(state="visible", timeout=20_000)
        ec.wait_for_workspace_idle(page2)
        ec.select_project_object(page2, obj_a_file.name)

        # 6. Re-open Creative Center -> Puzzle on Object A -> verify unapplied draft survived cold reopen
        custom_page2 = _open_creative_page_via_dropdown(page2, "creative-puzzle")
        _select_creative_target_object(page2, obj_a_file.name)
        custom_page2.get_by_test_id("creative-draft-dirty-badge").wait_for(state="visible", timeout=10_000)
        reopened_draft_state = _read_puzzle_controls_state(custom_page2)
        assert reopened_draft_state["enabled"] and reopened_draft_state["dirty"], reopened_draft_state
        assert reopened_draft_state["rows"] == "2" and reopened_draft_state["cols"] == "2", reopened_draft_state
        summary["obj_a_draft_after_reopen"] = reopened_draft_state
        summary["steps"].append("verified_unapplied_draft_survived_cold_reopen")

        # 7a. Locked plate Z-plan linkage warning + Apply blocked
        custom_page2.get_by_role("button", name="返回工作台").click()
        page2.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        page2.get_by_role("tab", name="堆叠").click()
        page2.wait_for_timeout(250)
        page2.get_by_test_id("plate-z-plan-generate-btn").click()
        page2.wait_for_timeout(250)
        z_status_locked = page2.get_by_test_id("plate-z-plan-status").inner_text()
        assert "已锁定" in z_status_locked or "Locked" in z_status_locked, z_status_locked

        custom_page2 = _open_creative_page_via_dropdown(page2, "creative-puzzle")
        _select_creative_target_object(page2, obj_a_file.name)
        z_warning = custom_page2.get_by_test_id("creative-z-plan-warning")
        z_warning.wait_for(state="visible", timeout=10_000)
        custom_page2.get_by_role("button", name="应用到当前对象").click()
        apply_alert = custom_page2.locator(".studio-statusbar [role='alert']")
        apply_alert.wait_for(state="visible", timeout=10_000)
        assert custom_page2.get_by_test_id("creative-draft-dirty-badge").is_visible(), (
            "Apply under locked Z-plan must keep draft dirty and blocked"
        )
        page2.screenshot(path=str(out_dir / "sample4_locked_z_warning.png"))
        summary["locked_z_block_alert"] = apply_alert.inner_text().strip()
        summary["steps"].append("verified_locked_z_plan_warning_and_apply_blocked")

        # 7b. Unlock Z-plan -> enter Creative Custom Page -> Apply -> Back -> Undo -> verify reverted -> Redo
        custom_page2.get_by_role("button", name="返回工作台").click()
        page2.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        page2.get_by_role("tab", name="堆叠").click()
        page2.wait_for_timeout(200)
        page2.get_by_test_id("plate-z-plan-clear-btn").click()
        page2.wait_for_timeout(200)
        z_status_auto = page2.get_by_test_id("plate-z-plan-status").inner_text()
        assert "自动" in z_status_auto or "Automatic" in z_status_auto, z_status_auto

        custom_page2 = _open_creative_page_via_dropdown(page2, "creative-puzzle")
        _select_creative_target_object(page2, obj_a_file.name)
        assert custom_page2.get_by_test_id("creative-z-plan-warning").count() == 0
        custom_page2.get_by_role("button", name="应用到当前对象").click()
        custom_page2.get_by_test_id("creative-draft-dirty-badge").wait_for(state="hidden", timeout=15_000)
        applied_state = _read_puzzle_controls_state(custom_page2)
        assert applied_state["enabled"] and not applied_state["dirty"], applied_state
        summary["applied_state"] = applied_state

        custom_page2.get_by_role("button", name="返回工作台").click()
        page2.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        ec.wait_for_workspace_idle(page2)
        # Confirmed puzzle on Object A with Object B also on plate triggers plate-puzzle-warning
        try:
            page2.get_by_test_id("plate-puzzle-warning").wait_for(state="visible", timeout=10_000)
        except Exception as exc:
            diag = page2.evaluate(
                """() => ({
                    rows: Array.from(document.querySelectorAll('button.studio-object-row')).map(b => ({
                        text: b.textContent,
                        pressed: b.getAttribute('aria-pressed')
                    })),
                    statusbar: document.querySelector('.studio-statusbar')?.innerHTML ?? null,
                    actionBarWarning: document.querySelector('[data-testid="action-bar-plate-puzzle-warning"]')?.textContent ?? null,
                    outputText: document.querySelector('.studio-output-actions')?.innerText ?? null,
                })"""
            )
            raise AssertionError(f"plate-puzzle-warning not visible after Apply->Back: {diag}") from exc

        # Undo applied creative change -> confirmed puzzle state reverts (plate-puzzle-warning disappears)
        page2.get_by_role("button", name="撤销项目操作").click()
        ec.wait_for_workspace_idle(page2)
        page2.get_by_test_id("plate-puzzle-warning").wait_for(state="hidden", timeout=10_000)
        assert page2.get_by_test_id("plate-puzzle-warning").count() == 0

        redo_btn = page2.get_by_role("button", name="重做项目操作")
        redo_disabled_before = redo_btn.is_disabled()
        assert not redo_disabled_before, "Redo button should be enabled immediately after Undo"
        redo_btn.click()
        ec.wait_for_workspace_idle(page2)
        page2.get_by_test_id("plate-puzzle-warning").wait_for(state="visible", timeout=10_000)
        redo_restored = True

        # Verify in Creative Custom Page that applied puzzle state is intact and clean (not dirty)
        custom_page2 = _open_creative_page_via_dropdown(page2, "creative-puzzle")
        _select_creative_target_object(page2, obj_a_file.name)
        after_redo_state = _read_puzzle_controls_state(custom_page2)
        assert after_redo_state["enabled"] and not after_redo_state["dirty"], (
            f"Applied clean puzzle state missing before export: {after_redo_state}"
        )
        assert after_redo_state["rows"] == "2" and after_redo_state["cols"] == "2", after_redo_state
        summary["redo_check"] = {
            "redo_disabled_before": redo_disabled_before,
            "redo_restored_directly": redo_restored,
        }
        summary["after_redo_state"] = after_redo_state
        custom_page2.get_by_role("button", name="返回工作台").click()
        page2.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        ec.wait_for_workspace_idle(page2)
        summary["steps"].append("verified_apply_undo_and_reapplied_puzzle")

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
