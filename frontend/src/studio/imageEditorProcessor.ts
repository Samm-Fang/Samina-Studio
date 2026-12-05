import { createStore } from "zustand/vanilla";
import { decodeEditorRasterRgba } from "../api/converter";
import { isSvgImageFile } from "../utils/imageRotation";
import { rememberDerivedImageSource, resolveSourceFile } from "../utils/sourceFileOrigins";
import { encodeStraightRgbaPng } from "./straightRgbaPng";
import { applyBrushStroke, normalizeBrushStrokes, type ImageEditBrushStroke } from "./imageEditorBrush";

export type ImageEditRotationDeg = 0 | 90 | 180 | 270;

/** Normalized crop rectangle in [0, 1] relative to the rotated and flipped image. */
export interface ImageEditCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Global RGB levels endpoints in sRGB encoded byte values. */
export interface ImageEditLevels {
  inputBlack: number;
  inputWhite: number;
  outputBlack: number;
  outputWhite: number;
}

export const DEFAULT_IMAGE_EDIT_LEVELS: Readonly<ImageEditLevels> = Object.freeze({
  inputBlack: 0,
  inputWhite: 255,
  outputBlack: 0,
  outputWhite: 255,
});

export interface ImageEditCurvePoint {
  x: number;
  y: number;
}

const CURVE_CHANNELS = ["rgb", "red", "green", "blue"] as const;
export type ImageEditCurveChannel = typeof CURVE_CHANNELS[number];
export type ImageEditCurves = Partial<Record<ImageEditCurveChannel, ImageEditCurvePoint[]>>;
export const IMAGE_EDIT_CURVE_MAX_POINTS = 16;

/** Serializable pixel and geometric adjustment parameters for the Image Editor. */
export interface ImageEditSelectionRef {
  assetId: string;
  width: number;
  height: number;
  sourceAssetId: string;
  sourceRevision: number;
}

export interface ImageEditAdjustments {
  /** Immutable packed mask in the untransformed source coordinate grid. */
  selection?: ImageEditSelectionRef;
  brushStrokes?: ImageEditBrushStroke[];
  rotationDeg: ImageEditRotationDeg;
  flipHorizontal: boolean;
  flipVertical: boolean;
  crop: ImageEditCropRect | null;
  /** Applied to sRGB channels before white balance/gamma; identity is omitted. */
  levels?: ImageEditLevels;
  /** Piecewise linear sRGB curves after Levels and before white balance/Gamma. */
  curves?: ImageEditCurves;
  /** Midtone gamma curve (0.2..3.0, default 1.0). Values > 1 brighten midtones via pow(c, 1 / gamma). */
  gamma: number;
  /** Brightness offset (-100..100, default 0). */
  brightness: number;
  /** Contrast adjustment (-100..100, default 0). */
  contrast: number;
  /** Highlight recovery/boost (-100..100, default 0). */
  highlights: number;
  /** Shadow lift/deepen (-100..100, default 0). */
  shadows: number;
  /** Saturation adjustment (-100..100, default 0). -100 yields Rec.709 grayscale. */
  saturation: number;
  /** Hue rotation in degrees (-180..180, default 0). */
  hueDeg: number;
  /** Color temperature (-100..100, default 0). Negative = cool/blue, positive = warm/amber. */
  temperature: number;
  /** Color tint (-100..100, default 0). Negative = green, positive = magenta. */
  tint: number;
}

export interface RgbaBufferResult {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Frozen preview-grid selection: row-major packed bits, MSB first, no row padding. */
export interface ImageEditSelectionMask {
  width: number;
  height: number;
  bits: Uint8Array;
}

export interface ImageEditorDraftEntry {
  baseAssetId: string | null;
  standaloneFile?: File;
  current: ImageEditAdjustments;
  /** Confirmed value while a pointer gesture is previewing a new one. */
  previewBaseline?: ImageEditAdjustments;
  past: ImageEditAdjustments[];
  future: ImageEditAdjustments[];
  dirty: boolean;
  inheritanceLocked?: boolean;
}

export const LOCAL_HISTORY_MAX_STEPS = 100;

export const DEFAULT_IMAGE_EDIT_ADJUSTMENTS: Readonly<ImageEditAdjustments> = Object.freeze({
  rotationDeg: 0,
  flipHorizontal: false,
  flipVertical: false,
  crop: null,
  gamma: 1.0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  hueDeg: 0,
  temperature: 0,
  tint: 0,
});

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/** Clamp/round endpoints, retaining at least one input code value of range. */
export function normalizeImageEditLevels(input?: Partial<ImageEditLevels> | null): ImageEditLevels {
  const endpoint = (value: number | undefined, fallback: number): number =>
    Math.round(clampNumber(Number.isFinite(value) ? value! : fallback, 0, 255));
  const inputBlack = Math.min(254, endpoint(input?.inputBlack, 0));
  const outputBlack = endpoint(input?.outputBlack, 0);
  return {
    inputBlack,
    inputWhite: Math.max(inputBlack + 1, endpoint(input?.inputWhite, 255)),
    outputBlack,
    outputWhite: Math.max(outputBlack, endpoint(input?.outputWhite, 255)),
  };
}

function isIdentityLevels(levels: ImageEditLevels): boolean {
  return levels.inputBlack === 0 && levels.inputWhite === 255 &&
    levels.outputBlack === 0 && levels.outputWhite === 255;
}

/** Return ordered byte coordinates. The last value for a duplicate input wins. */
export function normalizeImageEditCurve(points?: readonly ImageEditCurvePoint[] | null): ImageEditCurvePoint[] {
  const outputs = new Map<number, number>([[0, 0], [255, 255]]);
  if (Array.isArray(points)) {
    for (const point of points) {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      outputs.set(Math.round(clampNumber(point.x, 0, 255)), Math.round(clampNumber(point.y, 0, 255)));
    }
  }
  const interior = [...outputs]
    .filter(([x]) => x > 0 && x < 255)
    .sort(([a], [b]) => a - b)
    .slice(0, IMAGE_EDIT_CURVE_MAX_POINTS - 2);
  return [{ x: 0, y: outputs.get(0)! }, ...interior.map(([x, y]) => ({ x, y })), { x: 255, y: outputs.get(255)! }];
}

export function normalizeImageEditCurves(curves?: ImageEditCurves | null): ImageEditCurves | undefined {
  if (!curves) return undefined;
  const normalized: ImageEditCurves = {};
  for (const channel of CURVE_CHANNELS) {
    if (!curves[channel]) continue;
    const points = normalizeImageEditCurve(curves[channel]);
    if (points.length > 2 || points[0].y !== 0 || points[1].y !== 255) normalized[channel] = points;
  }
  return Object.keys(normalized).length ? normalized : undefined;
}

function evaluateCurve(points: ImageEditCurvePoint[] | undefined, value: number): number {
  if (!points) return value;
  for (let index = 1; index < points.length; index += 1) {
    const right = points[index];
    if (value <= right.x) {
      const left = points[index - 1];
      return left.y + (right.y - left.y) * (value - left.x) / (right.x - left.x);
    }
  }
  return points[points.length - 1].y;
}

/** Combined front-of-pipeline transfer at every source byte, without intermediate rounding. */
function buildCurveTables(curves: ImageEditCurves, levels?: ImageEditLevels): Float64Array[] {
  return (["red", "green", "blue"] as const).map(channel =>
    Float64Array.from({ length: 256 }, (_, byte) => {
      const level = levels
        ? levels.outputBlack + clamp01((byte - levels.inputBlack) / (levels.inputWhite - levels.inputBlack))
          * (levels.outputWhite - levels.outputBlack)
        : byte;
      return evaluateCurve(curves[channel], evaluateCurve(curves.rgb, level)) / 255;
    }),
  );
}

function normalizeRotationDeg(value: unknown): ImageEditRotationDeg {
  if (value === 90 || value === 180 || value === 270) return value;
  return 0;
}

export function normalizeCropRect(crop: ImageEditCropRect | null | undefined): ImageEditCropRect | null {
  if (!crop) return null;
  const x = clamp01(Number.isFinite(crop.x) ? crop.x : 0);
  const y = clamp01(Number.isFinite(crop.y) ? crop.y : 0);
  const maxWidth = Math.max(0.01, 1 - x);
  const maxHeight = Math.max(0.01, 1 - y);
  const width = clampNumber(Number.isFinite(crop.width) ? crop.width : 1, 0.01, maxWidth);
  const height = clampNumber(Number.isFinite(crop.height) ? crop.height : 1, 0.01, maxHeight);
  const normalized: ImageEditCropRect = {
    x: Number(x.toFixed(6)),
    y: Number(y.toFixed(6)),
    width: Number(width.toFixed(6)),
    height: Number(height.toFixed(6)),
  };
  if (
    normalized.x <= 0 &&
    normalized.y <= 0 &&
    normalized.width >= 0.999999 &&
    normalized.height >= 0.999999
  ) {
    return null;
  }
  return normalized;
}

export function createDefaultImageEditAdjustments(): ImageEditAdjustments {
  return { ...DEFAULT_IMAGE_EDIT_ADJUSTMENTS, crop: null };
}

export function cloneImageEditAdjustments(adjustments: ImageEditAdjustments): ImageEditAdjustments {
  const curves = normalizeImageEditCurves(adjustments.curves);
  return {
    ...adjustments,
    crop: adjustments.crop ? { ...adjustments.crop } : null,
    ...(adjustments.levels ? { levels: { ...adjustments.levels } } : {}),
    ...(adjustments.curves ? { curves } : {}),
    ...(adjustments.brushStrokes ? { brushStrokes: normalizeBrushStrokes(adjustments.brushStrokes) } : {}),
    ...(adjustments.selection ? { selection: normalizeImageEditSelectionRef(adjustments.selection) } : {}),
  };
}

/** Invalid scope must fail closed: dropping it would turn a local edit global. */
export function normalizeImageEditSelectionRef(value: unknown): ImageEditSelectionRef | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid image editor selection reference");
  const ref = value as ImageEditSelectionRef;
  if (typeof ref.assetId !== "string" || !/^[a-f0-9]{64}$/.test(ref.assetId) ||
      typeof ref.sourceAssetId !== "string" || !/^[a-f0-9]{64}$/.test(ref.sourceAssetId) ||
      !Number.isSafeInteger(ref.width) || ref.width <= 0 ||
      !Number.isSafeInteger(ref.height) || ref.height <= 0 || !Number.isSafeInteger(ref.width * ref.height) ||
      !Number.isSafeInteger(ref.sourceRevision) || ref.sourceRevision < 0) {
    throw new Error("Invalid image editor selection reference");
  }
  return { assetId: ref.assetId, width: ref.width, height: ref.height,
    sourceAssetId: ref.sourceAssetId, sourceRevision: ref.sourceRevision };
}

