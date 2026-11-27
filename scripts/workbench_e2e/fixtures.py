#!/usr/bin/env python3
"""Generate deterministic PNG/SVG fixtures and manifest.json for workbench E2E tests."""

from __future__ import annotations

import argparse
import hashlib
import json
import struct
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw


# Canonical RYBW palette colors (match standard 4-color Bambu PLA Basic slots cleanly)
PALETTE: dict[str, dict[str, Any]] = {
    "red": {"hex": "#C12E1F", "rgb": (193, 46, 31)},
    "yellow": {"hex": "#F4EE2A", "rgb": (244, 238, 42)},
    "blue": {"hex": "#0A2989", "rgb": (10, 41, 137)},
    "white": {"hex": "#FFFFFF", "rgb": (255, 255, 255)},
}


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _create_sample1_png(path: Path) -> dict[str, Any]:
    """Create 320x200 opaque RGBA badge with asymmetric RYBW regions + white fiducial."""
    w, h = 320, 200
    img = Image.new("RGBA", (w, h), (*PALETTE["white"]["rgb"], 255))
    draw = ImageDraw.Draw(img)

    # Top-left main region: Red [0..192, 0..120]
    draw.rectangle([0, 0, 191, 119], fill=(*PALETTE["red"]["rgb"], 255))
    # Top-left corner orientation fiducial: White [20..68, 20..68]
    draw.rectangle([20, 20, 67, 67], fill=(*PALETTE["white"]["rgb"], 255))
    # Top-right region: Yellow [192..320, 0..80]
    draw.rectangle([192, 0, 319, 79], fill=(*PALETTE["yellow"]["rgb"], 255))
    # Bottom-right region: Blue [192..320, 80..200]
    draw.rectangle([192, 80, 319, 199], fill=(*PALETTE["blue"]["rgb"], 255))
    # Bottom-left region: White [0..192, 120..200]
    draw.rectangle([0, 120, 191, 199], fill=(*PALETTE["white"]["rgb"], 255))

    img.save(path, format="PNG", optimize=False)
    return {
        "file": path.name,
        "kind": "png",
        "purpose": "Single-object workbench & edit-recovery badge (asymmetric RYBW layout)",
        "width_px": w,
        "height_px": h,
        "aspect_ratio": round(w / h, 6),
        "has_transparency": False,
        "sha256": _sha256(path),
        "regions": [
            {
                "label": "top_left_red",
                "color_name": "red",
                "hex": PALETTE["red"]["hex"],
                "bbox_px": [0, 0, 192, 120],
                "probe_uv_img": [0.40, 0.35],
                "probe_uv_3mf": [0.40, 0.65],
            },
            {
                "label": "top_left_fiducial_white",
                "color_name": "white",
                "hex": PALETTE["white"]["hex"],
                "bbox_px": [20, 20, 68, 68],
                "probe_uv_img": [0.1375, 0.22],
                "probe_uv_3mf": [0.1375, 0.78],
            },
            {
                "label": "top_right_yellow",
                "color_name": "yellow",
                "hex": PALETTE["yellow"]["hex"],
                "bbox_px": [192, 0, 320, 80],
                "probe_uv_img": [0.80, 0.20],
                "probe_uv_3mf": [0.80, 0.80],
            },
            {
                "label": "bottom_right_blue",
                "color_name": "blue",
                "hex": PALETTE["blue"]["hex"],
                "bbox_px": [192, 80, 320, 200],
                "probe_uv_img": [0.80, 0.70],
                "probe_uv_3mf": [0.80, 0.30],
            },
            {
                "label": "bottom_left_white",
                "color_name": "white",
                "hex": PALETTE["white"]["hex"],
                "bbox_px": [0, 120, 192, 200],
                "probe_uv_img": [0.30, 0.80],
                "probe_uv_3mf": [0.30, 0.20],
            },
        ],
    }


def _create_sample1_svg(path: Path) -> dict[str, Any]:
    """Create optional 160x100 vector twin of Sample 1."""
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100" viewBox="0 0 160 100">\n'
        f'  <rect id="top_left_red" x="0" y="0" width="96" height="60" fill="{PALETTE["red"]["hex"]}"/>\n'
        f'  <rect id="top_left_fiducial_white" x="10" y="10" width="24" height="24" fill="{PALETTE["white"]["hex"]}"/>\n'
        f'  <rect id="top_right_yellow" x="96" y="0" width="64" height="40" fill="{PALETTE["yellow"]["hex"]}"/>\n'
        f'  <rect id="bottom_right_blue" x="96" y="40" width="64" height="60" fill="{PALETTE["blue"]["hex"]}"/>\n'
        f'  <rect id="bottom_left_white" x="0" y="60" width="96" height="40" fill="{PALETTE["white"]["hex"]}"/>\n'
        "</svg>\n"
    )
    path.write_text(svg, encoding="utf-8")
    return {
        "file": path.name,
        "kind": "svg",
        "purpose": "Sample 1 optional vector twin with identical asymmetric regions",
        "viewbox": [0, 0, 160, 100],
        "aspect_ratio": 1.6,
        "sha256": _sha256(path),
    }


