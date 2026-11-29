#!/usr/bin/env python3
"""Shared environment, server isolation, Playwright, and audit helpers for workbench E2E."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

from scripts.workbench_e2e.audit_plate import resolve_bambu_exe


REPO_ROOT = Path(__file__).resolve().parents[2]
AUDIT_SCRIPT = Path(__file__).resolve().parent / "audit_plate.py"


def get_head_sha() -> str:
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=10,
        )
        return proc.stdout.strip() if proc.returncode == 0 else "unknown"
    except Exception:
        return "unknown"


# ---------------------------------------------------------------------------
# Dynamic executable discovery (zero hardcoded local machine paths)
# ---------------------------------------------------------------------------


def _venv_python_candidates() -> list[Path]:
    return [
        REPO_ROOT / ".venv" / "Scripts" / "python.exe",
        REPO_ROOT / ".venv" / "bin" / "python",
        REPO_ROOT / ".venv" / "bin" / "python3",
    ]


def resolve_backend_python() -> str:
    """Locate Python interpreter capable of running the FastAPI backend & 3MF auditor."""
    candidates: list[str] = []
    env_py = os.environ.get("LUMINA_BACKEND_PYTHON", "").strip()
    if env_py:
        candidates.append(env_py)
    for vp in _venv_python_candidates():
        if vp.is_file():
            candidates.append(str(vp))
    candidates.append(sys.executable)
    for name in ("python3", "python"):
        found = shutil.which(name)
        if found:
            candidates.append(found)

    seen: set[str] = set()
    for raw in candidates:
        if not raw:
            continue
        p = Path(raw)
        if not p.is_file():
            continue
        key = str(p.resolve())
        if key in seen:
            continue
        seen.add(key)
        try:
            chk = subprocess.run(
                [key, "-c", "import fastapi, numpy"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if chk.returncode == 0:
                return key
        except Exception:
            continue
    return str(Path(sys.executable).resolve())


def find_playwright_python() -> str | None:
    """Locate a Python interpreter with ``playwright`` installed, or return None."""
    candidates: list[str] = []
    env_py = os.environ.get("LUMINA_PLAYWRIGHT_PYTHON", "").strip()
    if env_py:
        candidates.append(env_py)
    candidates.append(sys.executable)
    for vp in _venv_python_candidates():
        if vp.is_file():
            candidates.append(str(vp))
    for name in ("python3", "python"):
        found = shutil.which(name)
        if found:
            candidates.append(found)

    if os.name == "nt" and shutil.which("py"):
        for py_ver in ("-3.13", "-3.12", "-3"):
            try:
                probe = subprocess.run(
                    ["py", py_ver, "-c", "import sys; print(sys.executable)"],
                    capture_output=True,
                    text=True,
                    timeout=5,
                )
                if probe.returncode == 0 and probe.stdout.strip():
                    candidates.append(probe.stdout.strip())
            except Exception:
                pass

    seen: set[str] = set()
    for raw in candidates:
        if not raw:
            continue
        p = Path(raw)
        if not p.is_file():
            continue
        key = str(p.resolve())
        if key in seen:
            continue
        seen.add(key)
        try:
            chk = subprocess.run(
                [key, "-c", "import playwright.sync_api"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if chk.returncode == 0:
                return key
        except Exception:
            continue
    return None


def resolve_playwright_python() -> str:
    found = find_playwright_python()
    if not found:
        raise RuntimeError("No Python interpreter with 'playwright' installed found.")
    return found


def find_node_exe() -> str | None:
    """Locate Node.js executable dynamically, or return None."""
    candidates: list[str] = []
    env_node = os.environ.get("LUMINA_NODE_EXE", "").strip()
    if env_node:
        candidates.append(env_node)
    found = shutil.which("node")
    if found:
        candidates.append(found)
    if os.name == "nt":
        nvm_sym = os.environ.get("NVM_SYMLINK", "").strip()
        if nvm_sym:
            candidates.append(str(Path(nvm_sym) / "node.exe"))
        for env_key in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"):
            base = os.environ.get(env_key, "").strip()
            if base:
                candidates.append(str(Path(base) / "nodejs" / "node.exe"))
    for raw in candidates:
        if raw and Path(raw).is_file():
            return str(Path(raw).resolve())
    return None


def resolve_node_exe() -> str:
    found = find_node_exe()
    if not found:
        raise RuntimeError("Could not locate node executable")
    return found


# ---------------------------------------------------------------------------
# Network / port / process-tree isolation helpers
# ---------------------------------------------------------------------------


def pick_free_port(host: str = "127.0.0.1", exclude: set[int] | None = None) -> int:
    """Bind an ephemeral loopback socket to reserve a free port number."""
    excluded = exclude or set()
    for _ in range(20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind((host, 0))
            port = int(sock.getsockname()[1])
            if port not in excluded:
                return port
    raise RuntimeError("Could not allocate a free ephemeral loopback port")


def is_port_listening(port: int, host: str = "127.0.0.1") -> bool:
    for addr in ((host, port), ("localhost", port)):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                sock.settimeout(0.4)
                if sock.connect_ex(addr) == 0:
                    return True
        except Exception:
            pass
    return False


def wait_for_http_200(url: str, timeout_s: float, proc: subprocess.Popen[Any] | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    last_err = ""
    while (time.perf_counter() - t0) < timeout_s:
        if proc is not None and proc.poll() is not None:
            raise RuntimeError(f"Process PID={proc.pid} exited early with code {proc.poll()} while waiting for {url}")
        try:
            with urllib.request.urlopen(url, timeout=2.5) as resp:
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


def kill_process_tree(proc: subprocess.Popen[Any] | None) -> dict[str, Any]:
    """Cross-platform process-tree termination."""
    if proc is None:
        return {"pid": None, "killed": False}
    pid = proc.pid
    if proc.poll() is not None:
        return {"pid": pid, "already_exited": True, "returncode": proc.returncode}

    if os.name == "nt":
        res = subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
        return {
            "pid": pid,
            "method": "taskkill",
            "returncode": res.returncode,
            "stdout": res.stdout.strip(),
            "stderr": res.stderr.strip(),
        }

    # POSIX: terminate process group first, escalate to SIGKILL if needed
    try:
        pgid = os.getpgid(pid)
        os.killpg(pgid, signal.SIGTERM)
        try:
            proc.wait(timeout=5)
            return {"pid": pid, "pgid": pgid, "method": "SIGTERM", "returncode": proc.returncode}
        except subprocess.TimeoutExpired:
            os.killpg(pgid, signal.SIGKILL)
            proc.wait(timeout=5)
            return {"pid": pid, "pgid": pgid, "method": "SIGKILL", "returncode": proc.returncode}
    except ProcessLookupError:
        return {"pid": pid, "already_exited": True}
    except Exception as exc:
        proc.kill()
        return {"pid": pid, "method": "proc.kill", "error": str(exc)}


def snapshot_file_state(path: Path) -> dict[str, Any]:
    """Capture existence, mtime_ns, and SHA-256 for side-effect verification."""
    if not path.is_file():
        return {"path": str(path), "exists": False, "mtime_ns": None, "sha256": None}
    stat = path.stat()
    return {
        "path": str(path),
        "exists": True,
        "mtime_ns": stat.st_mtime_ns,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def verify_file_untouched(before: dict[str, Any], path: Path) -> dict[str, Any]:
    after = snapshot_file_state(path)
    untouched = (
        before["exists"] == after["exists"]
        and before["mtime_ns"] == after["mtime_ns"]
        and before["sha256"] == after["sha256"]
    )
    return {"untouched": untouched, "before": before, "after": after}


# ---------------------------------------------------------------------------
# Playwright recording & workbench interaction helpers
# ---------------------------------------------------------------------------


class NetworkRecorder:
    """Tracks console errors, HTTP errors, session close beacons, and generate/plate responses."""

    def __init__(self) -> None:
        self.console_errors: list[str] = []
        self.http_errors: list[dict[str, Any]] = []
        self.closed_sessions: list[dict[str, Any]] = []
        self.generate_plate_calls: list[dict[str, Any]] = []
        self.legacy_generate_calls: list[dict[str, Any]] = []

    def attach(self, page: Any) -> None:
        def on_console(msg: Any) -> None:
            if msg.type == "error":
                self.console_errors.append(msg.text)

        def on_response(resp: Any) -> None:
            url = resp.url
            if "/api/session/close" in url:
                try:
                    req_body = resp.request.post_data_json
                except Exception:
                    req_body = None
                self.closed_sessions.append({"status": resp.status, "body": req_body})
            if "/api/" in url and resp.status >= 400 and "/api/slicer/" not in url:
                try:
                    body = resp.text()[:500]
                except Exception:
                    body = ""
                self.http_errors.append({"url": url, "status": resp.status, "body": body})
            if url.endswith("/api/convert/generate-plate") or "/api/convert/generate-plate?" in url:
                payload = None
                try:
                    payload = resp.json()
                except Exception:
                    pass
                self.generate_plate_calls.append({"status": resp.status, "response": payload})
            elif url.endswith("/api/convert/generate") or "/api/convert/generate?" in url:
                payload = None
                try:
                    payload = resp.json()
                except Exception:
                    pass
                self.legacy_generate_calls.append({"status": resp.status, "response": payload})

        page.on("console", on_console)
        page.on("response", on_response)


def launch_edge_browser(pw: Any, headless: bool = True) -> tuple[Any, dict[str, Any]]:
    fallbacks: list[str] = []
    for launch_kwargs in (
        {"channel": "msedge", "headless": headless},
        {"headless": headless},
    ):
        try:
            browser = pw.chromium.launch(**launch_kwargs)
            return browser, dict(launch_kwargs)
        except Exception as exc:
            fallbacks.append(f"{launch_kwargs}: {exc}")
    raise RuntimeError(f"Could not launch browser: {fallbacks}")


def new_workbench_page(
    browser: Any,
    base_url: str,
    recorder: NetworkRecorder | None = None,
) -> tuple[Any, Any, float]:
    context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = context.new_page()
    page.set_default_timeout(25_000)
    page.on("dialog", lambda dlg: dlg.accept())
    if recorder is not None:
        recorder.attach(page)

    t0 = time.perf_counter()
    page.goto(base_url, wait_until="domcontentloaded")
    page.get_by_role("button", name="导入新对象").first.wait_for(state="visible", timeout=30_000)
    startup_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    page.wait_for_timeout(1200)
    dismiss_modals(page)
    return context, page, startup_ms


def dismiss_modals(page: Any) -> None:
    for _ in range(3):
        dismissed_any = False
        for text in ("知道了", "跳过", "放弃恢复", "关闭"):
            btn = page.get_by_role("button", name=text)
            try:
                if btn.count() > 0 and btn.first.is_visible(timeout=400):
                    btn.first.click()
                    page.wait_for_timeout(250)
                    dismissed_any = True
            except Exception:
                pass
        if not dismissed_any:
            break
    overlay = page.locator("div.fixed.inset-0")
    if overlay.count() > 0:
        for text in ("知道了", "跳过", "放弃恢复", "关闭"):
            btn = page.get_by_role("button", name=text)
            try:
                if btn.count() > 0 and btn.first.is_visible(timeout=500):
                    btn.first.click()
                    page.wait_for_timeout(300)
            except Exception:
                pass


def wait_for_workspace_idle(page: Any, timeout_ms: int = 20_000) -> None:
    """Wait until studio toolbar/object rows are no longer busy."""
    page.wait_for_function(
        """() => {
            const list = document.querySelector('.studio-object-list');
            if (list && list.getAttribute('aria-busy') === 'true') return false;
            const status = document.querySelector('.studio-operation-status');
            if (status && (status.textContent || '').includes('处理中')) return false;
            return true;
        }""",
        timeout=timeout_ms,
    )
    page.wait_for_timeout(200)


def configure_classic_rybw_and_no_crop(page: Any) -> None:
    classic_label = page.locator("label", has_text="经典 LUT")
    if classic_label.count() > 0 and classic_label.first.is_visible():
        classic_label.first.click()
        page.wait_for_timeout(300)
    else:
        classic_btn = page.get_by_role("button", name="经典 LUT")
        if classic_btn.count() > 0 and classic_btn.first.is_visible():
            classic_btn.first.click()
            page.wait_for_timeout(300)

    lut_trigger = page.get_by_test_id("lut-picker-trigger")
    lut_trigger.wait_for(state="visible", timeout=10_000)
    if "bambulab_pla_basic_rybw" not in lut_trigger.inner_text():
        lut_trigger.click()
        dialog = page.get_by_test_id("lut-picker-dialog")
        dialog.wait_for(state="visible", timeout=10_000)
        bambu_opt = dialog.locator("[data-testid^='lut-picker-brand-option-']", has_text="bambulab")
        if bambu_opt.count() == 0:
            bambu_opt = dialog.get_by_role("button", name="Bambu", exact=False)
        bambu_opt.first.click()
        page.wait_for_timeout(400)
        search_inp = dialog.get_by_test_id("lut-picker-search-input")
        if search_inp.is_enabled():
            search_inp.fill("rybw")
            page.wait_for_timeout(200)
        rybw_opt = dialog.get_by_text("bambulab_pla_basic_rybw", exact=False)
        if rybw_opt.count() == 0:
            rybw_opt = dialog.locator("button", has_text="RYBW").first
        rybw_opt.first.click()
        page.wait_for_timeout(200)
        confirm_btn = dialog.get_by_role("button", name="确认", exact=False)
        if confirm_btn.count() == 0:
            confirm_btn = dialog.get_by_role("button", name="应用", exact=False)
        if confirm_btn.count() > 0:
            confirm_btn.first.click()
        dialog.wait_for(state="hidden", timeout=10_000)
        page.wait_for_timeout(300)

    crop_switch = page.get_by_role("switch", name="上传后裁剪", exact=False)
    if crop_switch.count() > 0 and crop_switch.first.is_checked():
        page.locator("label", has_text="上传后裁剪").first.click()
        page.wait_for_timeout(200)


def import_fixture_files(page: Any, paths: list[Path]) -> None:
    import_btn = page.get_by_role("button", name="导入新对象").first
    import_btn.click()
    page.wait_for_timeout(200)
    file_input = page.locator(".studio-import-section input[type='file']").first
    file_input.wait_for(state="attached", timeout=10_000)
    file_input.set_input_files([str(p) for p in paths])
    for p in paths:
        page.locator("button.studio-object-row", has_text=p.name).first.wait_for(
            state="visible", timeout=20_000
        )
    wait_for_workspace_idle(page)


def select_project_object(page: Any, filename: str) -> None:
    btn = page.locator("button.studio-object-row", has_text=filename).first
    btn.wait_for(state="visible", timeout=15_000)
    page.wait_for_function(
        "(name) => { const el = [...document.querySelectorAll('button.studio-object-row')].find(b => b.textContent?.includes(name)); return el && !el.disabled; }",
        arg=filename,
        timeout=15_000,
    )
    btn.click()
    page.wait_for_function(
        "(name) => { const el = [...document.querySelectorAll('button.studio-object-row')].find(b => b.textContent?.includes(name)); return el && el.getAttribute('aria-pressed') === 'true' && !el.disabled; }",
        arg=filename,
        timeout=15_000,
    )
    page.wait_for_timeout(200)


def unlock_aspect_ratio(page: Any) -> None:
    panel = page.get_by_label("位置与尺寸")
    lock_box = panel.get_by_label("锁定宽高比")
    if lock_box.is_checked():
        panel.get_by_text("锁定宽高比").click()
        page.wait_for_timeout(150)


def set_transform_field(page: Any, label_substr: str, value: str) -> None:
    panel = page.get_by_label("位置与尺寸")
    inp = panel.locator("label", has_text=label_substr).locator("input")
    inp.click()
    inp.fill(value)
    inp.press("Enter")
    inp.blur()
    page.wait_for_timeout(150)


def read_transform_fields(page: Any) -> dict[str, Any]:
    panel = page.get_by_label("位置与尺寸")
    return {
        "x": panel.locator("label", has_text="X (mm)").locator("input").input_value(),
        "y": panel.locator("label", has_text="Y (mm)").locator("input").input_value(),
        "w": panel.locator("label", has_text="宽度 (mm)").locator("input").input_value(),
        "h": panel.locator("label", has_text="高度 (mm)").locator("input").input_value(),
        "rot": panel.locator("label", has_text="旋转").locator("input").input_value(),
        "locked": panel.get_by_label("锁定宽高比").is_checked(),
    }


def read_stack_tab_rows(page: Any) -> dict[str, Any]:
    """Read active selection swatch, source badge, and physical B2T stack rows from ObjectStackTab."""
    stack_tab = page.get_by_test_id("inspector-tab-stack")
    if stack_tab.count() > 0:
        stack_tab.first.click()
    else:
        page.get_by_role("tab", name="堆叠").click()
    page.wait_for_timeout(300)
    layer_list = page.get_by_test_id("stack-layer-list")
    if layer_list.count() == 0 or not layer_list.first.is_visible():
        return {"available": False, "rows": [], "extruders_b2t": []}

    swatch_el = page.get_by_test_id("stack-selection-swatch")
    source_el = page.get_by_test_id("stack-recipe-source")
    rows_data = page.evaluate(
        r"""() => {
            const list = document.querySelector('[data-testid="stack-layer-list"]');
            if (!list) return [];
            return Array.from(list.querySelectorAll('li')).map((li) => {
                const idx = Number(li.getAttribute('data-physical-slice-index'));
                const role = li.getAttribute('data-slice-role') || '';
                const optIdx = li.getAttribute('data-optical-layer-index');
                const text = (li.innerText || li.textContent || '').trim();
                const extMatch = text.match(/(?:^|[^A-Za-z])E(\d+)(?=\D|$)/);
                const swatch = li.querySelector('[data-testid^="stack-layer-swatch-"], span[style*="background-color"]');
                return {
                    physical_slice_index: Number.isFinite(idx) ? idx : null,
                    role,
                    optical_layer_index: optIdx !== null ? Number(optIdx) : null,
                    extruder: extMatch ? Number(extMatch[1]) : null,
                    swatch_title: swatch ? swatch.getAttribute('title') : null,
                    swatch_bg: swatch ? getComputedStyle(swatch).backgroundColor : null,
                    text,
                };
            });
        }"""
    )
    rows_sorted = sorted(
        rows_data,
        key=lambda r: (r["physical_slice_index"] if r["physical_slice_index"] is not None else 9999),
    )
    return {
        "available": True,
        "selection_hex": swatch_el.get_attribute("title") if swatch_el.count() > 0 else None,
        "recipe_source": source_el.inner_text().strip() if source_el.count() > 0 else None,
        "rows": rows_sorted,
        "extruders_b2t": [r["extruder"] for r in rows_sorted],
    }


def apply_local_recolor(
    page: Any,
    *,
    img_width_px: float,
    img_height_px: float,
    u: float,
    v: float,
    target_hex: str,
    out_screenshot: Path | None = None,
    fallback_palette_index: int = 2,
    trigger_preview: bool = True,
    clear_existing_selection: bool = False,
) -> dict[str, Any]:
    """Open Preview -> Color Settings -> 2D Color/Magic-Wand overlay, click normalized (u, v), and replace with ``target_hex``."""
    if trigger_preview:
        preview_btn = page.locator("[data-tutorial='preview-button'] button").first
        preview_btn.wait_for(state="visible", timeout=10_000)
        page.wait_for_function(
            "() => { const b = document.querySelector(\"[data-tutorial='preview-button'] button\"); return b && !b.disabled; }",
            timeout=25_000,
        )
        preview_btn.click()
        page.wait_for_timeout(600)

    color_tab = page.get_by_test_id("inspector-tab-color")
    if color_tab.count() > 0 and color_tab.first.is_visible():
        color_tab.first.click()
        page.wait_for_timeout(250)
        open_2d_btn = page.get_by_test_id("inspector-open-color-2d-btn")
        open_2d_btn.wait_for(state="visible", timeout=15_000)
        page.wait_for_function(
            "() => { const b = document.querySelector('[data-testid=\"inspector-open-color-2d-btn\"]'); return Boolean(b && !b.disabled); }",
            timeout=25_000,
        )
        open_2d_btn.click()
    else:
        color_subtab = page.get_by_test_id("subtab-converter-color")
        if color_subtab.count() > 0 and color_subtab.first.is_visible():
            color_subtab.first.click()
        else:
            page.get_by_role("tab", name="颜色调整", exact=False).first.click()

    overlay = page.get_by_test_id("image-editor-color2d-view")
    if overlay.count() == 0:
        overlay = page.get_by_test_id("color-2d-overlay")
    overlay.wait_for(state="visible", timeout=20_000)
    container = overlay.get_by_test_id("color-preview-2d-container").first
    if container.count() == 0:
        container = overlay.locator("canvas, img").first
    container.wait_for(state="visible", timeout=25_000)
    page.wait_for_function(
        """() => {
            const el = document.querySelector('[data-testid="color-preview-2d-container"]')
                || document.querySelector('[data-testid="image-editor-color2d-view"] canvas')
                || document.querySelector('[data-testid="color-2d-overlay"] canvas');
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width > 100 && r.height > 100;
        }""",
        timeout=25_000,
    )
    page.wait_for_timeout(1500)
    wait_for_workspace_idle(page)
    if clear_existing_selection:
        clear_sel_btn = page.get_by_role("button", name="全不选", exact=False)
        if clear_sel_btn.count() > 0 and clear_sel_btn.first.is_visible():
            clear_sel_btn.first.click()
            page.wait_for_timeout(800)
            wait_for_workspace_idle(page)
    cbox = container.bounding_box()
    assert cbox is not None

    fit_scale = min(cbox["width"] / float(img_width_px), cbox["height"] / float(img_height_px))
    fitted_w = float(img_width_px) * fit_scale
    fitted_h = float(img_height_px) * fit_scale
    fitted_x = cbox["x"] + (cbox["width"] - fitted_w) / 2.0
    fitted_y = cbox["y"] + (cbox["height"] - fitted_h) / 2.0

    click_x = fitted_x + fitted_w * float(u)
    click_y = fitted_y + fitted_h * float(v)
    page.mouse.click(click_x, click_y)
    page.wait_for_timeout(1200)

    quick_panel = page.get_by_test_id("color-quick-replace-panel")
    needs_sel = quick_panel.get_by_text("先在左侧图像上选择区域", exact=False)
    used_palette_fallback = False
    if needs_sel.count() > 0 and needs_sel.first.is_visible():
        used_palette_fallback = True
        palette_btns = overlay.locator("div[role='button'][aria-pressed]")
        if palette_btns.count() > fallback_palette_index:
            palette_btns.nth(fallback_palette_index).click()
        elif palette_btns.count() > 0:
            palette_btns.first.click()
        page.wait_for_timeout(1200)

    hex_input = quick_panel.get_by_test_id("quick-replace-target-hex")
    hex_input.wait_for(state="visible", timeout=10_000)
    hex_input.fill(target_hex)
    page.wait_for_timeout(600)

    replace_btn = quick_panel.get_by_role("button", name="把选区替换成这个颜色", exact=False)
    replace_btn.wait_for(state="visible", timeout=15_000)
    page.wait_for_function(
        """() => {
            const panel = document.querySelector('[data-testid="color-quick-replace-panel"]');
            if (!panel) return false;
            const btn = Array.from(panel.querySelectorAll('button')).find((b) => (b.textContent || '').includes('把选区替换成这个颜色'));
            return Boolean(btn && !btn.disabled);
        }""",
        timeout=20_000,
    )
    replace_btn.click()
    page.wait_for_timeout(1800)
    if out_screenshot is not None:
        out_screenshot.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out_screenshot))

    back_btn = page.get_by_test_id("image-editor-back-btn")
    if back_btn.count() > 0 and back_btn.first.is_visible():
        back_btn.first.click()
        page.get_by_test_id("studio-workspace").wait_for(state="visible", timeout=15_000)
    else:
        core_subtab = page.get_by_test_id("subtab-converter-core")
        if core_subtab.count() > 0 and core_subtab.first.is_visible():
            core_subtab.first.click()
        else:
            page.keyboard.press("Escape")
        overlay.wait_for(state="hidden", timeout=10_000)
    page.wait_for_timeout(400)
    return {
        "u": u,
        "v": v,
        "target_hex": target_hex,
        "used_palette_fallback": used_palette_fallback,
    }


def read_output_button_state(page: Any) -> dict[str, Any]:
    """Inspect the workbench output button label/disabled state to check fresh vs stale download."""
    footer_actions = page.locator(".studio-output-actions")
    btn = footer_actions.locator("button[aria-label]").first
    btn.wait_for(state="visible", timeout=15_000)
    aria = btn.get_attribute("aria-label") or ""
    text = btn.inner_text().strip()
    disabled = btn.is_disabled()
    has_dropdown = footer_actions.get_by_role("button", name="切换切片软件列表", exact=False).count() > 0
    is_generate_mode = ("生成并" in aria) or ("Generate" in aria)
    return {
        "aria_label": aria,
        "text": text,
        "disabled": disabled,
        "has_dropdown": has_dropdown,
        "is_generate_mode": is_generate_mode,
    }


def trigger_workbench_export(page: Any, out_3mf_path: Path, timeout_ms: int = 120_000) -> dict[str, Any]:
    """Click the normal workbench output button (or dropdown '生成并下载 3MF' / '下载 3MF') and save."""
    out_3mf_path.parent.mkdir(parents=True, exist_ok=True)
    footer_actions = page.locator(".studio-output-actions")
    dropdown_btn = footer_actions.get_by_role("button", name="切换切片软件列表", exact=False)
    with page.expect_download(timeout=timeout_ms) as dl_info:
        if dropdown_btn.count() > 0 and dropdown_btn.is_visible():
            dropdown_btn.click()
            dl_menu_btn = page.get_by_role("button", name="生成并下载 3MF", exact=False)
            if dl_menu_btn.count() == 0 or not dl_menu_btn.first.is_visible():
                dl_menu_btn = page.get_by_role("button", name="下载 3MF", exact=False)
            dl_menu_btn.first.click()
        else:
            main_btn = footer_actions.locator("button[aria-label]").first
            main_btn.click()
    dl_info.value.save_as(str(out_3mf_path))
    raw = out_3mf_path.read_bytes()
    return {
        "path": str(out_3mf_path),
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def verify_download_after_session_close(base_url: str, download_url: str, expected_sha256: str) -> dict[str, Any]:
    full_url = f"{base_url}{download_url}" if download_url.startswith("/") else download_url
    with urllib.request.urlopen(full_url, timeout=20) as resp:
        data = resp.read()
        actual_sha = hashlib.sha256(data).hexdigest()
        return {
            "url": full_url,
            "status": resp.status,
            "bytes": len(data),
            "sha256_matches": actual_sha == expected_sha256,
        }


def run_audit_plate(
    threemf_path: Path,
    *,
    expected_spec: dict[str, Any] | None = None,
    slice_mode: str = "auto",
    slice_outdir: Path | None = None,
    bambu_exe: str | None = None,
    report_path: Path | None = None,
) -> dict[str, Any]:
    """Run ``audit_plate.py`` using the backend Python environment."""
    backend_py = resolve_backend_python()
    cmd = [
        backend_py,
        str(AUDIT_SCRIPT),
        "--3mf", str(threemf_path),
    ]
    if expected_spec is not None:
        spec_path = threemf_path.with_suffix(".expected.json")
        spec_path.write_text(json.dumps(expected_spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        cmd.extend(["--expected", str(spec_path)])
    if slice_mode == "require":
        cmd.extend(["--slice", "--require-slice"])
    elif slice_mode == "auto":
        cmd.append("--slice")
    else:
        cmd.append("--no-slice")
    if bambu_exe:
        cmd.extend(["--bambu-exe", bambu_exe])
    if slice_outdir is not None and slice_mode in ("auto", "require"):
        cmd.extend(["--slice-outdir", str(slice_outdir)])
    out_json = report_path or threemf_path.with_suffix(".audit.json")
    cmd.extend(["--out", str(out_json), "--quiet"])

    proc = subprocess.run(
        cmd,
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=240,
    )
    report = json.loads(out_json.read_text(encoding="utf-8")) if out_json.is_file() else {}
    return {
        "returncode": proc.returncode,
        "bambu_exe_detected": resolve_bambu_exe(bambu_exe) if slice_mode in ("auto", "require") else None,
        "stdout_tail": proc.stdout.splitlines()[-20:],
        "stderr_tail": proc.stderr.splitlines()[-20:],
        "report_path": str(out_json),
        "verification": report.get("verification"),
        "report": report,
    }
