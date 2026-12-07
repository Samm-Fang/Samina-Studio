/**
 * Client-side mirror of ``core/single_stage/virtual_material_optics.py`` (saunderson_km_td_v3)
 * for zero-latency live thickness preview strips while authoring virtual filaments.
 */

const SAUNDERSON_EXTERNAL_REFLECTANCE = 0.04;
const SAUNDERSON_INTERNAL_REFLECTANCE = 0.596;
const SAUNDERSON_TWO_PASS_TD_SCALE = 2.08;
const SAUNDERSON_KM_REFLECTANCE_MIN = 0.10;
const SAUNDERSON_KM_REFLECTANCE_MAX = 0.863;
const SAUNDERSON_CHROMATIC_K_SATURATION = 25.0;
const SAUNDERSON_SUBSTRATE_WHITE_INT = 0.96;
const SAUNDERSON_SUBSTRATE_BLACK_INT = 0.01;
const MIN_K_ATTENUATION = 0.02;
const MAX_K_ATTENUATION = 160.0;
const KM_TD_THRESHOLD = 0.01;
const LUMA_WEIGHTS: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

const COARSE_K_GRID: readonly number[] = (() => {
  const count = 96;
  const lo = Math.log(MIN_K_ATTENUATION);
  const hi = Math.log(MAX_K_ATTENUATION);
  const grid: number[] = [];
  for (let i = 0; i < count; i += 1) {
    grid.push(Math.exp(lo + ((hi - lo) * i) / (count - 1)));
  }
  return grid;
})();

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

function saundersonForward(rKm: number): number {
  const re = SAUNDERSON_EXTERNAL_REFLECTANCE;
  const ri = SAUNDERSON_INTERNAL_REFLECTANCE;
  return re + ((1 - re) * (1 - ri) * rKm) / Math.max(1 - ri * rKm, 1e-12);
}

function saundersonInverse(rMeas: number): number {
  const re = SAUNDERSON_EXTERNAL_REFLECTANCE;
  const ri = SAUNDERSON_INTERNAL_REFLECTANCE;
  const rm = clamp(rMeas, re + 1e-4, 0.995);
  const num = rm - re;
  const den = (1 - re) * (1 - ri) + ri * num;
  return clamp(num / Math.max(den, 1e-12), 0.01, 0.995);
}

function kmReflectanceChannel(e: number, s: number, t: number, rg: number): number {
  const b = (1 - e * e) / (2 * e);
  const x = Math.min(b * s * t, 300);
  const em2x = Math.exp(-2 * x);
  const num = e * (1 - rg * e) - (e - rg) * em2x;
  const den = Math.max(1 - rg * e - e * (e - rg) * em2x, 1e-12);
  return clamp(num / den, 0, 1);
}

function saundersonKmTransmittanceLuma(eInt: [number, number, number], s: number, t: number): number {
  const re = SAUNDERSON_EXTERNAL_REFLECTANCE;
  const ri = SAUNDERSON_INTERNAL_REFLECTANCE;
  let luma = 0;
  for (let i = 0; i < 3; i += 1) {
    const e = eInt[i];
    const b = (1 - e * e) / (2 * e);
    const x = Math.min(b * s * t, 300);
    const emx = Math.exp(-x);
    const em2x = emx * emx;
    const tKm = clamp(((1 - e * e) * emx) / Math.max(1 - e * e * em2x, 1e-12), 0, 1);
    const r0Km = kmReflectanceChannel(e, s, t, 0.0);
    const num = (1 - re) * (1 - ri) * tKm;
    const den = Math.max((1 - ri * r0Km) * (1 - ri * r0Km) - (ri * tKm) * (ri * tKm), 1e-12);
    luma += LUMA_WEIGHTS[i] * clamp(num / den, 0, 1);
  }
  return luma;
}

