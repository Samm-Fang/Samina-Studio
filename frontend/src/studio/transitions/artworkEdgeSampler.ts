import { acquireFileObjectUrl, releaseFileObjectUrl } from "../assetObjectUrl";
import type { RgbColor } from "../layoutPreviewProjection";

export type ArtworkSideColors = readonly [
  readonly RgbColor[], // top edge (left -> right)
  readonly RgbColor[], // right edge (top -> bottom)
  readonly RgbColor[], // bottom edge (right -> left)
  readonly RgbColor[], // left edge (bottom -> top)
];

const SAMPLE_GRID = 96;
const SAMPLES_PER_SIDE = 32;
const MAX_CACHE_ENTRIES = 64;

const edgeColorCache = new Map<string, ArtworkSideColors>();
const inFlightSamplers = new Set<string>();

/** Color chroma/vividness score (0..255) so interior sampling favors rich artwork hues over flat borders. */
function colorChroma(rgb: RgbColor): number {
  const maxC = Math.max(rgb[0], rgb[1], rgb[2]);
  const minC = Math.min(rgb[0], rgb[1], rgb[2]);
  return maxC - minC;
}

function colorDistanceSq(a: RgbColor, b: RgbColor): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

/**
 * Sample rich, real artwork colors by probing deeply from each edge into the
 * object's interior on a 96x96 pixel-snapped canvas (32 samples per side).
 * Bypasses monotonous white/black/transparent outlines so upward pixel-stretch
 * strips reflect the full vibrant palette inside the artwork itself.
 */
