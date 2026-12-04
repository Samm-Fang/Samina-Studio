export type ImageEditBrushMode = "paint" | "erase" | "fill" | "blur";
export type ImageEditBrushShape = "round" | "square";

export interface ImageEditBrushStroke {
  mode: ImageEditBrushMode;
  color: string;
  /** Diameter as a fraction of the source image's shorter side. */
  diameter: number;
  points: [number, number][];
  /** Optional stroke opacity in (0, 1]; omitted or 1 means 100% opaque. */
  opacity?: number;
  /** Optional edge hardness in [0, 1]; omitted or 1 means crisp hard edge. */
  hardness?: number;
  /** Optional brush tip shape; omitted or "round" means circular tip. */
  shape?: ImageEditBrushShape;
  /** Optional flood-fill tolerance in [0, 100] when mode === "fill". */
  tolerance?: number;
}

export const MAX_BRUSH_STROKES = 300;
export const MAX_BRUSH_POINTS = 512;

const VALID_MODES = new Set<ImageEditBrushMode>(["paint", "erase", "fill", "blur"]);
const VALID_SHAPES = new Set<ImageEditBrushShape>(["round", "square"]);

export function normalizeBrushStrokes(value: unknown): ImageEditBrushStroke[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_BRUSH_STROKES) {
    throw new Error("Invalid image editor brush strokes");
  }
  const strokes = value.map((entry: ImageEditBrushStroke) => {
    if (
      !entry ||
      !VALID_MODES.has(entry.mode) ||
      typeof entry.color !== "string" ||
      !/^#[a-f\d]{6}$/i.test(entry.color) ||
      !Number.isFinite(entry.diameter) ||
      entry.diameter < 0.002 ||
      entry.diameter > 0.25 ||
      !Array.isArray(entry.points) ||
      !entry.points.length ||
      entry.points.length > MAX_BRUSH_POINTS ||
      entry.points.some(
        point =>
          !Array.isArray(point) ||
          point.length !== 2 ||
          point.some(coord => !Number.isFinite(coord) || coord < 0 || coord > 1),
      )
    ) {
      throw new Error("Invalid image editor brush stroke");
    }
    if (
      entry.opacity !== undefined &&
      (!Number.isFinite(entry.opacity) || entry.opacity < 0.05 || entry.opacity > 1)
    ) {
      throw new Error("Invalid image editor brush opacity");
    }
    if (
      entry.hardness !== undefined &&
      (!Number.isFinite(entry.hardness) || entry.hardness < 0 || entry.hardness > 1)
    ) {
      throw new Error("Invalid image editor brush hardness");
    }
    if (entry.shape !== undefined && !VALID_SHAPES.has(entry.shape)) {
      throw new Error("Invalid image editor brush shape");
    }
    if (
      entry.tolerance !== undefined &&
      (!Number.isFinite(entry.tolerance) || entry.tolerance < 0 || entry.tolerance > 100)
    ) {
      throw new Error("Invalid image editor brush fill tolerance");
    }

    const normalized: ImageEditBrushStroke = {
      mode: entry.mode,
      color: entry.color.toLowerCase(),
      diameter: entry.diameter,
      points: entry.points.map(([x, y]): [number, number] => [x, y]),
    };
    if (entry.opacity !== undefined && entry.opacity < 0.999) {
      normalized.opacity = Math.round(entry.opacity * 1000) / 1000;
    }
    if (entry.hardness !== undefined && entry.hardness < 0.999) {
      normalized.hardness = Math.round(entry.hardness * 1000) / 1000;
    }
    if (entry.shape !== undefined && entry.shape !== "round") {
      normalized.shape = entry.shape;
    }
    if (entry.mode === "fill" && entry.tolerance !== undefined) {
      normalized.tolerance = Math.round(entry.tolerance);
    }
    return normalized;
  });
  return strokes.length ? strokes : undefined;
}

function maskAllows(
  mask: { width: number; height: number; bits: Uint8Array } | undefined,
  width: number,
  height: number,
  col: number,
  row: number,
): boolean {
  if (!mask) return true;
  const bit =
    Math.floor(((row + 0.5) * mask.height) / height) * mask.width +
    Math.floor(((col + 0.5) * mask.width) / width);
  return (mask.bits[bit >> 3] & (0x80 >> (bit & 7))) !== 0;
}