function solveSaundersonKmScattering(eInt: [number, number, number], tdMm: number): number {
  const effTd = tdMm / SAUNDERSON_TWO_PASS_TD_SCALE;
  let lo = 1e-4;
  let hi = 500;
  while (saundersonKmTransmittanceLuma(eInt, hi, effTd) > KM_TD_THRESHOLD && hi < 1e6) {
    hi *= 4;
  }
  for (let iter = 0; iter < 42; iter += 1) {
    const mid = 0.5 * (lo + hi);
    if (saundersonKmTransmittanceLuma(eInt, mid, effTd) > KM_TD_THRESHOLD) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

function projectSaundersonKmToK(
  eInt: [number, number, number],
  scatteringS: number,
  layerHeightMm: number,
): [number, number, number] {
  const refLayers = 10;
  const thicknesses: number[] = [];
  for (let i = 1; i <= refLayers; i += 1) {
    thicknesses.push(i * layerHeightMm);
  }
  const c0W = saundersonForward(SAUNDERSON_SUBSTRATE_WHITE_INT);
  const c0B = saundersonForward(SAUNDERSON_SUBSTRATE_BLACK_INT);
  const kOut: [number, number, number] = [1, 1, 1];

  for (let ch = 0; ch < 3; ch += 1) {
    const eExt = saundersonForward(eInt[ch]);
    const rwExt = thicknesses.map((t) =>
      saundersonForward(kmReflectanceChannel(eInt[ch], scatteringS, t, SAUNDERSON_SUBSTRATE_WHITE_INT)),
    );
    const rbExt = thicknesses.map((t) =>
      saundersonForward(kmReflectanceChannel(eInt[ch], scatteringS, t, SAUNDERSON_SUBSTRATE_BLACK_INT)),
    );
    let bestIdx = 0;
    let bestErr = Number.POSITIVE_INFINITY;
    for (let gi = 0; gi < COARSE_K_GRID.length; gi += 1) {
      const kCand = COARSE_K_GRID[gi];
      let err = 0;
      for (let ti = 0; ti < refLayers; ti += 1) {
        const ex = Math.exp(-kCand * thicknesses[ti]);
        const dw = eExt + (c0W - eExt) * ex - rwExt[ti];
        const db = eExt + (c0B - eExt) * ex - rbExt[ti];
        err += dw * dw + db * db;
      }
      if (err < bestErr) {
        bestErr = err;
        bestIdx = gi;
      }
    }
    const loK = COARSE_K_GRID[Math.max(0, bestIdx - 1)];
    const hiK = COARSE_K_GRID[Math.min(COARSE_K_GRID.length - 1, bestIdx + 1)];
    let bestFineK = COARSE_K_GRID[bestIdx];
    let bestFineErr = bestErr;
    for (let fi = 0; fi < 24; fi += 1) {
      const kCand = loK + ((hiK - loK) * fi) / 23;
      let err = 0;
      for (let ti = 0; ti < refLayers; ti += 1) {
        const ex = Math.exp(-kCand * thicknesses[ti]);
        const dw = eExt + (c0W - eExt) * ex - rwExt[ti];
        const db = eExt + (c0B - eExt) * ex - rbExt[ti];
        err += dw * dw + db * db;
      }
      if (err < bestFineErr) {
        bestFineErr = err;
        bestFineK = kCand;
      }
    }
    kOut[ch] = bestFineK;
  }

  const kMin = Math.min(kOut[0], kOut[1], kOut[2]);
  const kSat = SAUNDERSON_CHROMATIC_K_SATURATION + 1.5 * kMin;
  for (let ch = 0; ch < 3; ch += 1) {
    const delta = Math.max(kOut[ch] - kMin, 0);
    kOut[ch] = clamp(kMin + delta / (1 + delta / kSat), MIN_K_ATTENUATION, MAX_K_ATTENUATION);
  }
  return kOut;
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
  const eInt: [number, number, number] = [
    clamp(saundersonInverse(eLinear[0]), SAUNDERSON_KM_REFLECTANCE_MIN, SAUNDERSON_KM_REFLECTANCE_MAX),
    clamp(saundersonInverse(eLinear[1]), SAUNDERSON_KM_REFLECTANCE_MIN, SAUNDERSON_KM_REFLECTANCE_MAX),
    clamp(saundersonInverse(eLinear[2]), SAUNDERSON_KM_REFLECTANCE_MIN, SAUNDERSON_KM_REFLECTANCE_MAX),
  ];
  const scatteringS = solveSaundersonKmScattering(eInt, tdMm);
  const kVec = projectSaundersonKmToK(eInt, scatteringS, layerHeightMm);
  const whiteLayers: string[] = [];
  const blackLayers: string[] = [];
  for (let layer = 1; layer <= layers; layer += 1) {
    const t = layer * layerHeightMm;
    const wRgb: [number, number, number] = [0, 0, 0];
    const bRgb: [number, number, number] = [0, 0, 0];
    for (let ch = 0; ch < 3; ch += 1) {
      const ex = Math.exp(-kVec[ch] * t);
      const cw = eLinear[ch] + (1 - eLinear[ch]) * ex;
      const cb = eLinear[ch] * (1 - ex);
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