def _create_sample2_png(path: Path) -> dict[str, Any]:
    """Create 300x180 RGBA L-shaped raster with transparent bottom-right cutout."""
    w, h = 300, 180
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    draw.rectangle([0, 0, 179, 107], fill=(*PALETTE["red"]["rgb"], 255))
    draw.rectangle([180, 0, 299, 107], fill=(*PALETTE["yellow"]["rgb"], 255))
    draw.rectangle([0, 108, 107, 179], fill=(*PALETTE["blue"]["rgb"], 255))
    draw.rectangle([108, 108, 179, 179], fill=(*PALETTE["white"]["rgb"], 255))

    img.save(path, format="PNG", optimize=False)
    return {
        "file": path.name,
        "kind": "png",
        "purpose": "Sample 2 mixed-plate raster asset (asymmetric L-shape with transparent cutout, shared RYBW palette)",
        "width_px": w,
        "height_px": h,
        "aspect_ratio": round(w / h, 6),
        "has_transparency": True,
        "sha256": _sha256(path),
        "regions": [
            {
                "label": "top_left_red",
                "color_name": "red",
                "hex": PALETTE["red"]["hex"],
                "bbox_px": [0, 0, 180, 108],
                "probe_uv_img": [0.30, 0.30],
                "probe_uv_3mf": [0.30, 0.70],
            },
            {
                "label": "top_right_yellow",
                "color_name": "yellow",
                "hex": PALETTE["yellow"]["hex"],
                "bbox_px": [180, 0, 300, 108],
                "probe_uv_img": [0.80, 0.30],
                "probe_uv_3mf": [0.80, 0.70],
            },
            {
                "label": "bottom_left_blue",
                "color_name": "blue",
                "hex": PALETTE["blue"]["hex"],
                "bbox_px": [0, 108, 108, 180],
                "probe_uv_img": [0.18, 0.80],
                "probe_uv_3mf": [0.18, 0.20],
            },
            {
                "label": "bottom_middle_white",
                "color_name": "white",
                "hex": PALETTE["white"]["hex"],
                "bbox_px": [108, 108, 180, 180],
                "probe_uv_img": [0.48, 0.80],
                "probe_uv_3mf": [0.48, 0.20],
            },
            {
                "label": "bottom_right_void",
                "color_name": "transparent",
                "hex": None,
                "bbox_px": [180, 108, 300, 180],
                "probe_uv_img": [0.80, 0.80],
                "probe_uv_3mf": [0.80, 0.20],
            },
        ],
    }


def _create_sample2_svg(path: Path) -> dict[str, Any]:
    """Create 150x100 inverted-L SVG with open top-left notch and shared RYBW palette."""
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="100" viewBox="0 0 150 100">\n'
        '  <!-- Top-left [0..60, 0..40] intentionally open notch -->\n'
        f'  <rect id="top_right_blue" x="60" y="0" width="90" height="40" fill="{PALETTE["blue"]["hex"]}"/>\n'
        f'  <rect id="bottom_left_yellow" x="0" y="40" width="60" height="60" fill="{PALETTE["yellow"]["hex"]}"/>\n'
        f'  <rect id="bottom_middle_red" x="60" y="40" width="50" height="60" fill="{PALETTE["red"]["hex"]}"/>\n'
        f'  <rect id="bottom_right_white" x="110" y="40" width="40" height="60" fill="{PALETTE["white"]["hex"]}"/>\n'
        "</svg>\n"
    )
    path.write_text(svg, encoding="utf-8")
    return {
        "file": path.name,
        "kind": "svg",
        "purpose": "Sample 2 mixed-plate vector asset (inverted-L asymmetric shape, exact shared RYBW palette)",
        "viewbox": [0, 0, 150, 100],
        "aspect_ratio": 1.5,
        "has_open_notch": True,
        "sha256": _sha256(path),
        "regions": [
            {
                "label": "top_left_void",
                "color_name": "transparent",
                "hex": None,
                "bbox_svg": [0, 0, 60, 40],
                "probe_uv_img": [0.20, 0.20],
                "probe_uv_3mf": [0.20, 0.80],
            },
            {
                "label": "top_right_blue",
                "color_name": "blue",
                "hex": PALETTE["blue"]["hex"],
                "bbox_svg": [60, 0, 150, 40],
                "probe_uv_img": [0.70, 0.20],
                "probe_uv_3mf": [0.70, 0.80],
            },
            {
                "label": "bottom_left_yellow",
                "color_name": "yellow",
                "hex": PALETTE["yellow"]["hex"],
                "bbox_svg": [0, 40, 60, 100],
                "probe_uv_img": [0.20, 0.70],
                "probe_uv_3mf": [0.20, 0.30],
            },
            {
                "label": "bottom_middle_red",
                "color_name": "red",
                "hex": PALETTE["red"]["hex"],
                "bbox_svg": [60, 40, 110, 100],
                "probe_uv_img": [0.5667, 0.70],
                "probe_uv_3mf": [0.5667, 0.30],
            },
            {
                "label": "bottom_right_white",
                "color_name": "white",
                "hex": PALETTE["white"]["hex"],
                "bbox_svg": [110, 40, 150, 100],
                "probe_uv_img": [0.8667, 0.70],
                "probe_uv_3mf": [0.8667, 0.30],
            },
        ],
    }


