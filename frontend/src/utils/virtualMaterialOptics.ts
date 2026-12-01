/**
 * Client-side mirror of ``core/single_stage/virtual_material_optics.py`` (kubelka_munk_td_v2)
 * for zero-latency live thickness preview strips while authoring virtual filaments.
 */

const KM_REFLECTANCE_MIN = 0.03;
const KM_REFLECTANCE_MAX = 0.94;
const KM_TD_THRESHOLD = 0.01;
const LUMA_WEIGHTS: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function srgbChannelToLinear(c: number): number {
  const v = clamp(c / 255, 0, 1);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgbByte(c: number): number {
  const v = clamp(c, 0, 1);
  const srgb = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(clamp(srgb * 255, 0, 255));
}

export function parseHexColor(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return null;
  }
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function kmTransmittanceLuma(eKm: [number, number, number], s: number, t: number): number {
  let luma = 0;
  for (let i = 0; i < 3; i += 1) {
    const e = eKm[i];
    const b = (1 - e * e) / (2 * e);
    const x = Math.min(b * s * t, 300);
    const emx = Math.exp(-x);
    const em2x = emx * emx;
    const tr = ((1 - e * e) * emx) / Math.max(1 - e * e * em2x, 1e-12);
    luma += LUMA_WEIGHTS[i] * clamp(tr, 0, 1);
  }
  return luma;
}

function solveKmScattering(eKm: [number, number, number], tdMm: number): number {
  let lo = 1e-4;
  let hi = 500;
  while (kmTransmittanceLuma(eKm, hi, tdMm) > KM_TD_THRESHOLD && hi < 1e6) {
    hi *= 4;
  }
  for (let iter = 0; iter < 42; iter += 1) {
    const mid = 0.5 * (lo + hi);
    if (kmTransmittanceLuma(eKm, mid, tdMm) > KM_TD_THRESHOLD) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

function kmReflectanceChannel(e: number, s: number, t: number, rg: number): number {
  const b = (1 - e * e) / (2 * e);
  const x = Math.min(b * s * t, 300);
  const em2x = Math.exp(-2 * x);
  const num = e * (1 - rg * e) - (e - rg) * em2x;
  const den = Math.max(1 - rg * e - e * (e - rg) * em2x, 1e-12);
  return clamp(num / den, 0, 1);
}

export interface VirtualOpticalPreview {
  whiteLayers: string[];
  blackLayers: string[];
  scatteringS: number;
}

export function previewVirtualFilamentLayers(
  hexColor: string,
  tdMm: number,
  layerHeightMm = 0.08,
  layers = 8,
): VirtualOpticalPreview | null {
  const rgb = parseHexColor(hexColor);
  if (!rgb || !Number.isFinite(tdMm) || tdMm <= 0 || tdMm > 100) {
    return null;
  }
  const eLinear: [number, number, number] = [
    srgbChannelToLinear(rgb[0]),
    srgbChannelToLinear(rgb[1]),
    srgbChannelToLinear(rgb[2]),
  ];
  const eKm: [number, number, number] = [
    clamp(eLinear[0], KM_REFLECTANCE_MIN, KM_REFLECTANCE_MAX),
    clamp(eLinear[1], KM_REFLECTANCE_MIN, KM_REFLECTANCE_MAX),
    clamp(eLinear[2], KM_REFLECTANCE_MIN, KM_REFLECTANCE_MAX),
  ];
  const scatteringS = solveKmScattering(eKm, tdMm);
  const whiteLayers: string[] = [];
  const blackLayers: string[] = [];
  for (let layer = 1; layer <= layers; layer += 1) {
    const t = layer * layerHeightMm;
    const wRgb: [number, number, number] = [0, 0, 0];
    const bRgb: [number, number, number] = [0, 0, 0];
    for (let ch = 0; ch < 3; ch += 1) {
      // Blend toward exact target E_linear so extreme white/black swatches match equilibrium precisely
      const rwKm = kmReflectanceChannel(eKm[ch], scatteringS, t, 1.0);
      const rbKm = kmReflectanceChannel(eKm[ch], scatteringS, t, 0.0);
      const decayW = Math.abs(1 - eKm[ch]) > 1e-6 ? clamp((rwKm - eKm[ch]) / (1 - eKm[ch]), 0, 1) : 0;
      const decayB = eKm[ch] > 1e-6 ? clamp((eKm[ch] - rbKm) / eKm[ch], 0, 1) : 0;
      const cw = eLinear[ch] + (1 - eLinear[ch]) * decayW;
      const cb = eLinear[ch] * (1 - decayB);
      wRgb[ch] = linearChannelToSrgbByte(cw);
      bRgb[ch] = linearChannelToSrgbByte(cb);
    }
    whiteLayers.push(rgbToHex(wRgb));
    blackLayers.push(rgbToHex(bRgb));
  }
  return {
    whiteLayers,
    blackLayers,
    scatteringS: Number(scatteringS.toFixed(2)),
  };
}