export function normalizeImageEditAdjustments(
  input: Partial<ImageEditAdjustments> | null | undefined,
): ImageEditAdjustments {
  const src = input ?? {};
  const levels = normalizeImageEditLevels(src.levels);
  const curves = normalizeImageEditCurves(src.curves);
  const selection = normalizeImageEditSelectionRef(src.selection);
  const brushStrokes = normalizeBrushStrokes(src.brushStrokes);
  return {
    ...(selection ? { selection } : {}),
    ...(brushStrokes ? { brushStrokes } : {}),
    rotationDeg: normalizeRotationDeg(src.rotationDeg),
    flipHorizontal: Boolean(src.flipHorizontal),
    flipVertical: Boolean(src.flipVertical),
    crop: normalizeCropRect(src.crop),
    ...(!isIdentityLevels(levels) ? { levels } : {}),
    ...(curves ? { curves } : {}),
    gamma: Number(clampNumber(src.gamma ?? 1.0, 0.2, 3.0).toFixed(4)),
    brightness: clampNumber(src.brightness ?? 0, -100, 100),
    contrast: clampNumber(src.contrast ?? 0, -100, 100),
    highlights: clampNumber(src.highlights ?? 0, -100, 100),
    shadows: clampNumber(src.shadows ?? 0, -100, 100),
    saturation: clampNumber(src.saturation ?? 0, -100, 100),
    hueDeg: clampNumber(src.hueDeg ?? 0, -180, 180),
    temperature: clampNumber(src.temperature ?? 0, -100, 100),
    tint: clampNumber(src.tint ?? 0, -100, 100),
  };
}

export function areImageEditAdjustmentsEqual(
  a: ImageEditAdjustments,
  b: ImageEditAdjustments,
): boolean {
  const aLevels = normalizeImageEditLevels(a.levels);
  const bLevels = normalizeImageEditLevels(b.levels);
  const levelsEqual = aLevels.inputBlack === bLevels.inputBlack &&
    aLevels.inputWhite === bLevels.inputWhite &&
    aLevels.outputBlack === bLevels.outputBlack &&
    aLevels.outputWhite === bLevels.outputWhite;
  const curvesEqual = a.curves === b.curves ||
    JSON.stringify(normalizeImageEditCurves(a.curves)) === JSON.stringify(normalizeImageEditCurves(b.curves));
  const cropEqual =
    (a.crop === null && b.crop === null) ||
    (a.crop !== null &&
      b.crop !== null &&
      a.crop.x === b.crop.x &&
      a.crop.y === b.crop.y &&
      a.crop.width === b.crop.width &&
      a.crop.height === b.crop.height);
  return (
    cropEqual && levelsEqual && curvesEqual &&
    JSON.stringify(a.brushStrokes) === JSON.stringify(b.brushStrokes) &&
    JSON.stringify(normalizeImageEditSelectionRef(a.selection)) === JSON.stringify(normalizeImageEditSelectionRef(b.selection)) &&
    a.rotationDeg === b.rotationDeg &&
    a.flipHorizontal === b.flipHorizontal &&
    a.flipVertical === b.flipVertical &&
    a.gamma === b.gamma &&
    a.brightness === b.brightness &&
    a.contrast === b.contrast &&
    a.highlights === b.highlights &&
    a.shadows === b.shadows &&
    a.saturation === b.saturation &&
    a.hueDeg === b.hueDeg &&
    a.temperature === b.temperature &&
    a.tint === b.tint
  );
}

export function hasImageEditAdjustments(adjustments: ImageEditAdjustments): boolean {
  return !areImageEditAdjustmentsEqual(adjustments, DEFAULT_IMAGE_EDIT_ADJUSTMENTS);
}

export type ImageEditMaskImpact = "none" | "migrate" | "confirm-clear";

export function hasToneOrColorAdjustments(
  adjustments: Pick<
    ImageEditAdjustments,
    | "gamma"
    | "levels"
    | "curves"
    | "brushStrokes"
    | "brightness"
    | "contrast"
    | "highlights"
    | "shadows"
    | "saturation"
    | "hueDeg"
    | "temperature"
    | "tint"
  >,
): boolean {
  const curves = normalizeImageEditCurves(adjustments.curves);
  return (
    Boolean(adjustments.brushStrokes?.length) ||
    !isIdentityLevels(normalizeImageEditLevels(adjustments.levels)) ||
    (curves !== undefined && Object.values(curves).some(points => points.some(point => point.x !== point.y))) ||
    adjustments.gamma !== 1.0 ||
    adjustments.brightness !== 0 ||
    adjustments.contrast !== 0 ||
    adjustments.highlights !== 0 ||
    adjustments.shadows !== 0 ||
    adjustments.saturation !== 0 ||
    adjustments.hueDeg !== 0 ||
    adjustments.temperature !== 0 ||
    adjustments.tint !== 0
  );
}

