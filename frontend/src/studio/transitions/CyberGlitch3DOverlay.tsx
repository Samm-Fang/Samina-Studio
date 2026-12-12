import { useEffect, useRef } from "react";
import type {
  LayoutObjectEdgeRegion,
  Point2D,
  Quad2D,
  RgbColor,
} from "../layoutPreviewProjection";
import {
  LAYOUT_TO_PREVIEW_TOTAL_MS,
  LAYOUT_TO_PREVIEW_WARP_MS,
} from "./constants";

export interface CyberGlitch3DOverlayProps {
  /** Viewport container dimensions in CSS px. */
  width: number;
  height: number;
  /** Starting 2D Layout build-plate quad in container CSS px: [TL, TR, BR, BL]. */
  srcQuad: Quad2D;
  /** Target 3D Preview build-plate quad in container CSS px: [TL, TR, BR, BL]. */
  dstQuad: Quad2D;
  /** Real build-plate edge RGB color for plate-edge pixel streaks. */
  plateEdgeColor: RgbColor;
  /** Placed object edge regions & sampled artwork colors on the build plate. */
  objectEdges: readonly LayoutObjectEdgeRegion[];
}

interface Homography2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  g: number;
  h: number;
}

interface Projected3DPoint {
  x: number;
  y: number;
  depthScale: number;
}

interface EdgeSegmentUV {
  p0: Point2D;
  p1: Point2D;
  colors: readonly RgbColor[];
  isObjectEdge: boolean;
}

/**
 * Cyberpunk 2077 3D fractured chromatic shard — strictly anchored along
 * build-plate perimeter edges and placed object perimeter edges.
 */
interface Edge3DShard {
  u: number;
  v: number;
  tanU: number;
  tanV: number;
  z: number;
  lenUV: number;
  thickUV: number;
  startFrac: number;
  endFrac: number;
  seed: number;
  duty: number;
  chroma: number;
  palette: number;
  foreground: boolean;
}

/**
 * Screen-space pixel-snapped upward pixel-stretch column (zero anti-aliasing):
 * each column represents 1 (or a tight bundle of adjacent) crisp device-pixel vertical
 * strip(s) anchored on an object or plate edge, shooting tall upward then rapidly
 * wiping/dissolving away from bottom to top.
 */
interface ScreenPixelColumn {
  /** Anchor point on the plate/object edge in plate UV space. */
  u: number;
  v: number;
  /** Physical pixel column width (1..2 px) — strictly integer, zero blur. */
  pixelWidth: 1 | 2;
  /** Horizontal integer device-pixel offset inside a multi-column bundle. */
  bundleOffsetPx: number;
  /** Peak upward stretch length as a fraction of viewport height (dramatic tall strips). */
  maxStretchFrac: number;
  /** Preformatted CSS rgb(...) string to avoid per-frame string allocations. */
  cssColor: string;
  /** Active timeline window (0..1) — fires from t=0, dissolves swiftly. */
  startFrac: number;
  endFrac: number;
  /** Peak opacity (crisp pixel strip, never muddy). */
  peakAlpha: number;
  seed: number;
  isObjectEdge: boolean;
}