function applyFloodFillStroke(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  stroke: ImageEditBrushStroke,
  mask?: { width: number; height: number; bits: Uint8Array },
): boolean {
  const [nx, ny] = stroke.points[0];
  const sx = Math.min(width - 1, Math.max(0, Math.floor(nx * width)));
  const sy = Math.min(height - 1, Math.max(0, Math.floor(ny * height)));
  if (!maskAllows(mask, width, height, sx, sy)) return false;

  const color = Number.parseInt(stroke.color.slice(1), 16);
  const red = color >> 16;
  const green = (color >> 8) & 255;
  const blue = color & 255;
  const opacity = stroke.opacity ?? 1;
  const tol = Math.max(0, Math.min(100, stroke.tolerance ?? 24)) * 2.55;
  const maxDistSq = tol * tol * 3;

  const seedIdx = (sy * width + sx) * 4;
  const sr = data[seedIdx];
  const sg = data[seedIdx + 1];
  const sb = data[seedIdx + 2];
  const sa = data[seedIdx + 3];

  const matches = (p: number): boolean => {
    const idx = p * 4;
    if (Math.abs(data[idx + 3] - sa) > tol) return false;
    if (sa === 0 && data[idx + 3] === 0) return true;
    const dr = data[idx] - sr;
    const dg = data[idx + 1] - sg;
    const db = data[idx + 2] - sb;
    return dr * dr + dg * dg + db * db <= maxDistSq;
  };

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const startP = sy * width + sx;
  visited[startP] = 1;
  queue[tail++] = startP;
  let changed = false;

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;
    if (!maskAllows(mask, width, height, x, y)) continue;

    const idx = p * 4;
    if (opacity >= 0.999) {
      if (data[idx] !== red || data[idx + 1] !== green || data[idx + 2] !== blue || data[idx + 3] !== 255) {
        data[idx] = red;
        data[idx + 1] = green;
        data[idx + 2] = blue;
        data[idx + 3] = 255;
        changed = true;
      }
    } else {
      const dstA = data[idx + 3] / 255;
      const outA = opacity + dstA * (1 - opacity);
      if (outA > 0) {
        const nextR = Math.round((red * opacity + data[idx] * dstA * (1 - opacity)) / outA);
        const nextG = Math.round((green * opacity + data[idx + 1] * dstA * (1 - opacity)) / outA);
        const nextB = Math.round((blue * opacity + data[idx + 2] * dstA * (1 - opacity)) / outA);
        const nextA = Math.round(outA * 255);
        if (data[idx] !== nextR || data[idx + 1] !== nextG || data[idx + 2] !== nextB || data[idx + 3] !== nextA) {
          data[idx] = nextR;
          data[idx + 1] = nextG;
          data[idx + 2] = nextB;
          data[idx + 3] = nextA;
          changed = true;
        }
      }
    }

    if (x > 0 && !visited[p - 1]) {
      visited[p - 1] = 1;
      if (matches(p - 1)) queue[tail++] = p - 1;
    }
    if (x + 1 < width && !visited[p + 1]) {
      visited[p + 1] = 1;
      if (matches(p + 1)) queue[tail++] = p + 1;
    }
    if (y > 0 && !visited[p - width]) {
      visited[p - width] = 1;
      if (matches(p - width)) queue[tail++] = p - width;
    }
    if (y + 1 < height && !visited[p + width]) {
      visited[p + width] = 1;
      if (matches(p + width)) queue[tail++] = p + width;
    }
  }

  return changed;
}

