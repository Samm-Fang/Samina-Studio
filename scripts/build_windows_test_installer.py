"""Build a per-user Samina Windows test installer from pinned local inputs."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PRODUCT = "Samina Studio Test"
APP = f"{PRODUCT}.exe"


def quote(value: str | Path) -> str:
    text = str(value).replace("$", "$$").replace('"', '$\\"')
    if "\n" in text or "\r" in text:
        raise ValueError("Unexpected newline in installer text")
    return '"' + text + '"'


def installer_script(payload: Path, installer: Path, *, product: str = PRODUCT) -> str:
    app_exe = f"{product}.exe"
    reg_key = re.sub(r"[^A-Za-z0-9]", "", product) or "SaminaStudio"
    files = sorted(path for path in payload.rglob("*") if path.is_file())
    folders = sorted({parent for path in files for parent in path.relative_to(payload).parents},
                     key=lambda path: (-len(path.parts), str(path)))
    lines = [
        "Unicode true",
        f'Name "{product}"',
        f"OutFile {quote(installer)}",
        f'InstallDir "$LOCALAPPDATA\\Programs\\{product}"',
        "RequestExecutionLevel user",
        "SetCompressor /SOLID zlib",
        "Page instfiles",
        "UninstPage uninstConfirm",
        "UninstPage instfiles",
        'Section "Install"',
        '  SetShellVarContext current',
        '  SetOutPath "$INSTDIR"',
        f'  File /r {quote(str(payload) + "\\*")}',
        '  WriteUninstaller "$INSTDIR\\Uninstall.exe"',
        f'  CreateShortcut "$SMPROGRAMS\\{product}.lnk" "$INSTDIR\\{app_exe}" "" "$INSTDIR\\resources\\backend\\icon.ico"',
        f'  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{reg_key}" "DisplayName" "{product}"',
        f'  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{reg_key}" "UninstallString" \'"$INSTDIR\\Uninstall.exe"\'',
        "SectionEnd",
        'Section "Uninstall"',
        '  SetShellVarContext current',
        f'  Delete "$SMPROGRAMS\\{product}.lnk"',
        f'  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{reg_key}"',
    ]
    for path in files:
        target = str(path.relative_to(payload)).replace("$", "$$")
        lines.append(f'  Delete "$INSTDIR\\{target}"')
    for path in folders:
        if path.parts:
            target = str(path).replace("$", "$$")
            lines.append(f'  RMDir "$INSTDIR\\{target}"')
    lines.extend(['  Delete "$INSTDIR\\Uninstall.exe"', '  RMDir "$INSTDIR"', "SectionEnd"])
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--electron-zip", type=Path, required=True)
    parser.add_argument("--electron-shasums", type=Path, required=True)
    parser.add_argument("--makensis", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True, help="Must be a new directory")
    parser.add_argument("--product-name", type=str, default=PRODUCT)
    parser.add_argument("--package-name", type=str, default="samina-studio-test")
    parser.add_argument("--version-suffix", type=str, default="-p05-p06.test")
    parser.add_argument("--installer-name", type=str, default=None)
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("This build requires Windows")
    product_name = args.product_name.strip() or PRODUCT
    app_exe = f"{product_name}.exe"
    output = args.output_dir.resolve()
    package = json.loads((ROOT / "electron/package.json").read_text(encoding="utf-8"))
    lock = (ROOT / "electron/pnpm-lock.yaml").read_text(encoding="utf-8")
    version = re.search(r"^  electron@(\d+\.\d+\.\d+):$", lock, flags=re.MULTILINE)
    if version is None:
        raise ValueError("Electron lockfile version is missing")
    archive_name = f"electron-v{version[1]}-win32-x64.zip"
    checksums = {}
    for line in args.electron_shasums.read_text(encoding="utf-8").splitlines():
        if line.strip():
            digest, name = line.split(maxsplit=1)
            checksums[name.lstrip("*")] = digest
    with args.electron_zip.open("rb") as archive:
        if hashlib.file_digest(archive, "sha256").hexdigest() != checksums.get(archive_name):
            raise ValueError(f"SHA-256 mismatch for {archive_name}")
    output.mkdir(parents=True)
    payload = output / "app"
    with zipfile.ZipFile(args.electron_zip) as archive:
        archive.extractall(payload)
    (payload / "electron.exe").rename(payload / app_exe)
    resources = payload / "resources"
    (resources / "default_app.asar").unlink(missing_ok=True)
    desktop = resources / "app"
    desktop.mkdir(parents=True)
    electron = ROOT / "electron"
    for file in sorted(electron.iterdir()):
        if file.is_file() and (file.suffix == ".cjs" or file.name.startswith("splash-")
                               or file.name in {"splash.css", "splash.html"}):
            shutil.copy2(file, desktop)
    if (ROOT / "electron/assets").exists():
        shutil.copytree(ROOT / "electron/assets", desktop / "assets")
    (desktop / "package.json").write_text(json.dumps({
        "name": args.package_name, "productName": product_name,
        "version": package["version"] + args.version_suffix, "main": package["main"],
    }), encoding="utf-8")
    shutil.copy2(ROOT / "LICENSE", payload / "Samina-LICENSE.txt")

    backend = resources / "backend"
    subprocess.run([
        sys.executable, str(ROOT / "scripts/build_windows_backend_bundle.py"),
        "--smoke-isolated", "--output-dir", str(backend),
    ], cwd=ROOT, check=True)
    shutil.copy2(ROOT / "icon.ico", backend)
    installer_filename = args.installer_name or f"Samina-Studio-{package['version']}-P05-P06-Test-win-x64.exe"
    location = output / installer_filename
    script = output / "install.nsi"
    script.write_text(installer_script(payload, location, product=product_name), encoding="utf-8-sig")
    subprocess.run([str(args.makensis.resolve()), "/V2", str(script)], check=True)
    with location.open("rb") as executable:
        digest = hashlib.file_digest(executable, "sha256").hexdigest()
    location.with_suffix(".sha256").write_text(f"{digest}  {location.name}\n", encoding="ascii")
    print(location)
    print(f"SHA-256 {digest}")


if __name__ == "__main__":
    main()
