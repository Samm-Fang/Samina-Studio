export interface ImageEditBrushStroke {
  mode: "paint" | "erase";
  color: string;
  /** Diameter as a fraction of the source image's shorter side. */
  diameter: number;
  points: [number, number][];
}

export const MAX_BRUSH_STROKES = 100;
export const MAX_BRUSH_POINTS = 256;

export function normalizeBrushStrokes(value: unknown): ImageEditBrushStroke[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_BRUSH_STROKES) {
    throw new Error("Invalid image editor brush strokes");
  }
  const strokes = value.map((entry: ImageEditBrushStroke) => {
    if (!entry || (entry.mode !== "paint" && entry.mode !== "erase") ||
        typeof entry.color !== "string" || !/^#[a-f\d]{6}$/i.test(entry.color) ||
        !Number.isFinite(entry.diameter) || entry.diameter < 0.002 || entry.diameter > 0.12 ||
        !Array.isArray(entry.points) || !entry.points.length || entry.points.length > MAX_BRUSH_POINTS ||
        entry.points.some(point => !Array.isArray(point) || point.length !== 2 ||
          point.some(value => !Number.isFinite(value) || value < 0 || value > 1))) {
      throw new Error("Invalid image editor brush stroke");
    }
    return { mode: entry.mode, color: entry.color.toLowerCase(), diameter: entry.diameter,
      points: entry.points.map(([x, y]): [number, number] => [x, y]) };
  });
  return strokes.length ? strokes : undefined;
}

export function applyBrushStroke(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  stroke: ImageEditBrushStroke,
  mask?: { width: number; height: number; bits: Uint8Array },
): boolean {
  const color = Number.parseInt(stroke.color.slice(1), 16);
  const red = stroke.mode === "erase" ? 0 : color >> 16;
  const green = stroke.mode === "erase" ? 0 : (color >> 8) & 255;
  const blue = stroke.mode === "erase" ? 0 : color & 255;
  const alpha = stroke.mode === "erase" ? 0 : 255;
  const radius = Math.max(0.75, Math.min(width, height) * stroke.diameter / 2);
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
        if (mask) {
          const bit = Math.floor((row + 0.5) * mask.height / height) * mask.width +
            Math.floor((col + 0.5) * mask.width / width);
          if ((mask.bits[bit >> 3] & (0x80 >> (bit & 7))) === 0) continue;
        }
        const index = (row * width + col) * 4;
        if (stroke.mode === "erase" && data[index + 3] === 0) continue;
        if (data[index] === red && data[index + 1] === green &&
            data[index + 2] === blue && data[index + 3] === alpha) continue;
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
      stamp(x * width + dx * step / steps, y * height + dy * step / steps);
    }
    x = nextX;
    y = nextY;
  }
  return changed;
}