export function prefetchArtworkEdgeColors(assetId: string, file: File): void {
  if (!assetId || !file || edgeColorCache.has(assetId) || inFlightSamplers.has(assetId)) return;
  if (typeof Image === "undefined" || typeof document === "undefined") return;

  const objectUrl = acquireFileObjectUrl(file);
  if (!objectUrl) return;
  inFlightSamplers.add(assetId);

  const img = new Image();
  img.decoding = "async";
  const cleanup = () => {
    inFlightSamplers.delete(assetId);
    releaseFileObjectUrl(file);
  };
  img.onerror = cleanup;
  img.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = SAMPLE_GRID;
      canvas.height = SAMPLE_GRID;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, SAMPLE_GRID, SAMPLE_GRID);
      ctx.drawImage(img, 0, 0, SAMPLE_GRID, SAMPLE_GRID);
      const { data } = ctx.getImageData(0, 0, SAMPLE_GRID, SAMPLE_GRID);

      const readPixel = (x: number, y: number): { rgb: RgbColor; a: number } => {
        const cx = Math.max(0, Math.min(SAMPLE_GRID - 1, Math.round(x)));
        const cy = Math.max(0, Math.min(SAMPLE_GRID - 1, Math.round(y)));
        const idx = (cy * SAMPLE_GRID + cx) * 4;
        return {
          rgb: [data[idx], data[idx + 1], data[idx + 2]],
          a: data[idx + 3],
        };
      };

      // Build a rich deduplicated interior color pool across the entire artwork body (12%..88%)
      const interiorPool: RgbColor[] = [];
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let opaqueCount = 0;
      for (let gy = 10; gy <= SAMPLE_GRID - 11; gy += 4) {
        for (let gx = 10; gx <= SAMPLE_GRID - 11; gx += 4) {
          const px = readPixel(gx, gy);
          if (px.a < 48) continue;
          sumR += px.rgb[0];
          sumG += px.rgb[1];
          sumB += px.rgb[2];
          opaqueCount += 1;
          const chroma = colorChroma(px.rgb);
          // Favor vivid or mid-tone colors over pure white/black margins
          const luma = px.rgb[0] * 0.299 + px.rgb[1] * 0.587 + px.rgb[2] * 0.114;
          const isMonotoneMargin = chroma < 16 && (luma > 236 || luma < 22);
          if (isMonotoneMargin) continue;
          if (!interiorPool.some((existing) => colorDistanceSq(existing, px.rgb) < 420)) {
            interiorPool.push(px.rgb);
          }
        }
      }
      // Sort pool so highest-chroma interior artwork colors sit up front, while preserving variety
      interiorPool.sort((a, b) => colorChroma(b) - colorChroma(a));
      const vividPool = interiorPool.slice(0, 36);

      const fallbackRgb: RgbColor =
        vividPool.length > 0
          ? vividPool[0]
          : opaqueCount > 0
            ? [
                Math.round(sumR / opaqueCount),
                Math.round(sumG / opaqueCount),
                Math.round(sumB / opaqueCount),
              ]
            : [164, 158, 154];

      /**
       * Penetrate deeply (up to 44% of artwork span) from an edge point inward.
       * Picks vivid interior content pixels at varied depths so neighboring pixel
       * columns pull distinct, rich colors straight from inside the object.
       */
      const probeDeepInward = (
        startX: number,
        startY: number,
        stepX: number,
        stepY: number,
        sampleIndex: number,
      ): RgbColor => {
        const candidates: { rgb: RgbColor; chroma: number; depth: number }[] = [];
        let firstOpaque: RgbColor | null = null;
        // Alternate target penetration bands across adjacent indices (shallow / mid / deep interior)
        const targetBand = sampleIndex % 3; // 0 = near-edge interior, 1 = mid interior, 2 = deep interior
        const maxDepth = Math.floor(SAMPLE_GRID * 0.46);

        for (let depth = 0; depth < maxDepth; depth += 1) {
          const px = readPixel(startX + stepX * depth, startY + stepY * depth);
          if (px.a < 40) continue;
          if (!firstOpaque) firstOpaque = px.rgb;
          const chroma = colorChroma(px.rgb);
          const luma = px.rgb[0] * 0.299 + px.rgb[1] * 0.587 + px.rgb[2] * 0.114;
          const isBoringBorder = chroma < 14 && (luma > 234 || luma < 24);
          if (!isBoringBorder) {
            candidates.push({ rgb: px.rgb, chroma, depth });
          }
        }

        if (candidates.length > 0) {
          // Slice candidates into depth band and pick the richest pixel inside that band
          const bandStart = Math.floor((targetBand / 3) * candidates.length);
          const bandEnd = Math.max(
            bandStart + 1,
            Math.floor(((targetBand + 1) / 3) * candidates.length),
          );
          let best = candidates[bandStart];
          for (let i = bandStart + 1; i < bandEnd; i += 1) {
            if (candidates[i].chroma > best.chroma) {
              best = candidates[i];
            }
          }
          // If the chosen ray hit a very dull patch while the artwork has rich interior colors, enrich occasionally
          if (best.chroma < 18 && vividPool.length > 0 && sampleIndex % 2 === 1) {
            return vividPool[sampleIndex % vividPool.length];
          }
          return best.rgb;
        }

        if (vividPool.length > 0) {
          return vividPool[sampleIndex % vividPool.length];
        }
        return firstOpaque ?? fallbackRgb;
      };

      const sampleSide = (
        sideIdx: number,
        coords: (frac: number) => { x: number; y: number; sx: number; sy: number },
      ): RgbColor[] => {
        const colors: RgbColor[] = [];
        for (let i = 0; i < SAMPLES_PER_SIDE; i += 1) {
          const frac = (i + 0.5) / SAMPLES_PER_SIDE;
          const { x, y, sx, sy } = coords(frac);
          colors.push(probeDeepInward(x, y, sx, sy, i + sideIdx * 7));
        }
        return colors;
      };

      const maxIdx = SAMPLE_GRID - 1;
      const sides: ArtworkSideColors = [
        // Top: left -> right, scan deeply downward into artwork
        sampleSide(0, (f) => ({ x: f * maxIdx, y: 0, sx: 0, sy: 1 })),
        // Right: top -> bottom, scan deeply leftward into artwork
        sampleSide(1, (f) => ({ x: maxIdx, y: f * maxIdx, sx: -1, sy: 0 })),
        // Bottom: right -> left, scan deeply upward into artwork
        sampleSide(2, (f) => ({ x: (1 - f) * maxIdx, y: maxIdx, sx: 0, sy: -1 })),
        // Left: bottom -> top, scan deeply rightward into artwork
        sampleSide(3, (f) => ({ x: 0, y: (1 - f) * maxIdx, sx: 1, sy: 0 })),
      ];

      if (edgeColorCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = edgeColorCache.keys().next().value;
        if (oldest !== undefined) edgeColorCache.delete(oldest);
      }
      edgeColorCache.set(assetId, sides);
    } catch {
      /* Ignore canvas taint / decode failures in headless or test environments. */
    } finally {
      cleanup();
    }
  };
  img.src = objectUrl;
}

export function getCachedArtworkEdgeColors(assetId: string): ArtworkSideColors | null {
  return edgeColorCache.get(assetId) ?? null;
}

/** Parse computed CSS rgb()/rgba()/#hex color strings into an RGB tuple. */
export function parseCssColorToRgb(
  cssColor: string | null | undefined,
  fallback: RgbColor,
): RgbColor {
  if (!cssColor) return fallback;
  const rgbMatch = cssColor.match(
    /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i,
  );
  if (rgbMatch) {
    const r = Math.round(Number(rgbMatch[1]));
    const g = Math.round(Number(rgbMatch[2]));
    const b = Math.round(Number(rgbMatch[3]));
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [
        Math.max(0, Math.min(255, r)),
        Math.max(0, Math.min(255, g)),
        Math.max(0, Math.min(255, b)),
      ];
    }
  }
  const hexMatch = cssColor.trim().match(/^#([0-9a-f]{6})$/i);
  if (hexMatch) {
    const hex = hexMatch[1];
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return fallback;
}
