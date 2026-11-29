#!/usr/bin/env python3
"""A15 Multi-Viewport High-Density & Theme Audit (Playwright E2E)."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.workbench_e2e import common as ec
from scripts.workbench_e2e.fixtures import generate_fixtures


VIEWPORT_MATRIX: list[dict[str, Any]] = [
    {"width": 1032, "height": 650, "dpr": 1.0, "theme": "light"},
    {"width": 1032, "height": 650, "dpr": 1.0, "theme": "dark"},
    {"width": 1280, "height": 720, "dpr": 1.0, "theme": "light"},
    {"width": 1280, "height": 720, "dpr": 1.0, "theme": "dark"},
    {"width": 1440, "height": 900, "dpr": 1.0, "theme": "light"},
    {"width": 1920, "height": 1080, "dpr": 1.0, "theme": "light"},
    {"width": 1280, "height": 720, "dpr": 1.25, "theme": "light"},
    {"width": 1280, "height": 720, "dpr": 1.5, "theme": "light"},
]


def _check_root_overflow(page: Any) -> dict[str, Any]:
    metrics = page.evaluate(
        """() => {
            const doc = document.documentElement;
            return {
                scrollHeight: doc.scrollHeight,
                innerHeight: window.innerHeight,
                scrollWidth: doc.scrollWidth,
                innerWidth: window.innerWidth,
            };
        }"""
    )
    ok = (
        metrics["scrollHeight"] <= metrics["innerHeight"] + 1
        and metrics["scrollWidth"] <= metrics["innerWidth"] + 1
    )
    return {"passed": ok, **metrics}


def _check_locator_in_viewport(page: Any, selector: str, label: str) -> dict[str, Any]:
    loc = page.locator(selector).first
    loc.wait_for(state="visible", timeout=10_000)
    rect = page.evaluate(
        """(sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                width: r.width,
                height: r.height,
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
            };
        }""",
        selector,
    )
    assert rect is not None, f"Missing element for viewport check: {selector}"
    passed = (
        rect["width"] > 0
        and rect["height"] > 0
        and rect["top"] >= -0.5
        and rect["left"] >= -0.5
        and rect["bottom"] <= rect["innerHeight"] + 0.5
        and rect["right"] <= rect["innerWidth"] + 0.5
    )
    return {"label": label, "selector": selector, "passed": passed, **rect}


def _check_scroll_container_to_bottom(page: Any, selector: str, label: str) -> dict[str, Any]:
    info = page.evaluate(
        """(sel) => {
            const el = document.querySelector(sel);
            if (!el) return { found: false };
            const style = getComputedStyle(el);
            el.scrollTop = 0;
            const initialTop = el.scrollTop;
            const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
            el.scrollTop = el.scrollHeight;
            const endTop = el.scrollTop;
            const overflowY = style.overflowY;
            const scrollable = maxScroll > 2;
            const reachedBottom = !scrollable || Math.abs(endTop - maxScroll) <= 2;
            const advanced = !scrollable || endTop > initialTop;

            // Exclude sr-only and hidden tabpanel elements
            const children = Array.from(el.querySelectorAll('button, input, select, summary, [role="switch"], [role="radio"]'))
                .filter((c) => {
                    if (c.classList.contains('sr-only')) return false;
                    if (c.closest('[hidden]')) return false;
                    const cs = getComputedStyle(c);
                    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
                    const r = c.getBoundingClientRect();
                    return r.width > 4 && r.height > 4;
                });
            let lastControlReachable = true;
            let lastRect = null;
            if (children.length > 0) {
                const last = children[children.length - 1];
                let cr = el.getBoundingClientRect();
                let lr = last.getBoundingClientRect();
                if (lr.top < cr.top || lr.bottom > cr.bottom) {
                    const delta = lr.bottom > cr.bottom ? (lr.bottom - cr.bottom + 4) : (lr.top - cr.top - 4);
                    el.scrollTop = Math.max(0, Math.min(maxScroll, el.scrollTop + delta));
                    cr = el.getBoundingClientRect();
                    lr = last.getBoundingClientRect();
                }
                lastRect = {
                    tag: last.tagName,
                    text: (last.textContent || '').trim().slice(0, 40),
                    top: lr.top,
                    bottom: lr.bottom,
                    containerTop: cr.top,
                    containerBottom: cr.bottom,
                    windowHeight: window.innerHeight,
                };
                lastControlReachable = (
                    lr.bottom <= cr.bottom + 2
                    && lr.bottom <= window.innerHeight + 2
                    && lr.top >= cr.top - 2
                    && lr.top >= -2
                );
            }
            el.scrollTop = 0;
            return {
                found: true,
                overflowY,
                clientHeight: el.clientHeight,
                scrollHeight: el.scrollHeight,
                maxScroll,
                initialTop,
                endTop,
                scrollable,
                advanced,
                reachedBottom,
                lastControlReachable,
                lastRect,
            };
        }""",
        selector,
    )
    passed = bool(
        info.get("found")
        and info.get("advanced")
        and info.get("reachedBottom")
        and info.get("lastControlReachable")
    )
    return {"label": label, "selector": selector, "passed": passed, **info}


def _check_inspector_tabs_fit(page: Any) -> dict[str, Any]:
    tabs = page.evaluate(
        """() => {
            const list = document.querySelector('.studio-inspector-tabs');
            if (!list) return { found: false };
            const lr = list.getBoundingClientRect();
            const btns = Array.from(list.querySelectorAll('button[role="tab"]')).map((b) => {
                const br = b.getBoundingClientRect();
                return {
                    text: (b.textContent || '').trim(),
                    width: br.width,
                    height: br.height,
                    scrollWidth: b.scrollWidth,
                    clientWidth: b.clientWidth,
                    textTruncated: b.scrollWidth > b.clientWidth + 1,
                };
            });
            return {
                found: true,
                count: btns.length,
                containerWidth: lr.width,
                containerScrollWidth: list.scrollWidth,
                tabs: btns,
            };
        }"""
    )
    passed = bool(
        tabs.get("found")
        and tabs.get("count") == 5
        and all(not t["textTruncated"] for t in tabs.get("tabs", []))
    )
    return {"passed": passed, **tabs}


def _seed_dense_workbench(page: Any, fixtures_dir: Path) -> dict[str, Any]:
    """Seed 20 objects (with long filename), 32+ stack layers, and verify tabs."""
    manifest_path = fixtures_dir / "manifest.json"
    if not manifest_path.is_file():
        generate_fixtures(fixtures_dir)
    sample1_src = fixtures_dir / "sample1_asymmetric_badge.png"
    long_name_png = (
        fixtures_dir
        / "a15_ultra_long_dense_artwork_specimen_filename_check_01_高密度长文件名视口溢出测试.png"
    )
    if not long_name_png.is_file():
        long_name_png.write_bytes(sample1_src.read_bytes())

    ec.configure_classic_rybw_and_no_crop(page)
    ec.import_fixture_files(page, [long_name_png])
    ec.select_project_object(page, long_name_png.name)

    dup_btn = page.get_by_role("button", name="复制").first
    for _ in range(19):
        page.wait_for_function(
            "() => { const btns = [...document.querySelectorAll('.studio-object-actions button')]; return btns[0] && !btns[0].disabled; }",
            timeout=15_000,
        )
        dup_btn.click()
        page.wait_for_timeout(80)

    ec.wait_for_workspace_idle(page)
    object_count = page.locator("button.studio-object-row").count()
    assert object_count >= 20, f"Expected >= 20 seeded objects, got {object_count}"

    # Set backing thickness to 3.6mm (30 layers @ 0.12mm) + 5 color layers = 35 layers (>= 32)
    backing_input = page.get_by_label("底板厚度 value").first
    if backing_input.count() > 0:
        backing_input.scroll_into_view_if_needed()
        backing_input.fill("3.6")
        backing_input.press("Enter")
        backing_input.blur()
        page.wait_for_timeout(150)

    page.locator(".studio-inspector").get_by_test_id("inspector-tab-stack").click()
    page.wait_for_timeout(200)
    step_select = page.get_by_test_id("plate-z-plan-backing-step")
    if step_select.count() > 0 and step_select.is_visible():
        step_select.select_option("0.12")
        page.wait_for_timeout(100)
    gen_btn = page.get_by_test_id("plate-z-plan-generate-btn")
    if gen_btn.count() > 0 and gen_btn.is_visible():
        gen_btn.click()
        page.wait_for_timeout(200)

    z_status_text = page.get_by_test_id("plate-z-plan-status").inner_text()

    # Switch back to object tab inside the right inspector
    page.locator(".studio-inspector").get_by_role("tab", name="核心设置").click()
    page.wait_for_timeout(150)

    return {
        "object_count": object_count,
        "z_status_text": z_status_text,
    }


def _switch_theme_via_ui(page: Any, target_theme: str) -> dict[str, Any]:
    menu_btn = page.get_by_test_id("header-menu-button")
    menu_btn.click()
    pref_btn = page.get_by_test_id(f"theme-pref-{target_theme}")
    pref_btn.wait_for(state="visible", timeout=10_000)
    pref_btn.click()
    page.wait_for_timeout(250)
    is_dark = page.evaluate("() => document.documentElement.classList.contains('dark')")
    expected_dark = target_theme == "dark"
    return {
        "target_theme": target_theme,
        "dom_has_dark_class": is_dark,
        "passed": is_dark == expected_dark,
    }


def _audit_modal_dialog(
    page: Any,
    *,
    trigger_testid: str,
    dialog_testid: str,
    cancel_testid: str,
    confirm_testid: str,
    viewport_height: int,
    viewport_width: int,
) -> dict[str, Any]:
    trigger = page.get_by_test_id(trigger_testid)
    trigger.wait_for(state="visible", timeout=10_000)
    trigger.click()
    dialog = page.get_by_test_id(dialog_testid)
    dialog.wait_for(state="visible", timeout=10_000)
    page.wait_for_timeout(200)

    root_overflow = _check_root_overflow(page)
    dbox = dialog.bounding_box()
    assert dbox is not None, f"Missing bounding box for dialog {dialog_testid}"

    cancel_box = page.get_by_test_id(cancel_testid).bounding_box()
    confirm_box = page.get_by_test_id(confirm_testid).bounding_box()

    dialog_fits = (
        dbox["height"] <= viewport_height + 0.5
        and dbox["width"] <= viewport_width + 0.5
        and dbox["y"] >= -0.5
        and (dbox["y"] + dbox["height"]) <= viewport_height + 0.5
    )
    buttons_fit = True
    for btn_box in (cancel_box, confirm_box):
        if btn_box is None:
            buttons_fit = False
            break
        if not (
            btn_box["width"] > 0
            and btn_box["height"] > 0
            and btn_box["y"] >= -0.5
            and (btn_box["y"] + btn_box["height"]) <= viewport_height + 0.5
            and btn_box["x"] >= -0.5
            and (btn_box["x"] + btn_box["width"]) <= viewport_width + 0.5
        ):
            buttons_fit = False

    # Close cleanly via cancel button
    page.get_by_test_id(cancel_testid).click()
    dialog.wait_for(state="hidden", timeout=10_000)
    page.wait_for_timeout(150)

    passed = bool(root_overflow["passed"] and dialog_fits and buttons_fit)
    return {
        "dialog_testid": dialog_testid,
        "passed": passed,
        "root_overflow": root_overflow,
        "dialog_box": dbox,
        "cancel_box": cancel_box,
        "confirm_box": confirm_box,
        "dialog_fits": dialog_fits,
        "buttons_fit": buttons_fit,
    }


def run_audit(
    *,
    base_url: str,
    out_dir: Path,
    headed: bool = False,
) -> dict[str, Any]:
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    fixtures_dir = out_dir / "fixtures"

    summary: dict[str, Any] = {
        "audit": "A15_multi_viewport_high_density_and_theme",
        "head_sha": ec.get_head_sha(),
        "base_url": base_url,
        "out_dir": str(out_dir),
        "cases": [],
    }

    with sync_playwright() as pw:
        browser, launch_meta = ec.launch_edge_browser(pw, headless=not headed)
        summary["browser_launch"] = launch_meta

        try:
            for idx, spec in enumerate(VIEWPORT_MATRIX):
                width = int(spec["width"])
                height = int(spec["height"])
                dpr = float(spec["dpr"])
                theme = str(spec["theme"])
                case_id = f"{width}x{height}_dpr{dpr}_{theme}"

                recorder = ec.NetworkRecorder()
                page_errors: list[str] = []
                context = browser.new_context(
                    viewport={"width": width, "height": height},
                    device_scale_factor=dpr,
                    accept_downloads=True,
                )
                page = context.new_page()
                page.set_default_timeout(25_000)
                page.on("dialog", lambda dlg: dlg.accept())
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                recorder.attach(page)

                try:
                    page.goto(base_url, wait_until="domcontentloaded")
                    page.get_by_role("button", name="导入新对象").first.wait_for(
                        state="visible", timeout=30_000
                    )
                    page.wait_for_timeout(1000)
                    ec.dismiss_modals(page)

                    theme_res = _switch_theme_via_ui(page, theme)

                    # Verify empty-state right panel before importing objects
                    empty_state_visible = page.get_by_test_id("studio-inspector-empty-state").is_visible()
                    empty_root_overflow = _check_root_overflow(page)

                    seed_info = _seed_dense_workbench(page, fixtures_dir)

                    # 1. Root overflow on Object tab (allow spring tab-pill animation to settle before measuring)
                    page.wait_for_timeout(350)
                    root_object = _check_root_overflow(page)
                    tabs_fit = _check_inspector_tabs_fit(page)

                    # 2. Fixed footer Save & Export buttons inside viewport
                    save_btn_check = _check_locator_in_viewport(
                        page, ".studio-footer-secondary-row > button", "save_project_btn"
                    )
                    export_btn_check = _check_locator_in_viewport(
                        page, ".studio-output-actions button", "export_3mf_btn"
                    )
                    toolbar_import_check = _check_locator_in_viewport(
                        page, ".studio-toolbar-actions button", "toolbar_import_btn"
                    )

                    # 3. Scroll checks: Left sidebar + Right inspector (Object, Stack, Preview)
                    left_scroll = _check_scroll_container_to_bottom(
                        page, ".studio-sidebar-content", "left_sidebar"
                    )
                    right_object_scroll = _check_scroll_container_to_bottom(
                        page, ".studio-inspector-content", "right_inspector_object"
                    )

                    inspector = page.locator(".studio-inspector")
                    inspector.get_by_role("tab", name="颜色").click()
                    page.wait_for_timeout(150)
                    root_color = _check_root_overflow(page)
                    right_color_scroll = _check_scroll_container_to_bottom(
                        page, ".studio-inspector-content", "right_inspector_color"
                    )

                    inspector.get_by_test_id("inspector-tab-stack").click()
                    page.wait_for_timeout(200)
                    root_stack = _check_root_overflow(page)
                    right_stack_scroll = _check_scroll_container_to_bottom(
                        page, ".studio-inspector-content", "right_inspector_stack"
                    )

                    inspector.get_by_role("tab", name="预览").click()
                    page.wait_for_timeout(200)
                    root_preview = _check_root_overflow(page)
                    right_preview_scroll = _check_scroll_container_to_bottom(
                        page, ".studio-inspector-content", "right_inspector_preview"
                    )

                    # Capture main screenshot on dense state
                    inspector.get_by_role("tab", name="核心设置").click()
                    page.wait_for_timeout(150)
                    screenshot_path = out_dir / f"a15_{case_id}.png"
                    page.screenshot(path=str(screenshot_path))

                    # 4. Modal dialogs inside viewport
                    compat_modal = _audit_modal_dialog(
                        page,
                        trigger_testid="toolbar-compat-export-btn",
                        dialog_testid="lumina-compat-export-dialog",
                        cancel_testid="compat-export-cancel-btn",
                        confirm_testid="compat-export-confirm-btn",
                        viewport_height=height,
                        viewport_width=width,
                    )
                    tiling_modal = _audit_modal_dialog(
                        page,
                        trigger_testid="toolbar-large-format-tiling-btn",
                        dialog_testid="large-format-tiling-dialog",
                        cancel_testid="tiling-cancel-btn",
                        confirm_testid="tiling-confirm-btn",
                        viewport_height=height,
                        viewport_width=width,
                    )

                    # 5. Zero console errors / pageerrors
                    errors_ok = len(recorder.console_errors) == 0 and len(page_errors) == 0

                    case_passed = all(
                        [
                            theme_res["passed"],
                            empty_state_visible,
                            empty_root_overflow["passed"],
                            root_object["passed"],
                            root_color["passed"],
                            root_stack["passed"],
                            root_preview["passed"],
                            tabs_fit["passed"],
                            save_btn_check["passed"],
                            export_btn_check["passed"],
                            toolbar_import_check["passed"],
                            left_scroll["passed"],
                            right_object_scroll["passed"],
                            right_color_scroll["passed"],
                            right_stack_scroll["passed"],
                            right_preview_scroll["passed"],
                            compat_modal["passed"],
                            tiling_modal["passed"],
                            errors_ok,
                        ]
                    )

                    summary["cases"].append(
                        {
                            "index": idx + 1,
                            "case_id": case_id,
                            "viewport": {"width": width, "height": height, "dpr": dpr},
                            "theme": theme,
                            "passed": case_passed,
                            "screenshot": str(screenshot_path),
                            "seed_info": seed_info,
                            "theme_check": theme_res,
                            "empty_state_visible": empty_state_visible,
                            "empty_root_overflow": empty_root_overflow,
                            "root_overflow": {
                                "object": root_object,
                                "color": root_color,
                                "stack": root_stack,
                                "preview": root_preview,
                            },
                            "inspector_tabs_fit": tabs_fit,
                            "fixed_actions": {
                                "save": save_btn_check,
                                "export": export_btn_check,
                                "toolbar_import": toolbar_import_check,
                            },
                            "scroll_containers": {
                                "left_sidebar": left_scroll,
                                "right_object": right_object_scroll,
                                "right_color": right_color_scroll,
                                "right_stack": right_stack_scroll,
                                "right_preview": right_preview_scroll,
                            },
                            "modals": {
                                "compat_export": compat_modal,
                                "large_format_tiling": tiling_modal,
                            },
                            "console_errors": recorder.console_errors,
                            "page_errors": page_errors,
                        }
                    )
                finally:
                    context.close()
        finally:
            browser.close()

    passed_count = sum(1 for c in summary["cases"] if c["passed"])
    total_count = len(summary["cases"])
    summary["passed_count"] = passed_count
    summary["total_count"] = total_count
    summary["all_passed"] = passed_count == total_count and total_count == len(VIEWPORT_MATRIX)
    return summary


def _wait_for_local_http_200(url: str, timeout_s: float, proc: subprocess.Popen[Any] | None = None) -> dict[str, Any]:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    t0 = time.perf_counter()
    last_err = ""
    while (time.perf_counter() - t0) < timeout_s:
        if proc is not None and proc.poll() is not None:
            raise RuntimeError(f"Process PID={proc.pid} exited early with code {proc.poll()} while waiting for {url}")
        try:
            with opener.open(url, timeout=2.5) as resp:
                if resp.status == 200:
                    return {
                        "url": url,
                        "status": resp.status,
                        "ready_ms": round((time.perf_counter() - t0) * 1000.0, 1),
                    }
        except Exception as exc:
            last_err = str(exc)
        time.sleep(0.4)
    raise TimeoutError(f"Timed out after {timeout_s}s waiting for HTTP 200 at {url} (last_error={last_err})")


def _strip_proxy_env(env: dict[str, str]) -> dict[str, str]:
    cleaned = dict(env)
    for key in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "all_proxy"):
        cleaned.pop(key, None)
    cleaned["NO_PROXY"] = "127.0.0.1,localhost"
    cleaned["no_proxy"] = "127.0.0.1,localhost"
    return cleaned


def _safe_kill_tree(proc: subprocess.Popen[Any] | None) -> dict[str, Any]:
    if proc is None:
        return {"pid": None, "killed": False}
    try:
        return ec.kill_process_tree(proc)
    except Exception as exc:
        try:
            proc.kill()
            proc.wait(timeout=5)
        except Exception:
            pass
        return {"pid": proc.pid, "method": "fallback_kill", "error": str(exc)}


def run_with_isolated_servers(
    *,
    out_dir: Path,
    headed: bool = False,
) -> dict[str, Any]:
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    for key in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "all_proxy"):
        os.environ.pop(key, None)
    os.environ["NO_PROXY"] = "127.0.0.1,localhost"
    os.environ["no_proxy"] = "127.0.0.1,localhost"

    resolved_api_port = ec.pick_free_port("127.0.0.1")
    resolved_web_port = ec.pick_free_port("127.0.0.1", exclude={resolved_api_port})
    backend_python = ec.resolve_backend_python()
    node_exe = ec.resolve_node_exe()

    repo_settings_path = ec.REPO_ROOT / "user_settings.json"
    repo_settings_before = ec.snapshot_file_state(repo_settings_path)

    isolated_settings_path = (out_dir / "user_settings.json").resolve()
    isolated_samina_settings_path = (out_dir / "samina_settings.json").resolve()
    isolated_output_dir = (out_dir / "output").resolve()
    isolated_log_dir = (out_dir / "logs").resolve()
    isolated_workshop_dir = (out_dir / "workshop").resolve()
    for p in (isolated_output_dir, isolated_log_dir, isolated_workshop_dir):
        p.mkdir(parents=True, exist_ok=True)

    api_log_path = out_dir / "api_server.log"
    vite_log_path = out_dir / "vite_server.log"
    api_proc: subprocess.Popen[Any] | None = None
    vite_proc: subprocess.Popen[Any] | None = None
    api_log_file = None
    vite_log_file = None
    audit_result: dict[str, Any] = {}
    teardown_info: dict[str, Any] = {}

    try:
        api_env = _strip_proxy_env(os.environ)
        api_env["LUMINA_API_HOST"] = "127.0.0.1"
        api_env["LUMINA_API_PORT"] = str(resolved_api_port)
        api_env["LUMINA_SETTINGS_PATH"] = str(isolated_settings_path)
        api_env["SAMINA_SETTINGS_PATH"] = str(isolated_samina_settings_path)
        api_env["LUMINA_OUTPUT_DIR"] = str(isolated_output_dir)
        api_env["LUMINA_LOG_DIR"] = str(isolated_log_dir)
        api_env["LUMINA_WORKSHOP_DATA_DIR"] = str(isolated_workshop_dir)
        api_env["PYTHONUNBUFFERED"] = "1"
        api_log_file = api_log_path.open("w", encoding="utf-8")
        popen_kwargs: dict[str, Any] = {}
        if os.name != "nt":
            popen_kwargs["start_new_session"] = True
        api_proc = subprocess.Popen(
            [backend_python, "api_server.py"],
            cwd=str(ec.REPO_ROOT),
            env=api_env,
            stdout=api_log_file,
            stderr=subprocess.STDOUT,
            **popen_kwargs,
        )
        _wait_for_local_http_200(
            f"http://127.0.0.1:{resolved_api_port}/api/health",
            timeout_s=90.0,
            proc=api_proc,
        )

        vite_js = ec.REPO_ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
        if not vite_js.is_file():
            raise FileNotFoundError(f"Vite entrypoint not found: {vite_js}")
        vite_env = _strip_proxy_env(os.environ)
        vite_env["VITE_DEV_HOST"] = "127.0.0.1"
        vite_env["VITE_DEV_PORT"] = str(resolved_web_port)
        vite_env["VITE_API_PROXY_TARGET"] = f"http://127.0.0.1:{resolved_api_port}"
        vite_log_file = vite_log_path.open("w", encoding="utf-8")
        vite_proc = subprocess.Popen(
            [
                node_exe,
                str(vite_js),
                "--host",
                "127.0.0.1",
                "--port",
                str(resolved_web_port),
                "--strictPort",
            ],
            cwd=str(ec.REPO_ROOT / "frontend"),
            env=vite_env,
            stdout=vite_log_file,
            stderr=subprocess.STDOUT,
            **popen_kwargs,
        )
        _wait_for_local_http_200(
            f"http://127.0.0.1:{resolved_web_port}/",
            timeout_s=60.0,
            proc=vite_proc,
        )

        base_url = f"http://127.0.0.1:{resolved_web_port}"
        audit_result = run_audit(base_url=base_url, out_dir=out_dir, headed=headed)
    finally:
        kill_vite = _safe_kill_tree(vite_proc)
        kill_api = _safe_kill_tree(api_proc)
        if vite_log_file:
            vite_log_file.close()
        if api_log_file:
            api_log_file.close()

        for _ in range(10):
            if not ec.is_port_listening(resolved_api_port) and not ec.is_port_listening(resolved_web_port):
                break
            time.sleep(0.5)

        repo_settings_check = ec.verify_file_untouched(repo_settings_before, repo_settings_path)
        teardown_info = {
            "api_port": resolved_api_port,
            "web_port": resolved_web_port,
            "kill_vite": kill_vite,
            "kill_api": kill_api,
            "api_listening_after": ec.is_port_listening(resolved_api_port),
            "web_listening_after": ec.is_port_listening(resolved_web_port),
            "repo_user_settings_check": repo_settings_check,
        }

    audit_result["isolation"] = teardown_info
    audit_result["all_passed"] = bool(
        audit_result.get("all_passed")
        and not teardown_info["api_listening_after"]
        and not teardown_info["web_listening_after"]
        and teardown_info["repo_user_settings_check"]["untouched"]
    )
    return audit_result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run A15 multi-viewport & theme audit")
    parser.add_argument("--base-url", default="", help="Existing frontend URL (omit to spin isolated servers)")
    parser.add_argument(
        "--out-dir",
        default=str(_REPO_ROOT / ".scratch" / "round4-a15"),
        help="Output directory for audit report and screenshots",
    )
    parser.add_argument("--headed", action="store_true", help="Run browser non-headless")
    args = parser.parse_args(argv)

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.base_url.strip():
        report = run_audit(base_url=args.base_url.strip(), out_dir=out_dir, headed=args.headed)
    else:
        report = run_with_isolated_servers(out_dir=out_dir, headed=args.headed)

    report_path = out_dir / "a15_viewport_audit.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "all_passed": report.get("all_passed"),
                "passed_count": report.get("passed_count"),
                "total_count": report.get("total_count"),
                "report_path": str(report_path),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if report.get("all_passed") else 1


if __name__ == "__main__":
    raise SystemExit(main())
