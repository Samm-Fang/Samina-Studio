#!/usr/bin/env python3
"""Workbench E2E — Sample 5 (A19 Model Texture Tab: independent device/workflow, 3D surface picking, cold reopen, 3MF TTL & Bambu slice)."""

from __future__ import annotations

import argparse
import json
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from scripts.workbench_e2e import common as ec
from scripts.workbench_e2e.audit_plate import resolve_bambu_exe, run_bambu_slice
from scripts.workbench_e2e.fixtures import generate_fixtures


def _launch_webgl_browser(pw: Any, headless: bool) -> tuple[Any, dict[str, Any]]:
    webgl_args = [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
    ]
    fallbacks: list[str] = []
    for base_kwargs in (
        {"channel": "msedge", "headless": headless, "args": webgl_args},
        {"headless": headless, "args": webgl_args},
    ):
        try:
            browser = pw.chromium.launch(**base_kwargs)
            return browser, dict(base_kwargs)
        except Exception as exc:
            fallbacks.append(f"{base_kwargs}: {exc}")
    raise RuntimeError(f"Could not launch WebGL browser: {fallbacks}")


def _set_model_texture_number_field(ws: Any, label_text: str, value: str) -> None:
    inp = ws.locator("label.studio-transform-field", has_text=label_text).locator("input").first
    inp.wait_for(state="visible", timeout=10_000)
    inp.click()
    inp.fill(value)
    inp.press("Enter")
    inp.blur()
    ws.page.wait_for_timeout(150)


def _read_model_texture_number_field(ws: Any, label_text: str) -> str:
    inp = ws.locator("label.studio-transform-field", has_text=label_text).locator("input").first
    inp.wait_for(state="visible", timeout=10_000)
    return inp.input_value()


def _pick_surface_on_3d_canvas(page: Any, ws: Any) -> dict[str, Any]:
    """Perform real pointer interaction on the 3D WebGL canvas to select a surface face."""
    canvas = ws.locator(".studio-canvas-boundary canvas").first
    canvas.wait_for(state="visible", timeout=20_000)
    page.wait_for_function(
        """() => {
            const c = document.querySelector('[data-testid="model-texture-workspace"] .studio-canvas-boundary canvas');
            if (!c) return false;
            const r = c.getBoundingClientRect();
            return r.width > 200 && r.height > 200;
        }""",
        timeout=20_000,
    )
    page.wait_for_timeout(1500)
    cbox = canvas.bounding_box()
    assert cbox is not None

    selected_text = ws.get_by_text("已选面", exact=False)
    for u, v in ((0.5, 0.5), (0.5, 0.45), (0.5, 0.55), (0.45, 0.5), (0.55, 0.5)):
        cx = cbox["x"] + cbox["width"] * u
        cy = cbox["y"] + cbox["height"] * v
        page.mouse.move(cx, cy)
        page.wait_for_timeout(200)
        page.mouse.down(button="left")
        page.wait_for_timeout(80)
        page.mouse.up(button="left")
        try:
            selected_text.first.wait_for(state="visible", timeout=4000)
            page.wait_for_timeout(300)
            return {"u": u, "v": v, "x": round(cx, 1), "y": round(cy, 1)}
        except Exception:
            continue
    raise AssertionError("3D canvas pointer click did not select any surface candidate")