/**
 * Classify how a pending image-editor draft affects existing local color/recipe masks.
 *
 * - `"none"`: object has no local color/recipe edits or masks.
 * - `"migrate"`: local edits exist AND the draft consists exclusively of orthogonal
 *   90°/180°/270° rotation and/or exact crop (no tone/color changes, no flips).
 * - `"confirm-clear"`: local edits exist AND at least one unmappable adjustment
 *   (tone/color/flip) is active; requires explicit user confirmation before clearing.
 */
export function classifyImageEditMaskImpact(
  adjustments: ImageEditAdjustments,
  hasLocalEdits: boolean,
): ImageEditMaskImpact {
  if (!hasLocalEdits) return "none";
  const adj = normalizeImageEditAdjustments(adjustments);
  if (hasToneOrColorAdjustments(adj) || adj.flipHorizontal || adj.flipVertical) {
    return "confirm-clear";
  }
  return "migrate";
}

export interface TransformedObjectDimensions {
  widthMm: number;
  heightMm: number;
  geomWidthPx: number;
  geomHeightPx: number;
  cropXPx: number;
  cropYPx: number;
  outputWidthPx: number;
  outputHeightPx: number;
}

/**
 * Compute updated physical object dimensions (mm) after orthogonal rotation and/or crop.
 * Swaps width/height on 90°/270° rotation and scales physical bounds proportionally to the
 * cropped pixel span so pixel-to-mm scale is preserved without silent stretching (plan.md §8.4).
 */
export function computeTransformedObjectDimensions(
  currentDimensions: { widthMm: number; heightMm: number },
  sourceWidthPx: number,
  sourceHeightPx: number,
  adjustments: Pick<ImageEditAdjustments, "rotationDeg" | "crop">,
): TransformedObjectDimensions {
  const resolved = resolveOutputDimensions(sourceWidthPx, sourceHeightPx, adjustments);
  const swapped = adjustments.rotationDeg === 90 || adjustments.rotationDeg === 270;
  const rotWidthMm = swapped ? currentDimensions.heightMm : currentDimensions.widthMm;
  const rotHeightMm = swapped ? currentDimensions.widthMm : currentDimensions.heightMm;
  const scaleX = resolved.width / Math.max(1, resolved.geomWidth);
  const scaleY = resolved.height / Math.max(1, resolved.geomHeight);
  const widthMm = Math.max(0.5, Number((rotWidthMm * scaleX).toFixed(4)));
  const heightMm = Math.max(0.5, Number((rotHeightMm * scaleY).toFixed(4)));
  return {
    widthMm,
    heightMm,
    geomWidthPx: resolved.geomWidth,
    geomHeightPx: resolved.geomHeight,
    cropXPx: resolved.cropX,
    cropYPx: resolved.cropY,
    outputWidthPx: resolved.width,
    outputHeightPx: resolved.height,
  };
}

export function resolveOutputDimensions(
  width: number,
  height: number,
  adjustments: Pick<ImageEditAdjustments, "rotationDeg" | "crop">,
): {
  geomWidth: number;
  geomHeight: number;
  cropX: number;
  cropY: number;
  width: number;
  height: number;
} {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const swapped = adjustments.rotationDeg === 90 || adjustments.rotationDeg === 270;
  const geomWidth = swapped ? safeH : safeW;
  const geomHeight = swapped ? safeW : safeH;
  const crop = normalizeCropRect(adjustments.crop);
  if (!crop) {
    return { geomWidth, geomHeight, cropX: 0, cropY: 0, width: geomWidth, height: geomHeight };
  }
  const cropX = Math.min(geomWidth - 1, Math.max(0, Math.round(crop.x * geomWidth)));
  const cropY = Math.min(geomHeight - 1, Math.max(0, Math.round(crop.y * geomHeight)));
  const outW = Math.min(geomWidth - cropX, Math.max(1, Math.round(crop.width * geomWidth)));
  const outH = Math.min(geomHeight - cropY, Math.max(1, Math.round(crop.height * geomHeight)));
  return { geomWidth, geomHeight, cropX, cropY, width: outW, height: outH };
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = clamp01(c);
  return clamped <= 0.0031308
    ? clamped * 12.92
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  h /= 6;
  return [h, s, l];
}

function hueToRgb(p: number, q: number, t: number): number {
  let wrapped = t;
  if (wrapped < 0) wrapped += 1;
  if (wrapped > 1) wrapped -= 1;
  if (wrapped < 1 / 6) return p + (q - p) * 6 * wrapped;
  if (wrapped < 1 / 2) return q;
  if (wrapped < 2 / 3) return p + (q - p) * (2 / 3 - wrapped) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hueToRgb(p, q, h + 1 / 3),
    hueToRgb(p, q, h),
    hueToRgb(p, q, h - 1 / 3),
  ];
}

/**
 * Pure deterministic RGBA pixel processor for the Samina Image Editor.
 *
 * Guarantees:
 * - No CSS filters or lossy canvas shortcuts; computes exact per-pixel RGB values.
 * - Strict alpha channel preservation: tone/color adjustments never alter alpha,
 *   and transparent pixels (`alpha === 0`) keep exact zero alpha and original RGB.
 * - Geometry transforms (rotation 0/90/180/270 CW, horizontal/vertical flip, normalized crop)
 *   preserve all 4 RGBA channels identically.
 */
export function applyImageAdjustmentsToRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  adjustments: ImageEditAdjustments,
  mask?: ImageEditSelectionMask,
): RgbaBufferResult {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid image dimensions: ${width}x${height}`);
  }
  if (src.length < width * height * 4) {
    throw new Error(`RGBA buffer too small for ${width}x${height}: got ${src.length} bytes`);
  }
  if (mask !== undefined) {
    if (!mask || !Number.isSafeInteger(mask.width) || !Number.isSafeInteger(mask.height) ||
      mask.width <= 0 || mask.height <= 0 || !Number.isSafeInteger(mask.width * mask.height)) {
      throw new Error("Invalid selection mask dimensions: expected positive safe integers");
    }
    const pixelCount = mask.width * mask.height;
    if (!(mask.bits instanceof Uint8Array) || mask.bits.length !== Math.ceil(pixelCount / 8)) {
      throw new Error("Invalid selection mask buffer: expected exactly ceil(width * height / 8) bytes");
    }
    const padding = (8 - pixelCount % 8) % 8;
    if (padding && (mask.bits[mask.bits.length - 1] & ((1 << padding) - 1)) !== 0) {
      throw new Error("Invalid selection mask buffer: unused trailing bits must be zero");
    }
  }

  const adj = normalizeImageEditAdjustments(adjustments);
  if (adj.selection && (!mask || mask.width !== adj.selection.width || mask.height !== adj.selection.height)) {
    throw new Error("Image editor selection requires its matching frozen mask");
  }
  const { geomWidth, geomHeight, cropX, cropY, width: outWidth, height: outHeight } =
    resolveOutputDimensions(width, height, adj);

  if (adj.brushStrokes) {
    src = src.slice();
    for (const stroke of adj.brushStrokes) applyBrushStroke(src, width, height, stroke, mask);
  }
  const dst = new Uint8ClampedArray(outWidth * outHeight * 4);
  const hasToneOrColor = hasToneOrColorAdjustments({ ...adj, brushStrokes: undefined });
  const levels = adj.levels;
  const curveTables = adj.curves ? buildCurveTables(adj.curves, levels) : undefined;
  const levelsInputBlack = (levels?.inputBlack ?? 0) / 255;
  const levelsInputRange = ((levels?.inputWhite ?? 255) - (levels?.inputBlack ?? 0)) / 255;
  const levelsOutputBlack = (levels?.outputBlack ?? 0) / 255;
  const levelsOutputRange = ((levels?.outputWhite ?? 255) - (levels?.outputBlack ?? 0)) / 255;

  const hasWhiteBalance = adj.temperature !== 0 || adj.tint !== 0;
  const tempNorm = adj.temperature / 100;
  const tintNorm = adj.tint / 100;
  const tempR = 1 + 0.25 * tempNorm + 0.1 * tintNorm;
  const tempG = 1 - 0.2 * tintNorm;
  const tempB = 1 - 0.25 * tempNorm + 0.1 * tintNorm;

  const brightnessOffset = (adj.brightness / 100) * 0.5;
  const contrast255 = adj.contrast * 2.55;
  const contrastFactor =
    adj.contrast === 0
      ? 1
      : (259 * (contrast255 + 255)) / (255 * (259 - contrast255));
  const invGamma = adj.gamma === 1.0 ? 1.0 : 1 / adj.gamma;
  const satFactor = 1 + adj.saturation / 100;
  const hueShift = adj.hueDeg / 360;
  const shadowsNorm = (adj.shadows / 100) * 0.35;
  const highlightsNorm = (adj.highlights / 100) * 0.35;

  for (let oy = 0; oy < outHeight; oy++) {
    const gy = cropY + oy;
    const fy = adj.flipVertical ? geomHeight - 1 - gy : gy;
    for (let ox = 0; ox < outWidth; ox++) {
      const gx = cropX + ox;
      const fx = adj.flipHorizontal ? geomWidth - 1 - gx : gx;

      let sx = fx;
      let sy = fy;
      if (adj.rotationDeg === 90) {
        sx = fy;
        sy = height - 1 - fx;
      } else if (adj.rotationDeg === 180) {
        sx = width - 1 - fx;
        sy = height - 1 - fy;
      } else if (adj.rotationDeg === 270) {
        sx = width - 1 - fy;
        sy = fx;
      }

      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (oy * outWidth + ox) * 4;

      const srcR = src[srcIdx];
      const srcG = src[srcIdx + 1];
      const srcB = src[srcIdx + 2];
      const srcA = src[srcIdx + 3];

      // The selection belongs to the untransformed source grid. Mapping pixel
      // centers handles preview and working images with non-integer size ratios.
      const maskIndex = mask
        ? Math.floor((sy + 0.5) * mask.height / height) * mask.width +
          Math.floor((sx + 0.5) * mask.width / width)
        : 0;
      const selected = !mask || (mask.bits[Math.floor(maskIndex / 8)] & (0x80 >> (maskIndex % 8))) !== 0;
      if (!hasToneOrColor || srcA === 0 || !selected) {
        dst[dstIdx] = srcR;
        dst[dstIdx + 1] = srcG;
        dst[dstIdx + 2] = srcB;
        dst[dstIdx + 3] = srcA;
        continue;
      }

      let r = srcR / 255;
      let g = srcG / 255;
      let b = srcB / 255;

      // The encoded RGB transfer runs before the existing color pipeline.
      if (curveTables) {
        r = curveTables[0][srcR];
        g = curveTables[1][srcG];
        b = curveTables[2][srcB];
      } else if (levels) {
        r = levelsOutputBlack + clamp01((r - levelsInputBlack) / levelsInputRange) * levelsOutputRange;
        g = levelsOutputBlack + clamp01((g - levelsInputBlack) / levelsInputRange) * levelsOutputRange;
        b = levelsOutputBlack + clamp01((b - levelsInputBlack) / levelsInputRange) * levelsOutputRange;
      }

      // 1. White balance (temperature & tint) in linear light
      if (hasWhiteBalance) {
        r = linearToSrgb(srgbToLinear(r) * tempR);
        g = linearToSrgb(srgbToLinear(g) * tempG);
        b = linearToSrgb(srgbToLinear(b) * tempB);
      }

      // 2. Gamma (pow(c, 1 / gamma))
      if (invGamma !== 1.0) {
        r = Math.pow(clamp01(r), invGamma);
        g = Math.pow(clamp01(g), invGamma);
        b = Math.pow(clamp01(b), invGamma);
      }

      // 3. Brightness & Contrast
      if (brightnessOffset !== 0) {
        r = clamp01(r + brightnessOffset);
        g = clamp01(g + brightnessOffset);
        b = clamp01(b + brightnessOffset);
      }
      if (contrastFactor !== 1) {
        r = clamp01((r - 0.5) * contrastFactor + 0.5);
        g = clamp01((g - 0.5) * contrastFactor + 0.5);
        b = clamp01((b - 0.5) * contrastFactor + 0.5);
      }

      // 4. Highlights & Shadows (luminance-weighted tone recovery)
      if (shadowsNorm !== 0 || highlightsNorm !== 0) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const shadowWeight = (1 - lum) * (1 - lum);
        const highlightWeight = lum * lum;
        const delta = shadowsNorm * shadowWeight + highlightsNorm * highlightWeight;
        r = clamp01(r + delta);
        g = clamp01(g + delta);
        b = clamp01(b + delta);
      }

      // 5. Saturation (Rec.709 luminance)
      if (adj.saturation !== 0) {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = clamp01(luma + (r - luma) * satFactor);
        g = clamp01(luma + (g - luma) * satFactor);
        b = clamp01(luma + (b - luma) * satFactor);
      }

      // 6. Hue shift in HSL
      if (adj.hueDeg !== 0) {
        const [h, s, l] = rgbToHsl(r, g, b);
        if (s > 0) {
          let nextH = (h + hueShift) % 1;
          if (nextH < 0) nextH += 1;
          [r, g, b] = hslToRgb(nextH, s, l);
        }
      }

      dst[dstIdx] = Math.round(clamp01(r) * 255);
      dst[dstIdx + 1] = Math.round(clamp01(g) * 255);
      dst[dstIdx + 2] = Math.round(clamp01(b) * 255);
      dst[dstIdx + 3] = srcA;
    }
  }

  return { data: dst, width: outWidth, height: outHeight };
}

export interface DecodedRgbaBitmap {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const IMAGE_DECODE_TIMEOUT_MS = 30_000;

function loadHtmlImageFromFile(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  let image: HTMLImageElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<HTMLImageElement>((resolve, reject) => {
    image = new Image();
    const target = image;
    timer = setTimeout(() => {
      reject(new Error(`Image decode timed out: ${file.name}`));
    }, IMAGE_DECODE_TIMEOUT_MS);
    target.onload = () => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(target);
    };
    target.onerror = () => {
      if (timer !== undefined) clearTimeout(timer);
      reject(new Error(`Unable to decode image: ${file.name}`));
    };
    target.src = url;
  }).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
    if (image) {
      image.onload = null;
      image.onerror = null;
    }
    URL.revokeObjectURL(url);
  });
}

export async function decodeImageFileToRgba(
  file: File,
  maxDimension?: number,
): Promise<DecodedRgbaBitmap> {
  const image = await loadHtmlImageFromFile(file);
  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;
  if (!naturalWidth || !naturalHeight) {
    throw new Error(`Image has invalid dimensions: ${file.name}`);
  }
  let targetWidth = naturalWidth;
  let targetHeight = naturalHeight;
  if (maxDimension && maxDimension > 0 && Math.max(naturalWidth, naturalHeight) > maxDimension) {
    const scale = maxDimension / Math.max(naturalWidth, naturalHeight);
    targetWidth = Math.max(1, Math.round(naturalWidth * scale));
    targetHeight = Math.max(1, Math.round(naturalHeight * scale));
  }
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");
  ctx.clearRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
  const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
  return {
    data: new Uint8ClampedArray(imageData.data),
    width: targetWidth,
    height: targetHeight,
  };
}

// Keep only the current working raster decoded. Project history retains Files
// for older versions, so a cache indexed by all of those Files can grow large.
let scopedRaster: { file: File; pending: Promise<DecodedRgbaBitmap> } | null = null;

export function decodeScopedImageFileToRgba(file: File): Promise<DecodedRgbaBitmap> {
  if (scopedRaster?.file !== file) {
    const pending = decodeEditorRasterRgba(file).catch(error => {
      if (scopedRaster?.pending === pending) scopedRaster = null;
      throw error;
    });
    scopedRaster = { file, pending };
  }
  return scopedRaster.pending;
}

export function encodeRgbaToPngBlob(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return Promise.reject(new Error("Canvas 2D context is unavailable"));
  }
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(data);
  ctx.putImageData(imageData, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) {
        resolve(blob);
        return;
      }
      reject(new Error("Unable to encode edited PNG image"));
    }, "image/png");
  });
}

function buildEditedFilename(sourceName: string): string {
  const trimmed = sourceName.trim() || "image";
  const stripped = trimmed.replace(/\.[^.]+$/, "") || "image";
  return `${stripped}-edited.png`;
}

function buildEditedSvgFilename(sourceName: string): string {
  const trimmed = sourceName.trim() || "vector";
  const stripped = trimmed.replace(/\.svg$/i, "") || "vector";
  return `${stripped}-edited.svg`;
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatSvgNumber(value: number): string {
  const rounded = Number(value.toFixed(6));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function parseSvgAbsoluteLengthToPx(raw: string | null): number | null {
  if (!raw) return null;
  const match = /^\s*((?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)\s*(px|in|cm|mm|q|pt|pc)?\s*$/i.exec(raw);
  if (!match) return null;
  const num = Number(match[1]);
  const unit = (match[2] ?? "px").toLowerCase();
  const pxPerUnit: Record<string, number> = {
    px: 1,
    in: 96,
    cm: 96 / 2.54,
    mm: 96 / 25.4,
    q: 96 / 101.6,
    pt: 96 / 72,
    pc: 16,
  };
  const value = num * (pxPerUnit[unit] ?? 1);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function serializeSvgInnerAttributes(root: Element): string {
  const blocked = new Set(["x", "y", "width", "height", "viewbox", "preserveaspectratio"]);
  const attrs: string[] = [];
  for (const attr of Array.from(root.attributes)) {
    if (blocked.has(attr.name.toLowerCase())) continue;
    attrs.push(`${attr.name}="${escapeXmlAttribute(attr.value)}"`);
  }
  return attrs.join(" ");
}

function pickUniqueSvgClipId(innerMarkup: string): string {
  let index = 1;
  while (innerMarkup.includes(`samina-svg-crop-${index}`)) {
    index += 1;
  }
  return `samina-svg-crop-${index}`;
}

export interface TransformedSvgGeometryResult {
  svgText: string;
  sourceWidth: number;
  sourceHeight: number;
  geomWidth: number;
  geomHeight: number;
  cropX: number;
  cropY: number;
  outputWidth: number;
  outputHeight: number;
}

/**
 * Pure native SVG geometry transformer: applies CW 90/180/270 rotation, horizontal/vertical flip,
 * and normalized crop directly in vector space without rasterizing paths or holes.
 * Transform order matches `applyImageAdjustmentsToRgba`: rotate CW -> flip H/V -> crop.
 */
export function transformSvgGeometry(
  svgText: string,
  adjustments: Pick<ImageEditAdjustments, "rotationDeg" | "flipHorizontal" | "flipVertical" | "crop">,
): TransformedSvgGeometryResult {
  if (typeof DOMParser === "undefined") {
    throw new Error("DOMParser is unavailable for SVG geometry editing");
  }
  const parsed = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const root = parsed.documentElement;
  if (parsed.querySelector("parsererror") || !root || root.localName !== "svg") {
    throw new Error("Invalid SVG document for geometry transform");
  }

  const rawViewBox = root.getAttribute("viewBox")?.trim() ?? null;
  const explicitW = parseSvgAbsoluteLengthToPx(root.getAttribute("width"));
  const explicitH = parseSvgAbsoluteLengthToPx(root.getAttribute("height"));

  let vbMinX = 0;
  let vbMinY = 0;
  let vbW = explicitW ?? 100;
  let vbH = explicitH ?? 100;
  let hasValidViewBox = false;
  if (rawViewBox) {
    const parts = rawViewBox.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      [vbMinX, vbMinY, vbW, vbH] = parts;
      hasValidViewBox = true;
    }
  }

  let srcW = vbW;
  let srcH = vbH;
  if (hasValidViewBox && explicitW !== null && explicitH !== null) {
    const vbRatio = vbH / vbW;
    const explicitRatio = explicitH / explicitW;
    if (Math.abs(explicitRatio - vbRatio) > 1e-6) {
      srcW = explicitW;
      srcH = explicitH;
    }
  }

  const rotationDeg = normalizeRotationDeg(adjustments.rotationDeg);
  const flipHorizontal = Boolean(adjustments.flipHorizontal);
  const flipVertical = Boolean(adjustments.flipVertical);
  const crop = normalizeCropRect(adjustments.crop);

  const swapped = rotationDeg === 90 || rotationDeg === 270;
  const geomWidth = swapped ? srcH : srcW;
  const geomHeight = swapped ? srcW : srcH;

  const cropX = crop ? Number((crop.x * geomWidth).toFixed(6)) : 0;
  const cropY = crop ? Number((crop.y * geomHeight).toFixed(6)) : 0;
  const outputWidth = crop
    ? Math.max(1e-4, Number((crop.width * geomWidth).toFixed(6)))
    : geomWidth;
  const outputHeight = crop
    ? Math.max(1e-4, Number((crop.height * geomHeight).toFixed(6)))
    : geomHeight;

  if (rotationDeg === 0 && !flipHorizontal && !flipVertical && !crop) {
    return {
      svgText,
      sourceWidth: srcW,
      sourceHeight: srcH,
      geomWidth,
      geomHeight,
      cropX: 0,
      cropY: 0,
      outputWidth: geomWidth,
      outputHeight: geomHeight,
    };
  }

  const transforms: string[] = [];
  if (crop && (cropX !== 0 || cropY !== 0)) {
    transforms.push(`translate(${formatSvgNumber(-cropX)} ${formatSvgNumber(-cropY)})`);
  }
  if (flipHorizontal) {
    transforms.push(`translate(${formatSvgNumber(geomWidth)} 0) scale(-1 1)`);
  }
  if (flipVertical) {
    transforms.push(`translate(0 ${formatSvgNumber(geomHeight)}) scale(1 -1)`);
  }
  if (rotationDeg === 90) {
    transforms.push(`translate(${formatSvgNumber(srcH)} 0) rotate(90)`);
  } else if (rotationDeg === 180) {
    transforms.push(`translate(${formatSvgNumber(srcW)} ${formatSvgNumber(srcH)}) rotate(180)`);
  } else if (rotationDeg === 270) {
    transforms.push(`translate(0 ${formatSvgNumber(srcW)}) rotate(270)`);
  }

  const origViewBoxAttr = hasValidViewBox
    ? `${formatSvgNumber(vbMinX)} ${formatSvgNumber(vbMinY)} ${formatSvgNumber(vbW)} ${formatSvgNumber(vbH)}`
    : `0 0 ${formatSvgNumber(srcW)} ${formatSvgNumber(srcH)}`;
  const preservedAttrs = serializeSvgInnerAttributes(root);
  const innerAttrsPrefix = preservedAttrs ? `${preservedAttrs} ` : "";
  const innerSvg = `<svg ${innerAttrsPrefix}x="0" y="0" width="${formatSvgNumber(srcW)}" height="${formatSvgNumber(srcH)}" viewBox="${escapeXmlAttribute(origViewBoxAttr)}" preserveAspectRatio="none">${root.innerHTML}</svg>`;
  const transformedGroup = transforms.length > 0
    ? `<g transform="${escapeXmlAttribute(transforms.join(" "))}">${innerSvg}</g>`
    : innerSvg;

  const outWStr = formatSvgNumber(outputWidth);
  const outHStr = formatSvgNumber(outputHeight);

  let body = transformedGroup;
  if (crop) {
    const clipId = pickUniqueSvgClipId(root.innerHTML);
    body = `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${outWStr}" height="${outHStr}" /></clipPath></defs><g clip-path="url(#${clipId})">${transformedGroup}</g>`;
  }

  const transformedSvgText = `<svg xmlns="http://www.w3.org/2000/svg" width="${outWStr}" height="${outHStr}" viewBox="0 0 ${outWStr} ${outHStr}">${body}</svg>`;
  return {
    svgText: transformedSvgText,
    sourceWidth: srcW,
    sourceHeight: srcH,
    geomWidth,
    geomHeight,
    cropX,
    cropY,
    outputWidth,
    outputHeight,
  };
}

