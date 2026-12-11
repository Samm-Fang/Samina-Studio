// Palette tally over visible, browser-decoded RGB pixels, using bounded memory.
export const SOURCE_ALPHA_MIN = 10;
export const SOURCE_COLOR_TILE = 512;
const SVG_RENDER_EDGE = 384;

export function isSourceColorSvg(file: File): boolean {
  return file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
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
