export const QUANTIZE_MIN = 8;
export const QUANTIZE_LOCKED_MAX = 256;
/** Both convert requests and input validation enforce this numerical ceiling. */
export const QUANTIZE_ENGINE_MAX = 8192;

export interface QuantizeRange {
  min: number;
  max: number;
  canUnlock: boolean;
  capped: boolean;
  /** True only when the upper endpoint actually reaches the image's color count. */
  reachesAllColors: boolean;
}

export function resolveQuantizeRange(sourceColors: number | null, unlocked: boolean): QuantizeRange {
  const known = sourceColors !== null && Number.isFinite(sourceColors) && sourceColors >= 0;
  const normalizedSource = known ? Math.round(sourceColors) : null;
  const canUnlock = normalizedSource !== null && normalizedSource > QUANTIZE_LOCKED_MAX;
  const limit = unlocked && canUnlock ? QUANTIZE_ENGINE_MAX : QUANTIZE_LOCKED_MAX;
  const max = normalizedSource !== null
    ? Math.max(QUANTIZE_MIN, Math.min(limit, normalizedSource))
    : limit;
  const capped = normalizedSource !== null && normalizedSource > limit;
  const reachesAllColors = normalizedSource !== null && !capped;
  return { min: QUANTIZE_MIN, max, canUnlock, capped, reachesAllColors };
}

export function clampQuantizeColors(
  value: number,
  sourceColors: number | null,
  unlocked: boolean,
): number {
  const { min, max } = resolveQuantizeRange(sourceColors, unlocked);
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}
