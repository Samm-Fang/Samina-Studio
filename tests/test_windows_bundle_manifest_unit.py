from pathlib import Path

import pytest

from scripts.build_windows_backend_bundle import ASSETS, REQUIRED, allowed, allowed_wheel_member, scan_assets


@pytest.fixture
def assets(tmp_path: Path) -> Path:
    for group in ASSETS:
        base = tmp_path / group
        base.mkdir(parents=True)
        (base / "example.dat").touch()
    (tmp_path / "lut-preset/sample.npy").touch()
    for name in REQUIRED:
        (tmp_path / name).touch()
    dist = tmp_path / "frontend/dist"
    (dist / "assets").mkdir()
    (dist / "assets/app.js").touch()
    (dist / "index.html").write_text('<script src="/assets/app.js"></script>')
    return tmp_path


def test_manifest_includes_assets_and_excludes_private_files(assets: Path) -> None:
    for name in ("logs/run.log", ".env.local", "ssl/private.key", "tests/example.py",
                 "__pycache__/app.pyc", ".aws/credentials", "secrets/token.txt"):
        path = assets / "api" / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.touch()
    files = scan_assets(assets)
    expected = {"lut-preset/sample.npy", "frontend/dist/assets/app.js"} | set(REQUIRED)
    assert set(files) == expected | {group + "/example.dat" for group in ASSETS}


@pytest.mark.parametrize("name", REQUIRED)
def test_missing_critical_file(assets: Path, name: str) -> None:
    (assets / name).unlink()
    with pytest.raises(ValueError, match="Missing required asset"):
        scan_assets(assets)


def test_missing_built_chunk(assets: Path) -> None:
    (assets / "frontend/dist/index.html").write_text('<script src="/assets/missing.js"></script>')
    with pytest.raises(ValueError, match="missing.js"):
        scan_assets(assets)

def test_wheel_keeps_opentelemetry_logs_without_admitting_private_files() -> None:
    module = Path("opentelemetry/logs/__init__.py")
    assert not allowed(module)
    assert allowed_wheel_member(module, "opentelemetry-api")
    assert not allowed_wheel_member(module, "unrelated")
    for relative in ("logging.log", "private.key", ".credentials", "cache/token.txt", "tests/example.py"):
        assert not allowed_wheel_member(module.parent / relative, "opentelemetry-api")
    assert not allowed_wheel_member(Path("foo/logs/__init__.py"), "opentelemetry-api")
    assert allowed_wheel_member(Path("certifi/cacert.pem"), "certifi")
