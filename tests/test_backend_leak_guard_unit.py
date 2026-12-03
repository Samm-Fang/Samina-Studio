import asyncio
from pathlib import Path
import os
import time
from unittest.mock import AsyncMock

import psutil
import pytest

from api.worker_pool import WorkerPoolManager
from scripts.check_backend_leaks import run_guard


@pytest.mark.asyncio
async def test_cancelled_upload_releases_incomplete_file(tmp_path, monkeypatch) -> None:
    from api.file_bridge import upload_to_tempfile
    import config

    monkeypatch.setattr(config, "TEMP_DIR", str(tmp_path))
    upload = AsyncMock()
    upload.read.side_effect = asyncio.CancelledError
    with pytest.raises(asyncio.CancelledError):
        await upload_to_tempfile(upload, suffix=".png")
    assert list(tmp_path.iterdir()) == []


@pytest.mark.asyncio
async def test_cancelled_vectorize_discards_late_output(tmp_path, monkeypatch) -> None:
    from api.routers import vectorizer

    image = tmp_path / "input.png"
    svg = tmp_path / "late.svg"
    image.touch()
    monkeypatch.setattr(vectorizer, "ensure_png_tempfile", AsyncMock(return_value=str(image)))
    started = asyncio.Event()
    finish = asyncio.Event()

    async def run_worker(*args):
        started.set()
        await finish.wait()
        assert image.exists()
        svg.write_text("<svg/>")
        return {"svg_path": str(svg)}

    pool = AsyncMock()
    pool.submit.side_effect = run_worker
    request = asyncio.create_task(vectorizer.vectorize_image(None, "{}", pool, None))
    await started.wait()
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await request
    finish.set()
    async with asyncio.timeout(2):
        while image.exists():
            await asyncio.sleep(0.01)
    assert not svg.exists()


def test_vectorize_lifecycle() -> None:
    report = run_guard()
    assert len(report["samples"]) == 10
    assert report["surviving_workers"] == report["residual_inputs"] == 0


def _stall(marker: str) -> None:
    Path(marker).write_text(str(os.getpid()))
    time.sleep(60)


@pytest.mark.asyncio
@pytest.mark.parametrize("wait", [True, False])
async def test_shutdown_reaps_stalled_worker(tmp_path, monkeypatch, wait) -> None:
    monkeypatch.setattr("api.worker_pool._SHUTDOWN_GRACE_SECONDS", 1.0)
    pool = WorkerPoolManager(max_workers=1)
    pool.start()
    marker = tmp_path / "pid"
    task = asyncio.create_task(pool.submit(_stall, str(marker)))
    try:
        async with asyncio.timeout(30):
            while not marker.exists() or not marker.read_text():
                await asyncio.sleep(0.02)
        child = psutil.Process(int(marker.read_text()))
        await asyncio.wait_for(asyncio.to_thread(pool.shutdown, wait), timeout=8)
        with pytest.raises(RuntimeError):
            await asyncio.wait_for(task, timeout=8)
        async with asyncio.timeout(3):
            while child.is_running():
                await asyncio.sleep(0.02)
    finally:
        pool.shutdown()
        await asyncio.gather(task, return_exceptions=True)