/** Cyberpunk 2077 Relic/Kiroshi chromatic shard palette (preformatted CSS strings). */
const CYBER_SHARD_CSS_PALETTE: ReadonlyArray<string> = [
  "rgb(0,240,255)",   // Electric Cyan
  "rgb(255,42,109)",  // Cyber Crimson / Magenta
  "rgb(252,224,41)",  // Night City Neon Yellow
  "rgb(245,250,255)", // Crisp White Flash
];
const CYBER_CHROMA_CYAN = "rgb(0,240,255)";
const CYBER_CHROMA_MAGENTA = "rgb(255,42,109)";
const CYBER_FLASH_WHITE = "rgb(245,250,255)";
const CYBER_ACCENT_YELLOW = "rgb(252,224,41)";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash01(seed: number, step: number): number {
  const s = Math.sin(seed * 12.9898 + step * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/** Analytical closed-form homography mapping unit square [0..1]^2 -> quad [TL, TR, BR, BL]. */
function solveUnitSquareHomography(quad: Quad2D): Homography2D {
  const [p0, p1, p2, p3] = quad;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sy = p0.y - p1.y + p2.y - p3.y;

  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-8) {
    return {
      a: p1.x - p0.x,
      b: p3.x - p0.x,
      c: p0.x,
      d: p1.y - p0.y,
      e: p3.y - p0.y,
      f: p0.y,
      g: 0,
      h: 0,
    };
  }
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return {
    a: p1.x - p0.x + g * p1.x,
    b: p3.x - p0.x + h * p3.x,
    c: p0.x,
    d: p1.y - p0.y + g * p1.y,
    e: p3.y - p0.y + h * p3.y,
    f: p0.y,
    g,
    h,
  };
}

function interpolateQuad(src: Quad2D, dst: Quad2D, k: number): Quad2D {
  return [
    { x: src[0].x + (dst[0].x - src[0].x) * k, y: src[0].y + (dst[0].y - src[0].y) * k },
    { x: src[1].x + (dst[1].x - src[1].x) * k, y: src[1].y + (dst[1].y - src[1].y) * k },
    { x: src[2].x + (dst[2].x - src[2].x) * k, y: src[2].y + (dst[2].y - src[2].y) * k },
    { x: src[3].x + (dst[3].x - src[3].x) * k, y: src[3].y + (dst[3].y - src[3].y) * k },
  ];
}

function projectPlateSurface(H: Homography2D, u: number, v: number): Projected3DPoint {
  const denom = Math.max(0.18, H.g * u + H.h * v + 1);
  return {
    x: (H.a * u + H.b * v + H.c) / denom,
    y: (H.d * u + H.e * v + H.f) / denom,
    depthScale: Math.min(2.1, Math.max(0.45, 1 / denom)),
  };
}

function projectPlatePoint3D(
  H: Homography2D,
  u: number,
  v: number,
  z: number,
  plateSpan: number,
  tiltFactor: number,
  centerX: number,
): Projected3DPoint {
  const base = projectPlateSurface(H, u, v);
  const lift = z * plateSpan * (0.28 + 0.72 * tiltFactor) * base.depthScale;
  const horizParallax = (base.x - centerX) * z * 0.06;
  return {
    x: base.x + horizParallax,
    y: base.y - lift,
    depthScale: base.depthScale,
  };
}

function nudgeLuminance(rgb: RgbColor, delta: number): RgbColor {
  return [
    Math.max(0, Math.min(255, Math.round(rgb[0] + delta))),
    Math.max(0, Math.min(255, Math.round(rgb[1] + delta))),
    Math.max(0, Math.min(255, Math.round(rgb[2] + delta))),
  ];
}

function collectEdgeSegments(
  plateEdgeColor: RgbColor,
  objectEdges: readonly LayoutObjectEdgeRegion[],
): { plateSegments: EdgeSegmentUV[]; objectSegmentsByObj: EdgeSegmentUV[][] } {
  const plateColorPalette: readonly RgbColor[] = [
    plateEdgeColor,
    nudgeLuminance(plateEdgeColor, 14),
    nudgeLuminance(plateEdgeColor, -12),
  ];
  const plateSegments: EdgeSegmentUV[] = [
    { p0: { x: 0, y: 0 }, p1: { x: 1, y: 0 }, colors: plateColorPalette, isObjectEdge: false },
    { p0: { x: 1, y: 0 }, p1: { x: 1, y: 1 }, colors: plateColorPalette, isObjectEdge: false },
    { p0: { x: 1, y: 1 }, p1: { x: 0, y: 1 }, colors: plateColorPalette, isObjectEdge: false },
    { p0: { x: 0, y: 1 }, p1: { x: 0, y: 0 }, colors: plateColorPalette, isObjectEdge: false },
  ];

  const objectSegmentsByObj: EdgeSegmentUV[][] = [];
  for (const obj of objectEdges) {
    const [tl, tr, br, bl] = obj.cornersUV;
    const sides: readonly [Point2D, Point2D, readonly RgbColor[]][] = [
      [tl, tr, obj.sideColors[0]],
      [tr, br, obj.sideColors[1]],
      [br, bl, obj.sideColors[2]],
      [bl, tl, obj.sideColors[3]],
    ];
    objectSegmentsByObj.push(
      sides.map(([p0, p1, colors]) => ({
        p0,
        p1,
        colors: colors.length > 0 ? colors : plateColorPalette,
        isObjectEdge: true,
      })),
    );
  }
  return { plateSegments, objectSegmentsByObj };
}

function sampleSegmentPoint(seg: EdgeSegmentUV, frac: number): {
  u: number;
  v: number;
  tanU: number;
  tanV: number;
  color: RgbColor;
} {
  const clamped = Math.max(0, Math.min(0.9999, frac));
  const du = seg.p1.x - seg.p0.x;
  const dv = seg.p1.y - seg.p0.y;
  const len = Math.hypot(du, dv) || 1;
  const colorIdx = Math.min(
    seg.colors.length - 1,
    Math.floor(clamped * seg.colors.length),
  );
  return {
    u: seg.p0.x + du * clamped,
    v: seg.p0.y + dv * clamped,
    tanU: du / len,
    tanV: dv / len,
    color: seg.colors[colorIdx],
  };
}

function buildEdgePrimitives(
  seedBase: number,
  plateEdgeColor: RgbColor,
  objectEdges: readonly LayoutObjectEdgeRegion[],
) {
  const rand = mulberry32(seedBase);
  const { plateSegments, objectSegmentsByObj } = collectEdgeSegments(
    plateEdgeColor,
    objectEdges,
  );
  const allObjectSegments = objectSegmentsByObj.flat();
  const hasObjects = allObjectSegments.length > 0;
  const shards: Edge3DShard[] = [];
  const columns: ScreenPixelColumn[] = [];

  // ---------- 1. Dramatic screen-space upward pixel-stretch columns ----------
  // Bounded total column count keeps frame time fast even with 15+ objects on plate.
  const maxObjectColumns = 112;
  const perObjBundles =
    objectSegmentsByObj.length > 0
      ? Math.max(2, Math.min(8, Math.floor(maxObjectColumns / (objectSegmentsByObj.length * 3))))
      : 0;

  for (const objSegs of objectSegmentsByObj) {
    for (let b = 0; b < perObjBundles; b += 1) {
      // Favor top/left/right/bottom perimeter evenly so every edge of each object stretches upward
      const seg = objSegs[(b + Math.floor(rand() * 2)) % objSegs.length];
      const baseFrac = 0.04 + rand() * 0.92;
      // Each bundle has 2..4 tightly adjacent 1px/2px real-pixel columns sampling neighboring artwork pixels
      const bundleSize = 2 + Math.floor(rand() * 3);
      const baseStretch = 0.24 + rand() * 0.42; // Dramatic tall strips: 24%..66% of viewport height
      const bundleStart = rand() * 0.1;
      const bundleDuration = 0.44 + rand() * 0.34;
      let cursorPx = -Math.floor(bundleSize * 0.5);

      for (let k = 0; k < bundleSize; k += 1) {
        const anchorFrac = Math.max(0.01, Math.min(0.99, baseFrac + (k - bundleSize * 0.5) * 0.018));
        const pt = sampleSegmentPoint(seg, anchorFrac);
        // Step across distinct interior depth samples so adjacent pixel columns show richer color variation
        const colorStepFrac = (anchorFrac + k * 0.067) % 1;
        const [r, g, bCol] = sampleSegmentPoint(seg, colorStepFrac).color;
        const pixelWidth: 1 | 2 = rand() < 0.72 ? 1 : 2;
        const startFrac = Math.min(0.18, bundleStart + rand() * 0.04);
        const endFrac = Math.min(0.94, startFrac + bundleDuration * (0.76 + rand() * 0.32));

        columns.push({
          u: pt.u,
          v: pt.v,
          pixelWidth,
          bundleOffsetPx: cursorPx,
          maxStretchFrac: baseStretch * (0.55 + rand() * 0.75),
          cssColor: `rgb(${r},${g},${bCol})`,
          startFrac,
          endFrac,
          peakAlpha: 0.72 + rand() * 0.24,
          seed: Math.floor(rand() * 100000),
          isObjectEdge: true,
        });
        // Tightly adjacent single/multi-pixel columns (0px or 1px gap — crisp AE Pixel Sorter texture)
        cursorPx += pixelWidth + (rand() < 0.65 ? 0 : 1);
      }
    }
  }

  // Plate perimeter upward pixel columns (plate-edge color only, crisp 1px strips)
  const plateBundles = hasObjects ? 8 : 14;
  for (let b = 0; b < plateBundles; b += 1) {
    const seg = plateSegments[b % 4];
    const baseFrac = 0.05 + rand() * 0.9;
    const bundleSize = 1 + Math.floor(rand() * 3); // 1..3 crisp adjacent 1px columns
    const baseStretch = (hasObjects ? 0.14 : 0.24) + rand() * (hasObjects ? 0.22 : 0.32);
    const bundleStart = rand() * 0.12;
    let cursorPx = 0;

    for (let k = 0; k < bundleSize; k += 1) {
      const sampleFrac = Math.max(0.01, Math.min(0.99, baseFrac + k * 0.008));
      const pt = sampleSegmentPoint(seg, sampleFrac);
      const [r, g, bCol] = pt.color;
      const startFrac = Math.min(0.2, bundleStart + rand() * 0.04);
      const endFrac = Math.min(0.92, startFrac + 0.38 + rand() * 0.32);
      columns.push({
        u: pt.u,
        v: pt.v,
        pixelWidth: 1,
        bundleOffsetPx: cursorPx,
        maxStretchFrac: baseStretch * (0.65 + rand() * 0.65),
        cssColor: `rgb(${r},${g},${bCol})`,
        startFrac,
        endFrac,
        peakAlpha: hasObjects ? 0.52 + rand() * 0.22 : 0.62 + rand() * 0.24,
        seed: Math.floor(rand() * 100000),
        isObjectEdge: false,
      });
      cursorPx += 1 + (rand() < 0.5 ? 0 : 1);
    }
  }

  // ---------- 2. Cyberpunk 2077 3D fractured chromatic shards (plate & object edges only) ----------
  const shardCount = hasObjects ? Math.min(28, 18 + objectSegmentsByObj.length * 2) : 18;
  for (let i = 0; i < shardCount; i += 1) {
    const useObj = hasObjects && i % 3 !== 0;
    const seg = useObj
      ? allObjectSegments[Math.floor(rand() * allObjectSegments.length)]
      : plateSegments[Math.floor(rand() * plateSegments.length)];
    const pt = sampleSegmentPoint(seg, 0.04 + rand() * 0.92);
    const foreground = i % 3 === 0;
    const perpU = -pt.tanV;
    const perpV = pt.tanU;
    const edgeBandOffset = (rand() - 0.5) * (seg.isObjectEdge ? 0.016 : 0.02);

    const startFrac = rand() * 0.14;
    const endFrac = foreground
      ? Math.min(0.62, startFrac + 0.24 + rand() * 0.24)
      : Math.min(0.76, startFrac + 0.28 + rand() * 0.26);

    shards.push({
      u: pt.u + perpU * edgeBandOffset,
      v: pt.v + perpV * edgeBandOffset,
      tanU: pt.tanU,
      tanV: pt.tanV,
      z: foreground ? 0.08 + rand() * 0.14 : rand() * 0.055,
      lenUV: (seg.isObjectEdge ? 0.015 : 0.02) + rand() * 0.032,
      thickUV: 0.004 + rand() * 0.008,
      startFrac,
      endFrac,
      seed: Math.floor(rand() * 100000),
      duty: foreground ? 0.54 + rand() * 0.24 : 0.62 + rand() * 0.24,
      chroma: (rand() < 0.5 ? -1 : 1) * (foreground ? 2.0 + rand() * 3.0 : 1.2 + rand() * 1.8),
      palette: Math.floor(rand() * CYBER_SHARD_CSS_PALETTE.length),
      foreground,
    });
  }

  return { shards, columns };
}

function fillPixelSnappedQuad(
  ctx: CanvasRenderingContext2D,
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  scale: number,
  dx = 0,
  dy = 0,
): void {
  ctx.beginPath();
  ctx.moveTo(Math.round((p0.x + dx) * scale), Math.round((p0.y + dy) * scale));
  ctx.lineTo(Math.round((p1.x + dx) * scale), Math.round((p1.y + dy) * scale));
  ctx.lineTo(Math.round((p2.x + dx) * scale), Math.round((p2.y + dy) * scale));
  ctx.lineTo(Math.round((p3.x + dx) * scale), Math.round((p3.y + dy) * scale));
  ctx.closePath();
  ctx.fill();
}

/**
 * Standalone 3D transition VFX canvas:
 * - Zero-AA, device-pixel-snapped upward AE Pixel-Stretch strips anchored on object
 *   & build-plate edges, colored strictly by sampled content/plate edge pixels, scaling
 *   in density with the number of objects on the plate.
 * - Cyberpunk 2077-style high-speed flashback chromatic fractured shards in 3D perspective
 *   space anchored strictly along build-plate and placed-object perimeter edges.
 */
export default function CyberGlitch3DOverlay({
  width,
  height,
  srcQuad,
  dstQuad,
  plateEdgeColor,
  objectEdges,
}: CyberGlitch3DOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d", { alpha: true });
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    // Backing store at 1x CSS px (with CSS image-rendering: pixelated) keeps pixel
    // strips razor-crisp while slashing HiDPI clearRect/fill bandwidth by 75%.
    const dpr = 1;
    const devW = Math.max(1, Math.round(width * dpr));
    const devH = Math.max(1, Math.round(height * dpr));
    canvas.width = devW;
    canvas.height = devH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;

    const { shards, columns } = buildEdgePrimitives(
      (Date.now() & 0xffff) ^ 0x2077,
      plateEdgeColor,
      objectEdges,
    );
    const startTime = performance.now();
    const centerX = width * 0.5;
    let rafId = 0;

    const drawFrame = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / LAYOUT_TO_PREVIEW_TOTAL_MS);
      ctx.clearRect(0, 0, devW, devH);

      if (t >= 1) return;

      // Live camera-turn progress synchronized with CSS matrix3d warp (0..185ms)
      const warpT = Math.min(1, elapsed / LAYOUT_TO_PREVIEW_WARP_MS);
      const warpEase = 1 - Math.pow(1 - warpT, 3.8);
      const angularVel = Math.pow(Math.max(0, 1 - warpT), 1.9);

      const quadT = interpolateQuad(srcQuad, dstQuad, warpEase);
      const H = solveUnitSquareHomography(quadT);

      const frontDx = quadT[2].x - quadT[3].x;
      const frontDy = quadT[2].y - quadT[3].y;
      const frontLen = Math.hypot(frontDx, frontDy) || 1;
      const sideLen = Math.hypot(quadT[3].x - quadT[0].x, quadT[3].y - quadT[0].y) || 1;
      const plateSpan = (frontLen + sideLen) * 0.5;

      // Fast ~26ms (~38Hz) digital step for crisp Cyberpunk flashback & pixel breakup
      const strobeStep = Math.floor(elapsed / 26);

      // ---------- 1. Screen-Space Zero-AA Pixel-Stretch Columns (Top-to-Bottom Wipe) ----------
      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      for (const col of columns) {
        if (t < col.startFrac || t > col.endFrac) continue;
        const local = (t - col.startFrac) / Math.max(0.001, col.endFrac - col.startFrac);

        // Two-phase top-to-bottom AE Pixel Stretch envelope:
        // Phase A (0..0.24): crisp tall pixel curtain instantly pulls down from high above onto the 3D edge
        // Phase B (0.20..1.0): top edge drops rapidly downward (top -> bottom) into the 3D edge until dissolved
        const headReach = Math.min(1, 1 - Math.pow(1 - Math.min(1, local / 0.26), 2.8));
        const topDrop = local <= 0.18 ? 0 : Math.pow((local - 0.18) / 0.82, 1.45);
        const visibleRatio = headReach - topDrop * 1.02;
        if (visibleRatio <= 0.015) continue;

        const denom = Math.max(0.18, H.g * col.u + H.h * col.v + 1);
        const anchorX = (H.a * col.u + H.b * col.v + H.c) / denom;
        const anchorY = (H.d * col.u + H.e * col.v + H.f) / denom;
        const depthScale = Math.min(2.1, Math.max(0.45, 1 / denom));
        const fullStretchDevPx = col.maxStretchFrac * devH * (0.72 + 0.28 * depthScale);
        const edgeY = Math.round(anchorY * dpr);
        const peakTopY = edgeY - fullStretchDevPx;

        // Top-to-bottom progression:
        // Strip starts from peakTopY and sweeps downward toward edgeY, then its top drops down to meet edgeY.
        const botY = Math.round(peakTopY + fullStretchDevPx * headReach);
        const topY = Math.round(peakTopY + fullStretchDevPx * topDrop);
        const stripH = botY - topY;
        if (stripH < 2) continue;

        // Crisp integer device-pixel X coordinate (1px or 2px hard column, zero AA)
        const px = Math.round(anchorX * dpr) + col.bundleOffsetPx;
        const pw = col.pixelWidth;

        // Sharp fade only in final 26% so strips stay razor-crisp while sweeping top-to-bottom
        const fadeOut = local > 0.74 ? Math.max(0, (1 - local) / 0.26) : 1;
        const alpha = col.peakAlpha * fadeOut;
        if (alpha <= 0.02) continue;

        ctx.fillStyle = col.cssColor;

        // Main solid hard-edged pixel strip anchored toward the falling lower head (74% of active strip)
        const mainH = Math.max(1, Math.round(stripH * 0.74));
        const mainTopY = botY - mainH;
        ctx.globalAlpha = alpha;
        ctx.fillRect(px, mainTopY, pw, mainH);

        // Trailing upper breakup above the descending top edge (hard pixel dashes, zero blur)
        const tailH = mainTopY - topY;
        if (tailH >= 3) {
          const segA = Math.max(1, Math.round(tailH * 0.45));
          const gapA = Math.max(1, Math.round(2 + hash01(col.seed, strobeStep) * 4));
          const segATop = mainTopY - gapA - segA;
          if (segATop >= topY - 2) {
            ctx.globalAlpha = alpha * 0.66;
            ctx.fillRect(px, segATop, pw, segA);
          }

          const segB = Math.max(1, Math.round(tailH * 0.22));
          const gapB = Math.max(2, Math.round(3 + hash01(col.seed + 19, strobeStep) * 6));
          const segBTop = segATop - gapB - segB;
          if (segBTop >= peakTopY - 4) {
            ctx.globalAlpha = alpha * 0.36;
            ctx.fillRect(px, segBTop, pw, segB);
          }
        }
      }
      ctx.restore();

      // ---------- 2. Cyberpunk 2077 3D High-Speed Flashback Shards (Plate & Object Edges Only) ----------
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const sh of shards) {
        if (t < sh.startFrac || t > sh.endFrac) continue;
        const local = (t - sh.startFrac) / Math.max(0.001, sh.endFrac - sh.startFrac);

        const gate = hash01(sh.seed, strobeStep);
        if (gate > sh.duty) continue;

        const env = Math.sin(Math.pow(local, 0.65) * Math.PI);
        const flashBoost = gate < 0.14 ? 1.28 : 1;
        const alpha = Math.min(0.88, (sh.foreground ? 0.66 : 0.56) * env * flashBoost);
        if (alpha <= 0.02) continue;

        const slideAlongEdge = (hash01(sh.seed + 13, strobeStep) - 0.5) * 0.048;
        const perpJitter = (hash01(sh.seed + 29, strobeStep) - 0.5) * 0.011;
        const perpU = -sh.tanV;
        const perpV = sh.tanU;

        const u0 = sh.u + sh.tanU * slideAlongEdge + perpU * perpJitter;
        const v0 = sh.v + sh.tanV * slideAlongEdge + perpV * perpJitter;
        const lenUV = sh.lenUV * (0.72 + hash01(sh.seed + 41, strobeStep) * 0.52);
        const thickUV = sh.thickUV * (0.75 + hash01(sh.seed + 53, strobeStep) * 0.45);
        const zTilt = (sh.foreground ? 0.022 : 0.012) * (hash01(sh.seed + 71, strobeStep) - 0.5);

        const duLen = sh.tanU * lenUV;
        const dvLen = sh.tanV * lenUV;
        const duThick = perpU * thickUV;
        const dvThick = perpV * thickUV;

        const c0 = projectPlatePoint3D(H, u0, v0, sh.z, plateSpan, warpEase, centerX);
        const c1 = projectPlatePoint3D(H, u0 + duLen, v0 + dvLen, sh.z + zTilt, plateSpan, warpEase, centerX);
        const c2 = projectPlatePoint3D(H, u0 + duLen + duThick, v0 + dvLen + dvThick, sh.z + zTilt, plateSpan, warpEase, centerX);
        const c3 = projectPlatePoint3D(H, u0 + duThick, v0 + dvThick, sh.z, plateSpan, warpEase, centerX);

        const chromaPx = sh.chroma * c0.depthScale * (0.75 + angularVel * 0.85);

        ctx.fillStyle = CYBER_CHROMA_CYAN;
        ctx.globalAlpha = alpha * 0.54;
        fillPixelSnappedQuad(ctx, c0, c1, c2, c3, dpr, chromaPx, -chromaPx * 0.16);

        ctx.fillStyle = CYBER_CHROMA_MAGENTA;
        ctx.globalAlpha = alpha * 0.5;
        fillPixelSnappedQuad(ctx, c0, c1, c2, c3, dpr, -chromaPx * 0.82, chromaPx * 0.14);

        if (gate < 0.11) {
          ctx.fillStyle = CYBER_FLASH_WHITE;
          ctx.globalAlpha = Math.min(0.92, alpha * 1.08);
        } else {
          ctx.fillStyle = CYBER_SHARD_CSS_PALETTE[sh.palette];
          ctx.globalAlpha = alpha;
        }
        fillPixelSnappedQuad(ctx, c0, c1, c2, c3, dpr);

        if (sh.foreground && gate < 0.38) {
          const nu = u0 + duLen * 0.6 + duThick * 1.05;
          const nv = v0 + dvLen * 0.6 + dvThick * 1.05;
          const s0 = projectPlatePoint3D(H, nu, nv, sh.z + 0.01, plateSpan, warpEase, centerX);
          const s1 = projectPlatePoint3D(H, nu + duLen * 0.45, nv + dvLen * 0.45, sh.z + 0.01, plateSpan, warpEase, centerX);
          const s2 = projectPlatePoint3D(H, nu + duLen * 0.45 + duThick * 0.75, nv + dvLen * 0.45 + dvThick * 0.75, sh.z + 0.01, plateSpan, warpEase, centerX);
          const s3 = projectPlatePoint3D(H, nu + duThick * 0.75, nv + dvThick * 0.75, sh.z + 0.01, plateSpan, warpEase, centerX);
          ctx.fillStyle = CYBER_ACCENT_YELLOW;
          ctx.globalAlpha = alpha * 0.62;
          fillPixelSnappedQuad(ctx, s0, s1, s2, s3, dpr);
        }
      }
      ctx.restore();

      rafId = window.requestAnimationFrame(drawFrame);
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [dstQuad, height, objectEdges, plateEdgeColor, srcQuad, width]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="layout-preview-glitch-canvas"
      className="lv-transition-overlay-canvas"
    />
  );
}
