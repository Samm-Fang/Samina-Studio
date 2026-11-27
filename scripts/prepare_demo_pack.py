#!/usr/bin/env python3
"""Generate a self-contained curated Demo Pack for previewing Samina Studio.

Outputs deterministic PNG, SVG, large-format poster SVG, watertight 3D box STL,
a ready-to-open multi-object `.samina.json` archive, a legacy `.lumina.json` v5
recipe file, and a short walkthrough guide into `--out-dir` (default:
`.scratch/samina-demo-pack`).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import shutil
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.workbench_e2e.fixtures import generate_fixtures


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _create_large_format_poster_svg(path: Path) -> bytes:
    """Create a 300x180mm multi-color vector poster with true holes & seam bridges."""
    svg = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="300mm" height="180mm" viewBox="0 0 300 180">
  <!-- Background frame with circular mounting holes (true evenodd cutouts) -->
  <path
    d="M 0 0 L 300 0 L 300 180 L 0 180 Z
       M 16 16 L 28 16 L 28 28 L 16 28 Z
       M 272 16 L 284 16 L 284 28 L 272 28 Z
       M 16 152 L 28 152 L 28 164 L 16 164 Z
       M 272 152 L 284 152 L 284 164 L 272 164 Z"
    fill="#FFFFFF"
    fill-rule="evenodd"
  />
  <!-- Bold vermilion horizon band crossing the X=150mm vertical seam -->
  <rect x="20" y="34" width="260" height="36" fill="#C12E1F" />
  <!-- Deep blue geometric arch with inner hollow window crossing both X=150mm & Y=90mm seams -->
  <path
    d="M 90 60 L 210 60 L 210 148 L 90 148 Z M 120 82 L 180 82 L 180 124 L 120 124 Z"
    fill="#0A2989"
    fill-rule="evenodd"
  />
  <!-- Golden sun emblem in upper-right quadrant -->
  <circle cx="236" cy="52" r="20" fill="#F4EE2A" />
  <!-- Golden accent bar in lower-left quadrant (asymmetric orientation fiducial) -->
  <rect x="24" y="114" width="54" height="32" fill="#F4EE2A" />
</svg>
"""
    raw = svg.encode("utf-8")
    path.write_bytes(raw)
    return raw


def _make_asset_entry(path: Path, raw_bytes: bytes, mime_type: str) -> dict[str, object]:
    return {
        "encoding": "base64",
        "filename": path.name,
        "mime_type": mime_type,
        "byte_size": len(raw_bytes),
        "payload_b64": base64.b64encode(raw_bytes).decode("ascii"),
    }


def _default_object_converter_settings(modeling_mode: str) -> dict[str, object]:
    return {
        "base": {
            "modeling_mode": modeling_mode,
            "quantize_colors": 16,
            "enable_cleanup": True,
            "hue_enable": False,
            "chroma_gate": 10.0,
        },
        "geometry": {
            "add_loop": False,
            "loop_width": 4.0,
            "loop_length": 8.0,
            "loop_hole": 2.5,
            "loop_angle": 0.0,
            "loop_offset_x": 0.0,
            "loop_offset_y": 0.0,
            "loop_position_preset": "top-center",
        },
        "features": {
            "relief": {
                "enable_relief": False,
                "auto_height_mode": "darker-higher",
                "color_height_map": {},
                "heightmap_max_height": 2.0,
            },
            "cloisonne": {
                "enable_cloisonne": False,
                "wire_width_mm": 0.4,
                "wire_height_mm": 0.4,
            },
            "coating": {
                "enable_coating": False,
                "coating_height_mm": 0.08,
            },
            "color_ops": {
                "replacement_regions": [],
                "free_color_set": [],
            },
            "large_format": {
                "large_format_enabled": False,
                "tile_width_mm": 250.0,
                "tile_height_mm": 250.0,
            },
            "puzzle": {
                "puzzle_enabled": False,
                "puzzle_style": "regular",
                "puzzle_sizing_mode": "piece_size",
                "piece_width_mm": 25.0,
                "piece_height_mm": 25.0,
                "puzzle_rows": 4,
                "puzzle_cols": 4,
                "target_piece_count": 16,
                "connector_style": "classic",
                "labels_enabled": False,
                "engrave_back_labels": False,
                "irregularity_strength": 0.35,
                "min_neck_width_mm": 4.5,
                "puzzle_seed": 42,
            },
        },
        "heightmapAssetId": None,
        "workshopSource": None,
    }


