// Palette tally over visible, browser-decoded RGB pixels, using bounded memory.
export const SOURCE_ALPHA_MIN = 10;
export const SOURCE_COLOR_TILE = 512;
const SVG_RENDER_EDGE = 384;

export function isSourceColorSvg(file: File): boolean {
  return file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
}

/**
 * Prepare SVG markup for crisp canvas color counting:
 * 1. Set `shape-rendering="crispEdges"` on the root `<svg>` so browser vector
 *    anti-aliasing does not fabricate hundreds of fake edge colors.
 * 2. Ensure explicit pixel `width` and `height` attributes when only `viewBox`
 *    is declared, preventing `naturalWidth === 0` decode failures in Chromium.
 */
export function prepareCrispSvgForColorCount(svgText: string): {
  text: string;
  width: number | null;
  height: number | null;
} {
  const openTagMatch = /<svg\b([^>]*)>/i.exec(svgText);
  if (!openTagMatch) {
    return { text: svgText, width: null, height: null };
  }
  const attrs = openTagMatch[1] ?? "";
  const viewBoxMatch = /\bviewBox\s*=\s*["']\s*([^"']+)\s*["']/i.exec(attrs);
  let vbWidth: number | null = null;
  let vbHeight: number | null = null;
  if (viewBoxMatch) {
    const parts = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      vbWidth = parts[2];
      vbHeight = parts[3];
    }
  }
  const parseNumericAttr = (name: string): number | null => {
    const match = new RegExp(`\\b${name}\\s*=\\s*["']\\s*([0-9.+-eE]+)\\s*(?:px)?\\s*["']`, "i").exec(attrs);
    if (!match) return null;
    const n = Number(match[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const explicitW = parseNumericAttr("width");
  const explicitH = parseNumericAttr("height");
  const resolvedW = explicitW ?? vbWidth;
  const resolvedH = explicitH ?? vbHeight;

  let nextAttrs = attrs.replace(/\bshape-rendering\s*=\s*["'][^"']*["']/gi, "");
  nextAttrs += ' shape-rendering="crispEdges"';
  if (!/\bwidth\s*=/i.test(attrs) && resolvedW !== null) {
    nextAttrs += ` width="${resolvedW}"`;
  }
  if (!/\bheight\s*=/i.test(attrs) && resolvedH !== null) {
    nextAttrs += ` height="${resolvedH}"`;
  }
  const patched =
    svgText.slice(0, openTagMatch.index) +
    `<svg${nextAttrs}>` +
    svgText.slice(openTagMatch.index + openTagMatch[0].length);
  return { text: patched, width: resolvedW, height: resolvedH };
}

export function sourceColorDimensions(width: number, height: number, svg: boolean): [number, number] {
  const ratio = svg ? Math.min(1, SVG_RENDER_EDGE / Math.max(width, height)) : 1;
  return [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
}

export class VisibleSourceColorCounter {
  // One bit for each 24-bit RGB key (2 MiB regardless of image size).
  private readonly present = new Uint32Array(1 << 19);
  private count = 0;

  add(rgba: Uint8ClampedArray): void {
    const seen = this.present;
    for (let i = 0; i + 3 < rgba.length; i += 4) {
      if (rgba[i + 3] < SOURCE_ALPHA_MIN) continue;
      const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
      const word = key >>> 5;
      const bit = 1 << (key & 31);
      if ((seen[word] & bit) === 0) {
        seen[word] |= bit;
        this.count += 1;
      }
    }
  }

  get size(): number {
    return this.count;
  }
}

export async function scanSourceColorTiles(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  image: CanvasImageSource,
  width: number,
  height: number,
  svg: boolean,
  yieldToUi?: () => Promise<void>,
): Promise<number> {
  const counter = new VisibleSourceColorCounter();
  const [dw, dh] = sourceColorDimensions(width, height, svg);
  const tw = Math.min(dw, SOURCE_COLOR_TILE);
  const th = Math.min(dh, SOURCE_COLOR_TILE);
  context.canvas.width = tw;
  context.canvas.height = th;
  context.imageSmoothingEnabled = false;
  for (let y = 0; y < dh; y += th) {
    for (let x = 0; x < dw; x += tw) {
      const w = Math.min(tw, dw - x);
      const h = Math.min(th, dh - y);
      context.clearRect(0, 0, tw, th);
      // After clipping to the tile, this is native resolution for raster
      // and a single bounded render for SVG.
      if (svg) context.drawImage(image, -x, -y, dw, dh);
      else context.drawImage(image, x, y, w, h, 0, 0, w, h);
      counter.add(context.getImageData(0, 0, w, h).data);
      if (yieldToUi) await yieldToUi();
    }
  }
  return counter.size;
}
