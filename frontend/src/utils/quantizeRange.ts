export const QUANTIZE_MIN = 8;
export const QUANTIZE_LOCKED_MAX = 256;
/** Both convert requests and input validation enforce this numerical ceiling. */
export const QUANTIZE_ENGINE_MAX = 8192;

export function resolveQuantizeRange(sourceColors: number | null, unlocked: boolean) {
  const known = sourceColors !== null && Number.isFinite(sourceColors) && sourceColors >= 0;
  const canUnlock = known && sourceColors > QUANTIZE_LOCKED_MAX;
  const limit = unlocked && canUnlock ? QUANTIZE_ENGINE_MAX : QUANTIZE_LOCKED_MAX;
  const max = known ? Math.max(QUANTIZE_MIN, Math.min(limit, Math.round(sourceColors))) : limit;
  return { max, canUnlock, capped: known && sourceColors > limit };
}
