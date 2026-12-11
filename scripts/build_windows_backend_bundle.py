"""Stage the Windows CPython backend from the project's installed runtime wheels."""
import argparse
from contextlib import ExitStack
from importlib import metadata
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

if __package__:
    from .profile_backend_cold_start import ROOT, probe
else:
    from profile_backend_cold_start import ROOT, probe

ASSETS = ("api", "core", "utils", "native/lumina-svg-core", "machine_registry",
          "lut-preset", "assets", "frontend/dist")
REQUIRED = ("api_server.py", "config.py", "api/app.py", "core/converter.py",
            "utils/__init__.py", "native/lumina-svg-core/CMakeLists.txt",
            "machine_registry/registry.json", "assets/smart_8color_stacks.npy",
            "frontend/dist/index.html")
EXCLUDED = {"test", "tests", "logs", "cache", "__pycache__", "target", "build",
            "node_modules", "benchmarks", "secrets", "credentials", "site-packages"}
SECRET_EXT = {".pfx", ".p12", ".pem", ".key", ".log", ".pyc", ".pyo", ".env"}


def allowed(path: Path) -> bool:
    parts = tuple(part.lower() for part in path.parts)
    name = parts[-1]
    return (not any(p.startswith(".") or p in EXCLUDED for p in parts)
            and not name.startswith(("test_", "id_rsa", "id_ed25519"))
            and not (path.suffix.lower() != ".py" and name.startswith(("credentials.", "secrets.")))
            and name not in {"direct_url.json", "user_settings.json", "samina_settings.json"}
            and path.suffix.lower() not in SECRET_EXT)


def allowed_wheel_member(path: Path, distribution: str) -> bool:
    """Preserve OpenTelemetry's importable logs package in its own wheel."""
    if distribution == "opentelemetry-api" and path.parts[:2] == ("opentelemetry", "logs"):
        # "logs" here is a module name, not a generated log directory. Apply the
        # normal private/runtime-file filter to everything inside the package.
        return len(path.parts) > 2 and allowed(Path(*path.parts[2:]))
    return allowed(path) or path.as_posix() == "certifi/cacert.pem"


def scan_assets(root: Path) -> list[str]:
    files = set()
    for group in ASSETS:
        base = root / group
        if not base.is_dir() or base.resolve() != root.resolve() / group:
            raise ValueError(f"Missing or linked asset directory: {group}")
        found = set()
        for folder, dirs, names in os.walk(base):
            parent = Path(folder)
            dirs[:] = [d for d in dirs if allowed(Path(d)) and
                       not (parent / d).is_symlink() and not (parent / d).is_junction()]
            for name in names:
                source = parent / name
                relative = source.relative_to(root)
                if allowed(relative) and source.is_file() and not source.is_symlink():
                    found.add(relative.as_posix())
        if not found:
            raise ValueError(f"Empty asset directory: {group}")
        files.update(found)
    if not any(Path(f).suffix.lower() in {".npy", ".npz", ".json", ".msgpack"}
               for f in files if f.startswith("lut-preset/")):
        raise ValueError("Missing LUT preset data in lut-preset")
    for relative in REQUIRED:
        source = root / relative
        if not source.is_file() or source.resolve() != root.resolve() / relative:
            raise ValueError(f"Missing required asset: {relative}")
        files.add(relative)
    html = (root / "frontend/dist/index.html").read_text(encoding="utf-8")
    referenced = re.findall(r'(?:src|href)=["\']/((?:assets/)[^"\']+)', html)
    if not any(asset.endswith(".js") for asset in referenced):
        raise ValueError("Missing frontend JavaScript entry in index.html")
    for asset in referenced:
        if f"frontend/dist/{asset}" not in files:
            raise ValueError(f"Missing frontend asset: {asset}")
    return sorted(files)


