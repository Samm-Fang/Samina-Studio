/**
 * Shared projection bridge between 2D Plate Layout (`ProjectLayoutCanvas`)
 * and 3D Build Plate Preview (`BedPlatform`).
 *
 * Computes an exact GPU-composited CSS `matrix3d(...)` projective homography
 * from the 2D layout plate's viewport quad to the live 3D camera's projected
 * build-plate quad, plus a safe canonical fallback when the 3D camera is not
 * front-facing or not yet mounted.
 */

import * as THREE from "three";
import { computeBedPreviewCameraPose } from "../components/bedPlatformGeometry";

export interface Point2D {
  x: number;
  y: number;
}

/** Ordered quad: [topLeft, topRight, bottomRight, bottomLeft]. */
export type Quad2D = readonly [Point2D, Point2D, Point2D, Point2D];

type NormalizedQuadProjector = () => Quad2D | null;

let activeBedProjector: NormalizedQuadProjector | null = null;

/** Register the live 3D scene's build-plate corner projector (normalized [0..1] viewport coords). */
export function registerBed3DQuadProjector(
  projector: NormalizedQuadProjector | null,
): () => void {
  activeBedProjector = projector;
  return () => {
    if (activeBedProjector === projector) {
      activeBedProjector = null;
    }
  };
}

/**
 * Project the 3D build plate's 4 printable corners through a Three.js PerspectiveCamera
 * into normalized [0..1] viewport coordinates (origin top-left, Y downward).
 */
export function projectBedCornersNormalized(
  camera: THREE.Camera,
  widthMm: number,
  heightMm: number,
): Quad2D | null {
  if (widthMm <= 0 || heightMm <= 0) return null;
  camera.updateMatrixWorld();
  const hw = widthMm / 2;
  const hh = heightMm / 2;
  // 3D bed coordinates: +Y is rear (top in 2D layout), -Y is front (bottom in 2D layout).
  const corners = [
    new THREE.Vector3(-hw, hh, 0),
    new THREE.Vector3(hw, hh, 0),
    new THREE.Vector3(hw, -hh, 0),
    new THREE.Vector3(-hw, -hh, 0),
  ];

  const projected: Point2D[] = [];
  for (const corner of corners) {
    corner.project(camera);
    if (
      !Number.isFinite(corner.x) ||
      !Number.isFinite(corner.y) ||
      !Number.isFinite(corner.z) ||
      corner.z < -1 ||
      corner.z > 1
    ) {
      return null;
    }
    projected.push({
      x: (corner.x + 1) * 0.5,
      y: (1 - corner.y) * 0.5,
    });
  }

  const quad = projected as unknown as Quad2D;
  if (!isSaneFrontFacingQuad(quad)) {
    return null;
  }
  return quad;
}

/** Compute fallback normalized quad using the canonical BedPlatform camera pose. */
export function computeCanonicalBedQuadNormalized(
  widthMm: number,
  heightMm: number,
  aspect: number,
  fovDeg = 45,
): Quad2D | null {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.1 ? aspect : 1.4;
  const camera = new THREE.PerspectiveCamera(fovDeg, safeAspect, 0.1, 20000);
  const pose = computeBedPreviewCameraPose(widthMm, heightMm, fovDeg);
  camera.position.set(...pose.position);
  camera.up.set(0, 1, 0);
  camera.lookAt(...pose.target);
  camera.updateProjectionMatrix();
  return projectBedCornersNormalized(camera, widthMm, heightMm);
}

/** Return the live 3D projected quad (normalized 0..1) or fall back to canonical pose. */
export function resolveBed3DQuadNormalized(
  widthMm: number,
  heightMm: number,
  viewportWidth: number,
  viewportHeight: number,
): Quad2D | null {
  const live = activeBedProjector?.() ?? null;
  if (live) return live;
  const aspect = viewportHeight > 0 ? viewportWidth / viewportHeight : 1.4;
  return computeCanonicalBedQuadNormalized(widthMm, heightMm, aspect);
}