/**
 * Render native geometric adjustments (crop, 90/180/270 rotation, H/V flip) onto an SVG `File`
 * while preserving vector geometry and rejecting any pixel-only tone/color/brush/selection edits.
 */
export async function renderEditedSvgWithMetadata(
  sourceFile: File,
  adjustments: ImageEditAdjustments,
  immutableOriginalFile?: File | null,
): Promise<RenderedEditedImageResult> {
  if (!isSvgImageFile(sourceFile)) {
    throw new Error("Expected an SVG file for native vector geometry edit");
  }
  const normalized = normalizeImageEditAdjustments(adjustments);
  if (hasToneOrColorAdjustments(normalized) || normalized.selection) {
    throw new Error("SVG vector files must not be silently overwritten with pixel edits");
  }
  const rawSvg = await sourceFile.text();
  const transformed = transformSvgGeometry(rawSvg, normalized);
  const editedFile = new File([transformed.svgText], buildEditedSvgFilename(sourceFile.name), {
    type: "image/svg+xml",
    lastModified: Date.now(),
  });
  rememberDerivedImageSource(
    editedFile,
    immutableOriginalFile ?? resolveSourceFile(sourceFile) ?? sourceFile,
  );
  return {
    file: editedFile,
    sourceWidthPx: transformed.sourceWidth,
    sourceHeightPx: transformed.sourceHeight,
    geomWidthPx: transformed.geomWidth,
    geomHeightPx: transformed.geomHeight,
    cropXPx: transformed.cropX,
    cropYPx: transformed.cropY,
    outputWidthPx: transformed.outputWidth,
    outputHeightPx: transformed.outputHeight,
  };
}

