import type { ImageEditSelectionMask } from "./imageEditorProcessor";

export type SelectionDrawTool = "none" | "rect" | "ellipse" | "lasso" | "wand";
export type SelectionCombineOp = "replace" | "add" | "subtract";

function allocBits(width: number, height: number): Uint8Array {
  return new Uint8Array(Math.ceil((width * height) / 8));
}

export function setMaskBit(bits: Uint8Array, width: number, x: number, y: number): void {
  const bit = y * width + x;
  bits[bit >> 3] |= 0x80 >> (bit & 7);
}

export function getMaskBit(bits: Uint8Array, width: number, x: number, y: number): boolean {
  const bit = y * width + x;
  return (bits[bit >> 3] & (0x80 >> (bit & 7))) !== 0;
}

export function countSelectedPixels(mask: ImageEditSelectionMask): number {
  let count = 0;
  const total = mask.width * mask.height;
  const fullBytes = total >> 3;
  for (let i = 0; i < fullBytes; i += 1) {
    let b = mask.bits[i];
    while (b !== 0) {
      b &= b - 1;
      count += 1;
    }
  }
  const rem = total & 7;
  if (rem > 0) {
    let b = mask.bits[fullBytes] & (0xff << (8 - rem));
    while (b !== 0) {
      b &= b - 1;
      count += 1;
    }
  }
  return count;
}

export function hasAnySelectedPixel(mask: ImageEditSelectionMask): boolean {
  return mask.bits.some(Boolean);
}

/** Create a packed selection mask for a normalized rectangle [0..1]x[0..1]. */
export function createRectSelectionMask(
  width: number,
  height: number,
  x0Norm: number,
  y0Norm: number,
  x1Norm: number,
  y1Norm: number,
): ImageEditSelectionMask | null {
  if (width <= 0 || height <= 0) return null;
  const left = Math.max(0, Math.floor(Math.min(x0Norm, x1Norm) * width));
  const right = Math.min(width - 1, Math.ceil(Math.max(x0Norm, x1Norm) * width) - 1);
  const top = Math.max(0, Math.floor(Math.min(y0Norm, y1Norm) * height));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(y0Norm, y1Norm) * height) - 1);
  if (right < left || bottom < top) return null;
  const bits = allocBits(width, height);
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      setMaskBit(bits, width, x, y);
    }
  }
  return { width, height, bits };
}

/** Create a packed selection mask for a normalized ellipse inscribed in [x0..x1]x[y0..y1]. */
export function createEllipseSelectionMask(
  width: number,
  height: number,
  x0Norm: number,
  y0Norm: number,
  x1Norm: number,
  y1Norm: number,
): ImageEditSelectionMask | null {
  if (width <= 0 || height <= 0) return null;
  const minX = Math.min(x0Norm, x1Norm) * width;
  const maxX = Math.max(x0Norm, x1Norm) * width;
  const minY = Math.min(y0Norm, y1Norm) * height;
  const maxY = Math.max(y0Norm, y1Norm) * height;
  const rx = (maxX - minX) / 2;
  const ry = (maxY - minY) / 2;
  if (rx < 0.5 || ry < 0.5) return null;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const left = Math.max(0, Math.floor(minX));
  const right = Math.min(width - 1, Math.ceil(maxX));
  const top = Math.max(0, Math.floor(minY));
  const bottom = Math.min(height - 1, Math.ceil(maxY));
  const bits = allocBits(width, height);
  let any = false;
  for (let y = top; y <= bottom; y += 1) {
    const dy = (y + 0.5 - cy) / ry;
    const dy2 = dy * dy;
    if (dy2 > 1) continue;
    for (let x = left; x <= right; x += 1) {
      const dx = (x + 0.5 - cx) / rx;
      if (dx * dx + dy2 <= 1) {
        setMaskBit(bits, width, x, y);
        any = true;
      }
    }
  }
  return any ? { width, height, bits } : null;
}

/** Create a packed selection mask from a normalized polygon lasso using scanline even-odd fill. */
export function createLassoSelectionMask(
  width: number,
  height: number,
  pointsNorm: readonly [number, number][],
): ImageEditSelectionMask | null {
  if (width <= 0 || height <= 0 || pointsNorm.length < 3) return null;
  const pts = pointsNorm.map(([nx, ny]) => [nx * width, ny * height] as const);
  let minY = height;
  let maxY = 0;
  for (const [, py] of pts) {
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const top = Math.max(0, Math.floor(minY));
  const bottom = Math.min(height - 1, Math.ceil(maxY));
  const bits = allocBits(width, height);
  let any = false;
  const n = pts.length;
  const xs: number[] = [];

  for (let y = top; y <= bottom; y += 1) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if ((yi > sy) !== (yj > sy)) {
        xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xEnd = Math.min(width - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = xStart; x <= xEnd; x += 1) {
        setMaskBit(bits, width, x, y);
        any = true;
      }
    }
  }
  return any ? { width, height, bits } : null;
}