export function applyBrushStroke(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  stroke: ImageEditBrushStroke,
  mask?: { width: number; height: number; bits: Uint8Array },
): boolean {
  if (stroke.mode === "fill") {
    return applyFloodFillStroke(data, width, height, stroke, mask);
  }

  const opacity = stroke.opacity ?? 1;
  const hardness = stroke.hardness ?? 1;
  const shape = stroke.shape ?? "round";
  const radius = Math.max(0.75, (Math.min(width, height) * stroke.diameter) / 2);

  // Fast exact path for classic 100%-opaque hard round paint/erase strokes
  if (
    (stroke.mode === "paint" || stroke.mode === "erase") &&
    opacity >= 0.999 &&
    hardness >= 0.999 &&
    shape === "round"
  ) {
    const color = Number.parseInt(stroke.color.slice(1), 16);
    const red = stroke.mode === "erase" ? 0 : color >> 16;
    const green = stroke.mode === "erase" ? 0 : (color >> 8) & 255;
    const blue = stroke.mode === "erase" ? 0 : color & 255;
    const alpha = stroke.mode === "erase" ? 0 : 255;
    const squaredRadius = radius * radius;
    let changed = false;

    const stamp = (x: number, y: number) => {
      const left = Math.max(0, Math.ceil(x - radius - 0.5));
      const right = Math.min(width - 1, Math.floor(x + radius - 0.5));
      const top = Math.max(0, Math.ceil(y - radius - 0.5));
      const bottom = Math.min(height - 1, Math.floor(y + radius - 0.5));
      for (let row = top; row <= bottom; row++) {
        for (let col = left; col <= right; col++) {
          if ((row + 0.5 - y) ** 2 + (col + 0.5 - x) ** 2 > squaredRadius) continue;
          if (!maskAllows(mask, width, height, col, row)) continue;
          const index = (row * width + col) * 4;
          if (stroke.mode === "erase" && data[index + 3] === 0) continue;
          if (
            data[index] === red &&
            data[index + 1] === green &&
            data[index + 2] === blue &&
            data[index + 3] === alpha
          ) {
            continue;
          }
          data[index] = red;
          data[index + 1] = green;
          data[index + 2] = blue;
          data[index + 3] = alpha;
          changed = true;
        }
      }
    };

    let [x, y] = stroke.points[0];
    stamp(x * width, y * height);
    for (const [nextX, nextY] of stroke.points.slice(1)) {
      const dx = (nextX - x) * width;
      const dy = (nextY - y) * height;
      const steps = Math.ceil(Math.hypot(dx, dy) / Math.max(0.5, radius / 2));
      for (let step = 1; step <= steps; step++) {
        stamp(x * width + (dx * step) / steps, y * height + (dy * step) / steps);
      }
      x = nextX;
      y = nextY;
    }
    return changed;
  }

  // General coverage-buffer path for soft/semi-transparent/square/blur strokes
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  for (const [px, py] of stroke.points) {
    const cx = px * width;
    const cy = py * height;
    if (cx - radius < minX) minX = cx - radius;
    if (cx + radius > maxX) maxX = cx + radius;
    if (cy - radius < minY) minY = cy - radius;
    if (cy + radius > maxY) maxY = cy + radius;
  }
  const boxLeft = Math.max(0, Math.floor(minX) - 1);
  const boxRight = Math.min(width - 1, Math.ceil(maxX) + 1);
  const boxTop = Math.max(0, Math.floor(minY) - 1);
  const boxBottom = Math.min(height - 1, Math.ceil(maxY) + 1);
  if (boxRight < boxLeft || boxBottom < boxTop) return false;

  const boxW = boxRight - boxLeft + 1;
  const boxH = boxBottom - boxTop + 1;
  const coverage = new Float32Array(boxW * boxH);
  const innerR = radius * hardness;
  const falloffSpan = Math.max(1e-4, radius - innerR);

  const stampCoverage = (x: number, y: number) => {
    const left = Math.max(boxLeft, Math.floor(x - radius));
    const right = Math.min(boxRight, Math.ceil(x + radius));
    const top = Math.max(boxTop, Math.floor(y - radius));
    const bottom = Math.min(boxBottom, Math.ceil(y + radius));
    for (let row = top; row <= bottom; row++) {
      const dy = Math.abs(row + 0.5 - y);
      const covRow = (row - boxTop) * boxW;
      for (let col = left; col <= right; col++) {
        const dx = Math.abs(col + 0.5 - x);
        const dist = shape === "square" ? Math.max(dx, dy) : Math.hypot(dx, dy);
        if (dist > radius) continue;
        let w = 1;
        if (hardness < 0.999 && dist > innerR) {
          const t = (dist - innerR) / falloffSpan;
          w = 1 - t * t * (3 - 2 * t);
        }
        const covIdx = covRow + (col - boxLeft);
        if (w > coverage[covIdx]) {
          coverage[covIdx] = w;
        }
      }
    }
  };

  let [x, y] = stroke.points[0];
  stampCoverage(x * width, y * height);
  for (const [nextX, nextY] of stroke.points.slice(1)) {
    const dx = (nextX - x) * width;
    const dy = (nextY - y) * height;
    const steps = Math.ceil(Math.hypot(dx, dy) / Math.max(0.5, radius / 3));
    for (let step = 1; step <= steps; step++) {
      stampCoverage(x * width + (dx * step) / steps, y * height + (dy * step) / steps);
    }
    x = nextX;
    y = nextY;
  }

  let changed = false;

  if (stroke.mode === "blur") {
    const srcCopy = new Uint8ClampedArray(data);
    const kernelR = Math.max(1, Math.min(4, Math.round(radius / 4)));
    for (let row = boxTop; row <= boxBottom; row++) {
      const covRow = (row - boxTop) * boxW;
      for (let col = boxLeft; col <= boxRight; col++) {
        const w = coverage[covRow + (col - boxLeft)] * opacity;
        if (w <= 0.001) continue;
        if (!maskAllows(mask, width, height, col, row)) continue;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let count = 0;
        const ky0 = Math.max(0, row - kernelR);
        const ky1 = Math.min(height - 1, row + kernelR);
        const kx0 = Math.max(0, col - kernelR);
        const kx1 = Math.min(width - 1, col + kernelR);
        for (let ky = ky0; ky <= ky1; ky++) {
          const kRow = ky * width;
          for (let kx = kx0; kx <= kx1; kx++) {
            const kIdx = (kRow + kx) * 4;
            const ka = srcCopy[kIdx + 3];
            sumR += srcCopy[kIdx] * ka;
            sumG += srcCopy[kIdx + 1] * ka;
            sumB += srcCopy[kIdx + 2] * ka;
            sumA += ka;
            count += 1;
          }
        }
        const idx = (row * width + col) * 4;
        const avgA = sumA / Math.max(1, count);
        const avgR = sumA > 0 ? sumR / sumA : srcCopy[idx];
        const avgG = sumA > 0 ? sumG / sumA : srcCopy[idx + 1];
        const avgB = sumA > 0 ? sumB / sumA : srcCopy[idx + 2];
        const nextR = Math.round(srcCopy[idx] + (avgR - srcCopy[idx]) * w);
        const nextG = Math.round(srcCopy[idx + 1] + (avgG - srcCopy[idx + 1]) * w);
        const nextB = Math.round(srcCopy[idx + 2] + (avgB - srcCopy[idx + 2]) * w);
        const nextA = Math.round(srcCopy[idx + 3] + (avgA - srcCopy[idx + 3]) * w);
        if (data[idx] !== nextR || data[idx + 1] !== nextG || data[idx + 2] !== nextB || data[idx + 3] !== nextA) {
          data[idx] = nextR;
          data[idx + 1] = nextG;
          data[idx + 2] = nextB;
          data[idx + 3] = nextA;
          changed = true;
        }
      }
    }
    return changed;
  }

  const color = Number.parseInt(stroke.color.slice(1), 16);
  const red = color >> 16;
  const green = (color >> 8) & 255;
  const blue = color & 255;

  for (let row = boxTop; row <= boxBottom; row++) {
    const covRow = (row - boxTop) * boxW;
    for (let col = boxLeft; col <= boxRight; col++) {
      const effA = coverage[covRow + (col - boxLeft)] * opacity;
      if (effA <= 0.001) continue;
      if (!maskAllows(mask, width, height, col, row)) continue;
      const idx = (row * width + col) * 4;
      if (stroke.mode === "erase") {
        if (data[idx + 3] === 0) continue;
        const nextA = Math.max(0, Math.round(data[idx + 3] * (1 - effA)));
        if (nextA !== data[idx + 3]) {
          data[idx + 3] = nextA;
          if (nextA === 0) {
            data[idx] = 0;
            data[idx + 1] = 0;
            data[idx + 2] = 0;
          }
          changed = true;
        }
      } else {
        const dstA = data[idx + 3] / 255;
        const outA = effA + dstA * (1 - effA);
        if (outA <= 0) continue;
        const nextR = Math.round((red * effA + data[idx] * dstA * (1 - effA)) / outA);
        const nextG = Math.round((green * effA + data[idx + 1] * dstA * (1 - effA)) / outA);
        const nextB = Math.round((blue * effA + data[idx + 2] * dstA * (1 - effA)) / outA);
        const nextA = Math.min(255, Math.round(outA * 255));
        if (data[idx] !== nextR || data[idx + 1] !== nextG || data[idx + 2] !== nextB || data[idx + 3] !== nextA) {
          data[idx] = nextR;
          data[idx + 1] = nextG;
          data[idx + 2] = nextB;
          data[idx + 3] = nextA;
          changed = true;
        }
      }
    }
  }
  return changed;
}