function buildBitmapCopyFilename(sourceName: string): string {
  const trimmed = sourceName.trim() || "vector";
  const stripped = trimmed.replace(/\.svg$/i, "") || "vector";
  return `${stripped}-bitmap.png`;
}

export interface RenderedEditedImageResult {
  file: File;
  sourceWidthPx: number;
  sourceHeightPx: number;
  geomWidthPx: number;
  geomHeightPx: number;
  cropXPx: number;
  cropYPx: number;
  outputWidthPx: number;
  outputHeightPx: number;
}

/**
 * Render adjusted working image into a new PNG `File` at full source resolution,
 * return exact pixel geometry for downstream mask migration, and preserve the
 * immutable original source origin via `rememberDerivedImageSource`.
 */
export async function renderEditedImageWithMetadata(
  sourceFile: File,
  adjustments: ImageEditAdjustments,
  immutableOriginalFile?: File | null,
  mask?: ImageEditSelectionMask,
): Promise<RenderedEditedImageResult> {
  if (isSvgImageFile(sourceFile)) {
    throw new Error("SVG vector files must not be silently overwritten with pixel edits");
  }
  const normalized = normalizeImageEditAdjustments(adjustments);
  const preserveStraightRgba = Boolean(mask || normalized.brushStrokes);
  const decoded = preserveStraightRgba
    ? await decodeScopedImageFileToRgba(sourceFile)
    : await decodeImageFileToRgba(sourceFile);
  const resolved = resolveOutputDimensions(decoded.width, decoded.height, normalized);
  const processed = applyImageAdjustmentsToRgba(decoded.data, decoded.width, decoded.height, normalized, mask);
  const encode = preserveStraightRgba ? encodeStraightRgbaPng : encodeRgbaToPngBlob;
  const blob = await encode(processed.data, processed.width, processed.height);
  const editedFile = new File([blob], buildEditedFilename(sourceFile.name), {
    type: "image/png",
    lastModified: Date.now(),
  });
  rememberDerivedImageSource(
    editedFile,
    immutableOriginalFile ?? resolveSourceFile(sourceFile) ?? sourceFile,
  );
  return {
    file: editedFile,
    sourceWidthPx: decoded.width,
    sourceHeightPx: decoded.height,
    geomWidthPx: resolved.geomWidth,
    geomHeightPx: resolved.geomHeight,
    cropXPx: resolved.cropX,
    cropYPx: resolved.cropY,
    outputWidthPx: processed.width,
    outputHeightPx: processed.height,
  };
}

/**
 * Render adjusted working image into a new PNG `File` at full source resolution
 * and link it to the original source file via `rememberDerivedImageSource`.
 */
export async function renderEditedImageFile(
  sourceFile: File,
  adjustments: ImageEditAdjustments,
): Promise<File> {
  const rendered = await renderEditedImageWithMetadata(sourceFile, adjustments);
  return rendered.file;
}

export interface TransformedMaskAssetResult {
  file: File | null;
  status: "retained" | "clipped" | "pruned";
}

function isJsonMaskFile(file: File): boolean {
  return file.type === "application/json" || /\.json$/i.test(file.name);
}

function isRasterMaskFile(file: File): boolean {
  return (
    file.type.startsWith("image/") && !isSvgImageFile(file)
  ) || /\.(png|webp|bmp|jpe?g)$/i.test(file.name);
}

function countActiveMaskRgbaPixels(data: Uint8ClampedArray, hasTransparentBg: boolean): number {
  let active = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) continue;
    if (hasTransparentBg || data[i] > 0 || data[i + 1] > 0 || data[i + 2] > 0) {
      active += 1;
    }
  }
  return active;
}

/**
 * Migrate a persisted `LocalColorEdit.maskAssetId` asset across orthogonal 90° rotation
 * and/or exact crop without interpolation. Returns `status: "pruned"` with `file: null`
 * when the mask falls completely outside the crop rectangle.
 */
export async function transformMaskAssetFile(
  maskFile: File,
  adjustments: Pick<ImageEditAdjustments, "rotationDeg" | "crop">,
): Promise<TransformedMaskAssetResult> {
  const geomAdjustments: ImageEditAdjustments = {
    ...createDefaultImageEditAdjustments(),
    rotationDeg: normalizeRotationDeg(adjustments.rotationDeg),
    crop: normalizeCropRect(adjustments.crop),
  };

  if (isJsonMaskFile(maskFile)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await maskFile.text());
    } catch {
      throw new Error(`Unable to migrate local color mask: invalid JSON (${maskFile.name})`);
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Number.isInteger((parsed as { width?: unknown }).width) ||
      !Number.isInteger((parsed as { height?: unknown }).height) ||
      !Array.isArray((parsed as { data?: unknown }).data)
    ) {
      throw new Error(`Unable to migrate local color mask: unsupported JSON mask schema (${maskFile.name})`);
    }
    const { width, height, data } = parsed as { width: number; height: number; data: unknown[] };
    if (width <= 0 || height <= 0 || data.length !== width * height) {
      throw new Error(`Unable to migrate local color mask: invalid JSON mask dimensions (${maskFile.name})`);
    }
    const resolved = resolveOutputDimensions(width, height, geomAdjustments);
    const nextData: number[] = new Array(resolved.width * resolved.height);
    let originalActive = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i]) originalActive += 1;
    }
    let survivingActive = 0;
    for (let oy = 0; oy < resolved.height; oy++) {
      const gy = resolved.cropY + oy;
      for (let ox = 0; ox < resolved.width; ox++) {
        const gx = resolved.cropX + ox;
        let sx = gx;
        let sy = gy;
        if (geomAdjustments.rotationDeg === 90) {
          sx = gy;
          sy = height - 1 - gx;
        } else if (geomAdjustments.rotationDeg === 180) {
          sx = width - 1 - gx;
          sy = height - 1 - gy;
        } else if (geomAdjustments.rotationDeg === 270) {
          sx = width - 1 - gy;
          sy = gx;
        }
        const active = data[sy * width + sx] ? 1 : 0;
        nextData[oy * resolved.width + ox] = active;
        survivingActive += active;
      }
    }
    if (survivingActive === 0) {
      return { file: null, status: "pruned" };
    }
    const nextPayload = JSON.stringify({
      ...(parsed as Record<string, unknown>),
      width: resolved.width,
      height: resolved.height,
      data: nextData,
    });
    const nextFile = new File([nextPayload], maskFile.name, {
      type: "application/json",
      lastModified: Date.now(),
    });
    return {
      file: nextFile,
      status: survivingActive < originalActive ? "clipped" : "retained",
    };
  }

  if (isRasterMaskFile(maskFile)) {
    const decoded = await decodeImageFileToRgba(maskFile);
    let hasTransparentBg = false;
    for (let i = 3; i < decoded.data.length; i += 4) {
      if (decoded.data[i] === 0) {
        hasTransparentBg = true;
        break;
      }
    }
    const originalActive = countActiveMaskRgbaPixels(decoded.data, hasTransparentBg);
    const transformed = applyImageAdjustmentsToRgba(
      decoded.data,
      decoded.width,
      decoded.height,
      geomAdjustments,
    );
    const survivingActive = countActiveMaskRgbaPixels(transformed.data, hasTransparentBg);
    if (survivingActive === 0) {
      return { file: null, status: "pruned" };
    }
    const blob = await encodeRgbaToPngBlob(transformed.data, transformed.width, transformed.height);
    const nextFile = new File([blob], maskFile.name, {
      type: "image/png",
      lastModified: Date.now(),
    });
    return {
      file: nextFile,
      status: survivingActive < originalActive ? "clipped" : "retained",
    };
  }

  throw new Error(`Unable to migrate local color mask: unsupported mask format (${maskFile.name})`);
}

