"""GitHub Releases update checker for Samina Studio.
Samina Studio 的 GitHub Releases 检查更新模块。
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

DEFAULT_GITHUB_REPO = "Samm-Fang/Samina-Studio"
GITHUB_API_BASE = "https://api.github.com"
REQUEST_TIMEOUT_SECONDS = 8.0
MAX_RELEASE_NOTES_CHARS = 4000

_VERSION_RE = re.compile(
    r"^[vV]?\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+](.+))?$"
)
_SAMINA_POST_RE = re.compile(r"^samina\.(\d+)$", re.IGNORECASE)
_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


class UpdateCheckError(RuntimeError):
    """Domain error raised when querying GitHub Releases fails."""

    def __init__(self, code: str, message: str, *, status_code: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class ReleaseAssetInfo:
    """Downloadable release asset metadata from GitHub Releases."""

    name: str
    size: int
    download_url: str
    content_type: str = ""


@dataclass(frozen=True)
class UpdateCheckResult:
    """Normalized GitHub Releases update check response."""

    repo: str
    current_version: str
    latest_version: str
    release_name: str
    release_url: str
    releases_page_url: str
    published_at: str | None
    release_notes: str
    prerelease: bool
    has_update: bool
    assets: list[ReleaseAssetInfo] = field(default_factory=list)


def resolve_update_repo(repo: str | None = None) -> str:
    """Resolve and validate the GitHub owner/repo slug for release checks."""
    candidate = (repo or os.environ.get("SAMINA_UPDATE_REPO") or DEFAULT_GITHUB_REPO).strip()
    if not _REPO_RE.match(candidate):
        return DEFAULT_GITHUB_REPO
    return candidate


def resolve_local_app_version(repo_root: Path | None = None) -> str:
    """Read local app version from frontend/package.json or electron/package.json."""
    root = repo_root or Path(__file__).resolve().parent.parent
    for rel in ("frontend/package.json", "electron/package.json"):
        pkg_path = root / rel
        if not pkg_path.is_file():
            continue
        try:
            payload = json.loads(pkg_path.read_text(encoding="utf-8"))
            version = str(payload.get("version") or "").strip()
            if version:
                return version
        except (OSError, ValueError, TypeError):
            continue
    return "2.0.1"


def normalize_version_string(raw: str) -> str:
    """Strip whitespace and leading 'v' prefix from a version string."""
    cleaned = raw.strip()
    if cleaned.startswith(("v", "V")):
        cleaned = cleaned[1:].strip()
    return cleaned


def _parse_prerelease_parts(suffix: str) -> tuple[tuple[int, int | str], ...]:
    parts: list[tuple[int, int | str]] = []
    for token in re.split(r"[.-]+", suffix.strip()):
        if not token:
            continue
        if token.isdigit():
            parts.append((0, int(token)))
        else:
            parts.append((1, token.lower()))
    return tuple(parts)


def parse_release_version(raw: str) -> tuple[int, int, int, int, int, tuple[tuple[int, int | str], ...]] | None:
    """Parse a release tag/version into a comparable tuple.

    Ordering rules tailored to Samina Studio releases:
    - ``2.0.1-rc.1`` < ``2.0.1`` < ``2.0.1-samina.1`` < ``2.0.1-samina.2`` < ``2.0.2``
    """
    match = _VERSION_RE.match(raw.strip())
    if not match:
        return None
    major = int(match.group(1))
    minor = int(match.group(2) or 0)
    patch = int(match.group(3) or 0)
    suffix = (match.group(4) or "").strip()

    if not suffix:
        return (major, minor, patch, 0, 0, ())

    samina_match = _SAMINA_POST_RE.match(suffix)
    if samina_match:
        return (major, minor, patch, 1, int(samina_match.group(1)), ())

    return (major, minor, patch, -1, 0, _parse_prerelease_parts(suffix))


def compare_release_versions(latest: str, current: str) -> int:
    """Compare two version strings: >0 if latest > current, 0 if equal, <0 otherwise."""
    norm_latest = normalize_version_string(latest)
    norm_current = normalize_version_string(current)
    if norm_latest.lower() == norm_current.lower():
        return 0

    parsed_latest = parse_release_version(norm_latest)
    parsed_current = parse_release_version(norm_current)
    if parsed_latest is not None and parsed_current is not None:
        if parsed_latest > parsed_current:
            return 1
        if parsed_latest < parsed_current:
            return -1
        return 0

    return 1 if norm_latest and norm_latest != norm_current else 0


def _github_get_json(url: str, *, user_agent: str, timeout: float) -> Any:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": user_agent,
        "X-GitHub-Api-Version": "2022-11-28",
    }
    token = (os.environ.get("SAMINA_GITHUB_TOKEN") or os.environ.get("GITHUB_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = Request(url, headers=headers, method="GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            raw_body = response.read().decode("utf-8")
    except HTTPError as exc:
        status = int(getattr(exc, "code", 502) or 502)
        if status == 404:
            raise UpdateCheckError(
                "not_found",
                "No published GitHub release was found.",
                status_code=404,
            ) from exc
        if status in (403, 429):
            raise UpdateCheckError(
                "rate_limited",
                "GitHub API rate limit reached. Please try again later or open GitHub Releases directly.",
                status_code=429,
            ) from exc
        raise UpdateCheckError(
            "upstream_http_error",
            f"GitHub Releases returned HTTP {status}.",
            status_code=502,
        ) from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise UpdateCheckError(
            "network_error",
            f"Unable to reach GitHub Releases: {exc}",
            status_code=502,
        ) from exc

    try:
        return json.loads(raw_body)
    except ValueError as exc:
        raise UpdateCheckError(
            "invalid_response",
            "GitHub Releases returned invalid JSON.",
            status_code=502,
        ) from exc


def _extract_assets(raw_assets: Any) -> list[ReleaseAssetInfo]:
    if not isinstance(raw_assets, list):
        return []
    assets: list[ReleaseAssetInfo] = []
    for item in raw_assets:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        download_url = str(item.get("browser_download_url") or "").strip()
        if not name or not download_url.startswith("https://"):
            continue
        raw_size = item.get("size")
        size = int(raw_size) if isinstance(raw_size, int) and raw_size >= 0 else 0
        content_type = str(item.get("content_type") or "").strip()
        assets.append(
            ReleaseAssetInfo(
                name=name,
                size=size,
                download_url=download_url,
                content_type=content_type,
            )
        )
    return assets


def check_github_release_update(
    current_version: str,
    *,
    repo: str | None = None,
    timeout: float = REQUEST_TIMEOUT_SECONDS,
) -> UpdateCheckResult:
    """Query GitHub Releases for the latest release and compare against current_version."""
    resolved_repo = resolve_update_repo(repo)
    resolved_current = normalize_version_string(current_version) or resolve_local_app_version()
    releases_page_url = f"https://github.com/{resolved_repo}/releases"
    user_agent = f"Samina-Studio/{resolved_current}"

    latest_url = f"{GITHUB_API_BASE}/repos/{resolved_repo}/releases/latest"
    release_payload: dict[str, Any] | None = None
    try:
        data = _github_get_json(latest_url, user_agent=user_agent, timeout=timeout)
        if isinstance(data, dict):
            release_payload = data
    except UpdateCheckError as exc:
        if exc.code != "not_found":
            raise
        list_url = f"{GITHUB_API_BASE}/repos/{resolved_repo}/releases?per_page=5"
        items = _github_get_json(list_url, user_agent=user_agent, timeout=timeout)
        if isinstance(items, list):
            for entry in items:
                if isinstance(entry, dict) and not entry.get("draft"):
                    release_payload = entry
                    break
        if release_payload is None:
            raise UpdateCheckError(
                "not_found",
                f"No published releases found for {resolved_repo}.",
                status_code=404,
            ) from exc

    if not isinstance(release_payload, dict):
        raise UpdateCheckError(
            "invalid_response",
            "GitHub Releases returned an unexpected payload.",
            status_code=502,
        )

    tag_name = str(release_payload.get("tag_name") or "").strip()
    if not tag_name:
        raise UpdateCheckError(
            "invalid_response",
            "GitHub release payload is missing tag_name.",
            status_code=502,
        )

    release_name = str(release_payload.get("name") or tag_name).strip()
    html_url = str(release_payload.get("html_url") or releases_page_url).strip()
    if not html_url.startswith("https://"):
        html_url = releases_page_url
    published_at = release_payload.get("published_at")
    published_at_str = str(published_at).strip() if isinstance(published_at, str) and published_at.strip() else None
    raw_notes = str(release_payload.get("body") or "").strip()
    if len(raw_notes) > MAX_RELEASE_NOTES_CHARS:
        raw_notes = raw_notes[:MAX_RELEASE_NOTES_CHARS].rstrip() + "\n…"
    prerelease = bool(release_payload.get("prerelease", False))
    assets = _extract_assets(release_payload.get("assets"))

    has_update = compare_release_versions(tag_name, resolved_current) > 0

    return UpdateCheckResult(
        repo=resolved_repo,
        current_version=resolved_current,
        latest_version=normalize_version_string(tag_name) or tag_name,
        release_name=release_name,
        release_url=html_url,
        releases_page_url=releases_page_url,
        published_at=published_at_str,
        release_notes=raw_notes,
        prerelease=prerelease,
        has_update=has_update,
        assets=assets,
    )
