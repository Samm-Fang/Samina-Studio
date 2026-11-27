"""Pytest release-gated E2E regression wrapper for the Samina Workbench suite."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.workbench_e2e import common as ec


pytestmark = pytest.mark.release


def test_workbench_e2e_regression_suite(tmp_path: Path) -> None:
    """Run all 5 isolated workbench E2E samples inside tmp_path when Playwright and Node are available."""
    pw_python = ec.find_playwright_python()
    if not pw_python:
        pytest.skip("playwright Python environment is unavailable")

    node_exe = ec.find_node_exe()
    if not node_exe:
        pytest.skip("Node.js runtime is unavailable")

    vite_js = ec.REPO_ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
    if not vite_js.is_file():
        pytest.skip(f"frontend Vite installation is missing: {vite_js}")

    out_dir = tmp_path / "workbench_e2e"
    runner_script = ec.REPO_ROOT / "scripts" / "run_workbench_e2e.py"
    cmd = [
        sys.executable,
        str(runner_script),
        "--out-dir",
        str(out_dir),
    ]
    if os.environ.get("LUMINA_E2E_NO_SLICE", "").strip() == "1":
        cmd.append("--no-slice")
    else:
        cmd.append("--slice")

    proc = subprocess.run(
        cmd,
        cwd=str(ec.REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=900,
    )
    assert proc.returncode == 0, (
        f"run_workbench_e2e.py failed (rc={proc.returncode})\n"
        f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )

    summary_path = out_dir / "workbench_e2e_summary.json"
    assert summary_path.is_file(), f"Missing summary report: {summary_path}"
    summary = json.loads(summary_path.read_text(encoding="utf-8"))

    assert summary["all_passed"] is True, summary
    assert summary["repo_user_settings_check"]["untouched"] is True
    assert not summary["teardown"]["api_listening_after"]
    assert not summary["teardown"]["web_listening_after"]
    for sample_name in ("sample1", "sample2", "sample3", "sample4", "sample5"):
        assert sample_name in summary["runs"], f"Missing {sample_name} run"
        assert summary["runs"][sample_name]["returncode"] == 0