/** Magic wand selection on an RGBA bitmap (contiguous BFS flood-fill or global color match). */
export function createMagicWandSelectionMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  startXNorm: number,
  startYNorm: number,
  tolerance: number,
  contiguous: boolean,
): ImageEditSelectionMask | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;
  const sx = Math.min(width - 1, Math.max(0, Math.floor(startXNorm * width)));
  const sy = Math.min(height - 1, Math.max(0, Math.floor(startYNorm * height)));
  const seedIdx = (sy * width + sx) * 4;
  const sr = rgba[seedIdx];
  const sg = rgba[seedIdx + 1];
  const sb = rgba[seedIdx + 2];
  const sa = rgba[seedIdx + 3];
  const maxDist = Math.max(0, Math.min(100, tolerance)) * 2.55;
  const maxDistSq = maxDist * maxDist * 3;
  const bits = allocBits(width, height);

  const matches = (pixelIndex: number): boolean => {
    const idx = pixelIndex * 4;
    const da = Math.abs(rgba[idx + 3] - sa);
    if (da > maxDist) return false;
    if (sa === 0 && rgba[idx + 3] === 0) return true;
    const dr = rgba[idx] - sr;
    const dg = rgba[idx + 1] - sg;
    const db = rgba[idx + 2] - sb;
    return dr * dr + dg * dg + db * db <= maxDistSq;
  };

  if (!contiguous) {
    let any = false;
    const total = width * height;
    for (let p = 0; p < total; p += 1) {
      if (matches(p)) {
        bits[p >> 3] |= 0x80 >> (p & 7);
        any = true;
      }
    }
    return any ? { width, height, bits } : null;
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const startP = sy * width + sx;
  visited[startP] = 1;
  queue[tail++] = startP;

  while (head < tail) {
    const p = queue[head++];
    bits[p >> 3] |= 0x80 >> (p & 7);
    const x = p % width;
    const y = (p - x) / width;

    if (x > 0) {
      const np = p - 1;
      if (!visited[np]) {
        visited[np] = 1;
        if (matches(np)) queue[tail++] = np;
      }
    }
    if (x + 1 < width) {
      const np = p + 1;
      if (!visited[np]) {
        visited[np] = 1;
        if (matches(np)) queue[tail++] = np;
      }
    }
    if (y > 0) {
      const np = p - width;
      if (!visited[np]) {
        visited[np] = 1;
        if (matches(np)) queue[tail++] = np;
      }
    }
    if (y + 1 < height) {
      const np = p + width;
      if (!visited[np]) {
        visited[np] = 1;
        if (matches(np)) queue[tail++] = np;
      }
    }
  }

  return tail > 0 ? { width, height, bits } : null;
}

/** Combine an existing mask with an incoming mask of the same dimensions. */
export function combineSelectionMasks(
  existing: ImageEditSelectionMask | null,
  incoming: ImageEditSelectionMask,
  op: SelectionCombineOp,
): ImageEditSelectionMask | null {
  if (!existing || op === "replace") {
    return hasAnySelectedPixel(incoming) ? incoming : null;
  }
  const { width, height } = incoming;
  const bits = allocBits(width, height);
  const sameSize = existing.width === width && existing.height === height;
  if (sameSize) {
    for (let i = 0; i < bits.length; i += 1) {
      bits[i] =
        op === "add"
          ? existing.bits[i] | incoming.bits[i]
          : existing.bits[i] & ~incoming.bits[i];
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      const ey = Math.min(existing.height - 1, Math.floor(((y + 0.5) * existing.height) / height));
      for (let x = 0; x < width; x += 1) {
        const ex = Math.min(existing.width - 1, Math.floor(((x + 0.5) * existing.width) / width));
        const hasExisting = getMaskBit(existing.bits, existing.width, ex, ey);
        const hasIncoming = getMaskBit(incoming.bits, width, x, y);
        const keep = op === "add" ? hasExisting || hasIncoming : hasExisting && !hasIncoming;
        if (keep) setMaskBit(bits, width, x, y);
      }
    }
  }
  // Clear trailing padding bits beyond width * height
  const total = width * height;
  const rem = total & 7;
  if (rem > 0) {
    bits[bits.length - 1] &= 0xff << (8 - rem);
  }
  return hasAnySelectedPixel({ width, height, bits }) ? { width, height, bits } : null;
}

/** Invert a selection mask; returns null if inversion yields an empty selection. */
export function invertSelectionMask(mask: ImageEditSelectionMask): ImageEditSelectionMask | null {
  const { width, height } = mask;
  const bits = new Uint8Array(mask.bits.length);
  for (let i = 0; i < bits.length; i += 1) {
    bits[i] = ~mask.bits[i] & 0xff;
  }
  const total = width * height;
  const rem = total & 7;
  if (rem > 0) {
    bits[bits.length - 1] &= 0xff << (8 - rem);
  }
  return hasAnySelectedPixel({ width, height, bits }) ? { width, height, bits } : null;
}

/** Render a translucent tint outside the selection plus high-contrast boundary marching ants. */
export function renderSelectionOverlayToCanvas(
  canvas: HTMLCanvasElement,
  mask: ImageEditSelectionMask,
): void {
  const { width, height, bits } = mask;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const imgData = ctx.createImageData(width, height);
  const out = imgData.data;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      const p = rowOffset + x;
      const selected = (bits[p >> 3] & (0x80 >> (p & 7))) !== 0;
      const idx = p * 4;
      if (!selected) {
        // Subtle cool-dark veil on unselected pixels so selected region stands out cleanly
        out[idx] = 20;
        out[idx + 1] = 28;
        out[idx + 2] = 44;
        out[idx + 3] = 72;
        continue;
      }
      // Check 4-connected neighbors to draw crisp high-contrast marching-ants edge
      const isEdge =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        !getMaskBit(bits, width, x - 1, y) ||
        !getMaskBit(bits, width, x + 1, y) ||
        !getMaskBit(bits, width, x, y - 1) ||
        !getMaskBit(bits, width, x, y + 1);
      if (isEdge) {
        const dash = ((x + y) >> 2) & 1;
        if (dash === 0) {
          out[idx] = 255;
          out[idx + 1] = 255;
          out[idx + 2] = 255;
          out[idx + 3] = 240;
        } else {
          out[idx] = 230;
          out[idx + 1] = 68;
          out[idx + 2] = 44;
          out[idx + 3] = 240;
        }
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);
}
