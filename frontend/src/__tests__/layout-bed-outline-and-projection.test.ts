import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  createFallbackBedGeometry,
  createFallbackBedOutline2D,
  extractBedTopOutline2D,
  prepareNativeBedGeometry,
} from "../components/bedPlatformGeometry";
import {
  LAYOUT_PREVIEW_TRANSITION_CLEAR_MS,
  LAYOUT_PREVIEW_TRANSITION_TOTAL_MS,
} from "../studio/LayoutPreviewGlitchCanvas";
import {
  computeCanonicalBedQuadNormalized,
  computeQuadHomographyMatrix3d,
  isSaneFrontFacingQuad,
  type Quad2D,
} from "../studio/layoutPreviewProjection";

function applyCssMatrix3d(matrix3d: string, x: number, y: number): { x: number; y: number } {
  const nums = matrix3d
    .replace(/^matrix3d\(/, "")
    .replace(/\)$/, "")
    .split(",")
    .map(Number);
  // Column-major 4x4 CSS matrix3d
  const ox = nums[0] * x + nums[4] * y + nums[12];
  const oy = nums[1] * x + nums[5] * y + nums[13];
  const ow = nums[3] * x + nums[7] * y + nums[15];
  return { x: ox / ow, y: oy / ow };
}

describe("2D Layout real 3D bed outline & Layout <-> 3D projective warp", () => {
  it("extracts the exact top silhouette including rear tab from 3D bed geometry", () => {
    const geom = createFallbackBedGeometry(256, 256);
    const extracted = extractBedTopOutline2D(geom, 256, 256, "slicer-native");
    const fallback = createFallbackBedOutline2D(256, 256);
    geom.dispose();

    expect(extracted.source).toBe("slicer-native");
    expect(extracted.svgPath.startsWith("M ")).toBe(true);
    expect(extracted.svgPath.endsWith("Z")).toBe(true);
    // Rear locator tab extends beyond printable y = 0 into negative SVG Y
    expect(extracted.bounds.minY).toBeLessThan(-5);
    expect(fallback.bounds.minY).toBeLessThan(-5);
    expect(extracted.bounds.maxX).toBeGreaterThanOrEqual(255);
    expect(extracted.bounds.maxY).toBeGreaterThanOrEqual(255);
  });

  it("extracts asymmetric native STL notches/tabs accurately after prepareNativeBedGeometry", () => {
    const shape = new THREE.Shape();
    shape.moveTo(-128, -128);
    shape.lineTo(128, -128);
    shape.lineTo(128, 128);
    shape.lineTo(40, 128);
    shape.lineTo(40, 146); // Prominent rear ear
    shape.lineTo(-40, 146);
    shape.lineTo(-40, 128);
    shape.lineTo(-128, 128);
    shape.closePath();

    const raw = new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false });
    const prepared = prepareNativeBedGeometry(raw, 256, 256);
    const outline = extractBedTopOutline2D(prepared, 256, 256, "slicer-native");
    raw.dispose();
    prepared.dispose();

    expect(outline.bounds.minY).toBeLessThan(-12);
    expect(outline.bounds.minX).toBeCloseTo(0, 0);
    expect(outline.bounds.maxX).toBeCloseTo(256, 0);
  });

  it("solves an exact projective matrix3d homography from 2D plate quad to 3D camera quad", () => {
    const dstNorm = computeCanonicalBedQuadNormalized(256, 256, 1.5, 45);
    expect(dstNorm).not.toBeNull();
    expect(isSaneFrontFacingQuad(dstNorm!)).toBe(true);

    const src: Quad2D = [
      { x: 180, y: 60 },
      { x: 620, y: 60 },
      { x: 620, y: 500 },
      { x: 180, y: 500 },
    ];
    const dst: Quad2D = [
      { x: dstNorm![0].x * 900, y: dstNorm![0].y * 600 },
      { x: dstNorm![1].x * 900, y: dstNorm![1].y * 600 },
      { x: dstNorm![2].x * 900, y: dstNorm![2].y * 600 },
      { x: dstNorm![3].x * 900, y: dstNorm![3].y * 600 },
    ];

    const matrix3d = computeQuadHomographyMatrix3d(src, dst);
    expect(matrix3d).not.toBeNull();
    for (let i = 0; i < 4; i += 1) {
      const mapped = applyCssMatrix3d(matrix3d!, src[i].x, src[i].y);
      expect(mapped.x).toBeCloseTo(dst[i].x, 2);
      expect(mapped.y).toBeCloseTo(dst[i].y, 2);
    }
  });

  it("keeps transition total duration <= 700ms and reading-obstruction phase <= 500ms", () => {
    expect(LAYOUT_PREVIEW_TRANSITION_TOTAL_MS).toBeLessThanOrEqual(700);
    expect(LAYOUT_PREVIEW_TRANSITION_CLEAR_MS).toBeLessThanOrEqual(500);
    expect(LAYOUT_PREVIEW_TRANSITION_CLEAR_MS).toBeLessThan(LAYOUT_PREVIEW_TRANSITION_TOTAL_MS);
  });
});
