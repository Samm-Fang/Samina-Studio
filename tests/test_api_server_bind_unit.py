"""API server bind configuration tests.

API 服务监听配置测试。
"""

from __future__ import annotations

import pytest


def test_cli_keeps_server_entry_point(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import api_server
    import uvicorn

    calls: list[dict[str, str]] = []

    def unexpected_server(*args, **kwargs):
        raise AssertionError("CLI bypassed the server entry point")

    monkeypatch.setattr(uvicorn, "run", unexpected_server)
    monkeypatch.setenv("LUMINA_API_HOST", "127.0.0.1")
    monkeypatch.setenv("LUMINA_API_PORT", "18000")
    monkeypatch.setattr(
        api_server, "_run_server", lambda env: calls.append(dict(env)),
        raising=False,
    )
    assert api_server.main([]) == 0
    assert calls[0]["LUMINA_API_HOST"] == "127.0.0.1"
    assert calls[0]["LUMINA_API_PORT"] == "18000"


def test_api_server_defaults_preserve_existing_development_bind() -> None:
    from api_server import _resolve_server_bind

    assert _resolve_server_bind({}) == ("0.0.0.0", 8000)


def test_desktop_can_bind_backend_to_an_isolated_loopback_port() -> None:
    from api_server import _resolve_server_bind

    assert _resolve_server_bind(
        {
            "LUMINA_API_HOST": "127.0.0.1",
            "LUMINA_API_PORT": "18000",
        }
    ) == ("127.0.0.1", 18000)


@pytest.mark.parametrize(
    "port",
    ["", "0", "80", "65536", "8000x", "8.0", " 8000 "],
)
def test_api_server_rejects_invalid_or_privileged_port(port: str) -> None:
    from api_server import _resolve_server_bind

    with pytest.raises(ValueError, match="LUMINA_API_PORT"):
        _resolve_server_bind({"LUMINA_API_PORT": port})


def test_apply_default_lumina_registry_env_populates_official_sources() -> None:
    from api_server import (
        _DEFAULT_LUMINA_REGISTRY_CHANNELS,
        _DEFAULT_LUMINA_REGISTRY_URL,
        _apply_default_lumina_registry_env,
    )

    env: dict[str, str] = {}
    _apply_default_lumina_registry_env(env)
    assert env["LUMINA_MATERIAL_REGISTRY_URL"] == _DEFAULT_LUMINA_REGISTRY_URL
    assert env["LUMINA_LUT_REGISTRY_URL"] == _DEFAULT_LUMINA_REGISTRY_URL
    assert env["LUMINA_MATERIAL_REGISTRY_CHANNELS"] == _DEFAULT_LUMINA_REGISTRY_CHANNELS
    assert env["LUMINA_LUT_REGISTRY_CHANNELS"] == _DEFAULT_LUMINA_REGISTRY_CHANNELS

    custom_env = {
        "LUMINA_MATERIAL_REGISTRY_URL": "https://custom.example/v1",
        "LUMINA_LUT_REGISTRY_URL": "https://lut.example/v1",
    }
    _apply_default_lumina_registry_env(custom_env)
    assert custom_env["LUMINA_MATERIAL_REGISTRY_URL"] == "https://custom.example/v1"
    assert custom_env["LUMINA_LUT_REGISTRY_URL"] == "https://lut.example/v1"

    disabled_env = {"LUMINA_DISABLE_DEFAULT_REGISTRY": "1"}
    _apply_default_lumina_registry_env(disabled_env)
    assert "LUMINA_MATERIAL_REGISTRY_URL" not in disabled_env
    assert "LUMINA_LUT_REGISTRY_URL" not in disabled_env


def test_api_server_rejects_unsupported_bind_override() -> None:
    from api_server import _resolve_server_bind

    with pytest.raises(ValueError, match="LUMINA_API_HOST"):
        _resolve_server_bind(
            {
                "LUMINA_API_HOST": "192.168.1.5",
                "LUMINA_API_PORT": "18000",
            }
        )