def runtime_sources() -> dict[str, Path]:
    if sys.platform != "win32" or sys.version_info[:2] != (3, 12):
        raise ValueError("Windows CPython 3.12 is required")
    base = Path(sys.base_prefix)
    site = Path(sys.prefix) / "Lib/site-packages"
    sources = {}
    for name in ("python.exe", "python312.dll", "python3.dll", "vcruntime140.dll",
                 "vcruntime140_1.dll", "LICENSE.txt"):
        sources["python/" + name] = base / name
    for name in ("Lib", "DLLs"):
        for folder, dirs, names in os.walk(base / name):
            parent = Path(folder)
            dirs[:] = [d for d in dirs if allowed(Path(d))]
            for item in names:
                path = parent / item
                if allowed(path.relative_to(base)):
                    sources["python/" + path.relative_to(base).as_posix()] = path
    pending = [Requirement(line) for line in (ROOT / "requirements.txt").read_text().splitlines()
               if line.strip() and not line.startswith(("#", "-"))]
    seen = set()
    while pending:
        req = pending.pop()
        if req.marker and not req.marker.evaluate():
            continue
        dist = metadata.distribution(req.name)
        name = canonicalize_name(req.name)
        if dist.version not in req.specifier:
            raise ValueError(f"Installed {req.name} {dist.version} does not satisfy {req}")
        if name in seen:
            continue
        seen.add(name)
        pending.extend(Requirement(dep) for dep in dist.requires or [])
        if not dist.files:
            raise ValueError(f"Missing wheel manifest: {name}")
        for member in dist.files:
            path = Path(dist.locate_file(member)).resolve()
            if not path.is_relative_to(site):
                continue
            rel = path.relative_to(site)
            # certifi's public CA bundle is required for HTTPS.
            if allowed_wheel_member(rel, name):
                sources["python/Lib/site-packages/" + rel.as_posix()] = path
    native_modules = ("fatcat_metadata*.pyd", "lumina_svg_core/_lumina_svg_core*.pyd",
                      "neroued_3mf/_neroued_3mf*.pyd", "neroued_vectorizer/_core*.pyd")
    for pattern in native_modules:
        if not any(path.relative_to(site).match(pattern) for path in sources.values()
                   if path.is_relative_to(site) and path.suffix == ".pyd"):
            raise ValueError(f"Missing native backend module: {pattern}")
    for target, source in sources.items():
        if not source.is_file():
            raise ValueError(f"Missing runtime file: {target}")
    return sources


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--smoke-isolated", action="store_true")
    parser.add_argument("--output-dir", type=Path, help="Keep the assembled backend in a new directory")
    args = parser.parse_args()
    if args.dry_run and args.output_dir:
        parser.error("--dry-run cannot build an output directory")
    if not (args.dry_run or args.smoke_isolated or args.output_dir):
        parser.error("specify --dry-run, --smoke-isolated or --output-dir")
    paths = scan_assets(ROOT)
    sources = {key: ROOT / key for key in paths}
    sources.update(runtime_sources())
    pth = "python/python312._pth"
    scratch = ROOT / ".scratch"
    scratch.mkdir(exist_ok=True)
    manifest = scratch / "bundle_manifest.json"
    manifest.write_text(json.dumps({"files": sorted([*sources, pth])}, indent=2,
                                   ensure_ascii=False), encoding="utf-8")
    print(f"{manifest}: {len(sources) + 1} files", flush=True)
    if args.dry_run:
        return
    destination = args.output_dir.resolve() if args.output_dir else None
    if destination is not None:
        if destination.exists():
            raise FileExistsError(f"Output directory already exists: {destination}")
        destination.parent.mkdir(parents=True, exist_ok=True)
    with ExitStack() as stack:
        if destination is None:
            work = stack.enter_context(tempfile.TemporaryDirectory(dir=scratch))
            dest = Path(work) / "backend"
        else:
            dest = destination
        dest.mkdir(parents=True, exist_ok=False)
        try:
            for relative, source in sources.items():
                output = dest / relative
                output.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, output)
            (dest / pth).write_text("..\n.\nLib\nDLLs\nLib/site-packages\n", encoding="ascii")
        except BaseException:
            if destination is not None:
                # This invocation created the destination with exist_ok=False.
                shutil.rmtree(dest)
            raise
        if destination is not None:
            print(dest, flush=True)
        if args.smoke_isolated:
            result = probe(dest, dest / "python/python.exe", isolated=True)
            print(f"health=200 defaults=200 graceful_shutdown=true ready={result['ready_s']:.3f}s")


if __name__ == "__main__":
    main()
