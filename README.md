<div align="center">

<img src="assets/readme/samina-splash-hero.png" alt="Samina Studio — Garnet Splash Screen" width="820">

# Samina Studio

**Multi-Material Color Studio · Windows-First Desktop Workspace for Multi-Material FDM Printing**

[English](README.md) · [简体中文](README_CN.md) · [Latest Windows Release](https://github.com/Samm-Fang/Samina-Studio/releases/latest) · [Changelog](CHANGELOG.md)

[![Release](https://img.shields.io/github/v/release/Samm-Fang/Samina-Studio?label=Release&color=c73320)](https://github.com/Samm-Fang/Samina-Studio/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-c96f78)](#install-and-run)
[![License](https://img.shields.io/badge/License-AGPL--3.0-534f4f)](LICENSE)

</div>

---

**Samina Studio** (short for **Samm’s Lumina**) is a community fork of [Lumina Studio 2](https://github.com/lumina-layer-studio/Lumina-Layers) focused on high-density desktop UX and multi-object plate workflows. Arrange bitmaps and native SVGs on the same build plate, edit and match colours per object, inspect predicted colours, layer masks, and effective process parameters, and export a ready-to-slice 3MF.

> The wolf character featured on the splash screen is lead developer Samm Fang’s OC **Garnet**, holding a **reed pen**—the same emblem that forms the Samina Studio logo.

## Interface Showcase

Samina Studio adopts a calm, whisper-warm **Material Design 3** high-density desktop aesthetic with independent Light and Dark surface tokens—while guaranteeing **artwork colour immunity** so source images, filament swatches, and predicted print colours never shift with the UI theme.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/samina-workbench-light.png" alt="Samina Studio Light Workbench" width="100%">
      <sub><b>Multi-Object Conversion Workbench (Light)</b> · 3D textured build plate, dual-scope inspector, and up to 30-layer stacking</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/samina-workbench-dark.png" alt="Samina Studio Dark Workbench" width="100%">
      <sub><b>Multi-Object Conversion Workbench (Dark)</b> · Independent warm charcoal tokens with artwork colour immunity</sub>
    </td>
  </tr>
</table>

### Filament Optics & Reachable Gamut Explorer

Combine real measured profiles from printed gradient cards with **Saunderson-KM v3** virtual filament optics. Enumerate thousands of multi-layer recipes on white or black substrates and inspect coverage across **Hue × Saturation**, **Hue × Lightness**, **CIELAB Convex Hull**, and **RGB Projection** views with live target-colour reachability probing.

<div align="center">
  <img src="assets/readme/samina-gamut-analysis.png" alt="Samina Studio Reachable Gamut Analysis Workbench" width="96%">
  <br>
  <sub><b>Reachable Gamut Analysis Workbench</b> · Live 5-filament CMYKW gamut visualization across 3,125 enumerated 5-layer recipes</sub>
</div>

## From Artwork to a Plate 3MF

1. **Multi-Object Build Plate**: Import PNGs, general bitmaps, or native SVGs in the **Image Conversion** workspace. Choose your printer, nozzle, and plate type, arrange objects freely in 2D/3D, and toggle between **Global** and **Object** scopes in the 5-tab right inspector.
2. **Dual-Mode Colour Matching**: Match colours with measured filament archives, virtual materials, or classic LUTs. Use **Detail / Hue-Coverage Priority** to preserve fine linework and small accents, or **Gradient Priority** for smooth tonal transitions—with optional unlocking up to **30 stacked layers**.
3. **Built-In Image Editor & Vectorization**: Crop, rotate, adjust levels/curves, paint with brush/eraser strokes, or use **2D Color & Wand** to retarget local regions and pin recipes. **Image to Vector** converts a bitmap into a native SVG in place while preserving plate layout and undo history.
4. **Full-Plate Verification & 3MF Export**: Inspect overall predicted colours, per-layer masks, effective process parameters, and Z-stack plans. Save everything into a self-contained `.samina.json` project and export the on-plate objects together as a single 3MF with filament mapping, height-range backing infill overrides, and wipe tower metadata.

## Highlights

- **Custom Frameless Transparent Splash Screen**: Pop-out Garnet artwork over a large-radius split card, paired with a per-launch random developer note and real startup-checkpoint progress tracking.
- **MD3 Material & LUT Libraries**: Two-column local & cloud browsers with collapsible filter sidebars, 3D calibration card thumbnails, secondary TD/sRGB calibration, and version rollback.
- **Built-In GitHub Releases Update Checker**: Check for new `Samm-Fang/Samina-Studio` releases, view release notes, and jump straight to Windows installers from the header menu, Settings, or About dialog.
- **Creative Modes & Specialized Workspaces**: Dedicated **Model Texturing** workspace, **Large-Format Tiling** for oversized prints, plus keychain loops, magnet cavities, heightmap relief, and cloisonné structures.
- **Lumina 2.x Interoperability**: Import existing Lumina 2.x projects and export compatible copies with a detailed difference report.

## Physical Print Gallery & Calibration Cards

> The physical print showcase and calibration card photos below are carried from the upstream Lumina-Layers community gallery; copyright remains with their respective creators. See the [image source record](assets/readme/SOURCES.md).

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-artwork-range.png" alt="Artwork range physical prints" width="100%">
      <sub>Multi-layer FDM colour reproduction across diverse art styles</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-color-counts.png" alt="Filament count comparison prints" width="100%">
      <sub>Physical prints across different filament slot budgets and layer stacks</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-creative-objects.png" alt="Creative relief and functional objects" width="100%">
      <sub>Keychains, fridge magnets, relief surfaces, and cloisonné accents</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-large-format.png" alt="Large format tiled prints" width="100%">
      <sub>Large-format multi-plate tiling beyond a single build volume</sub>
    </td>
  </tr>
</table>

<details>
<summary>Expand: More form factors &amp; gradient calibration cards</summary>
<br>
<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-form-factors.png" alt="Form factors showcase" width="100%">
      <sub>Additional object form factors and print applications</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/calibration-1x.png" alt="Single gradient calibration card" width="48%">
      <img src="assets/readme/calibration-2x.png" alt="Dual-substrate gradient calibration card" width="48%">
      <br>
      <sub>Black/white substrate gradient calibration cards for measured filament profiles</sub>
    </td>
  </tr>
</table>
</details>

## Install and Run

### Windows Installer (Recommended)

Download the latest `Samina-Studio-*-win-x64.exe` installer (alongside its `.sha256` checksum) from [GitHub Releases](https://github.com/Samm-Fang/Samina-Studio/releases/latest). The installer bundles Electron and the complete Python 3.12 backend runtime—no manual environment setup required.

### Run from Source

These commands are for Windows PowerShell. We recommend **64-bit CPython 3.12**, **Node.js 24.x**, and **pnpm 10.33.2**.

```powershell
git clone https://github.com/Samm-Fang/Samina-Studio.git
cd Samina-Studio
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
pnpm --dir frontend install --frozen-lockfile
pnpm --dir electron install --frozen-lockfile
pnpm --dir electron start
```

Electron starts and manages the local Python backend and Vite frontend automatically. For browser use, run `python start_all.py` from the repository root and open the frontend URL printed in the terminal. See the [desktop source setup guide](docs/desktop-electron.md) for platform details, native dependencies, and troubleshooting.

## Development and Verification

| Looking for | Start here |
| --- | --- |
| Scope, known limits, and remaining acceptance checks | [Implementation plan](plan.md) |
| Test results, sample projects, and slicer evidence | [Implementation log](docs/samina-refactor-progress.md) |
| Backend, frontend, desktop host, and code entry points | [Code map](CONTEXT-MAP.md) |
| 3MF settings and slicer differences | [3MF export notes](docs/3mf-metadata-export.md) |
| Test commands and issue reproduction | [Test guide](docs/test_operations.md), [bug report guide](docs/bug-report-reproducibility.md) |

Local development uses FastAPI, React 19 / TypeScript, Zustand, Three.js, and Electron. For bug reports, include the version/commit, a minimal reproducible image or project, printer and nozzle settings, and expected vs. actual results.

## Credits, Upstream, and Licensing

<img src="frontend/public/samina-workspace-watermark.webp" alt="Samina Studio wordmark" width="180" align="right">

Samina Studio is built on [Lumina-Layers (Lumina Studio 2)](https://github.com/lumina-layer-studio/Lumina-Layers). Special thanks to **FatCat (大胖肥猫)** and the [Lumina-Layers contributors](https://github.com/lumina-layer-studio/Lumina-Layers/graphs/contributors), as well as HueForge, AutoForge, [ChromaStack](https://github.com/borealis-zhe/ChromaStack), [LD_ColorLayering](https://github.com/Luban-Daddy/LD_ColorLayering), and [ChromaPrint3D](https://github.com/Neroued/ChromaPrint3D) for sharing their work. Upstream calibration guides live in the [Lumina Wiki](https://wiki.luminastudio.com.cn/), and community showcase credits are tracked in [image source record](assets/readme/SOURCES.md).

See the [AGPL-3.0-only license](LICENSE) and [licensing notes](LICENSING.md). Independent components, dependencies, and images carry their own terms in [third-party notices](THIRD_PARTY_NOTICES.md). For use and attribution of generated models and prints, see [output terms](OUTPUT-TERMS.md) and [commercial authorization notes](COMMERCIAL-LICENSE.md).
