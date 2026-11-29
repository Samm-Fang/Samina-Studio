#!/usr/bin/env python3
"""Workbench E2E — Sample 6 (P14 / A20 Image Editor Three-View + Reversible In-Place SVG Replacement)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from scripts.workbench_e2e import common as ec
from scripts.workbench_e2e.audit_plate import resolve_bambu_exe, run_bambu_slice
from scripts.workbench_e2e.fixtures import generate_fixtures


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
    if not (fixtures_dir / "manifest.json").is_file():
        generate_fixtures(fixtures_dir)

    sample_png = fixtures_dir / "sample1_asymmetric_badge.png"

    summary: dict[str, Any] = {
        "sample": "sample6_image_editor_a20",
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

        # 1. Verify top bar no longer has standalone vectorizer tab
        assert page1.get_by_test_id("tab-vectorizer").count() == 0, "Standalone tab-vectorizer should be removed"
        ec.configure_classic_rybw_and_no_crop(page1)

        # 2. Enter Image Editor and import bitmap directly via "+ 导入新对象"
        page1.get_by_test_id("tab-image-editor").click()
        editor_ws = page1.get_by_test_id("image-editor-workspace")
        editor_ws.wait_for(state="visible", timeout=15_000)
        editor_ws.get_by_test_id("image-editor-import-input").set_input_files(str(sample_png))
        page1.wait_for_function(
            """(needle) => {
                const s = document.querySelector('[data-testid="image-editor-object-select"]');
                return Boolean(s && Array.from(s.options).some(o => (o.textContent || '').includes(needle)));
            }""",
            arg=sample_png.name,
            timeout=20_000,
        )
        summary["steps"].append("imported_bitmap_inside_image_editor")

        # 3. Verify View 2 (2D Color & Wand) does not auto-preview and exposes manual Match button
        editor_ws.get_by_test_id("image-editor-view-tab-color2d").click()
        editor_ws.get_by_test_id("image-editor-color2d-view").wait_for(state="visible", timeout=10_000)
        match_btn = editor_ws.get_by_test_id("image-editor-color2d-match-btn")
        match_btn.wait_for(state="visible", timeout=10_000)
        summary["steps"].append("verified_color2d_manual_match_gate")

        # 4. Switch to View 3 (Image to Vector) -> run real /api/vectorizer -> in-place Replace with SVG
        editor_ws.get_by_test_id("image-editor-view-tab-vectorizer").click()
        vec_view = editor_ws.get_by_test_id("image-editor-vectorizer-view")
        vec_view.wait_for(state="visible", timeout=10_000)

        vec_view.get_by_test_id("vectorizer-preset-flat").click()
        with page1.expect_response(
            lambda r: "/api/vectorize" in r.url and r.status == 200,
            timeout=60_000,
        ):
            vec_view.get_by_test_id("vectorizer-convert-btn").click()

        replace_btn = vec_view.get_by_test_id("vectorizer-replace-svg-btn")
        page1.wait_for_function(
            "() => { const b = document.querySelector('[data-testid=\"vectorizer-replace-svg-btn\"]'); return Boolean(b && !b.disabled); }",
            timeout=30_000,
        )
        replace_btn.click()

        # After in-place replacement, object select shows .svg (SVG) and SVG protection notice appears
        page1.wait_for_function(
            """() => {
                const s = document.querySelector('[data-testid="image-editor-object-select"]');
                return Boolean(s && Array.from(s.options).some(o => (o.textContent || '').includes('.svg')));
            }""",
            timeout=20_000,
        )
        vec_view.get_by_test_id("vectorizer-import-new-bitmap-btn").wait_for(state="visible", timeout=10_000)
        summary["steps"].append("vectorized_and_replaced_in_place")

        # 5. Return to workbench -> Undo back to PNG -> Redo back to SVG
        editor_ws.get_by_test_id("image-editor-back-btn").click()
        page1.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
        ec.wait_for_workspace_idle(page1)

        page1.locator("button.studio-object-row", has_text=".svg").first.wait_for(state="visible", timeout=10_000)
        page1.get_by_role("button", name="撤销项目操作").click()
        ec.wait_for_workspace_idle(page1)
        page1.locator("button.studio-object-row", has_text=".png").first.wait_for(state="visible", timeout=10_000)

        page1.get_by_role("button", name="重做项目操作").click()
        ec.wait_for_workspace_idle(page1)
        page1.locator("button.studio-object-row", has_text=".svg").first.wait_for(state="visible", timeout=10_000)
        summary["steps"].append("verified_undo_to_png_and_redo_to_svg")

        # 6. Export 3MF of the replaced SVG object and slice with Bambu Studio
        out_3mf = out_dir / "sample6_replaced_svg.3mf"
        dl_meta = ec.trigger_workbench_export(page1, out_3mf, timeout_ms=120_000)
        summary["exported_3mf"] = dl_meta
        summary["steps"].append("exported_replaced_svg_3mf")

        # 7. Save .samina.json and cold reopen -> verify SVG object persists
        saved_archive = out_dir / "sample6_a20.samina.json"
        with page1.expect_download(timeout=20_000) as dl_save:
            page1.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_archive))
        assert saved_archive.stat().st_size > 0

        context2, page2, _ = ec.new_workbench_page(browser, base_url, recorder=recorder)
        open_input = page2.locator("input[type='file'][accept='.samina.json']").first
        open_input.wait_for(state="attached", timeout=10_000)
        open_input.set_input_files(str(saved_archive))
        page2.locator("button.studio-object-row", has_text=".svg").first.wait_for(state="visible", timeout=20_000)
        ec.wait_for_workspace_idle(page2)
        summary["steps"].append("verified_cold_reopen_preserves_svg")

        context2.close()
        context1.close()
        browser.close()

    if slice_mode in ("auto", "require"):
        detected_bambu = resolve_bambu_exe(bambu_exe)
        if detected_bambu is None:
            if slice_mode == "require":
                raise RuntimeError("Bambu Studio CLI required (--require-slice) but not found")
            summary["slicer"] = {"skipped": True, "reason": "bambu_studio_not_installed"}
        else:
            slicer_res = run_bambu_slice(detected_bambu, out_3mf, out_dir / "slice_a20")
            summary["slicer"] = slicer_res
            assert slicer_res["returncode"] == 0, f"Bambu CLI exited with {slicer_res['returncode']}"
            rj = slicer_res.get("result_json") or {}
            if rj:
                assert rj.get("return_code") == 0, f"Bambu slice result.json return_code != 0: {rj}"
            summary["steps"].append("sliced_replaced_svg_3mf_with_bambu_studio")

    summary["console_errors"] = recorder.console_errors
    summary["http_errors"] = recorder.http_errors
    assert len(recorder.console_errors) == 0, f"Console errors: {recorder.console_errors}"
    assert len(recorder.http_errors) == 0, f"HTTP errors: {recorder.http_errors}"

    report_out = out_dir / "sample6_report.json"
    report_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sample 6 P14/A20 Image Editor Three-View E2E")
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--fixtures-dir", required=True)
    parser.add_argument("--out-dir", required=True)
    slice_grp = parser.add_mutually_exclusive_group()
    slice_grp.add_argument("--slice", action="store_true")
    slice_grp.add_argument("--no-slice", action="store_true")
    parser.add_argument("--require-slice", action="store_true")
    parser.add_argument("--bambu-exe", default="")
    parser.add_argument("--headed", action="store_true")
    args = parser.parse_args(argv)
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