def _build_multi_object_samina_project(
    png_path: Path,
    svg_path: Path,
    out_path: Path,
) -> None:
    """Build a valid schema-v1 multi-object `.samina.json` ready for 1-click Open Project."""
    png_bytes = png_path.read_bytes()
    svg_bytes = svg_path.read_bytes()
    png_sha = _sha256(png_bytes)
    svg_sha = _sha256(svg_bytes)

    archive = {
        "format": "samina-project-archive",
        "schemaVersion": 1,
        "document": {
            "format": "samina-project",
            "schemaVersion": 1,
            "id": "demo-samina-multi-object-001",
            "name": "Samina Demo 多对象样板盘",
            "plate": {
                "widthMm": 256,
                "heightMm": 256,
                "materialSlots": [],
                "recipeLibraryVersion": None,
                "zBoundariesUm": [0, 200, 400, 600, 680, 760, 840, 920, 1000],
                "stackingDirection": "bottom-to-top",
                "presets": {
                    "device": None,
                    "material": None,
                    "process": "builtin-process-standard",
                },
                "converterSettings": {
                    "base": {
                        "lut": {"name": "4-Color (RYBW).npy", "color_mode": "4-Color"},
                        "color_mode": "4-Color",
                    },
                    "geometry": {
                        "spacer_thick": 0.6,
                        "structure_mode": "Single-sided",
                        "separate_backing": False,
                        "backing_output": "same_project",
                        "backing_infill_density_percent": 100,
                    },
                    "device": {
                        "printer_id": "bambu-h2d",
                        "slicer": "BambuStudio",
                        "nozzle_size": "0.4",
                        "device_profile_id": "",
                        "build_plate_id": "",
                        "native_filament_profiles": {},
                    },
                },
            },
            "sources": [
                {
                    "id": "src-demo-png-1",
                    "sha256": png_sha,
                    "filename": png_path.name,
                    "mimeType": "image/png",
                    "byteLength": len(png_bytes),
                    "kind": "raster",
                    "width": 320,
                    "height": 200,
                },
                {
                    "id": "src-demo-svg-2",
                    "sha256": svg_sha,
                    "filename": svg_path.name,
                    "mimeType": "image/svg+xml",
                    "byteLength": len(svg_bytes),
                    "kind": "svg",
                    "width": 160,
                    "height": 100,
                    "viewport": {"x": 0, "y": 0, "width": 160, "height": 100},
                },
            ],
            "objects": [
                {
                    "id": "obj-demo-badge-png",
                    "sourceId": "src-demo-png-1",
                    "name": "RYBW 徽章 (PNG)",
                    "placement": "plate",
                    "transform": {
                        "xMm": 78,
                        "yMm": 128,
                        "widthMm": 80,
                        "heightMm": 50,
                        "rotationDeg": 0,
                        "lockAspectRatio": True,
                    },
                    "outline": {"enabled": False, "widthMm": 2.0},
                    "workingImage": {"assetId": png_sha, "revision": 0},
                    "colorEdits": [],
                    "toolDrafts": {},
                    "editorCheckpointAssetId": None,
                    "converterSettings": _default_object_converter_settings("high-fidelity"),
                },
                {
                    "id": "obj-demo-emblem-svg",
                    "sourceId": "src-demo-svg-2",
                    "name": "原生矢量双色徽章 (SVG)",
                    "placement": "plate",
                    "transform": {
                        "xMm": 176,
                        "yMm": 128,
                        "widthMm": 80,
                        "heightMm": 50,
                        "rotationDeg": 15,
                        "lockAspectRatio": True,
                    },
                    "outline": {"enabled": False, "widthMm": 1.6},
                    "workingImage": {"assetId": svg_sha, "revision": 0},
                    "colorEdits": [],
                    "toolDrafts": {},
                    "editorCheckpointAssetId": None,
                    "converterSettings": _default_object_converter_settings("vector"),
                },
            ],
        },
        "assets": {
            png_sha: _make_asset_entry(png_path, png_bytes, "image/png"),
            svg_sha: _make_asset_entry(svg_path, svg_bytes, "image/svg+xml"),
        },
    }
    out_path.write_text(json.dumps(archive, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _build_legacy_lumina_v5_recipe(png_path: Path, out_path: Path) -> None:
    """Build a valid legacy Lumina v5 `.lumina.json` recipe for testing Import Lumina."""
    png_bytes = png_path.read_bytes()
    recipe = {
        "format": "lumina-recipe",
        "schema_version": 5,
        "app_version": "2.0.1",
        "created_at": "2026-11-27T00:00:00Z",
        "source": "converter",
        "cover": {
            "filename": png_path.name,
            "width": 320,
            "height": 200,
            "mime_type": "image/png",
        },
        "asset": {
            "primary": _make_asset_entry(png_path, png_bytes, "image/png"),
        },
        "recipe": {
            "converter": {
                "base": {
                    "lut": {"name": "4-Color (RYBW).npy", "color_mode": "4-Color"},
                    "modeling_mode": "high-fidelity",
                    "target_width_mm": 64.0,
                    "target_height_mm": 40.0,
                    "color_mode": "4-Color",
                    "quantize_colors": 16,
                    "enable_cleanup": True,
                    "hue_enable": False,
                    "chroma_gate": 10.0,
                },
                "geometry": {
                    "spacer_thick": 0.6,
                    "structure_mode": "Single-sided",
                    "separate_backing": False,
                    "backing_output": "same_project",
                    "backing_infill_density_percent": 100,
                    "add_loop": False,
                    "loop_width": 4.0,
                    "loop_length": 8.0,
                    "loop_hole": 2.5,
                    "loop_angle": 0.0,
                    "loop_offset_x": 0.0,
                    "loop_offset_y": 0.0,
                    "loop_position_preset": "top-center",
                },
                "outline": {
                    "enable_outline": True,
                    "outline_width": 1.5,
                },
                "device": {
                    "printer_id": "bambu-h2d",
                    "slicer": "BambuStudio",
                    "nozzle_size": "0.4",
                },
                "relief": {
                    "enable_relief": False,
                    "auto_height_mode": "darker-higher",
                    "color_height_map": {},
                    "heightmap_max_height": 2.0,
                },
                "cloisonne": {
                    "enable_cloisonne": False,
                    "wire_width_mm": 0.4,
                    "wire_height_mm": 0.4,
                },
                "coating": {
                    "enable_coating": False,
                    "coating_height_mm": 0.08,
                },
                "color_ops": {
                    "replacement_regions": [],
                    "free_color_set": [],
                },
                "large_format": {
                    "large_format_enabled": False,
                    "tile_width_mm": 250.0,
                    "tile_height_mm": 250.0,
                },
                "puzzle": {
                    "puzzle_enabled": False,
                    "puzzle_style": "regular",
                    "puzzle_sizing_mode": "piece_size",
                    "piece_width_mm": 25.0,
                    "piece_height_mm": 25.0,
                    "puzzle_rows": 4,
                    "puzzle_cols": 4,
                    "target_piece_count": 16,
                    "connector_style": "classic",
                    "labels_enabled": False,
                    "engrave_back_labels": False,
                    "irregularity_strength": 0.35,
                    "min_neck_width_mm": 4.5,
                    "puzzle_seed": 42,
                },
            }
        },
        "compat": {
            "min_schema_version": 5,
        },
        "warnings": [],
    }
    out_path.write_text(json.dumps(recipe, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _write_walkthrough(out_dir: Path) -> None:
    guide = f"""# Samina Studio Preview Demo Walkthrough

Demo assets directory: `{out_dir}`

1. **多对象工作台 + 锁定 Z 计划 + 有效导出参数（1 分钟）**
   - 顶栏点 `打开项目`，选中 `05_multi_object_demo.samina.json`（自带 PNG + SVG 双对象与 0.20/0.08 锁定物理 Z 计划）。
   - 在中央排版画布直接拖动/旋转对象，试 `撤销` / `重做`。
   - 右侧切到 `堆叠`、`预览` 标签：查看**分离预设（标准精细 / 精密慢速 / 快速草稿）**、**生效参数表**与**导出前检查清单**，并打开**整体预测色 / 分层统一预览弹窗**切换缩放与悬停取色。
2. **原生 SVG 坐标域大画幅切块（30 秒）**
   - 点 `+ 导入新对象`，导入 `03_large_format_poster_vector.svg`（300×180 mm 含真实孔洞与跨缝色带）。
   - 点工具栏 `大幅面切块`，确认徽章显示 **原生矢量坐标域**，设 150×100 mm 点击确认 -> 自动生成 4 块 `待排` 矢量对象，且单步 `撤销` 可完整回退。
3. **创意中心专属定制页（30 秒）**
   - 顶部导航下拉 `创意中心` -> 进入 `拼图定制` / `浮雕定制` / `掐丝珐琅定制`：修改参数作为未应用草稿切换对象验证隔离，或在解锁 Z 计划后点击 `应用到当前对象` 并试 `撤销 / 重做`。
4. **独立模型贴图板块（1 分钟）**
   - 顶部导航切到 `模型贴图`，依次上传 `04_box_60x60x20.stl` 与 `01_asymmetric_rybw_badge.png`。
   - 点 `使用项目耗材与设备`，试用**独立设备选择器**（不污染 2D 工作台设置），点击 3D 盒体顶面拾取贴图面，预览并生成 3MF。
5. **Lumina 双向兼容导入 / 导出（30 秒）**
   - 点工具栏 `导入 Lumina` 导入 `06_legacy_sample.lumina.json` 查看迁移摘要横幅；点 `兼容导出` 体验单对象 / 按对象 ZIP 与 4 类显式差异清单（点取消零副作用）。
6. **主题与紧凑视口（15 秒）**
   - 右上角菜单切换 `浅色 / 深色 / 跟随系统` 三态主题，并拖动缩放窗口宽度验证无根页面滚动溢出。
"""
    (out_dir / "DEMO-WALKTHROUGH.md").write_text(guide, encoding="utf-8")


def prepare_demo_pack(out_dir: Path) -> dict[str, str]:
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_dir = out_dir / "_raw_fixtures"
    manifest = generate_fixtures(raw_dir)
    fixtures = manifest["fixtures"]

    badge_png = out_dir / "01_asymmetric_rybw_badge.png"
    badge_svg = out_dir / "02_hollow_emblem_vector.svg"
    poster_svg = out_dir / "03_large_format_poster_vector.svg"
    box_stl = out_dir / "04_box_60x60x20.stl"
    multi_project = out_dir / "05_multi_object_demo.samina.json"
    legacy_lumina = out_dir / "06_legacy_sample.lumina.json"

    shutil.copyfile(raw_dir / fixtures["sample1_png"]["file"], badge_png)
    shutil.copyfile(raw_dir / fixtures["sample1_svg"]["file"], badge_svg)
    _create_large_format_poster_svg(poster_svg)
    shutil.copyfile(raw_dir / fixtures["sample5_box_stl"]["file"], box_stl)
    _build_multi_object_samina_project(badge_png, badge_svg, multi_project)
    _build_legacy_lumina_v5_recipe(badge_png, legacy_lumina)
    _write_walkthrough(out_dir)
    shutil.rmtree(raw_dir, ignore_errors=True)

    return {
        "out_dir": str(out_dir),
        "badge_png": str(badge_png),
        "badge_svg": str(badge_svg),
        "poster_svg": str(poster_svg),
        "box_stl": str(box_stl),
        "multi_project": str(multi_project),
        "legacy_lumina": str(legacy_lumina),
        "walkthrough": str(out_dir / "DEMO-WALKTHROUGH.md"),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prepare curated Samina Studio demo pack")
    parser.add_argument(
        "--out-dir",
        default=str(_REPO_ROOT / ".scratch" / "samina-demo-pack"),
        help="Destination folder for demo assets",
    )
    args = parser.parse_args(argv)
    result = prepare_demo_pack(Path(args.out_dir))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
