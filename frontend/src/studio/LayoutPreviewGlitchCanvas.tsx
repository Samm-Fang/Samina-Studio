import { useEffect, useRef } from "react";
import type { Point2D, Quad2D } from "./layoutPreviewProjection";

/** Timing constants (ms): total <= 700ms, readable clear <= 500ms. */
export const LAYOUT_PREVIEW_TRANSITION_TOTAL_MS = 640;
export const LAYOUT_PREVIEW_TRANSITION_CLEAR_MS = 450;
export const LAYOUT_PREVIEW_WARP_DURATION_MS = 270;

export interface LayoutPreviewGlitchCanvasProps {
  /** Container width & height in CSS px. */
  width: number;
  height: number;
  /** Projected build-plate quad in container CSS px: [TL, TR, BR, BL]. */
  plateQuad: Quad2D;
  /** Transition direction. */
  direction: "to-preview" | "to-layout";
}

interface GlitchShard {
  /** Normalized bilinear coordinates on the plate quad (0..1). */
  u: number;
  v: number;
  /** Width & height in CSS px. */
  w: number;
  h: number;
  /** Chromatic split offset (px). */
  chromaDx: number;
  /** Phase offset & active window (0..1 of timeline). */
  startFrac: number;
  endFrac: number;
  /** Jitter seed for stepped micro-jumps. */
  seed: number;
  /** Palette index. */
  palette: 0 | 1 | 2 | 3;
}

interface PixelStreak {
  u: number;
  v: number;
  /** Base length along plate horizontal tangent (px). */
  len: number;
  thickness: number;
  /** Drift direction (+1 or -1) during dissolve. */
  dir: 1 | -1;
  startFrac: number;
  endFrac: number;
  palette: 0 | 1 | 2 | 3;
  isTailWisp: boolean;
}

/** Deterministic PRNG (Mulberry32) so scattered patterns feel organic yet flicker-free per run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bilinear interpolation inside the projected build-plate quad. */
function bilerpQuad(quad: Quad2D, u: number, v: number): Point2D {
  const [tl, tr, br, bl] = quad;
  const topX = tl.x + (tr.x - tl.x) * u;
  const topY = tl.y + (tr.y - tl.y) * u;
  const botX = bl.x + (br.x - bl.x) * u;
  const botY = bl.y + (br.y - bl.y) * u;
  return {
    x: topX + (botX - topX) * v,
    y: topY + (botY - topY) * v,
  };
}

const GLITCH_COLORS = [
  [201, 111, 120], // Dusty Rose (Samina accent)
  [92, 198, 212],  // Crisp Optical Cyan
  [244, 240, 236], // Warm Alabaster Highlight
  [185, 52, 68],   // Brand Crimson Micro-Pulse
] as const;

function buildGlitchPrimitives(seedBase: number, direction: "to-preview" | "to-layout") {
  const rand = mulberry32(seedBase);
  const shards: GlitchShard[] = [];
  const streaks: PixelStreak[] = [];

  // 2–3 sparse focal clusters so the effect stays small-area & scattered rather than covering the whole plate
  const clusters = [
    { u: 0.18 + rand() * 0.22, v: 0.2 + rand() * 0.25 },
    { u: 0.58 + rand() * 0.26, v: 0.35 + rand() * 0.3 },
    { u: 0.25 + rand() * 0.45, v: 0.65 + rand() * 0.24 },
  ];

  const isToPreview = direction === "to-preview";
  const shardCount = isToPreview ? 22 : 14;
  for (let i = 0; i < shardCount; i += 1) {
    const cluster = clusters[i % clusters.length];
    const nearEdge = rand() < 0.34;
    const u = nearEdge
      ? (rand() < 0.5 ? rand() * 0.14 : 0.86 + rand() * 0.14)
      : Math.max(0.03, Math.min(0.97, cluster.u + (rand() - 0.5) * 0.28));
    const v = Math.max(0.03, Math.min(0.97, cluster.v + (rand() - 0.5) * 0.26));
    const startFrac = isToPreview ? 0.26 + rand() * 0.22 : 0.04 + rand() * 0.18;
    const endFrac = isToPreview
      ? Math.min(0.7, startFrac + 0.18 + rand() * 0.16)
      : Math.min(0.58, startFrac + 0.22 + rand() * 0.14);
    shards.push({
      u,
      v,
      w: 3.5 + rand() * 13,
      h: 1.4 + rand() * 3.8,
      chromaDx: (rand() < 0.5 ? -1 : 1) * (1.2 + rand() * 2.2),
      startFrac,
      endFrac,
      seed: Math.floor(rand() * 10000),
      palette: Math.floor(rand() * 4) as 0 | 1 | 2 | 3,
    });
  }

  // Razor-thin horizontal pixel-streak filaments (像素拉丝)
  const streakCount = isToPreview ? 26 : 16;
  for (let i = 0; i < streakCount; i += 1) {
    const isTailWisp = isToPreview && i >= streakCount - 7;
    const cluster = clusters[i % clusters.length];
    const u = isTailWisp
      ? (rand() < 0.5 ? 0.06 + rand() * 0.16 : 0.78 + rand() * 0.16)
      : Math.max(0.04, Math.min(0.96, cluster.u + (rand() - 0.5) * 0.34));
    const v = Math.max(0.04, Math.min(0.96, cluster.v + (rand() - 0.5) * 0.32));
    const startFrac = isTailWisp
      ? 0.56 + rand() * 0.1
      : isToPreview
        ? 0.24 + rand() * 0.2
        : 0.02 + rand() * 0.16;
    const endFrac = isTailWisp
      ? 0.96
      : isToPreview
        ? Math.min(0.7, startFrac + 0.2 + rand() * 0.18)
        : Math.min(0.6, startFrac + 0.24 + rand() * 0.15);
    streaks.push({
      u,
      v,
      len: (isTailWisp ? 18 : 22) + rand() * (isTailWisp ? 34 : 52),
      thickness: isTailWisp ? 1.1 : 1 + rand() * 1.6,
      dir: rand() < 0.5 ? 1 : -1,
      startFrac,
      endFrac,
      palette: Math.floor(rand() * 4) as 0 | 1 | 2 | 3,
      isTailWisp,
    });
  }

  return { shards, streaks };
}