def _create_sample5_box_stl(path: Path) -> dict[str, Any]:
    """Create deterministic watertight binary STL for a 60x60x20mm flat-topped box."""
    verts = [
        (-30.0, -30.0, 0.0),
        (30.0, -30.0, 0.0),
        (30.0, 30.0, 0.0),
        (-30.0, 30.0, 0.0),
        (-30.0, -30.0, 20.0),
        (30.0, -30.0, 20.0),
        (30.0, 30.0, 20.0),
        (-30.0, 30.0, 20.0),
    ]
    tris = [
        # Bottom (-Z)
        ((0.0, 0.0, -1.0), (0, 2, 1)),
        ((0.0, 0.0, -1.0), (0, 3, 2)),
        # Top (+Z)
        ((0.0, 0.0, 1.0), (4, 5, 6)),
        ((0.0, 0.0, 1.0), (4, 6, 7)),
        # Front (-Y)
        ((0.0, -1.0, 0.0), (0, 1, 5)),
        ((0.0, -1.0, 0.0), (0, 5, 4)),
        # Back (+Y)
        ((0.0, 1.0, 0.0), (3, 7, 6)),
        ((0.0, 1.0, 0.0), (3, 6, 2)),
        # Left (-X)
        ((-1.0, 0.0, 0.0), (0, 4, 7)),
        ((-1.0, 0.0, 0.0), (0, 7, 3)),
        # Right (+X)
        ((1.0, 0.0, 0.0), (1, 2, 6)),
        ((1.0, 0.0, 0.0), (1, 6, 5)),
    ]
    header = b"Samina Sample5 60x60x20mm watertight box".ljust(80, b"\x00")
    chunks = [header, struct.pack("<I", len(tris))]
    for normal, (i0, i1, i2) in tris:
        v0, v1, v2 = verts[i0], verts[i1], verts[i2]
        chunks.append(
            struct.pack(
                "<12fH",
                *normal,
                *v0,
                *v1,
                *v2,
                0,
            )
        )
    path.write_bytes(b"".join(chunks))
    return {
        "file": path.name,
        "kind": "stl",
        "purpose": "Sample 5 model-texture watertight 60x60x20mm flat-topped box",
        "extents_mm": [60.0, 60.0, 20.0],
        "bounds_min_mm": [-30.0, -30.0, 0.0],
        "bounds_max_mm": [30.0, 30.0, 20.0],
        "face_count": len(tris),
        "is_watertight": True,
        "sha256": _sha256(path),
    }


def generate_fixtures(fixtures_dir: Path) -> dict[str, Any]:
    """Generate all deterministic PNG/SVG/STL fixtures and manifest.json under ``fixtures_dir``."""
    fixtures_dir = Path(fixtures_dir).resolve()
    fixtures_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, Any] = {
        "schema_version": 1,
        "palette": {k: v["hex"] for k, v in PALETTE.items()},
        "coordinate_notes": {
            "probe_uv_img": "Normalized [0,1]x[0,1] with u left->right and v top->bottom (image space).",
            "probe_uv_3mf": "Normalized [0,1]x[0,1] with u local_min_x->local_max_x and v local_min_y->local_max_y (3MF Y-up space).",
        },
        "fixtures": {
            "sample1_png": _create_sample1_png(fixtures_dir / "sample1_asymmetric_badge.png"),
            "sample1_svg": _create_sample1_svg(fixtures_dir / "sample1_asymmetric_vector.svg"),
            "sample2_png": _create_sample2_png(fixtures_dir / "sample2_mixed_raster.png"),
            "sample2_svg": _create_sample2_svg(fixtures_dir / "sample2_mixed_vector.svg"),
            "sample5_box_stl": _create_sample5_box_stl(fixtures_dir / "sample5_box.stl"),
        },
    }
    manifest_path = fixtures_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate deterministic workbench E2E fixtures")
    parser.add_argument("--out-dir", required=True, help="Target directory for generated fixtures")
    args = parser.parse_args(argv)
    out_dir = Path(args.out_dir)
    manifest = generate_fixtures(out_dir)
    print(f"Generated {len(manifest['fixtures'])} fixtures -> {out_dir / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