/** Parse intrinsic SVG dimensions from viewBox or width/height attributes. */
export function parseSvgIntrinsicDimensions(svgText: string): { width: number; height: number } {
  if (typeof DOMParser === "undefined") return { width: 512, height: 512 };
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.localName !== "svg" || doc.querySelector("parsererror")) {
    return { width: 512, height: 512 };
  }
  const viewBox = root.getAttribute("viewBox");
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
  }
  const w = Number.parseFloat(root.getAttribute("width") ?? "");
  const h = Number.parseFloat(root.getAttribute("height") ?? "");
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
    return { width: w, height: h };
  }
  return { width: 512, height: 512 };
}

/** Reduce visible RGB values with alpha-weighted median cuts, preserving every alpha byte. */
export function quantizeBitmapColors(data: Uint8ClampedArray, maxColors: number): void {
  const colorLimit = Number.isFinite(maxColors) ? Math.max(2, Math.min(64, Math.round(maxColors))) : 24;
  const bins = new Map<number, [number, number, number, number]>();
  const exact = new Set<number>();
  const binKey = (r: number, g: number, b: number) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2], alpha = data[i + 3];
    if (alpha === 0) continue;
    if (exact.size <= colorLimit) exact.add((r << 16) | (g << 8) | b);
    const key = binKey(r, g, b);
    const sums = bins.get(key);
    if (sums) {
      sums[0] += r * alpha;
      sums[1] += g * alpha;
      sums[2] += b * alpha;
      sums[3] += alpha;
    } else {
      bins.set(key, [r * alpha, g * alpha, b * alpha, alpha]);
    }
  }
  if (exact.size <= colorLimit) return;
  const cells = Array.from(bins, ([key, sums]) => ({
    key, rgb: sums.slice(0, 3).map(value => value / sums[3]), weight: sums[3],
  }));
  const describe = (colors: typeof cells) => {
    const low = [255, 255, 255];
    const high = [0, 0, 0];
    let weight = 0;
    for (const cell of colors) {
      weight += cell.weight;
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], cell.rgb[axis]);
        high[axis] = Math.max(high[axis], cell.rgb[axis]);
      }
    }
    const spread = high.map((value, axis) => value - low[axis]);
    const axis = spread.indexOf(Math.max(...spread));
    return { colors, weight, axis, priority: colors.length > 1 ? weight * spread[axis] : 0 };
  };
  const boxes = [describe(cells)];
  while (boxes.length < colorLimit) {
    boxes.sort((a, b) => b.priority - a.priority);
    const box = boxes[0];
    if (box.priority === 0) break;
    box.colors.sort((a, b) => a.rgb[box.axis] - b.rgb[box.axis] || a.key - b.key);
    let split = 1;
    let weight = box.colors[0].weight;
    while (split < box.colors.length - 1 && weight < box.weight / 2) {
      weight += box.colors[split++].weight;
    }
    boxes.splice(0, 1, describe(box.colors.slice(0, split)), describe(box.colors.slice(split)));
  }
  const palette = new Map<number, number[]>();
  for (const box of boxes) {
    const rgb = [0, 1, 2].map(axis => Math.round(
      box.colors.reduce((sum, cell) => sum + cell.rgb[axis] * cell.weight, 0) / box.weight,
    ));
    for (const cell of box.colors) palette.set(cell.key, rgb);
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const rgb = palette.get(binKey(data[i], data[i + 1], data[i + 2]))!;
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
  }
}

/** Render SVG as a transparent PNG at the requested long-edge resolution. */
export async function rasterizeSvgToPngFile(
  svgFile: File,
  longEdgePx = 1024,
  maxColors?: number,
): Promise<File> {
  const safeLongEdge = Math.max(64, Math.min(4096, Math.round(longEdgePx)));
  const svgText = await svgFile.text();
  const intrinsic = parseSvgIntrinsicDimensions(svgText);
  const image = await loadHtmlImageFromFile(svgFile);
  const srcW = image.naturalWidth || intrinsic.width;
  const srcH = image.naturalHeight || intrinsic.height;
  const ratio = srcW > 0 && srcH > 0 ? srcW / srcH : 1;
  const targetWidth = ratio >= 1 ? safeLongEdge : Math.max(1, Math.round(safeLongEdge * ratio));
  const targetHeight = ratio >= 1 ? Math.max(1, Math.round(safeLongEdge / ratio)) : safeLongEdge;

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");
  ctx.clearRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
  if (maxColors !== undefined) {
    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
    quantizeBitmapColors(imageData.data, maxColors);
    const png = await encodeStraightRgbaPng(imageData.data, targetWidth, targetHeight);
    return new File([png], buildBitmapCopyFilename(svgFile.name), { type: "image/png" });
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => {
      if (result) {
        resolve(result);
        return;
      }
      reject(new Error("Unable to rasterize SVG to PNG"));
    }, "image/png");
  });

  return new File([blob], buildBitmapCopyFilename(svgFile.name), {
    type: "image/png",
    lastModified: Date.now(),
  });
}

// ===========================================================================
// Per-object Image Editor Draft & Local Undo/Redo Store
// Keyed by `${projectId}:${objectId}` so drafts survive page & object switches
// and stay completely isolated from project-level workspace.undo()/redo().
// ===========================================================================

export function makeImageEditorDraftKey(projectId: string, objectId: string): string {
  return `${projectId}:${objectId}`;
}

export function makeStandaloneImageEditorDraftKey(projectId: string): string {
  return makeImageEditorDraftKey(projectId, "__converter__");
}

function createEmptyDraft(baseAssetId: string | null = null, standaloneFile?: File): ImageEditorDraftEntry {
  return {
    baseAssetId,
    ...(standaloneFile && { standaloneFile }),
    current: createDefaultImageEditAdjustments(),
    past: [],
    future: [],
    dirty: false,
  };
}

function reusableAdjustments(adjustments: ImageEditAdjustments, geometryOnly = false): ImageEditAdjustments {
  const { selection: _selection, brushStrokes: _brushStrokes, ...portable } =
    cloneImageEditAdjustments(adjustments);
  if (!geometryOnly) return portable;
  const { crop, rotationDeg, flipHorizontal, flipVertical } = portable;
  return { ...createDefaultImageEditAdjustments(), crop, rotationDeg, flipHorizontal, flipVertical };
}

