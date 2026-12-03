"""Exercise a backend lifespan in a fresh process and private output directory."""
import argparse
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def exercise(directory: Path) -> dict:
    import psutil
    from PIL import Image
    from fastapi.testclient import TestClient
    from api.app import create_app
    from api.dependencies import file_registry, session_store, worker_pool
    from config import TEMP_DIR

    temp = Path(TEMP_DIR)
    assert temp.resolve() == directory.resolve() / "temp"
    parent = psutil.Process()
    image = Image.new("RGB", (32, 32), "white")
    image.paste("blue", (8, 8, 24, 24))
    stream = io.BytesIO()
    image.save(stream, "PNG")
    samples = []
    workers = {}
    with TestClient(create_app()) as client:
        health = client.get("/api/health").json()
        assert health["startup_stage"] == "ready" and health["ready_ms"] >= 0
        for step in range(10):
            response = client.post("/api/vectorize", files={
                "image": ("input.png", stream.getvalue(), "image/png")})
            response.raise_for_status()
            url = response.json()["svg_url"]
            download = client.get(url)
            download.raise_for_status()
            assert b"<svg" in download.content
            entries = list(temp.iterdir())
            assert len(entries) == step + 1 and all(p.suffix == ".svg" for p in entries)
            for pid in worker_pool._pool._processes:
                workers[pid] = psutil.Process(pid)
            samples.append({"round": step + 1, "parent_rss": parent.memory_info().rss,
                            "worker_rss": sum(p.memory_info().rss for p in workers.values()
                                              if p.is_running()), "temp_files": len(entries)})
        sid = session_store.create()
        final = file_registry.register_bytes(sid, b"final payload", "plate.3mf")
        closed = client.post("/api/session/close", json={"session_id": sid, "keep_file_ids": [final]})
        closed.raise_for_status()
        fetched = client.get(f"/api/files/{final}")
        fetched.raise_for_status()
        assert fetched.content == b"final payload"
        assert not session_store.exists(sid)
        assert file_registry.get_entry(final)["ttl_seconds"] > 0
    assert workers and not any(p.is_running() for p in workers.values())
    return {"samples": samples, "worker_pids": sorted(workers), "surviving_workers": 0,
            "residual_inputs": 0}


def run_guard() -> dict:
    with tempfile.TemporaryDirectory() as private:
        directory = Path(private)
        report = directory / "result.json"
        env = dict(os.environ, LUMINA_OUTPUT_DIR=private, LUMINA_MATERIALS_DIR=str(directory / "materials"),
                   LUMINA_FEEDBACK_DUMP_DIR=str(directory / "feedback"), LUMINA_BACKEND="memory",
                   LUMINA_WORKSHOP_DATA_DIR=str(directory / "workshop"),
                   LUMINA_MATERIAL_SYNC_STARTUP_REFRESH="false", LUMINA_MATERIAL_SYNC_REFRESH_INTERVAL_S="0")
        subprocess.run([sys.executable, __file__, "--child-report", str(report)], cwd=ROOT,
                       env=env, check=True, timeout=150)
        return json.loads(report.read_text(encoding="utf-8"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--child-report", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.child_report:
        sys.path.insert(0, str(ROOT))
        result = exercise(args.child_report.parent)
        args.child_report.write_text(json.dumps(result), encoding="utf-8")
    else:
        print(json.dumps(run_guard(), indent=2))
