"""Unit tests for GitHub Releases update checking and /api/system/check-update."""

from __future__ import annotations

import io
import json
from urllib.error import HTTPError, URLError

import pytest
from fastapi.testclient import TestClient

from api.app import app
from core import app_updates


class _FakeResponse:
    def __init__(self, payload: object) -> None:
        self._raw = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        return False


def test_compare_release_versions_handles_samina_and_semver() -> None:
    assert app_updates.compare_release_versions("v2.0.1-samina.2", "2.0.1") == 1
    assert app_updates.compare_release_versions("v2.0.1-samina.10", "2.0.1-samina.2") == 1
    assert app_updates.compare_release_versions("v2.0.1-samina.2", "2.0.1-samina.2") == 0
    assert app_updates.compare_release_versions("v2.0.1-samina.1", "2.0.1-samina.2") == -1
    assert app_updates.compare_release_versions("v2.0.2", "2.0.1-samina.9") == 1
    assert app_updates.compare_release_versions("v2.0.2-rc.1", "2.0.2") == -1
    assert app_updates.compare_release_versions("v2.0.2-rc.2", "2.0.2-rc.1") == 1


def test_check_github_release_update_detects_newer_release(monkeypatch: pytest.MonkeyPatch) -> None:
    sample_release = {
        "tag_name": "v2.0.1-samina.2",
        "name": "Samina Studio v2.0.1-samina.2 (Windows x64)",
        "html_url": "https://github.com/Samm-Fang/Samina-Studio/releases/tag/v2.0.1-samina.2",
        "published_at": "2026-12-07T16:08:13Z",
        "body": "## Highlights\n- Faster 3D preview\n- Preset gamut inspection",
        "prerelease": False,
        "assets": [
            {
                "name": "Samina-Studio-Setup.exe",
                "size": 84_000_000,
                "browser_download_url": "https://github.com/Samm-Fang/Samina-Studio/releases/download/v2.0.1-samina.2/Samina-Studio-Setup.exe",
                "content_type": "application/octet-stream",
            }
        ],
    }

    def fake_urlopen(request, timeout=None):
        assert request.full_url.endswith("/repos/Samm-Fang/Samina-Studio/releases/latest")
        assert timeout == app_updates.REQUEST_TIMEOUT_SECONDS
        return _FakeResponse(sample_release)

    monkeypatch.setattr(app_updates, "urlopen", fake_urlopen)

    result = app_updates.check_github_release_update("2.0.1")
    assert result.has_update is True
    assert result.current_version == "2.0.1"
    assert result.latest_version == "2.0.1-samina.2"
    assert result.repo == "Samm-Fang/Samina-Studio"
    assert len(result.assets) == 1
    assert result.assets[0].name == "Samina-Studio-Setup.exe"

    same = app_updates.check_github_release_update("v2.0.1-samina.2")
    assert same.has_update is False


def test_check_github_release_update_falls_back_from_404_latest(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def fake_urlopen(request, timeout=None):
        calls.append(request.full_url)
        if request.full_url.endswith("/releases/latest"):
            raise HTTPError(request.full_url, 404, "Not Found", hdrs=None, fp=io.BytesIO(b""))
        return _FakeResponse(
            [
                {"tag_name": "v2.0.2-draft", "draft": True},
                {
                    "tag_name": "v2.0.2-rc.1",
                    "name": "RC 1",
                    "html_url": "https://github.com/Samm-Fang/Samina-Studio/releases/tag/v2.0.2-rc.1",
                    "published_at": "2026-12-09T00:00:00Z",
                    "body": "Release candidate",
                    "prerelease": True,
                    "draft": False,
                    "assets": [],
                },
            ]
        )

    monkeypatch.setattr(app_updates, "urlopen", fake_urlopen)

    result = app_updates.check_github_release_update("2.0.1")
    assert len(calls) == 2
    assert result.latest_version == "2.0.2-rc.1"
    assert result.prerelease is True
    assert result.has_update is True


def test_check_github_release_update_handles_rate_limit_and_network_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fake_rate_limit(request, timeout=None):
        raise HTTPError(request.full_url, 403, "Forbidden", hdrs=None, fp=io.BytesIO(b""))

    monkeypatch.setattr(app_updates, "urlopen", fake_rate_limit)
    with pytest.raises(app_updates.UpdateCheckError) as exc_info:
        app_updates.check_github_release_update("2.0.1")
    assert exc_info.value.code == "rate_limited"
    assert exc_info.value.status_code == 429

    def fake_network(request, timeout=None):
        raise URLError("offline")

    monkeypatch.setattr(app_updates, "urlopen", fake_network)
    with pytest.raises(app_updates.UpdateCheckError) as net_exc:
        app_updates.check_github_release_update("2.0.1")
    assert net_exc.value.code == "network_error"
    assert net_exc.value.status_code == 502


def test_api_check_update_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        app_updates,
        "check_github_release_update",
        lambda current_version: app_updates.UpdateCheckResult(
            repo="Samm-Fang/Samina-Studio",
            current_version=current_version,
            latest_version="2.0.1-samina.2",
            release_name="Samina Studio v2.0.1-samina.2",
            release_url="https://github.com/Samm-Fang/Samina-Studio/releases/tag/v2.0.1-samina.2",
            releases_page_url="https://github.com/Samm-Fang/Samina-Studio/releases",
            published_at="2026-12-07T16:08:13Z",
            release_notes="Changelog",
            prerelease=False,
            has_update=True,
            assets=[],
        ),
    )

    client = TestClient(app)
    response = client.get("/api/system/check-update", params={"current_version": "2.0.1"})
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "success"
    assert payload["has_update"] is True
    assert payload["latest_version"] == "2.0.1-samina.2"
    assert payload["repo"] == "Samm-Fang/Samina-Studio"


def test_api_check_update_endpoint_maps_domain_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_check(_current_version: str):
        raise app_updates.UpdateCheckError("network_error", "GitHub unreachable", status_code=502)

    monkeypatch.setattr(app_updates, "check_github_release_update", fail_check)

    client = TestClient(app)
    response = client.get("/api/system/check-update")
    assert response.status_code == 502
    assert "GitHub unreachable" in response.json()["detail"]
