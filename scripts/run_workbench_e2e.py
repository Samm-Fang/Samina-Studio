#!/usr/bin/env python3
"""Repeatable workbench E2E orchestrator: isolated FastAPI + Vite + Samples 1-3 + teardown checks."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.workbench_e2e import common as ec
from scripts.workbench_e2e.audit_plate import resolve_bambu_exe
from scripts.workbench_e2e.fixtures import generate_fixtures


SAMPLE_MODULES: dict[str, str] = {
    "sample1": "scripts.workbench_e2e.sample1_auto_locked_z",
    "sample2": "scripts.workbench_e2e.sample2_mixed_plate",
    "sample3": "scripts.workbench_e2e.sample3_edit_recovery_chain",
    "sample4": "scripts.workbench_e2e.sample4_creative_custom_pages",
    "sample5": "scripts.workbench_e2e.sample5_model_texture_e2e",
    "sample6": "scripts.workbench_e2e.sample6_image_editor_a20",
}


def _run_e2e_child(
    pw_python: str,
    module_name: str,
    *,
    base_url: str,
    fixtures_dir: Path,
    sample_out_dir: Path,
    slice_mode: str,
    bambu_exe: str | None,
    headed: bool,
) -> dict[str, Any]:
    cmd = [
        pw_python,
        "-m",
        module_name,
        "--base-url",
        base_url,
        "--fixtures-dir",
        str(fixtures_dir),
        "--out-dir",
        str(sample_out_dir),
    ]
    if slice_mode == "require":
        cmd.extend(["--slice", "--require-slice"])
    elif slice_mode == "auto":
        cmd.append("--slice")
    else:
        cmd.append("--no-slice")
    if bambu_exe:
        cmd.extend(["--bambu-exe", bambu_exe])
    if headed:
        cmd.append("--headed")

    child_env = os.environ.copy()
    existing_pp = child_env.get("PYTHONPATH", "")
    child_env["PYTHONPATH"] = (
        f"{ec.REPO_ROOT}{os.pathsep}{existing_pp}" if existing_pp else str(ec.REPO_ROOT)
    )

    t0 = time.perf_counter()
    proc = subprocess.run(
        cmd,
        cwd=str(ec.REPO_ROOT),
        env=child_env,
        capture_output=True,
        text=True,
        timeout=600,
    )
    elapsed_s = round(time.perf_counter() - t0, 2)
    return {
        "module": module_name,
        "cmd": cmd,
        "returncode": proc.returncode,
        "elapsed_s": elapsed_s,
        "stdout_tail": proc.stdout.splitlines()[-40:],
        "stderr_tail": proc.stderr.splitlines()[-40:],
    }


def run_suite(
    *,
    out_dir: Path,
    api_port: int = 0,
    web_port: int = 0,
    samples: list[str] | None = None,
    slice_mode: str = "auto",
    bambu_exe: str | None = None,
    headed: bool = False,
) -> dict[str, Any]:
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    selected_samples = list(samples or ["sample1", "sample2", "sample3", "sample4", "sample5"])

    fixtures_dir = out_dir / "fixtures"
    manifest = generate_fixtures(fixtures_dir)

    resolved_api_port = api_port if api_port > 0 else ec.pick_free_port("127.0.0.1")
    resolved_web_port = (
        web_port if web_port > 0 else ec.pick_free_port("127.0.0.1", exclude={resolved_api_port})
    )
    if resolved_api_port == resolved_web_port:
        raise RuntimeError(f"API and Vite ports must differ: {resolved_api_port}")

    backend_python = ec.resolve_backend_python()
    pw_python = ec.resolve_playwright_python()
    node_exe = ec.resolve_node_exe()
    detected_bambu = resolve_bambu_exe(bambu_exe) if slice_mode in ("auto", "require") else None
    if slice_mode == "require" and not detected_bambu:
        raise RuntimeError("Bambu Studio executable is required (--require-slice) but was not found.")

    repo_settings_path = ec.REPO_ROOT / "user_settings.json"
    repo_settings_before = ec.snapshot_file_state(repo_settings_path)

    isolated_settings_path = (out_dir / "user_settings.json").resolve()
    isolated_samina_settings_path = (out_dir / "samina_settings.json").resolve()
    isolated_output_dir = (out_dir / "output").resolve()
    isolated_log_dir = (out_dir / "logs").resolve()
    isolated_workshop_dir = (out_dir / "workshop").resolve()
    isolated_output_dir.mkdir(parents=True, exist_ok=True)
    isolated_log_dir.mkdir(parents=True, exist_ok=True)
    isolated_workshop_dir.mkdir(parents=True, exist_ok=True)

    summary: dict[str, Any] = {
        "head_sha": ec.get_head_sha(),
        "out_dir": str(out_dir),
        "fixtures_count": len(manifest["fixtures"]),
        "api_port": resolved_api_port,
        "web_port": resolved_web_port,
        "backend_python": backend_python,
        "playwright_python": pw_python,
        "node_exe": node_exe,
        "slice_mode": slice_mode,
        "bambu_exe": detected_bambu,
        "isolated_env": {
            "LUMINA_SETTINGS_PATH": str(isolated_settings_path),
            "SAMINA_SETTINGS_PATH": str(isolated_samina_settings_path),
            "LUMINA_OUTPUT_DIR": str(isolated_output_dir),
            "LUMINA_LOG_DIR": str(isolated_log_dir),
            "LUMINA_WORKSHOP_DATA_DIR": str(isolated_workshop_dir),
        },
        "precheck_ports": {
            "api_listening_before": ec.is_port_listening(resolved_api_port),
            "web_listening_before": ec.is_port_listening(resolved_web_port),
        },
        "servers": {},
        "runs": {},
        "teardown": {},
    }

    if summary["precheck_ports"]["api_listening_before"] or summary["precheck_ports"]["web_listening_before"]:
        raise RuntimeError(
            f"Refusing to start: port already in use before E2E run: {summary['precheck_ports']}"
        )

    api_log_path = out_dir / "api_server.log"
    vite_log_path = out_dir / "vite_server.log"
    api_proc: subprocess.Popen[Any] | None = None
    vite_proc: subprocess.Popen[Any] | None = None
    api_log_file = None
    vite_log_file = None
    samples_passed = False

    try:
        # 1. Start isolated FastAPI backend
        api_env = os.environ.copy()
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
        api_ready = ec.wait_for_http_200(
            f"http://127.0.0.1:{resolved_api_port}/api/health",
            timeout_s=90.0,
            proc=api_proc,
        )
        summary["servers"]["api"] = {"pid": api_proc.pid, "log": str(api_log_path), **api_ready}

        # 2. Start isolated Vite frontend
        vite_js = ec.REPO_ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
        if not vite_js.is_file():
            raise FileNotFoundError(f"Vite entrypoint not found: {vite_js}")
        vite_env = os.environ.copy()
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
        vite_ready = ec.wait_for_http_200(
            f"http://127.0.0.1:{resolved_web_port}/",
            timeout_s=60.0,
            proc=vite_proc,
        )
        summary["servers"]["vite"] = {"pid": vite_proc.pid, "log": str(vite_log_path), **vite_ready}

        base_url = f"http://127.0.0.1:{resolved_web_port}"

        all_ok = True
        for name in selected_samples:
            res = _run_e2e_child(
                pw_python,
                SAMPLE_MODULES[name],
                base_url=base_url,
                fixtures_dir=fixtures_dir,
                sample_out_dir=out_dir / name,
                slice_mode=slice_mode,
                bambu_exe=bambu_exe,
                headed=headed,
            )
            summary["runs"][name] = res
            if res["returncode"] != 0:
                all_ok = False
        samples_passed = all_ok
    finally:
        kill_vite = ec.kill_process_tree(vite_proc)
        kill_api = ec.kill_process_tree(api_proc)
        if vite_log_file:
            vite_log_file.close()
        if api_log_file:
            api_log_file.close()

        for _ in range(10):
            if not ec.is_port_listening(resolved_api_port) and not ec.is_port_listening(resolved_web_port):
                break
            time.sleep(0.5)

        repo_settings_check = ec.verify_file_untouched(repo_settings_before, repo_settings_path)
        summary["teardown"] = {
            "kill_vite": kill_vite,
            "kill_api": kill_api,
            "api_listening_after": ec.is_port_listening(resolved_api_port),
            "web_listening_after": ec.is_port_listening(resolved_web_port),
        }
        summary["repo_user_settings_check"] = repo_settings_check
        summary["all_passed"] = (
            samples_passed
            and not summary["teardown"]["api_listening_after"]
            and not summary["teardown"]["web_listening_after"]
            and repo_settings_check["untouched"]
        )
        summary_path = out_dir / "workbench_e2e_summary.json"
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Orchestrate repeatable Workbench E2E acceptance suite")
    parser.add_argument("--api-port", type=int, default=0, help="FastAPI port (0 = free ephemeral loopback port)")
    parser.add_argument("--web-port", type=int, default=0, help="Vite dev port (0 = free ephemeral loopback port)")
    parser.add_argument(
        "--out-dir",
        default=str(ec.REPO_ROOT / ".scratch" / "workbench_e2e"),
        help="Isolated output directory for logs, settings, fixtures, 3MFs, and reports",
    )
    parser.add_argument(
        "--samples",
        nargs="+",
        choices=sorted(SAMPLE_MODULES.keys()),
        default=["sample1", "sample2", "sample3", "sample4", "sample5"],
        help="Subset of E2E samples to run",
    )
    slice_grp = parser.add_mutually_exclusive_group()
    slice_grp.add_argument("--slice", action="store_true", help="Run Bambu Studio CLI slicing if installed (skip gracefully if missing)")
    slice_grp.add_argument("--no-slice", action="store_true", help="Skip Bambu Studio CLI slicing")
    parser.add_argument("--require-slice", action="store_true", help="Fail if Bambu Studio CLI is not installed")
    parser.add_argument("--bambu-exe", default="", help="Explicit Bambu Studio CLI path")
    parser.add_argument("--headed", action="store_true", help="Run browser non-headless")
    args = parser.parse_args(argv)

    if args.no_slice and args.require_slice:
        raise SystemExit("--no-slice and --require-slice cannot be combined")
    slice_mode = "require" if args.require_slice else ("none" if args.no_slice else "auto")

    summary = run_suite(
        out_dir=Path(args.out_dir),
        api_port=args.api_port,
        web_port=args.web_port,
        samples=args.samples,
        slice_mode=slice_mode,
        bambu_exe=args.bambu_exe or None,
        headed=args.headed,
    )
    print(
        json.dumps(
            {
                "all_passed": summary["all_passed"],
                "head_sha": summary["head_sha"],
                "out_dir": summary["out_dir"],
                "repo_user_settings_untouched": summary["repo_user_settings_check"]["untouched"],
                "summary_path": str(Path(summary["out_dir"]) / "workbench_e2e_summary.json"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if summary["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