def _verify_model_texture_3mf_zip(threemf_path: Path) -> dict[str, Any]:
    """Verify Model Texture 3MF is a valid ZIP with non-empty 3D model mesh and Bambu metadata."""
    assert threemf_path.is_file() and threemf_path.stat().st_size > 0
    with zipfile.ZipFile(threemf_path, "r") as zf:
        bad = zf.testzip()
        assert bad is None, f"Corrupt ZIP entry in {threemf_path}: {bad}"
        names = zf.namelist()
        model_files = [n for n in names if n.lower().endswith(".model")]
        assert model_files, f"No .model files inside {threemf_path}: {names}"
        metadata_files = [n for n in names if n.startswith("Metadata/")]
        assert any("project_settings.config" in n or "model_settings.config" in n for n in metadata_files), (
            f"Missing Bambu metadata config in {threemf_path}: {metadata_files}"
        )

        total_vertices = 0
        total_triangles = 0
        for mf in model_files:
            root = ET.fromstring(zf.read(mf))
            for elem in root.iter():
                tag = elem.tag.split("}")[-1]
                if tag == "vertex":
                    total_vertices += 1
                elif tag == "triangle":
                    total_triangles += 1
        assert total_vertices > 0 and total_triangles > 0, (
            f"Model Texture 3MF has empty mesh geometry: vertices={total_vertices}, triangles={total_triangles}"
        )
        return {
            "zip_entries": len(names),
            "model_files": model_files,
            "metadata_files": sorted(metadata_files),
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

    artwork_png = fixtures_dir / "sample1_asymmetric_badge.png"
    box_stl = fixtures_dir / "sample5_box.stl"

    summary: dict[str, Any] = {
        "sample": "sample5_model_texture_e2e",
        "head_sha": ec.get_head_sha(),
        "base_url": base_url,
        "steps": [],
    }
    recorder = ec.NetworkRecorder()

    with sync_playwright() as pw:
        browser, launch_meta = _launch_webgl_browser(pw, headless=not headed)
        summary["browser_launch"] = launch_meta
        context1, page1, startup_ms = ec.new_workbench_page(browser, base_url, recorder=recorder)
        summary["startup_ready_ms"] = startup_ms

        # 1. Configure 2D workbench & import reference image (so "Use project configuration" has RYBW + BambuStudio + 0.4)
        ec.configure_classic_rybw_and_no_crop(page1)
        ec.import_fixture_files(page1, [artwork_png])
        ec.select_project_object(page1, artwork_png.name)
        initial_2d_tf = ec.read_transform_fields(page1)
        initial_2d_device = page1.locator(".studio-device-label").inner_text().strip()
        summary["initial_2d_state"] = {
            "transform": initial_2d_tf,
            "device_label": initial_2d_device,
        }
        summary["steps"].append("configured_2d_workbench")

        # 2. Switch to standalone Model Texture top-level tab
        page1.get_by_test_id("tab-model-texture").click()
        ws1 = page1.get_by_test_id("model-texture-workspace")
        ws1.wait_for(state="visible", timeout=15_000)
        summary["steps"].append("entered_model_texture_tab")

        # 3. Upload deterministic 60x60x20mm box STL & artwork PNG
        ws1.locator("input[type='file'][accept='.stl,.obj']").first.set_input_files(str(box_stl))
        ws1.get_by_text("60 × 60 × 20", exact=False).wait_for(state="visible", timeout=20_000)
        ws1.locator("input[type='file'][accept*='image/png']").first.set_input_files(str(artwork_png))
        ws1.locator(".model-texture-asset", has_text=artwork_png.name).first.wait_for(state="visible", timeout=15_000)
        summary["steps"].append("uploaded_box_stl_and_artwork")

        # 4. Copy project configuration, verify independent device selectors, and verify 2D workbench isolation
        ws1.get_by_role("button", name="配色与导出").click()
        use_proj_btn = ws1.get_by_role("button", name="使用项目耗材与设备")
        use_proj_btn.wait_for(state="visible", timeout=10_000)
        use_proj_btn.click()

        device_box = ws1.get_by_test_id("model-texture-device-selector")
        device_box.wait_for(state="visible", timeout=10_000)
        slicer_sel = ws1.get_by_test_id("model-texture-slicer-select")
        nozzle_sel = ws1.get_by_test_id("model-texture-nozzle-select")
        printer_sel = ws1.get_by_test_id("model-texture-printer-select")
        assert slicer_sel.is_visible() and nozzle_sel.is_visible() and printer_sel.is_visible()
        assert slicer_sel.input_value() == "BambuStudio"
        assert nozzle_sel.input_value() == "0.4"

        slicer_sel.select_option("OrcaSlicer")
        nozzle_sel.select_option("0.2")
        page1.wait_for_timeout(200)
        assert slicer_sel.input_value() == "OrcaSlicer"
        assert nozzle_sel.input_value() == "0.2"

        # Switch back to 2D workbench & verify zero contamination
        page1.get_by_test_id("tab-converter").click()
        page1.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=10_000)
        assert page1.locator("button.studio-object-row").count() == 1
        assert page1.locator("button.studio-object-row", has_text=artwork_png.name).is_visible()
        assert page1.locator(".studio-device-label").inner_text().strip() == initial_2d_device
        assert ec.read_transform_fields(page1) == initial_2d_tf

        # Return to Model Texture tab & verify its independent device values stayed OrcaSlicer/0.2, then restore BambuStudio/0.4
        page1.get_by_test_id("tab-model-texture").click()
        ws1.wait_for(state="visible", timeout=10_000)
        assert slicer_sel.input_value() == "OrcaSlicer"
        assert nozzle_sel.input_value() == "0.2"
        slicer_sel.select_option("BambuStudio")
        nozzle_sel.select_option("0.4")
        page1.wait_for_timeout(200)
        summary["steps"].append("verified_independent_device_selector_and_2d_isolation")

        # 5. Real pointer interaction on 3D surface viewport canvas to select face
        ws1.get_by_role("button", name="贴图与姿态").click()
        pick_info = _pick_surface_on_3d_canvas(page1, ws1)
        ws1.get_by_text("60.00 × 60.00", exact=False).wait_for(state="visible", timeout=10_000)
        summary["canvas_pick"] = pick_info

        # Adjust placement & pose so cold reopen persistence is meaningfully checked
        _set_model_texture_number_field(ws1, "贴图缩放", "0.85")
        _set_model_texture_number_field(ws1, "水平偏移", "2.5")
        _set_model_texture_number_field(ws1, "Z 角度", "15")
        page1.screenshot(path=str(out_dir / "sample5_surface_picked.png"))
        summary["steps"].append("picked_3d_surface_and_adjusted_placement")

        # 6. Save .samina.json & cold-reopen in brand-new Playwright BrowserContext
        saved_archive = out_dir / "sample5_model_texture.samina.json"
        with page1.expect_download(timeout=20_000) as dl_save:
            ws1.get_by_role("button", name="保存项目").click()
        dl_save.value.save_as(str(saved_archive))
        assert saved_archive.stat().st_size > 0
        summary["saved_project"] = {"path": str(saved_archive), "bytes": saved_archive.stat().st_size}

        context2, page2, _ = ec.new_workbench_page(browser, base_url, recorder=recorder)
        open_input = page2.locator("input[type='file'][accept='.samina.json']").first
        open_input.wait_for(state="attached", timeout=10_000)
        open_input.set_input_files(str(saved_archive))
        page2.locator("button.studio-object-row", has_text=artwork_png.name).first.wait_for(state="visible", timeout=20_000)
        ec.wait_for_workspace_idle(page2)

        page2.get_by_test_id("tab-model-texture").click()
        ws2 = page2.get_by_test_id("model-texture-workspace")
        ws2.wait_for(state="visible", timeout=15_000)
        ws2.get_by_text(box_stl.name, exact=False).wait_for(state="visible", timeout=20_000)
        ws2.get_by_text(artwork_png.name, exact=False).wait_for(state="visible", timeout=20_000)
        ws2.get_by_text("已选面", exact=False).wait_for(state="visible", timeout=20_000)
        ws2.get_by_text("60.00 × 60.00", exact=False).wait_for(state="visible", timeout=20_000)

        restored_scale = _read_model_texture_number_field(ws2, "贴图缩放")
        restored_offset_x = _read_model_texture_number_field(ws2, "水平偏移")
        restored_rot_z = _read_model_texture_number_field(ws2, "Z 角度")
        assert abs(float(restored_scale) - 0.85) < 0.01, restored_scale
        assert abs(float(restored_offset_x) - 2.5) < 0.05, restored_offset_x
        assert abs(float(restored_rot_z) - 15.0) < 0.1, restored_rot_z
        summary["restored_after_reopen"] = {
            "scale": restored_scale,
            "offset_x_mm": restored_offset_x,
            "rotation_z_deg": restored_rot_z,
        }
        summary["steps"].append("cold_reopened_model_texture_state")

        # 7. Preview -> Generate -> Download 3MF
        ws2.get_by_role("button", name="配色与导出").click()
        preview_btn = ws2.get_by_role("button", name="预览配色")
        preview_btn.wait_for(state="visible", timeout=15_000)
        page2.wait_for_function(
            """() => {
                const ws = document.querySelector('[data-testid="model-texture-workspace"]');
                if (!ws) return false;
                const btn = Array.from(ws.querySelectorAll('button')).find(b => (b.textContent || '').includes('预览配色'));
                return Boolean(btn && !btn.disabled);
            }""",
            timeout=20_000,
        )
        preview_btn.click()

        gen_btn = ws2.get_by_role("button", name="生成 3MF")
        page2.wait_for_function(
            """() => {
                const ws = document.querySelector('[data-testid="model-texture-workspace"]');
                if (!ws) return false;
                const btn = Array.from(ws.querySelectorAll('button')).find(b => (b.textContent || '').trim() === '生成 3MF');
                return Boolean(btn && !btn.disabled);
            }""",
            timeout=60_000,
        )
        with page2.expect_response(
            lambda r: (r.url.endswith("/api/convert/generate") or "/api/convert/generate?" in r.url) and r.status == 200,
            timeout=120_000,
        ) as gen_resp_info:
            gen_btn.click()
        gen_resp = gen_resp_info.value.json()

        dl_btn = ws2.get_by_role("button", name="下载 3MF")
        page2.wait_for_function(
            """() => {
                const ws = document.querySelector('[data-testid="model-texture-workspace"]');
                if (!ws) return false;
                const btn = Array.from(ws.querySelectorAll('button')).find(b => (b.textContent || '').trim() === '下载 3MF');
                return Boolean(btn && !btn.disabled);
            }""",
            timeout=120_000,
        )
        model_dl_url = gen_resp.get("download_url")
        assert model_dl_url, f"Missing download_url in Model Texture generate response: {gen_resp}"

        exported_3mf = out_dir / "sample5_model_texture.3mf"
        with page2.expect_download(timeout=30_000) as dl_3mf:
            dl_btn.click()
        dl_3mf.value.save_as(str(exported_3mf))
        dl_bytes = exported_3mf.read_bytes()
        import hashlib
        dl_sha = hashlib.sha256(dl_bytes).hexdigest()
        page2.screenshot(path=str(out_dir / "sample5_generated.png"))
        summary["exported_3mf"] = {
            "path": str(exported_3mf),
            "bytes": len(dl_bytes),
            "sha256": dl_sha,
            "download_url": model_dl_url,
        }
        summary["steps"].append("generated_and_downloaded_model_texture_3mf")

        # Close both browser contexts so source sessions are closed via /api/session/close
        context2.close()
        context1.close()
        browser.close()

    # Explicitly verify session-close survival & identical HTTP 200 bytes
    summary["closed_sessions"] = recorder.closed_sessions
    full_dl_url = f"{base_url}{model_dl_url}" if model_dl_url.startswith("/") else model_dl_url
    with urllib.request.urlopen(full_dl_url, timeout=20) as resp:
        assert resp.status == 200
        ttl_bytes = resp.read()
    ttl_check = ec.verify_download_after_session_close(base_url, model_dl_url, dl_sha)
    assert ttl_check["status"] == 200 and ttl_check["sha256_matches"] and len(ttl_bytes) == len(dl_bytes), ttl_check
    summary["post_session_close_download"] = ttl_check
    summary["zip_mesh_check"] = _verify_model_texture_3mf_zip(exported_3mf)
    summary["steps"].append("verified_3mf_zip_and_download_ttl_survival")

    if slice_mode in ("auto", "require"):
        detected_bambu = resolve_bambu_exe(bambu_exe)
        if detected_bambu is None:
            if slice_mode == "require":
                raise RuntimeError("Bambu Studio CLI required (--require-slice) but not found")
            summary["slicer"] = {"skipped": True, "reason": "bambu_studio_not_installed"}
        else:
            slicer_res = run_bambu_slice(detected_bambu, exported_3mf, out_dir / "slice_model_texture")
            summary["slicer"] = slicer_res
            assert slicer_res["returncode"] == 0, f"Bambu CLI exited with {slicer_res['returncode']}"
            rj = slicer_res.get("result_json") or {}
            if rj:
                assert rj.get("return_code") == 0, f"Bambu slice result.json return_code != 0: {rj}"
            summary["steps"].append("sliced_model_texture_3mf_with_bambu_studio")
    else:
        summary["slicer"] = {"skipped": True, "reason": "disabled_by_flag"}

    summary["console_errors"] = recorder.console_errors
    summary["http_errors"] = recorder.http_errors
    assert len(recorder.console_errors) == 0, f"Console errors: {recorder.console_errors}"
    assert len(recorder.http_errors) == 0, f"HTTP errors: {recorder.http_errors}"

    report_out = out_dir / "sample5_report.json"
    report_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sample 5 Model Texture Standalone Tab E2E")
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
