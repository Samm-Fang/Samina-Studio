"""Unit tests for Samina independent settings namespace and legacy Lumina migration (P12 / §15.4)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.routers import system
from api.schemas.system import UserSettings


def test_resolve_samina_settings_file_isolation():
    assert system.resolve_samina_settings_file({}) == Path("samina_settings.json")
    assert system.resolve_samina_settings_file({"SAMINA_SETTINGS_PATH": "C:/tmp/custom_samina.json"}) == Path(
        "C:/tmp/custom_samina.json"
    )
    assert system.resolve_samina_settings_file({"LUMINA_SETTINGS_PATH": "C:/tmp/user_settings.json"}) == Path(
        "C:/tmp/samina_user_settings.json"
    )
    with pytest.raises(ValueError, match="SAMINA_SETTINGS_PATH"):
        system.resolve_samina_settings_file({"SAMINA_SETTINGS_PATH": "relative/samina.json"})


def test_samina_settings_save_and_explicit_legacy_migration_preserves_legacy_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    legacy_path = tmp_path / "user_settings.json"
    samina_path = tmp_path / "samina_settings.json"
    legacy_payload = {
        "language": "en",
        "theme": "dark",
        "printer_model": "bambu-x1c",
        "unknown_future_flag": "keep-me",
    }
    legacy_raw = json.dumps(legacy_payload, indent=2)
    legacy_path.write_text(legacy_raw, encoding="utf-8")

    monkeypatch.setattr(system, "SETTINGS_FILE", legacy_path)
    monkeypatch.setattr(system, "SAMINA_SETTINGS_FILE", samina_path)

    # Initial read reports legacy available without mutating anything
    initial = system.get_samina_settings()
    assert initial["namespace"] == "samina"
    assert initial["legacy_available"] is True
    assert initial["migrated_from_lumina"] is False
    assert not samina_path.exists()

    # Explicit one-time migration copies valid fields + preserves unknown fields without touching legacy file
    migrated = system.migrate_legacy_lumina_settings()
    assert migrated["status"] == "migrated"
    assert migrated["legacy_preserved"] is True
    assert "language" in migrated["migrated_fields"]
    assert "theme" in migrated["migrated_fields"]
    assert "unknown_future_flag" in migrated["unknown_fields"]
    assert samina_path.exists()
    assert legacy_path.read_text(encoding="utf-8") == legacy_raw

    # Subsequent Samina save writes ONLY samina_settings.json, never touching user_settings.json
    updated = UserSettings(language="zh", theme="light", printer_model="bambu-h2d")
    save_resp = system.save_samina_settings(updated)
    assert save_resp.status == "success"
    assert legacy_path.read_text(encoding="utf-8") == legacy_raw

    after = system.get_samina_settings()
    assert after["migrated_from_lumina"] is True
    assert after["settings"]["language"] == "zh"
    assert after["settings"]["printer_model"] == "bambu-h2d"
