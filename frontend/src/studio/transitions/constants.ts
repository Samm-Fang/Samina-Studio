/**
 * Timing constants (ms) for Studio Layout <-> 3D Preview transitions.
 *
 * - Layout -> 3D Preview: 420ms total (>34% faster than previous 640ms),
 *   3D glitch & AE pixel-streaks fire from t=0 alongside the 185ms perspective warp;
 *   reading-obstruction phase clears by 270ms.
 * - 3D Preview -> Layout: clean 300ms (0.3s) blur fade-in only.
 */
export const LAYOUT_TO_PREVIEW_TOTAL_MS = 420;
export const LAYOUT_TO_PREVIEW_WARP_MS = 185;
export const LAYOUT_TO_PREVIEW_FADE_DELAY_MS = 110;
export const LAYOUT_TO_PREVIEW_FADE_MS = 160;
export const LAYOUT_TO_PREVIEW_CLEAR_MS =
  LAYOUT_TO_PREVIEW_FADE_DELAY_MS + LAYOUT_TO_PREVIEW_FADE_MS; // 270ms

export const PREVIEW_TO_LAYOUT_BLUR_MS = 300;
