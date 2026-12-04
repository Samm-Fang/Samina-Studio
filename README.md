# Samina Studio

[简体中文](README_CN.md)

<img src="frontend/public/samina-workspace-watermark.webp" alt="Samina Studio wordmark" width="200" align="right">

Samina Studio is a Windows-first desktop workspace for multi-material FDM printing. Arrange bitmaps and SVGs on the same build plate, edit and match colours for each object, then inspect the colours, layers, and process settings before exporting a 3MF to your slicer.

Save the job as a self-contained `.samina.json` project and reopen it to keep editing. Objects on the plate share filament slots and a layer plan. Each object keeps its own size, position, rotation, outline, and local colour edits. Keep parts you want to print later in the off-plate list.

## From artwork to a plate 3MF

1. In the **Image Conversion** workspace, import a bitmap or SVG, choose your printer, nozzle, and plate type, then size and arrange the objects. Use the right panel to switch between global and object settings.
2. Select a LUT or material profiles that match your filaments and run colour matching. Use **Detail / Hue-Coverage Priority** to retain small features such as eyes and linework, or **Gradient Priority** to preserve smooth transitions. The output recipe budget, input quantization, and filament slot count are separate settings.
3. Open **Image Editor** to crop, rotate, or adjust levels and curves. Use **2D Color & Wand** to change a local target colour or specify a recipe. **Image to Vector** can replace a bitmap in place with a native SVG, preserving its layout and allowing undo. Create a separate bitmap copy of an SVG to edit its pixels.
4. Inspect the overall predicted colours and individual layer masks. In **Config**, review the effective process settings and layer stack. Save the project and export the on-plate objects together as one 3MF. Check the filament mapping, layer heights, placement, and wipe tower in the slicer before printing.

## Materials and existing projects

- **Material Management** supports measured profiles from printed gradient cards and virtual filaments entered with a display colour and TD. You can look up recipes for a target colour and inspect the predicted gamut of a filament combination. Projects reference specific material profile versions so you can choose when to upgrade them.
- **Lumina 2.x projects** can be imported for further editing. To move work back to Lumina, export a compatible copy and review its difference report. Use Samina’s `.samina.json` to keep the full project.
- **Model texturing** has its own workspace. Use **large-format tiling** when artwork exceeds the build plate. The main workspace’s **Advanced Settings** holds options such as keychain loops, magnet cavities, relief, and cloisonné.

## Run

### Windows test build

If you have the P05/P06 Windows test installer, run it and open **Samina Studio Test** from the Start menu. It includes Electron and the Python backend and uses its own settings directory. The test branch adds brush and eraser strokes with undo and optional clipping to a frozen selection. See the [implementation log](docs/samina-refactor-progress.md) for what the test build covers and how it was verified.

### Run from source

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

Electron starts and manages the local backend and frontend. For browser use, run `python start_all.py` from the repository root and open the frontend address printed in the terminal. See the [desktop source setup guide](docs/desktop-electron.md) for supported platforms, native dependencies, and troubleshooting.

## Development and verification

| Looking for | Start here |
| --- | --- |
| Scope, known limits, and remaining acceptance checks | [Implementation plan](plan.md) |
| Test results, sample projects, and slicer evidence | [Implementation log](docs/samina-refactor-progress.md) |
| Backend, frontend, desktop host, and code entry points | [Code map](CONTEXT-MAP.md) |
| 3MF settings and slicer differences | [3MF export notes](docs/3mf-metadata-export.md) |
| Test commands and issue reproduction | [Test guide](docs/test_operations.md), [bug report guide](docs/bug-report-reproducibility.md) |

Local development uses FastAPI, React / TypeScript, and Electron. When changing colour matching, selections, or print settings, use the same small project to check preview, save and reopen, and export. For bug reports, include the commit, a minimal input, the printer and nozzle settings, and what you expected to happen.

## Upstream and licensing

Samina Studio is built on [Lumina-Layers (Lumina Studio)](https://github.com/lumina-layer-studio/Lumina-Layers). Thanks to the [Lumina-Layers contributors](https://github.com/lumina-layer-studio/Lumina-Layers/graphs/contributors) and to HueForge, AutoForge, [ChromaStack](https://github.com/borealis-zhe/ChromaStack), [LD_ColorLayering](https://github.com/Luban-Daddy/LD_ColorLayering), and [ChromaPrint3D](https://github.com/Neroued/ChromaPrint3D) for sharing their work. The upstream calibration guides are in the [Lumina Wiki](https://wiki.luminastudio.com.cn/), and the original gallery credits are in the [image source record](assets/readme/SOURCES.md).

See the [AGPL-3.0-only license](LICENSE) and [licensing notes](LICENSING.md). Independent components, dependencies, and images carry their own terms in the [third-party notices](THIRD_PARTY_NOTICES.md). For use and attribution of generated models and prints, see the [output terms](OUTPUT-TERMS.md) and [commercial authorization notes](COMMERCIAL-LICENSE.md).