/**
 * Lightweight 2D Canvas overlay rendering fine, small-area scattered glitch chips
 * and razor-thin pixel-streak filaments clipped strictly to the projected build plate.
 */
export default function LayoutPreviewGlitchCanvas({
  width,
  height,
  plateQuad,
  direction,
}: LayoutPreviewGlitchCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { shards, streaks } = buildGlitchPrimitives(
      (Date.now() & 0xffff) ^ 0x5a17,
      direction,
    );
    const totalMs =
      direction === "to-preview"
        ? LAYOUT_PREVIEW_TRANSITION_TOTAL_MS
        : 420;
    const startTime = performance.now();
    let rafId = 0;

    // Plate horizontal angle so pixel streaks follow the projected bed's perspective orientation
    const [tl, tr, br, bl] = plateQuad;
    const midAngle = Math.atan2(
      (tr.y - tl.y + (br.y - bl.y)) * 0.5,
      (tr.x - tl.x + (br.x - bl.x)) * 0.5,
    );
    const cosA = Math.cos(midAngle);
    const sinA = Math.sin(midAngle);

    const drawFrame = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / totalMs);
      ctx.clearRect(0, 0, width, height);

      if (t >= 1) return;

      ctx.save();
      // Clip strictly to the projected 3D build-plate quad so nothing bleeds outside the plate
      ctx.beginPath();
      ctx.moveTo(tl.x, tl.y);
      ctx.lineTo(tr.x, tr.y);
      ctx.lineTo(br.x, br.y);
      ctx.lineTo(bl.x, bl.y);
      ctx.closePath();
      ctx.clip();

      // Quantized glitch step index (gives crisp ~55ms digital micro-steps)
      const stepIdx = Math.floor(elapsed / 54);

      // 1. Draw razor-thin pixel-streak filaments (像素拉丝)
      for (const s of streaks) {
        if (t < s.startFrac || t > s.endFrac) continue;
        const local = (t - s.startFrac) / Math.max(0.001, s.endFrac - s.startFrac);
        // Bell envelope: quick rise, smooth taper
        const env = Math.sin(local * Math.PI);
        const alpha = (s.isTailWisp ? 0.24 : 0.62) * env;
        if (alpha <= 0.01) continue;

        const base = bilerpQuad(plateQuad, s.u, s.v);
        const stretch = 0.65 + local * 0.85;
        const drift = s.dir * local * (s.isTailWisp ? 14 : 22);
        const len = s.len * stretch;
        const x0 = base.x + cosA * (drift - len * 0.35);
        const y0 = base.y + sinA * (drift - len * 0.35);
        const x1 = x0 + cosA * len;
        const y1 = y0 + sinA * len;

        const [r, g, b] = GLITCH_COLORS[s.palette];
        const grad = ctx.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, `rgba(${r},${g},${b},0)`);
        grad.addColorStop(0.28, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
        grad.addColorStop(0.78, `rgba(${r},${g},${b},${(alpha * 0.8).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${r},${g},${b},0)`);

        ctx.strokeStyle = grad;
        ctx.lineWidth = s.thickness;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // 2. Draw fine scattered glitch micro-shards with subtle RGB split
      for (const sh of shards) {
        if (t < sh.startFrac || t > sh.endFrac) continue;
        const local = (t - sh.startFrac) / Math.max(0.001, sh.endFrac - sh.startFrac);
        const env = Math.sin(local * Math.PI);
        const alpha = 0.54 * env;
        if (alpha <= 0.01) continue;

        // Deterministic micro-jitter per step
        const jitterHash = Math.sin(sh.seed * 12.9898 + stepIdx * 78.233) * 43758.5453;
        const jitterFrac = jitterHash - Math.floor(jitterHash) - 0.5;
        const pt = bilerpQuad(plateQuad, sh.u, sh.v);
        const jx = pt.x + jitterFrac * 7;
        const jy = pt.y + (jitterFrac * 2.2);

        const [r, g, b] = GLITCH_COLORS[sh.palette];
        // Chromatic cyan/crimson micro-ghost
        ctx.fillStyle = `rgba(92,198,212,${(alpha * 0.55).toFixed(3)})`;
        ctx.fillRect(jx + sh.chromaDx, jy, sh.w, sh.h);
        ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
        ctx.fillRect(jx, jy, sh.w, sh.h);
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [direction, height, plateQuad, width]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="layout-preview-glitch-canvas"
      className="studio-transition-glitch-canvas"
    />
  );
}