/** Verify the quad is strictly convex, clockwise in screen space (Y-down), and on-screen. */
export function isSaneFrontFacingQuad(quad: Quad2D): boolean {
  let area2 = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    // Bounds sanity: reject extreme off-screen blowups
    if (a.x < -1.5 || a.x > 2.5 || a.y < -1.5 || a.y > 2.5) return false;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 1e-6) return false; // Must stay strictly clockwise in Y-down screen space
    area2 += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(area2) * 0.5;
  return area >= 0.015 && area <= 3.5;
}

/** Solve an 8x8 linear system Ax = b with partial pivoting. */
function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, idx) => [...row, b[idx]]);
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let pivotVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const val = Math.abs(M[r][col]);
      if (val > pivotVal) {
        pivotVal = val;
        pivotRow = r;
      }
    }
    if (pivotVal < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let c = col; c <= n; c += 1) {
      M[col][c] /= diag;
    }
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c += 1) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Compute an exact CSS `matrix3d(...)` homography mapping `src` quad -> `dst` quad
 * (both in container pixel coordinates, transform-origin: `0 0`).
 */
export function computeQuadHomographyMatrix3d(
  src: Quad2D,
  dst: Quad2D,
): string | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear8(A, b);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;

  const [h11, h12, h13, h21, h22, h23, h31, h32] = h;
  // CSS matrix3d is column-major:
  // [ h11, h21, 0, h31,
  //   h12, h22, 0, h32,
  //   0,   0,   1, 0,
  //   h13, h23, 0, 1 ]
  const values = [
    h11, h21, 0, h31,
    h12, h22, 0, h32,
    0, 0, 1, 0,
    h13, h23, 0, 1,
  ].map((n) => (Math.abs(n) < 1e-12 ? 0 : Number(n.toFixed(8))));

  return `matrix3d(${values.join(",")})`;
}

export type RgbColor = readonly [number, number, number];

export interface LayoutObjectEdgeRegion {
  /** Object's 4 corners in normalized [0..1] printable plate UV coordinates: [TL, TR, BR, BL]. */
  cornersUV: Quad2D;
  /** Real sampled artwork edge RGB colors per side: [top, right, bottom, left]. */
  sideColors: readonly [
    readonly RgbColor[],
    readonly RgbColor[],
    readonly RgbColor[],
    readonly RgbColor[],
  ];
}

export interface LayoutTransitionSnapshot {
  /** Serialized SVG markup of the 2D layout plate & placed objects at the moment of switching. */
  svgDataUrl: string;
  /** Viewport container dimensions (px). */
  containerWidth: number;
  containerHeight: number;
  /** SVG element's top-left offset relative to the viewport container (px). */
  svgOffsetX: number;
  svgOffsetY: number;
  svgWidth: number;
  svgHeight: number;
  /** Source quad of the printable [0..w, 0..h] plate in SVG-local pixels. */
  srcQuad: Quad2D;
  /** Destination quad of the printable plate in 3D preview (SVG-local pixels). */
  dstQuad: Quad2D;
  /** Exact CSS matrix3d warp from 2D layout -> 3D preview (transform-origin: 0 0). */
  matrix3d: string;
  /** Actual resolved RGB color of the build-plate outline/edge. */
  plateEdgeColor: RgbColor;
  /** Placed object edge contours & real sampled content colors on the plate. */
  objectEdges: readonly LayoutObjectEdgeRegion[];
}

type LayoutSnapshotCapturer = (
  containerRect: DOMRect,
) => LayoutTransitionSnapshot | null;

let activeLayoutCapturer: LayoutSnapshotCapturer | null = null;

export function registerLayoutSnapshotCapturer(
  capturer: LayoutSnapshotCapturer | null,
): () => void {
  activeLayoutCapturer = capturer;
  return () => {
    if (activeLayoutCapturer === capturer) {
      activeLayoutCapturer = null;
    }
  };
}

export function captureLayoutTransitionSnapshot(
  containerRect: DOMRect,
): LayoutTransitionSnapshot | null {
  return activeLayoutCapturer?.(containerRect) ?? null;
}