function editorProjectKey(key: string): string {
  return key.slice(0, key.lastIndexOf(":"));
}

export interface ImageEditorDraftStoreState {
  drafts: Record<string, ImageEditorDraftEntry>;
  lastAdjustments: Record<string, ImageEditAdjustments>;
  /** Keep the draft on the same working asset or standalone file. */
  ensureDraft: (key: string, baseAssetId: string | null, standaloneFile?: File, geometryOnly?: boolean,
                inheritUntouched?: boolean) => void;
  /** Preview an adjustment change live without writing to local undo history (used during slider drag). */
  previewAdjustment: (key: string, next: ImageEditAdjustments, baseAssetId?: string | null) => void;
  /** Commit an adjustment relative to `baseline` into local undo history. No-op if equal to baseline. */
  commitAdjustment: (
    key: string,
    next: ImageEditAdjustments,
    baseline?: ImageEditAdjustments,
    baseAssetId?: string | null,
  ) => boolean;
  /** Local undo within the Image Editor scope only. */
  undo: (key: string) => boolean;
  /** Local redo within the Image Editor scope only. */
  redo: (key: string) => boolean;
  /** Reset adjustments back to default (records one undoable step unless already default). */
  resetAll: (key: string) => boolean;
  /** Explicitly discard unapplied draft & local history for a key. */
  discardDraft: (key: string, baseAssetId?: string | null) => void;
  /** Mark draft applied after flushing a new working image to the object. */
  markApplied: (key: string, nextBaseAssetId: string | null) => void;
  /** Test helper to clear all in-memory drafts. */
  _resetAllForTests: () => void;
}

export const imageEditorDraftStore = createStore<ImageEditorDraftStoreState>((set, get) => ({
  drafts: {},
  lastAdjustments: {},

  ensureDraft(key, baseAssetId, standaloneFile, geometryOnly, inheritUntouched) {
    const existing = get().drafts[key];
    const sameSource = existing?.baseAssetId === baseAssetId && existing?.standaloneFile === standaloneFile;
    const untouched = existing && !existing.dirty && !existing.past.length &&
      !existing.future.length && !existing.inheritanceLocked;
    if (!sameSource || (inheritUntouched && untouched)) {
      const next = createEmptyDraft(baseAssetId, standaloneFile);
      const prior = (!existing || sameSource) && get().lastAdjustments[editorProjectKey(key)];
      if (prior) {
        next.current = reusableAdjustments(prior, geometryOnly);
        next.dirty = hasImageEditAdjustments(next.current);
      }
      set(state => ({
        drafts: { ...state.drafts, [key]: next },
      }));
    }
  },

  previewAdjustment(key, next, baseAssetId = null) {
    const normalized = normalizeImageEditAdjustments(next);
    set(state => {
      const existing = state.drafts[key] ?? createEmptyDraft(baseAssetId);
      if (areImageEditAdjustmentsEqual(existing.current, normalized)) {
        return state;
      }
      return {
        drafts: {
          ...state.drafts,
          [key]: {
            ...existing,
            current: normalized,
            previewBaseline: existing.previewBaseline ?? existing.current,
            dirty: hasImageEditAdjustments(normalized),
          },
        },
      };
    });
  },

  commitAdjustment(key, next, baseline, baseAssetId = null) {
    const normalizedNext = normalizeImageEditAdjustments(next);
    const existing = get().drafts[key] ?? createEmptyDraft(baseAssetId);
    const prevState = baseline ? normalizeImageEditAdjustments(baseline) : existing.previewBaseline ?? existing.current;
    if (areImageEditAdjustmentsEqual(prevState, normalizedNext)) {
      if (existing.previewBaseline) {
        set(state => ({
          drafts: { ...state.drafts, [key]: {
            ...existing, current: normalizedNext, previewBaseline: undefined,
            dirty: hasImageEditAdjustments(normalizedNext),
          } },
        }));
      }
      return false;
    }
    const nextPast = [...existing.past, cloneImageEditAdjustments(prevState)].slice(-LOCAL_HISTORY_MAX_STEPS);
    set(state => ({
      lastAdjustments: {
        ...state.lastAdjustments,
        [editorProjectKey(key)]: reusableAdjustments(normalizedNext),
      },
      drafts: {
        ...state.drafts,
        [key]: {
          baseAssetId: existing.baseAssetId ?? baseAssetId,
          ...(existing.standaloneFile && { standaloneFile: existing.standaloneFile }),
          current: normalizedNext,
          past: nextPast,
          future: [],
          dirty: hasImageEditAdjustments(normalizedNext),
        },
      },
    }));
    return true;
  },

  undo(key) {
    const existing = get().drafts[key];
    if (!existing || existing.past.length === 0) return false;
    const previous = existing.past[existing.past.length - 1];
    const nextPast = existing.past.slice(0, -1);
    const nextFuture = [...existing.future, cloneImageEditAdjustments(existing.previewBaseline ?? existing.current)].slice(-LOCAL_HISTORY_MAX_STEPS);
    set(state => ({
      lastAdjustments: { ...state.lastAdjustments, [editorProjectKey(key)]: reusableAdjustments(previous) },
      drafts: {
        ...state.drafts,
        [key]: {
          ...existing,
          current: cloneImageEditAdjustments(previous),
            previewBaseline: undefined,
          past: nextPast,
          future: nextFuture,
          dirty: hasImageEditAdjustments(previous),
        },
      },
    }));
    return true;
  },

  redo(key) {
    const existing = get().drafts[key];
    if (!existing || existing.future.length === 0) return false;
    const next = existing.future[existing.future.length - 1];
    const nextFuture = existing.future.slice(0, -1);
    const nextPast = [...existing.past, cloneImageEditAdjustments(existing.previewBaseline ?? existing.current)].slice(-LOCAL_HISTORY_MAX_STEPS);
    set(state => ({
      lastAdjustments: { ...state.lastAdjustments, [editorProjectKey(key)]: reusableAdjustments(next) },
      drafts: {
        ...state.drafts,
        [key]: {
          ...existing,
          current: cloneImageEditAdjustments(next),
            previewBaseline: undefined,
          past: nextPast,
          future: nextFuture,
          dirty: hasImageEditAdjustments(next),
        },
      },
    }));
    return true;
  },

  resetAll(key) {
    const existing = get().drafts[key];
    const defaults = createDefaultImageEditAdjustments();
    if (!existing || areImageEditAdjustmentsEqual(existing.current, defaults)) {
      return false;
    }
    const nextPast = [...existing.past, cloneImageEditAdjustments(existing.previewBaseline ?? existing.current)].slice(-LOCAL_HISTORY_MAX_STEPS);
    set(state => ({
      lastAdjustments: { ...state.lastAdjustments, [editorProjectKey(key)]: reusableAdjustments(defaults) },
      drafts: {
        ...state.drafts,
        [key]: {
          ...existing,
          current: defaults,
            previewBaseline: undefined,
          past: nextPast,
          future: [],
          dirty: false,
        },
      },
    }));
    return true;
  },

  discardDraft(key, baseAssetId = null) {
    set(state => {
      const existing = state.drafts[key];
      const nextBase = baseAssetId ?? existing?.baseAssetId ?? null;
      return {
        drafts: {
          ...state.drafts,
          [key]: { ...createEmptyDraft(nextBase, existing?.standaloneFile), inheritanceLocked: true },
        },
      };
    });
  },

  markApplied(key, nextBaseAssetId) {
    set(state => ({
      drafts: {
        ...state.drafts,
        [key]: { ...createEmptyDraft(nextBaseAssetId), inheritanceLocked: true },
      },
    }));
  },

  _resetAllForTests() {
    set({ drafts: {}, lastAdjustments: {} });
  },
}));
