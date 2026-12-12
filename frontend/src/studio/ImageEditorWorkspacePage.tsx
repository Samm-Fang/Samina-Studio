import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from "react";
import { motion } from "framer-motion";
import { useStore } from "zustand";
import {
  AlertTriangle as ExclamationTriangleIcon,
  ArrowLeftRight as ArrowsRightLeftIcon,
  ArrowUpDown as ArrowsUpDownIcon,
  Check as CheckIcon,
  Eye as EyeIcon,
  Image as PhotoIcon,
  Lock as LockClosedIcon,
  LockOpen as LockOpenIcon,
  MousePointerClick as CursorArrowRaysIcon,
  Plus as PlusIcon,
  Redo2 as ArrowUturnRightIcon,
  RefreshCw as ArrowPathIcon,
  Trash2 as TrashIcon,
  Undo2 as ArrowUturnLeftIcon,
  ZoomIn as MagnifyingGlassPlusIcon,
  ZoomOut as MagnifyingGlassMinusIcon,
} from "lucide-react";
import ImageEditorBrushCanvas, { type BrushCanvasTool } from "./ImageEditorBrushCanvas";
import ImageEditorColor2DView from "./ImageEditorColor2DView";
import ImageEditorCurvePanel from "./ImageEditorCurvePanel";
import ImageEditorCropOverlay, { type CropGridMode } from "./ImageEditorCropOverlay";
import ImageEditorObjectSidebar from "./ImageEditorObjectSidebar";
import ImageEditorSelectionCanvas from "./ImageEditorSelectionCanvas";
import ImageEditorVectorizerView from "./ImageEditorVectorizerView";
import {
  combineSelectionMasks,
  countSelectedPixels,
  invertSelectionMask,
  type SelectionCombineOp,
  type SelectionDrawTool,
} from "./imageEditorSelection";
import {
  useImageEditorViewStore,
  type ImageEditorViewMode,
} from "./imageEditorViewStore";
import Button from "../components/ui/Button";
import { cx, workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import { translations } from "../i18n/translations";
import { getProjectWorkspace, type ApplyImageEditResult } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { isSvgImageFile } from "../utils/imageRotation";
import { applyBrushStroke, MAX_BRUSH_STROKES, type ImageEditBrushStroke } from "./imageEditorBrush";
import {
  applyImageAdjustmentsToRgba,
  areImageEditAdjustmentsEqual,
  classifyImageEditMaskImpact,
  cloneImageEditAdjustments,
  createDefaultImageEditAdjustments,
  decodeImageFileToRgba,
  decodeScopedImageFileToRgba,
  hasImageEditAdjustments,
  hasToneOrColorAdjustments,
  imageEditorDraftStore,
  makeImageEditorDraftKey,
  makeStandaloneImageEditorDraftKey,
  normalizeCropRect,
  DEFAULT_IMAGE_EDIT_LEVELS,
  normalizeImageEditLevels,
  normalizeImageEditCurves,
  parseSvgIntrinsicDimensions,
  rasterizeSvgToPngFile,
  resolveOutputDimensions,
  transformSvgGeometry,
  type DecodedRgbaBitmap,
  type ImageEditAdjustments,
  type ImageEditLevels,
  type ImageEditCurves,
  type ImageEditCropRect,
  type ImageEditRotationDeg,
  type ImageEditSelectionMask,
} from "./imageEditorProcessor";
import "./studio.css";

export interface ImageEditorWorkspacePageProps {
  onBack: () => void;
  initialView?: ImageEditorViewMode;
}

type ToolCategory = "geometry" | "adjust" | "curves" | "brush";
type CropAspectPreset = "free" | "original" | "1:1" | "4:3" | "3:2" | "16:9" | "9:16";
type CropUnitMode = "percent" | "px";

const QUICK_BRUSH_SWATCHES = [
  "#111111",
  "#ffffff",
  "#e6442c",
  "#f59e0b",
  "#facc15",
  "#22c55e",
  "#0ea5e9",
  "#2563eb",
  "#8b5cf6",
  "#ec4899",
  "#f3c6a5",
  "#8d6e63",
] as const;

const DEFAULT_ADJUSTMENTS_SNAPSHOT = createDefaultImageEditAdjustments();

interface EditorCopy {
  pageLabel: string;
  objectSelectLabel: string;
  noObjectsOption: string;
  localUndo: string;
  localRedo: string;
  compareToggle: string;
  resetAll: string;
  discardDraft: string;
  applyToObject: string;
  backToWorkbench: string;
  toolsHeading: string;
  toolGeometry: string;
  toolAdjust: string;
  toolTone: string;
  toolColor: string;
  toolLevels: string;
  levelsHint: string;
  inputBlack: string;
  inputWhite: string;
  outputBlack: string;
  outputWhite: string;
  zoomOut: string;
  zoomIn: string;
  zoomFit: string;
  zoomActual: string;
  originalLabel: string;
  editedLabel: string;
  emptyTitle: string;
  emptyHint: string;
  svgProtectionTitle: string;
  svgProtectionBody: string;
  bitmapSizeLabel: string;
  createBitmapCopy: string;
  creatingBitmapCopy: string;
  bitmapCopyCreated: string;
  bitmapCopyFailed: string;
  geometrySection: string;
  rotateLeft90: string;
  rotateRight90: string;
  rotate180: string;
  flipHorizontal: string;
  flipVertical: string;
  cropSection: string;
  cropReset: string;
  cropFree: string;
  cropX: string;
  cropY: string;
  cropW: string;
  cropH: string;
  toneSection: string;
  gamma: string;
  brightness: string;
  contrast: string;
  highlights: string;
  shadows: string;
  colorSection: string;
  saturation: string;
  hue: string;
  temperature: string;
  tint: string;
  scopeBadge: string;
  undoCountPrefix: string;
  redoCountPrefix: string;
  stepsUnit: string;
  dirtyBadge: string;
  cleanBadge: string;
  applySuccess: string;
  applyFailed: string;
  decodeFailed: string;
  loadingPreview: string;
}

const ZH_COPY: EditorCopy = {
  pageLabel: "图像编辑工作区",
  objectSelectLabel: "当前编辑对象",
  noObjectsOption: "无对象",
  localUndo: "撤销",
  localRedo: "重做",
  compareToggle: "前后对比",
  resetAll: "重置全部调整",
  discardDraft: "丢弃草稿",
  applyToObject: "应用到当前对象",
  backToWorkbench: "返回工作台",
  toolsHeading: "编辑工具",
  toolGeometry: "裁剪与几何",
  toolAdjust: "调色与色阶",
  toolTone: "明暗调整",
  toolColor: "色彩调整",
  toolLevels: "RGB 色阶",
  levelsHint: "统一调整 RGB 输入与输出范围。用伽马调节中间调。",
  inputBlack: "输入黑场",
  inputWhite: "输入白场",
  outputBlack: "输出黑场",
  outputWhite: "输出白场",
  zoomOut: "缩小",
  zoomIn: "放大",
  zoomFit: "适合窗口",
  zoomActual: "100%",
  originalLabel: "原工作图",
  editedLabel: "编辑后预览",
  emptyTitle: "暂无可编辑图像对象",
  emptyHint: "请先在项目工作台导入位图或 SVG 对象后再进入图像编辑。",
  svgProtectionTitle: "当前对象为 SVG 矢量图，像素级明暗/色彩调整仅适用于位图",
  svgProtectionBody: "「裁剪与几何」中的裁剪、旋转与翻转会直接以原生矢量生效，保留孔洞与路径精度；像素调色、曲线或画笔不会静默覆盖原 SVG，可创建独立位图副本再编辑。",
  bitmapSizeLabel: "副本长边像素",
  createBitmapCopy: "创建位图副本并编辑",
  creatingBitmapCopy: "正在生成位图副本…",
  bitmapCopyCreated: "已创建独立 PNG 位图副本并切换编辑（原 SVG 保持不变）",
  bitmapCopyFailed: "创建位图副本失败",
  geometrySection: "旋转与翻转",
  rotateLeft90: "逆时针 90°",
  rotateRight90: "顺时针 90°",
  rotate180: "旋转 180°",
  flipHorizontal: "水平翻转",
  flipVertical: "垂直翻转",
  cropSection: "裁剪范围（%）",
  cropReset: "清除裁剪",
  cropFree: "全图",
  cropX: "左边距 X",
  cropY: "上边距 Y",
  cropW: "宽度 W",
  cropH: "高度 H",
  toneSection: "明暗像素调整",
  gamma: "伽马 (Gamma)",
  brightness: "亮度",
  contrast: "对比度",
  highlights: "高光",
  shadows: "阴影",
  colorSection: "色彩像素调整",
  saturation: "饱和度",
  hue: "色相",
  temperature: "色温",
  tint: "色调",
  scopeBadge: "局部撤销作用域：图像编辑",
  undoCountPrefix: "可撤销",
  redoCountPrefix: "可重做",
  stepsUnit: "步",
  dirtyBadge: "未应用草稿",
  cleanBadge: "与工作图一致",
  applySuccess: "已渲染并应用到当前对象",
  applyFailed: "应用图像编辑失败",
  decodeFailed: "无法解码当前图像像素",
  loadingPreview: "正在解码像素画布…",
};

const EN_COPY: EditorCopy = {
  pageLabel: "Image Editor Workspace",
  objectSelectLabel: "Active Object",
  noObjectsOption: "No object",
  localUndo: "Undo",
  localRedo: "Redo",
  compareToggle: "Before / After",
  resetAll: "Reset All",
  discardDraft: "Discard Draft",
  applyToObject: "Apply to Object",
  backToWorkbench: "Back to Workbench",
  toolsHeading: "Tools",
  toolGeometry: "Crop & Geometry",
  toolAdjust: "Color & Levels",
  toolTone: "Light & Tone",
  toolColor: "Color",
  toolLevels: "RGB Levels",
  levelsHint: "Adjust the combined RGB input and output range. Use Gamma for midtones.",
  inputBlack: "Input black",
  inputWhite: "Input white",
  outputBlack: "Output black",
  outputWhite: "Output white",
  zoomOut: "Zoom out",
  zoomIn: "Zoom in",
  zoomFit: "Fit",
  zoomActual: "100%",
  originalLabel: "Original Working",
  editedLabel: "Edited Preview",
  emptyTitle: "No Editable Image Object",
  emptyHint: "Import a raster or SVG object in the Project Workbench before editing.",
  svgProtectionTitle: "This object is an SVG vector; pixel tone/color adjustments apply to bitmaps only",
  svgProtectionBody: "Crop, rotate, and flip under Crop & Geometry apply natively as vector SVG while preserving paths and holes. For pixel tone, curves, or brush edits, create an independent bitmap copy.",
  bitmapSizeLabel: "Copy long edge",
  createBitmapCopy: "Create Bitmap Copy & Edit",
  creatingBitmapCopy: "Creating bitmap copy…",
  bitmapCopyCreated: "Created an independent PNG bitmap copy (original SVG preserved)",
  bitmapCopyFailed: "Failed to create bitmap copy",
  geometrySection: "Rotate & Flip",
  rotateLeft90: "Rotate 90° CCW",
  rotateRight90: "Rotate 90° CW",
  rotate180: "Rotate 180°",
  flipHorizontal: "Flip Horizontal",
  flipVertical: "Flip Vertical",
  cropSection: "Crop Region (%)",
  cropReset: "Clear Crop",
  cropFree: "Full",
  cropX: "Left X",
  cropY: "Top Y",
  cropW: "Width W",
  cropH: "Height H",
  toneSection: "Light & Tone",
  gamma: "Gamma",
  brightness: "Brightness",
  contrast: "Contrast",
  highlights: "Highlights",
  shadows: "Shadows",
  colorSection: "Color",
  saturation: "Saturation",
  hue: "Hue",
  temperature: "Temperature",
  tint: "Tint",
  scopeBadge: "Scope: Image Editor Local History",
  undoCountPrefix: "Undo",
  redoCountPrefix: "Redo",
  stepsUnit: "",
  dirtyBadge: "Unapplied draft",
  cleanBadge: "Matches working image",
  applySuccess: "Rendered and applied to current object",
  applyFailed: "Failed to apply image edits",
  decodeFailed: "Unable to decode working image pixels",
  loadingPreview: "Decoding pixel buffer…",
};

interface EditorSliderProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  decimals?: number;
  disabled?: boolean;
  onPreview: (value: number) => void;
  onCommit: () => void;
  onDirectCommit: (value: number) => void;
}

function EditorSlider({
  id,
  label,
  value,
  min,
  max,
  step,
  unit = "",
  decimals = 0,
  disabled = false,
  onPreview,
  onCommit,
  onDirectCommit,
}: EditorSliderProps) {
  const [draftText, setDraftText] = useState<string | null>(null);
  const formatted = value.toFixed(decimals);

  const commitText = (raw: string) => {
    const parsed = Number.parseFloat(raw);
    setDraftText(null);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(max, Math.max(min, parsed));
    const rounded = Number(clamped.toFixed(decimals));
    if (rounded !== value) onDirectCommit(rounded);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="truncate text-xs font-medium text-[var(--studio-text)]">
          {label}
        </label>
        <div className="flex items-center gap-1 rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] px-1.5 py-0.5">
          <input
            type="text"
            inputMode="decimal"
            aria-label={`${label} ${unit}`.trim()}
            disabled={disabled}
            value={draftText ?? formatted}
            onFocus={() => setDraftText(formatted)}
            onChange={event => setDraftText(event.target.value)}
            onBlur={event => commitText(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter") {
                commitText(event.currentTarget.value);
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                setDraftText(null);
                event.currentTarget.blur();
              }
            }}
            className="w-14 bg-transparent text-right text-xs tabular-nums text-[var(--studio-text)] outline-none disabled:cursor-not-allowed"
          />
          {unit && <span className="text-[11px] text-[var(--studio-muted)]">{unit}</span>}
        </div>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        data-testid={`slider-${id}`}
        onChange={event => onPreview(Number(event.target.value))}
        onPointerUp={onCommit}
        onMouseUp={onCommit}
        onTouchEnd={onCommit}
        onBlur={onCommit}
        onKeyUp={event => {
          if (
            event.key === "ArrowLeft" ||
            event.key === "ArrowRight" ||
            event.key === "ArrowUp" ||
            event.key === "ArrowDown" ||
            event.key === "Home" ||
            event.key === "End" ||
            event.key === "PageUp" ||
            event.key === "PageDown"
          ) {
            onCommit();
          }
        }}
        className="slider-track h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--studio-line)] accent-[var(--button-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
      />
    </div>
  );
}

function paintRgbaOnCanvas(
  canvas: HTMLCanvasElement | null,
  bitmap: { data: Uint8ClampedArray; width: number; height: number } | null,
): void {
  if (!canvas || !bitmap) return;
  if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
  if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const imageData = ctx.createImageData(bitmap.width, bitmap.height);
  imageData.data.set(bitmap.data);
  ctx.putImageData(imageData, 0, 0);
}

export default function ImageEditorWorkspacePage({
  onBack,
  initialView,
}: ImageEditorWorkspacePageProps) {
  const { lang, t } = useI18n();
  const activeView = useImageEditorViewStore((s) => s.activeView);
  const setActiveView = useImageEditorViewStore((s) => s.setActiveView);
  useEffect(() => {
    if (initialView) {
      setActiveView(initialView);
    }
  }, [initialView, setActiveView]);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingViewSwitch, setPendingViewSwitch] = useState<ImageEditorViewMode | null>(null);
  const copy = lang === "en" ? EN_COPY : ZH_COPY;
  const tr = useCallback(
    (key: keyof typeof translations): string => {
      const translated = t(key);
      return translated === key ? translations[key][lang] : translated;
    },
    [lang, t],
  );

  const workspace = getProjectWorkspace();
  const projectId = useStore(workspace.project, state => state.document.id);
  const objects = useStore(workspace.project, state => state.document.objects);
  const sources = useStore(workspace.project, state => state.document.sources);
  const selectedObjectId = useStore(workspace.project, state => state.selectedObjectId);
  const workspaceBusy = useStore(workspace.ui, state => state.busy);
  const converterImageFile = useConverterStore(state => state.imageFile);
  const converterSessionId = useConverterStore(state => state.sessionId);
  const regionReplacementCount = useConverterStore(state => state.regionReplacementCount);
  const recipeOverridesCount = useConverterStore(state => state.recipe_overrides.length);
  const selectedPixelCount = useConverterStore(
    state => state.selectionDocument?.selected_pixel_count ?? 0,
  );
  const pendingEditorProject = useConverterStore(state => state.pendingEditorProject);

  const [fallbackObjectId, setFallbackObjectId] = useState<string | null>(null);
  const activeObject = useMemo(() => {
    if (objects.length === 0) return null;
    const preferredId = selectedObjectId ?? fallbackObjectId;
    return objects.find(item => item.id === preferredId) ?? objects[0];
  }, [objects, selectedObjectId, fallbackObjectId]);

  const currentSource = useMemo(
    () => (activeObject ? sources.find(src => src.id === activeObject.sourceId) ?? null : null),
    [activeObject, sources],
  );

  const workingFile = useMemo(() => {
    if (activeObject) {
      try {
        return workspace.assets.get(activeObject.workingImage.assetId);
      } catch {
        return converterImageFile;
      }
    }
    return converterImageFile;
  }, [activeObject, converterImageFile, workspace.assets]);

  const isSvg = useMemo(
    () =>
      Boolean(
        currentSource?.kind === "svg" ||
          isSvgImageFile(workingFile) ||
          (activeObject && /\.svg$/i.test(activeObject.name)),
      ),
    [activeObject, currentSource, workingFile],
  );

  const draftKey = useMemo(() => {
    if (activeObject) return makeImageEditorDraftKey(projectId, activeObject.id);
    if (workingFile) return makeStandaloneImageEditorDraftKey(projectId);
    return null;
  }, [activeObject, projectId, workingFile]);

  const baseAssetId = activeObject?.workingImage.assetId ?? null;
  const standaloneFile = activeObject ? undefined : workingFile ?? undefined;

  useEffect(() => {
    if (draftKey) {
      imageEditorDraftStore.getState().ensureDraft(draftKey, baseAssetId, standaloneFile, isSvg);
    }
  }, [draftKey, baseAssetId, standaloneFile, isSvg]);

  const draft = useStore(imageEditorDraftStore, state =>
    draftKey ? state.drafts[draftKey] : undefined,
  );
  const adjustments = draft?.current ?? DEFAULT_ADJUSTMENTS_SNAPSHOT;
  const levels = normalizeImageEditLevels(adjustments.levels);
  const pastCount = draft?.past.length ?? 0;
  const futureCount = draft?.future.length ?? 0;
  const canLocalUndo = pastCount > 0;
  const canLocalRedo = futureCount > 0;
  const hasChanges = hasImageEditAdjustments(adjustments);

  const [activeTool, setActiveTool] = useState<ToolCategory>("adjust");
  const [brush, setBrush] = useState<Omit<ImageEditBrushStroke, "points">>({
    mode: "paint",
    color: "#e6442c",
    diameter: 0.02,
    opacity: 1,
    hardness: 1,
    shape: "round",
    tolerance: 24,
  });
  const [brushToolMode, setBrushToolMode] = useState<BrushCanvasTool>("paint");
  const [brushStraightLine, setBrushStraightLine] = useState(false);
  const [recentBrushColors, setRecentBrushColors] = useState<string[]>([
    "#e6442c",
    "#111111",
    "#ffffff",
    "#2563eb",
  ]);
  const [selectionDrawTool, setSelectionDrawTool] = useState<SelectionDrawTool>("none");
  const [selectionCombineOp, setSelectionCombineOp] = useState<SelectionCombineOp>("replace");
  const [selectionWandTolerance, setSelectionWandTolerance] = useState(24);
  const [selectionWandContiguous, setSelectionWandContiguous] = useState(true);
  const [cropAspectPreset, setCropAspectPreset] = useState<CropAspectPreset>("free");
  const [cropAspectLocked, setCropAspectLocked] = useState(false);
  const [cropAspectSwapped, setCropAspectSwapped] = useState(false);
  const [cropGridMode, setCropGridMode] = useState<CropGridMode>("thirds");
  const [cropUnit, setCropUnit] = useState<CropUnitMode>("percent");
  const [previewCroppedInGeometry, setPreviewCroppedInGeometry] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [zoomMode, setZoomMode] = useState<"fit" | "custom">("fit");
  const [zoomScale, setZoomScale] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [bitmapLongEdge, setBitmapLongEdge] = useState(1024);
  const [applying, setApplying] = useState(false);
  const [creatingCopy, setCreatingCopy] = useState(false);
  const [freezingSelection, setFreezingSelection] = useState(false);
  const selection = adjustments.selection;
  const selectionKey = selection ? JSON.stringify(selection) : null;
  const selectionUnavailable = tr("image_editor_selection_unavailable");
  const selectionMatchesSource = !selection || Boolean(activeObject &&
    selection.sourceAssetId === activeObject.workingImage.assetId &&
    selection.sourceRevision === activeObject.workingImage.revision);
  const [selectionState, setSelectionState] = useState<{
    key: string; mask: ImageEditSelectionMask | null; error: string | null;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingConfirmApply, setPendingConfirmApply] = useState<{
    targetObjectId: string | null;
    adjustments: ImageEditAdjustments;
    reasons: string[];
    affectedDetails: string[];
  } | null>(null);
  const [decodedState, setDecodedState] = useState<{
    file: File;
    fullResolution: boolean;
    bitmap: DecodedRgbaBitmap | null;
    error: string | null;
  } | null>(null);
  const [fallbackBlobUrl, setFallbackBlobUrl] = useState<{ file: File; url: string } | null>(null);
  const [svgSourceState, setSvgSourceState] = useState<{
    file: File;
    text: string;
    dims: { width: number; height: number };
    error: string | null;
  } | null>(null);
  const [svgPreviewUrlState, setSvgPreviewUrlState] = useState<{ key: string; url: string } | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gestureBaselineRef = useRef<{ key: string; baseline: ImageEditAdjustments } | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);

  // Fallback object URL for fast SVG preview or environments without full Canvas decode
  useEffect(() => {
    if (!workingFile) return;
    const url = URL.createObjectURL(workingFile);
    const timer = setTimeout(() => setFallbackBlobUrl({ file: workingFile, url }), 0);
    return () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    };
  }, [workingFile]);

  // Scoped preview uses the same working-pixel centers as the applied PNG.
  const fullResolution = Boolean(selection);
  useEffect(() => {
    if (!workingFile || isSvg) return;
    let cancelled = false;
    const pending = fullResolution ? decodeScopedImageFileToRgba(workingFile) : decodeImageFileToRgba(workingFile, 1280);
    void pending
      .then(bitmap => {
        if (!cancelled) {
          setDecodedState({ file: workingFile, fullResolution, bitmap, error: null });
        }
      })
      .catch(error => {
        if (!cancelled) {
          setDecodedState({
            file: workingFile,
            fullResolution,
            bitmap: null,
            error: error instanceof Error ? error.message : copy.decodeFailed,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workingFile, isSvg, copy.decodeFailed, fullResolution]);

  useEffect(() => {
    if (!selection || !selectionKey || !selectionMatchesSource || isSvg) return;
    let cancelled = false;
    void workspace.readImageEditSelectionMask(selection).then(mask => {
      if (mask.width !== selection.width || mask.height !== selection.height) {
        throw new Error(selectionUnavailable);
      }
      if (!cancelled) setSelectionState({ key: selectionKey, mask, error: null });
    }).catch(() => {
      if (!cancelled) setSelectionState({ key: selectionKey, mask: null,
        error: selectionUnavailable });
    });
    return () => { cancelled = true; };
    // Selection identity is serialized so slider changes do not reload the asset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey, selectionMatchesSource, isSvg, workspace, selectionUnavailable]);

  const selectionMask = selectionState?.key === selectionKey ? selectionState?.mask : null;
  const selectionError = !selectionMatchesSource ? tr("image_editor_selection_stale") :
    selection && selectionState?.key === selectionKey ? selectionState.error : null;
  const selectionBlocked = Boolean(selection && (!selectionMask || selectionError));
  const selectionHasGeometry = Boolean(selection && (adjustments.rotationDeg !== 0 ||
    adjustments.flipHorizontal || adjustments.flipVertical || adjustments.crop));

  const decodedBitmap =
    workingFile && !isSvg && decodedState?.file === workingFile &&
      decodedState.fullResolution === fullResolution ? decodedState.bitmap : null;
  const decodeError =
    workingFile && !isSvg && decodedState?.file === workingFile ? decodedState.error : null;

  // Load raw SVG text & intrinsic dimensions for native vector geometry preview/editing.
  useEffect(() => {
    if (!workingFile || !isSvg) return;
    let cancelled = false;
    void workingFile.text()
      .then(text => {
        if (!cancelled) {
          setSvgSourceState({
            file: workingFile,
            text,
            dims: parseSvgIntrinsicDimensions(text),
            error: null,
          });
        }
      })
      .catch(error => {
        if (!cancelled) {
          setSvgSourceState({
            file: workingFile,
            text: "",
            dims: { width: currentSource?.width ?? 100, height: currentSource?.height ?? 100 },
            error: error instanceof Error ? error.message : copy.decodeFailed,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workingFile, isSvg, currentSource?.width, currentSource?.height, copy.decodeFailed]);

  const svgSourceText = workingFile && isSvg && svgSourceState?.file === workingFile ? svgSourceState.text : null;
  const svgWorkingDims = workingFile && isSvg && svgSourceState?.file === workingFile ? svgSourceState.dims : null;

  const isInteractiveCropActive = Boolean(
    activeView === "pixel" &&
      activeTool === "geometry" &&
      selectionDrawTool === "none" &&
      !compareMode &&
      !previewCroppedInGeometry &&
      (isSvg ? Boolean(svgWorkingDims || currentSource) : Boolean(decodedBitmap)),
  );

  const svgPreview = useMemo(() => {
    if (!isSvg || !svgSourceText) return { text: null, key: null, error: null };
    const renderAdj = isInteractiveCropActive
      ? {
          rotationDeg: adjustments.rotationDeg,
          flipHorizontal: adjustments.flipHorizontal,
          flipVertical: adjustments.flipVertical,
          crop: null,
        }
      : {
          rotationDeg: adjustments.rotationDeg,
          flipHorizontal: adjustments.flipHorizontal,
          flipVertical: adjustments.flipVertical,
          crop: adjustments.crop,
        };
    if (
      renderAdj.rotationDeg === 0 &&
      !renderAdj.flipHorizontal &&
      !renderAdj.flipVertical &&
      !renderAdj.crop
    ) {
      return { text: null, key: null, error: null };
    }
    try {
      const transformed = transformSvgGeometry(svgSourceText, renderAdj);
      const key = `${baseAssetId ?? workingFile?.name ?? "svg"}:${renderAdj.rotationDeg}:${renderAdj.flipHorizontal ? 1 : 0}:${renderAdj.flipVertical ? 1 : 0}:${renderAdj.crop ? JSON.stringify(renderAdj.crop) : "full"}`;
      return { text: transformed.svgText, key, error: null };
    } catch (error) {
      return { text: null, key: null, error: error instanceof Error ? error.message : copy.decodeFailed };
    }
  }, [isSvg, svgSourceText, isInteractiveCropActive, adjustments.rotationDeg, adjustments.flipHorizontal, adjustments.flipVertical, adjustments.crop, baseAssetId, workingFile?.name, copy.decodeFailed]);

  useEffect(() => {
    if (!svgPreview.text || !svgPreview.key) return;
    const blob = new Blob([svgPreview.text], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const key = svgPreview.key;
    const timer = setTimeout(() => setSvgPreviewUrlState({ key, url }), 0);
    return () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    };
  }, [svgPreview.text, svgPreview.key]);

  const activeSvgPreviewUrl =
    svgPreview.key && svgPreviewUrlState?.key === svgPreview.key
      ? svgPreviewUrlState.url
      : null;

  const preview = useMemo(() => {
    if (!decodedBitmap || selectionBlocked) return { result: null, error: null };
    if (selectionHasGeometry) return { result: null, error: tr("image_editor_selection_geometry") };
    const renderAdjustments = isInteractiveCropActive
      ? { ...adjustments, crop: null }
      : adjustments;
    try { return { result: applyImageAdjustmentsToRgba(
      decodedBitmap.data,
      decodedBitmap.width,
      decodedBitmap.height,
      renderAdjustments,
      selection ? selectionMask ?? undefined : undefined,
    ), error: null }; } catch { return { result: null,
      error: tr("image_editor_selection_unavailable") }; }
  }, [decodedBitmap, adjustments, isInteractiveCropActive, selectionBlocked, selectionHasGeometry, selection, selectionMask, tr]);
  const previewResult = preview.result;

  useEffect(() => {
    if (activeView !== "pixel") return;
    paintRgbaOnCanvas(previewCanvasRef.current, previewResult);
    if (compareMode) {
      paintRgbaOnCanvas(originalCanvasRef.current, decodedBitmap);
    }
  }, [activeView, compareMode, decodedBitmap, previewResult]);

  const flushPendingGesture = useCallback(() => {
    const pending = gestureBaselineRef.current;
    if (!pending || !draftKey || pending.key !== draftKey) {
      gestureBaselineRef.current = null;
      return;
    }
    gestureBaselineRef.current = null;
    const current = imageEditorDraftStore.getState().drafts[draftKey]?.current ?? adjustments;
    imageEditorDraftStore.getState().commitAdjustment(draftKey, current, pending.baseline, baseAssetId);
  }, [adjustments, baseAssetId, draftKey]);

  const commitDiscreteChange = useCallback(
    (updater: (prev: ImageEditAdjustments) => ImageEditAdjustments) => {
      if (!draftKey) return;
      flushPendingGesture();
      const current = imageEditorDraftStore.getState().drafts[draftKey]?.current ?? createDefaultImageEditAdjustments();
      const next = updater(current);
      if (isSvg && (hasToneOrColorAdjustments(next) || next.selection)) return;
      imageEditorDraftStore.getState().commitAdjustment(draftKey, next, current, baseAssetId);
      setErrorMessage(null);
      setStatusMessage(null);
    },
    [baseAssetId, draftKey, flushPendingGesture, isSvg],
  );

  const handleFreezeSelection = async () => {
    if (!activeObject || !draftKey || isSvg) return;
    flushPendingGesture();
    const target = activeObject;
    const key = draftKey;
    setFreezingSelection(true);
    setErrorMessage(null);
    try {
      const frozen = await workspace.freezeImageEditSelection(target.id);
      const state = workspace.project.getState();
      const currentObject = state.document.objects.find(item => item.id === target.id);
      if (state.selectedObjectId !== target.id || !currentObject ||
        currentObject.workingImage.assetId !== target.workingImage.assetId ||
        currentObject.workingImage.revision !== target.workingImage.revision) return;
      if (!frozen) {
        setErrorMessage(workspace.ui.getState().error ?? selectionUnavailable);
        return;
      }
      const current = imageEditorDraftStore.getState().drafts[key]?.current;
      if (!current) return;
      imageEditorDraftStore.getState().commitAdjustment(key,
        { ...current, selection: frozen }, current, target.workingImage.assetId);
      setStatusMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : selectionUnavailable);
    } finally {
      setFreezingSelection(false);
    }
  };

  const handleCommitDirectSelection = useCallback(
    async (incoming: ImageEditSelectionMask) => {
      if (!activeObject || !draftKey || isSvg) return;
      flushPendingGesture();
      const combined = combineSelectionMasks(selectionMask, incoming, selectionCombineOp);
      if (!combined) {
        commitDiscreteChange(prev => ({ ...prev, selection: undefined }));
        return;
      }
      setFreezingSelection(true);
      setErrorMessage(null);
      try {
        const stored = await workspace.storeImageEditSelectionMask(activeObject.id, combined);
        if (!stored) {
          setErrorMessage(workspace.ui.getState().error ?? selectionUnavailable);
          return;
        }
        commitDiscreteChange(prev => ({ ...prev, selection: stored }));
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : selectionUnavailable);
      } finally {
        setFreezingSelection(false);
      }
    },
    [
      activeObject,
      commitDiscreteChange,
      draftKey,
      flushPendingGesture,
      isSvg,
      selectionCombineOp,
      selectionMask,
      selectionUnavailable,
      workspace,
    ],
  );

  const handleInvertSelection = useCallback(async () => {
    if (!activeObject || !draftKey || isSvg || !selectionMask) return;
    flushPendingGesture();
    const inverted = invertSelectionMask(selectionMask);
    if (!inverted) {
      commitDiscreteChange(prev => ({ ...prev, selection: undefined }));
      return;
    }
    setFreezingSelection(true);
    setErrorMessage(null);
    try {
      const stored = await workspace.storeImageEditSelectionMask(activeObject.id, inverted);
      if (!stored) {
        setErrorMessage(workspace.ui.getState().error ?? selectionUnavailable);
        return;
      }
      commitDiscreteChange(prev => ({ ...prev, selection: stored }));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : selectionUnavailable);
    } finally {
      setFreezingSelection(false);
    }
  }, [
    activeObject,
    commitDiscreteChange,
    draftKey,
    flushPendingGesture,
    isSvg,
    selectionMask,
    selectionUnavailable,
    workspace,
  ]);

  const rememberBrushColor = useCallback((hex: string) => {
    const normalized = hex.toLowerCase();
    setRecentBrushColors(prev => [normalized, ...prev.filter(c => c !== normalized)].slice(0, 8));
  }, []);

  const handlePickBrushColor = useCallback(
    (xNorm: number, yNorm: number) => {
      const source = previewResult ?? decodedBitmap;
      if (!source) return;
      const px = Math.min(source.width - 1, Math.max(0, Math.floor(xNorm * source.width)));
      const py = Math.min(source.height - 1, Math.max(0, Math.floor(yNorm * source.height)));
      const idx = (py * source.width + px) * 4;
      const toHex = (n: number) => n.toString(16).padStart(2, "0");
      const hex = `#${toHex(source.data[idx])}${toHex(source.data[idx + 1])}${toHex(source.data[idx + 2])}`;
      setBrush(prev => ({ ...prev, color: hex }));
      rememberBrushColor(hex);
      if (brushToolMode === "eyedropper") {
        setBrushToolMode("paint");
        setBrush(prev => ({ ...prev, mode: "paint", color: hex }));
      }
    },
    [brushToolMode, decodedBitmap, previewResult, rememberBrushColor],
  );

  const handleSliderPreview = useCallback(
    (field: keyof ImageEditAdjustments, value: number | ImageEditLevels | ImageEditCurves | undefined) => {
      if (!draftKey || isSvg) return;
      if (!gestureBaselineRef.current || gestureBaselineRef.current.key !== draftKey) {
        const baseline =
          imageEditorDraftStore.getState().drafts[draftKey]?.current ??
          createDefaultImageEditAdjustments();
        gestureBaselineRef.current = {
          key: draftKey,
          baseline: cloneImageEditAdjustments(baseline),
        };
      }
      const current =
        imageEditorDraftStore.getState().drafts[draftKey]?.current ??
        createDefaultImageEditAdjustments();
      imageEditorDraftStore.getState().previewAdjustment(
        draftKey,
        { ...current, [field]: value },
        baseAssetId,
      );
      setErrorMessage(null);
      setStatusMessage(null);
    },
    [baseAssetId, draftKey, isSvg],
  );

  const handleSliderDirectCommit = useCallback(
    (field: keyof ImageEditAdjustments, value: number) => {
      commitDiscreteChange(prev => ({ ...prev, [field]: value }));
    },
    [commitDiscreteChange],
  );

  const nextLevels = (field: keyof ImageEditLevels, value: number) => {
    const normalized = normalizeImageEditLevels({ ...levels, [field]: value });
    return (Object.keys(DEFAULT_IMAGE_EDIT_LEVELS) as Array<keyof ImageEditLevels>).every(
      key => normalized[key] === DEFAULT_IMAGE_EDIT_LEVELS[key],
    ) ? undefined : normalized;
  };

  const handleLocalUndo = useCallback(() => {
    if (!draftKey) return;
    flushPendingGesture();
    imageEditorDraftStore.getState().undo(draftKey);
    setErrorMessage(null);
    setStatusMessage(null);
  }, [draftKey, flushPendingGesture]);

  const handleLocalRedo = useCallback(() => {
    if (!draftKey) return;
    flushPendingGesture();
    imageEditorDraftStore.getState().redo(draftKey);
    setErrorMessage(null);
    setStatusMessage(null);
  }, [draftKey, flushPendingGesture]);

  const handleResetAll = useCallback(() => {
    if (!draftKey) return;
    flushPendingGesture();
    imageEditorDraftStore.getState().resetAll(draftKey);
    setErrorMessage(null);
    setStatusMessage(null);
  }, [draftKey, flushPendingGesture]);

  const handleDiscardDraft = useCallback(() => {
    if (!draftKey) return;
    gestureBaselineRef.current = null;
    imageEditorDraftStore.getState().discardDraft(draftKey, baseAssetId);
    setErrorMessage(null);
    setStatusMessage(null);
  }, [baseAssetId, draftKey]);

  // Isolate Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z to Image Editor local history only (never workspace.undo),
  // and isolate modal keyboard interaction (Escape closes modal; undo/redo ignored while open).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (pendingConfirmApply) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setPendingConfirmApply(null);
        }
        return;
      }
      if (event.key === "Escape" && selectionDrawTool !== "none") {
        setSelectionDrawTool("none");
        return;
      }
      const target = event.target;
      const isTextInput =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement && target.type !== "range") ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (!event.ctrlKey && !event.metaKey && !isTextInput && activeView === "pixel" && activeTool === "brush") {
        if (event.key === "[") {
          event.preventDefault();
          setBrush(prev => ({ ...prev, diameter: Math.max(0.002, Number((prev.diameter - 0.005).toFixed(3))) }));
          return;
        }
        if (event.key === "]") {
          event.preventDefault();
          setBrush(prev => ({ ...prev, diameter: Math.min(0.2, Number((prev.diameter + 0.005).toFixed(3))) }));
          return;
        }
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        event.stopPropagation();
        if (workspace.ui.getState().busy) return;
        if (event.shiftKey) {
          void workspace.saveAs();
        } else {
          void workspace.save();
        }
        return;
      }
      if (isTextInput) {
        return;
      }
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (activeView === "pixel") {
          handleLocalUndo();
        } else if (activeView === "color2d") {
          const converter = useConverterStore.getState();
          if (converter.canUndoAdjustments()) {
            void converter.undoColorRemap();
          }
        } else if (activeView === "vectorizer") {
          if (!workspace.ui.getState().busy && workspace.project.getState().past.length > 0) {
            void workspace.undo();
          }
        }
      } else if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        event.stopPropagation();
        if (activeView === "pixel") {
          handleLocalRedo();
        } else if (activeView === "color2d") {
          const converter = useConverterStore.getState();
          if (converter.canRedoAdjustments()) {
            void converter.redoColorRemap();
          }
        } else if (activeView === "vectorizer") {
          if (!workspace.ui.getState().busy && workspace.project.getState().future.length > 0) {
            void workspace.redo();
          }
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [handleLocalUndo, handleLocalRedo, pendingConfirmApply, selectionDrawTool, activeView, activeTool, workspace]);

  const handleObjectSwitch = async (nextObjectId: string) => {
    if (!nextObjectId) return;
    flushPendingGesture();
    setPendingConfirmApply(null);
    setFallbackObjectId(nextObjectId);
    setErrorMessage(null);
    setStatusMessage(null);
    setPanOffset({ x: 0, y: 0 });
    if (nextObjectId === activeObject?.id || !await workspace.activate(nextObjectId)) return;
    const state = workspace.project.getState();
    const target = state.document.objects.find((object) => object.id === nextObjectId);
    if (state.document.id === projectId && state.selectedObjectId === nextObjectId && target &&
        workspace.assets.has(target.workingImage.assetId)) {
      imageEditorDraftStore.getState().ensureDraft(
        makeImageEditorDraftKey(projectId, nextObjectId), target.workingImage.assetId, undefined,
        isSvgImageFile(workspace.assets.get(target.workingImage.assetId)), true,
      );
    }
  };

  const isActiveInConverter = Boolean(
    (activeObject && workspace.bridge.activeObjectId === activeObject.id) ||
      (!activeObject && workingFile !== null),
  );
  const activeColorEditCount = activeObject?.colorEdits.length ?? 0;
  const persistedRecipeOverrideCount =
    activeObject?.converterSettings?.features.color_ops.recipe_overrides?.length ?? 0;
  const activeRecipeOverrideCount = isActiveInConverter
    ? recipeOverridesCount > 0
      ? recipeOverridesCount
      : converterSessionId === null && pendingEditorProject !== null
        ? persistedRecipeOverrideCount
        : 0
    : persistedRecipeOverrideCount;
  const activeRegionReplacementCount = isActiveInConverter ? regionReplacementCount : 0;
  const activeSelectionPixelCount = isActiveInConverter ? selectedPixelCount : 0;
  const hasPersistedCheckpoint = Boolean(
    activeObject?.editorCheckpointAssetId ||
      (isActiveInConverter && pendingEditorProject !== null),
  );
  const hasLocalEdits = Boolean(
    hasPersistedCheckpoint ||
      activeColorEditCount > 0 ||
      activeRecipeOverrideCount > 0 ||
      activeRegionReplacementCount > 0 ||
      activeSelectionPixelCount > 0,
  );

  const formatApplyStatusMessage = useCallback(
    (appliedResult: ApplyImageEditResult): string => {
      const { migration } = appliedResult;
      if (migration.clearedLocalEdits) {
        return tr("image_editor_apply_cleared_local_edits");
      }
      if (migration.impact === "migrate") {
        const retained = migration.retainedRecipeOverrides + migration.migratedColorEdits;
        const clipped = migration.clippedRecipeOverrides + migration.clippedColorEdits;
        const pruned = migration.prunedRecipeOverrides + migration.prunedColorEdits;
        if (!migration.hasSurvivingEdits && (pruned > 0 || migration.hadLocalEdits)) {
          return tr("image_editor_apply_migrated_all_pruned").replace(
            "{pruned}",
            String(Math.max(1, pruned)),
          );
        }
        if (retained + clipped + pruned > 0) {
          return tr("image_editor_apply_migrated_counts")
            .replace("{retained}", String(retained))
            .replace("{clipped}", String(clipped))
            .replace("{pruned}", String(pruned));
        }
        return tr("image_editor_apply_migrated_simple");
      }
      return copy.applySuccess;
    },
    [copy.applySuccess, tr],
  );

  const executeApply = async (
    targetObjectId: string | null,
    appliedAdjustments: ImageEditAdjustments,
    unmappablePolicy: "reject" | "clear",
  ) => {
    if (!workingFile || !draftKey) return;
    if (isSvg && (hasToneOrColorAdjustments(appliedAdjustments) || appliedAdjustments.selection)) return;
    setApplying(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      let resolvedTargetId = targetObjectId;
      if (!resolvedTargetId) {
        resolvedTargetId = await workspace.adoptCurrentEditor();
        if (!resolvedTargetId) {
          throw new Error(workspace.ui.getState().error ?? copy.applyFailed);
        }
      }
      const appliedResult = await workspace.applyImageEdit(resolvedTargetId, {
        adjustments: appliedAdjustments,
        unmappablePolicy,
      });
      if (!appliedResult) {
        throw new Error(workspace.ui.getState().error ?? copy.applyFailed);
      }
      imageEditorDraftStore
        .getState()
        .markApplied(draftKey, appliedResult.workingAssetId);
      const objectDraftKey = makeImageEditorDraftKey(projectId, appliedResult.objectId);
      if (objectDraftKey !== draftKey) {
        imageEditorDraftStore
          .getState()
          .markApplied(objectDraftKey, appliedResult.workingAssetId);
      }
      setStatusMessage(formatApplyStatusMessage(appliedResult));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : copy.applyFailed);
    } finally {
      setApplying(false);
    }
  };

  const handleApplyToObject = async () => {
    if (!workingFile || !draftKey) return;
    flushPendingGesture();
    const targetObjectId = activeObject?.id ?? null;
    const appliedAdjustments = cloneImageEditAdjustments(
      imageEditorDraftStore.getState().drafts[draftKey]?.current ?? adjustments,
    );
    if (!hasImageEditAdjustments({ ...appliedAdjustments, selection: undefined })) return;
    if (isSvg && (hasToneOrColorAdjustments(appliedAdjustments) || appliedAdjustments.selection)) return;
    if (appliedAdjustments.selection) {
      if (selectionBlocked || !previewResult) return;
      if (appliedAdjustments.rotationDeg !== 0 || appliedAdjustments.flipHorizontal ||
        appliedAdjustments.flipVertical || appliedAdjustments.crop) {
        setErrorMessage(tr("image_editor_selection_geometry"));
        return;
      }
      await executeApply(targetObjectId, appliedAdjustments, "reject");
      return;
    }
    const impact = isSvg
      ? (hasLocalEdits ? "confirm-clear" : "none")
      : classifyImageEditMaskImpact(appliedAdjustments, hasLocalEdits);
    if (impact === "confirm-clear") {
      const reasons: string[] = [];
      if (hasToneOrColorAdjustments({ ...appliedAdjustments, brushStrokes: undefined })) {
        reasons.push(tr("image_editor_unmappable_reason_tone_color"));
      }
      if (appliedAdjustments.brushStrokes) reasons.push(t("image_editor_brush_title"));
      if (appliedAdjustments.flipHorizontal || appliedAdjustments.flipVertical) {
        reasons.push(tr("image_editor_unmappable_reason_flip"));
      }
      const affectedDetails: string[] = [];
      if (activeRecipeOverrideCount > 0) {
        affectedDetails.push(
          tr("image_editor_unmappable_count_recipes").replace(
            "{count}",
            String(activeRecipeOverrideCount),
          ),
        );
      }
      if (activeRegionReplacementCount > 0) {
        affectedDetails.push(
          tr("image_editor_unmappable_count_regions").replace(
            "{count}",
            String(activeRegionReplacementCount),
          ),
        );
      }
      if (activeColorEditCount > 0) {
        affectedDetails.push(
          tr("image_editor_unmappable_count_masks").replace(
            "{count}",
            String(activeColorEditCount),
          ),
        );
      }
      if (activeSelectionPixelCount > 0) {
        affectedDetails.push(tr("image_editor_unmappable_count_selection"));
      }
      if (affectedDetails.length === 0 && hasPersistedCheckpoint) {
        affectedDetails.push(tr("image_editor_unmappable_count_checkpoint"));
      }
      setPendingConfirmApply({
        targetObjectId,
        adjustments: appliedAdjustments,
        reasons,
        affectedDetails,
      });
      return;
    }
    await executeApply(targetObjectId, appliedAdjustments, "reject");
  };

  const handleConfirmClearAndApply = async () => {
    const pending = pendingConfirmApply;
    if (!pending) return;
    setPendingConfirmApply(null);
    await executeApply(pending.targetObjectId, pending.adjustments, "clear");
  };

  const handleCreateBitmapCopy = async () => {
    if (!workingFile || !isSvg) return;
    const initial = workspace.project.getState();
    const sourceRevision = activeObject?.workingImage.revision;
    const sourceAssetId = activeObject?.workingImage.assetId;
    setCreatingCopy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const bitmapFile = await rasterizeSvgToPngFile(workingFile, bitmapLongEdge);
      const current = workspace.project.getState();
      const source = current.document.objects.find(object => object.id === activeObject?.id);
      const sameSource = activeObject
        ? source?.workingImage.revision === sourceRevision && source?.workingImage.assetId === sourceAssetId
        : useConverterStore.getState().imageFile === workingFile;
      if (current.projectEpoch !== initial.projectEpoch ||
          current.selectedObjectId !== initial.selectedObjectId ||
          !sameSource) {
        return;
      }
      const imported = await workspace.importFiles([bitmapFile]);
      if (!imported) {
        throw new Error(workspace.ui.getState().error ?? copy.bitmapCopyFailed);
      }
      setStatusMessage(copy.bitmapCopyCreated);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : copy.bitmapCopyFailed);
    } finally {
      setCreatingCopy(false);
    }
  };

  const handleRotate = (deltaDeg: 90 | 180 | 270) => {
    commitDiscreteChange(prev => ({
      ...prev,
      rotationDeg: (((prev.rotationDeg + deltaDeg) % 360) as ImageEditRotationDeg),
    }));
  };

  const sourceDims = useMemo(() => {
    if (decodedBitmap) return { width: decodedBitmap.width, height: decodedBitmap.height };
    if (svgWorkingDims) return svgWorkingDims;
    if (currentSource) return { width: currentSource.width, height: currentSource.height };
    return null;
  }, [decodedBitmap, svgWorkingDims, currentSource]);

  const geomDims = useMemo(() => {
    if (!sourceDims) return null;
    const swapped = adjustments.rotationDeg === 90 || adjustments.rotationDeg === 270;
    return {
      width: swapped ? sourceDims.height : sourceDims.width,
      height: swapped ? sourceDims.width : sourceDims.height,
    };
  }, [sourceDims, adjustments.rotationDeg]);

  const handleCropPreview = useCallback(
    (nextCrop: ImageEditCropRect | null) => {
      if (!draftKey) return;
      if (!gestureBaselineRef.current || gestureBaselineRef.current.key !== draftKey) {
        const baseline =
          imageEditorDraftStore.getState().drafts[draftKey]?.current ??
          createDefaultImageEditAdjustments();
        gestureBaselineRef.current = {
          key: draftKey,
          baseline: cloneImageEditAdjustments(baseline),
        };
      }
      const current =
        imageEditorDraftStore.getState().drafts[draftKey]?.current ??
        createDefaultImageEditAdjustments();
      imageEditorDraftStore.getState().previewAdjustment(
        draftKey,
        { ...current, crop: nextCrop },
        baseAssetId,
      );
      setErrorMessage(null);
      setStatusMessage(null);
    },
    [baseAssetId, draftKey],
  );

  const resolvePresetRatio = useCallback(
    (preset: CropAspectPreset, swapped: boolean): number | null => {
      let baseRatio: number | null = null;
      if (preset === "free") return null;
      if (preset === "original") {
        const w = geomDims?.width ?? 1;
        const h = geomDims?.height ?? 1;
        baseRatio = w / Math.max(1, h);
      } else if (preset === "1:1") baseRatio = 1;
      else if (preset === "4:3") baseRatio = 4 / 3;
      else if (preset === "3:2") baseRatio = 3 / 2;
      else if (preset === "16:9") baseRatio = 16 / 9;
      else if (preset === "9:16") baseRatio = 9 / 16;
      if (baseRatio === null) return null;
      return swapped && baseRatio !== 1 ? 1 / baseRatio : baseRatio;
    },
    [geomDims],
  );

  const lockedAspectRatio = useMemo(() => {
    if (!cropAspectLocked) return null;
    const presetRatio = resolvePresetRatio(cropAspectPreset, cropAspectSwapped);
    if (presetRatio !== null) return presetRatio;
    const rect = adjustments.crop ?? { x: 0, y: 0, width: 1, height: 1 };
    const gw = geomDims?.width ?? 1;
    const gh = geomDims?.height ?? 1;
    return (rect.width * gw) / Math.max(1, rect.height * gh);
  }, [adjustments.crop, cropAspectLocked, cropAspectPreset, cropAspectSwapped, geomDims, resolvePresetRatio]);

  const handleCropField = (field: keyof ImageEditCropRect, rawValue: number) => {
    if (!Number.isFinite(rawValue)) return;
    const gw = geomDims?.width ?? 100;
    const gh = geomDims?.height ?? 100;
    const normValue =
      cropUnit === "px"
        ? field === "x" || field === "width"
          ? Math.min(1, Math.max(0, rawValue / Math.max(1, gw)))
          : Math.min(1, Math.max(0, rawValue / Math.max(1, gh)))
        : Math.min(1, Math.max(0, rawValue / 100));

    commitDiscreteChange(prev => {
      const base = prev.crop ?? { x: 0, y: 0, width: 1, height: 1 };
      const updated: ImageEditCropRect = { ...base, [field]: normValue };
      return { ...prev, crop: normalizeCropRect(updated) };
    });
  };

  const applyRatioToCrop = (ratio: number | null) => {
    if (ratio === null) {
      commitDiscreteChange(prev => ({ ...prev, crop: null }));
      return;
    }
    const imgW = geomDims?.width ?? 1;
    const imgH = geomDims?.height ?? 1;
    const imgRatio = imgW / Math.max(1, imgH);
    let normW = 1;
    let normH = 1;
    if (imgRatio > ratio) {
      normW = ratio / imgRatio;
    } else {
      normH = imgRatio / ratio;
    }
    const crop = normalizeCropRect({
      x: (1 - normW) / 2,
      y: (1 - normH) / 2,
      width: normW,
      height: normH,
    });
    commitDiscreteChange(prev => ({ ...prev, crop }));
  };

  const handleSelectCropPreset = (preset: CropAspectPreset) => {
    setCropAspectPreset(preset);
    setCropAspectSwapped(false);
    if (preset === "free") {
      setCropAspectLocked(false);
      return;
    }
    setCropAspectLocked(true);
    applyRatioToCrop(resolvePresetRatio(preset, false));
  };

  const handleSwapCropAspect = () => {
    const nextSwapped = !cropAspectSwapped;
    setCropAspectSwapped(nextSwapped);
    const ratio = resolvePresetRatio(cropAspectPreset, nextSwapped);
    if (ratio !== null) {
      setCropAspectLocked(true);
      applyRatioToCrop(ratio);
      return;
    }
    const rect = adjustments.crop ?? { x: 0, y: 0, width: 1, height: 1 };
    const gw = geomDims?.width ?? 1;
    const gh = geomDims?.height ?? 1;
    const currentRatio = (rect.width * gw) / Math.max(1, rect.height * gh);
    applyRatioToCrop(1 / Math.max(0.05, currentRatio));
  };

  const handleCenterCrop = () => {
    commitDiscreteChange(prev => {
      if (!prev.crop) return prev;
      return {
        ...prev,
        crop: normalizeCropRect({
          ...prev.crop,
          x: (1 - prev.crop.width) / 2,
          y: (1 - prev.crop.height) / 2,
        }),
      };
    });
  };

  const outputDims = useMemo(() => {
    if (!sourceDims) return null;
    return resolveOutputDimensions(sourceDims.width, sourceDims.height, adjustments);
  }, [sourceDims, adjustments]);

  const controlsBusy = workspaceBusy || applying || creatingCopy || freezingSelection;
  const geometryControlsDisabled = !workingFile || controlsBusy;
  const pixelControlsDisabled = !workingFile || isSvg || controlsBusy;
  const brushCount = adjustments.brushStrokes?.length ?? 0;
  const brushHasGeometry = Boolean(adjustments.crop || adjustments.rotationDeg ||
    adjustments.flipHorizontal || adjustments.flipVertical);
  const canDrawBrush = !pixelControlsDisabled && !selectionBlocked && !brushHasGeometry &&
    brushCount < MAX_BRUSH_STROKES && Boolean(decodedBitmap);
  const canApply = hasImageEditAdjustments({ ...adjustments, selection: undefined }) &&
    (isSvg
      ? !hasToneOrColorAdjustments(adjustments) && !svgPreview.error
      : !selectionBlocked && !preview.error && (!selection || Boolean(previewResult)));
  const currentBlobUrl = fallbackBlobUrl?.file === workingFile ? fallbackBlobUrl.url : null;
  const cropRect = adjustments.crop ?? { x: 0, y: 0, width: 1, height: 1 };

  const commitStroke = (stroke: ImageEditBrushStroke) => {
    if (!canDrawBrush || !decodedBitmap) return;
    if (stroke.mode === "paint" || stroke.mode === "fill") {
      rememberBrushColor(stroke.color);
    }
    const { width, height } = decodedBitmap;
    const painted = decodedBitmap.data.slice();
    for (const previous of adjustments.brushStrokes ?? []) {
      applyBrushStroke(painted, width, height, previous, selectionMask ?? undefined);
    }
    if (!applyBrushStroke(painted, width, height, stroke, selectionMask ?? undefined)) return;
    commitDiscreteChange(prev => ({ ...prev, brushStrokes: [...(prev.brushStrokes ?? []), stroke] }));
  };

  const adjustZoom = (factor: number) => {
    setZoomMode("custom");
    setZoomScale(prev => Number(Math.min(4, Math.max(0.25, prev * factor)).toFixed(2)));
  };

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoomMode === "fit" || compareMode) return;
    panDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: panOffset.x,
      originY: panOffset.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag) return;
    setPanOffset({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panDragRef.current) return;
    panDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleImportInputChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length === 0) return;
      setErrorMessage(null);
      setStatusMessage(null);
      const ok = await workspace.importFiles(files);
      if (!ok) {
        setErrorMessage(workspace.ui.getState().error ?? copy.applyFailed);
      }
    },
    [copy.applyFailed, workspace],
  );

  const triggerImportDialog = useCallback(() => {
    importInputRef.current?.click();
  }, []);

  const handleRequestViewSwitch = useCallback(
    (nextView: ImageEditorViewMode) => {
      if (nextView === activeView) return;
      if (activeView === "pixel" && hasChanges) {
        setPendingViewSwitch(nextView);
        return;
      }
      setPendingViewSwitch(null);
      setActiveView(nextView);
    },
    [activeView, hasChanges, setActiveView],
  );

  const canvasTransformStyle =
    zoomMode === "fit"
      ? undefined
      : {
          transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomScale})`,
          transformOrigin: "center center",
        };

  return (
    <div
      className="studio-workspace"
      data-testid="image-editor-workspace"
      aria-label={copy.pageLabel}
    >
      <input
        ref={importInputRef}
        type="file"
        multiple
        accept="image/*,.svg"
        data-testid="image-editor-import-input"
        className="hidden"
        onChange={(event) => void handleImportInputChange(event)}
      />

      {/* Top Bar */}
      <header className="studio-project-toolbar flex-wrap gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <select
            aria-label={copy.objectSelectLabel}
            data-testid="image-editor-object-select"
            value={activeObject?.id ?? ""}
            disabled={controlsBusy || objects.length === 0}
            onChange={event => void handleObjectSwitch(event.target.value)}
            className={cx(
              workstationInputClass,
              "!min-h-8 !w-auto max-w-[200px] !rounded-lg !px-2.5 !py-1 !text-xs",
            )}
          >
            {objects.length === 0 ? (
              <option value="">{workingFile?.name ?? copy.noObjectsOption}</option>
            ) : (
              objects.map(obj => {
                const src = sources.find(item => item.id === obj.sourceId);
                const suffix = src?.kind === "svg" ? " (SVG)" : "";
                return (
                  <option key={obj.id} value={obj.id}>
                    {`${obj.name}${suffix}`}
                  </option>
                );
              })
            )}
          </select>

          <Button
            size="sm"
            variant="tonal"
            data-testid="image-editor-import-btn"
            leadingIcon={<PlusIcon className="size-3.5" />}
            disabled={controlsBusy}
            label={t("project_import_object")}
            onClick={triggerImportDialog}
          />
        </div>

        {/* MD3 Three-View Segmented Switcher + Lightweight Draft Popover */}
        <div className="relative">
          <div
            role="tablist"
            aria-label={copy.pageLabel}
            data-testid="image-editor-view-switcher"
            className="studio-view-switch"
          >
            {(
              [
                { id: "pixel", key: "image_editor_view_pixel" },
                { id: "color2d", key: "image_editor_view_color2d" },
                { id: "vectorizer", key: "image_editor_view_vectorizer" },
              ] as const
            ).map((viewItem) => {
              const selected = activeView === viewItem.id;
              return (
                <button
                  key={viewItem.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`image-editor-view-tab-${viewItem.id}`}
                  onClick={() => handleRequestViewSwitch(viewItem.id)}
                >
                  {selected && (
                    <motion.span
                      layoutId="image-editor-view-pill"
                      className="studio-view-switch-pill"
                      transition={{ type: "spring", stiffness: 560, damping: 38, mass: 0.55 }}
                    />
                  )}
                  {t(viewItem.key)}
                </button>
              );
            })}
          </div>

          {pendingViewSwitch && (
            <div
              role="dialog"
              aria-label={t("image_editor_draft_switch_title")}
              data-testid="image-editor-draft-switch-popover"
              className="absolute left-0 top-full z-40 mt-2 w-80 rounded-2xl border border-[var(--warning-text)] bg-[var(--studio-panel)] p-3 shadow-xl"
            >
              <div className="flex items-start gap-2 text-xs">
                <ExclamationTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--warning-text)]" />
                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-[var(--studio-text)]">
                    {t("image_editor_draft_switch_title")}
                  </span>
                  <span className="text-[11px] leading-relaxed text-[var(--studio-muted)]">
                    {t("image_editor_draft_switch_body")}
                  </span>
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap justify-end gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="draft-switch-cancel-btn"
                  label={t("cancel")}
                  onClick={() => setPendingViewSwitch(null)}
                />
                <Button
                  size="sm"
                  data-testid="draft-switch-continue-btn"
                  label={t("image_editor_draft_switch_continue")}
                  onClick={() => {
                    const target = pendingViewSwitch;
                    setPendingViewSwitch(null);
                    setActiveView(target);
                  }}
                />
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="draft-switch-apply-btn"
                  loading={applying}
                  label={t("image_editor_draft_switch_apply")}
                  onClick={() => {
                    const target = pendingViewSwitch;
                    setPendingViewSwitch(null);
                    void (async () => {
                      await handleApplyToObject();
                      setActiveView(target);
                    })();
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {activeView === "pixel" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              label={copy.localUndo}
              title={`${copy.localUndo} (Ctrl+Z)`}
              data-testid="image-editor-undo-btn"
              leadingIcon={<ArrowUturnLeftIcon className="size-4" />}
              disabled={!canLocalUndo || controlsBusy}
              onClick={handleLocalUndo}
            />
            <Button
              size="sm"
              label={copy.localRedo}
              title={`${copy.localRedo} (Ctrl+Y)`}
              data-testid="image-editor-redo-btn"
              leadingIcon={<ArrowUturnRightIcon className="size-4" />}
              disabled={!canLocalRedo || controlsBusy}
              onClick={handleLocalRedo}
            />
            <Button
              size="sm"
              variant="ghost"
              active={compareMode}
              label={copy.compareToggle}
              data-testid="image-editor-compare-btn"
              disabled={!workingFile}
              onClick={() => setCompareMode(prev => !prev)}
            />
            <Button
              size="sm"
              label={copy.resetAll}
              data-testid="image-editor-reset-btn"
              disabled={!hasChanges || geometryControlsDisabled}
              onClick={handleResetAll}
            />
            <Button
              size="sm"
              tone="danger"
              label={copy.discardDraft}
              data-testid="image-editor-discard-btn"
              leadingIcon={<TrashIcon className="size-3.5" />}
              disabled={(!hasChanges && !canLocalUndo && !canLocalRedo) || geometryControlsDisabled}
              onClick={handleDiscardDraft}
            />
          </div>
        )}

        <div className="ml-auto flex items-center gap-2">
          {activeView === "pixel" && (
            <Button
              size="sm"
              variant="primary"
              label={copy.applyToObject}
              data-testid="image-editor-apply-btn"
              loading={applying}
              leadingIcon={<CheckIcon className="size-4" />}
              disabled={!canApply || geometryControlsDisabled}
              onClick={() => void handleApplyToObject()}
            />
          )}
          <Button
            size="sm"
            label={copy.backToWorkbench}
            data-testid="image-editor-back-btn"
            disabled={applying || creatingCopy}
            onClick={() => {
              flushPendingGesture();
              onBack();
            }}
          />
        </div>
      </header>

      {/* Main Workspace Area: Persistent Left Project Image Preview Sidebar + Active View */}
      <div className="grid min-h-0 flex-1 grid-cols-[clamp(208px,18vw,256px)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-clip">
        <ImageEditorObjectSidebar
          projectId={projectId}
          objects={objects}
          sources={sources}
          activeObjectId={activeObject?.id ?? null}
          busy={controlsBusy}
          onSelectObject={(id) => void handleObjectSwitch(id)}
          onImportClick={triggerImportDialog}
        />

        <div className="flex min-h-0 min-w-0 flex-1 overflow-clip">
          {activeView === "color2d" ? (
            <ImageEditorColor2DView
              hasActiveObject={Boolean(activeObject || workingFile)}
              workingFile={workingFile}
              onImportClick={triggerImportDialog}
            />
          ) : activeView === "vectorizer" ? (
            <ImageEditorVectorizerView
              projectId={projectId}
              objectId={activeObject?.id ?? null}
              objectName={activeObject?.name ?? workingFile?.name ?? ""}
              workingAssetId={activeObject?.workingImage.assetId ?? null}
              workingFile={workingFile}
              isSvg={isSvg}
              hasLocalEdits={hasLocalEdits}
              hasUnappliedPixelDraft={hasChanges}
              onApplyPixelDraftFirst={handleApplyToObject}
              onImportClick={triggerImportDialog}
            />
          ) : (
            /* View 1: Pixel & Geometry Editor */
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(290px,26vw,354px)] grid-rows-[minmax(0,1fr)] overflow-clip">
              {/* Center Checkerboard Canvas */}
              <section className="flex min-h-0 min-w-0 flex-col overflow-clip bg-[var(--studio-canvas)]">
          {/* Canvas Sub-Toolbar */}
          <div className="flex flex-none items-center justify-between gap-2 border-b border-[var(--studio-line)] px-3 py-1.5 text-xs">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={copy.zoomOut}
                onClick={() => adjustZoom(0.8)}
                className="ghost-control rounded-md p-1"
              >
                <MagnifyingGlassMinusIcon className="size-4" />
              </button>
              <span className="min-w-12 text-center tabular-nums text-[var(--studio-muted)]">
                {zoomMode === "fit" ? copy.zoomFit : `${Math.round(zoomScale * 100)}%`}
              </span>
              <button
                type="button"
                aria-label={copy.zoomIn}
                onClick={() => adjustZoom(1.25)}
                className="ghost-control rounded-md p-1"
              >
                <MagnifyingGlassPlusIcon className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoomMode("fit");
                  setZoomScale(1);
                  setPanOffset({ x: 0, y: 0 });
                }}
                className={cx(
                  "ghost-control rounded-md px-2 py-0.5 text-xs",
                  zoomMode === "fit" && "bg-[var(--studio-selected)]",
                )}
              >
                {copy.zoomFit}
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoomMode("custom");
                  setZoomScale(1);
                  setPanOffset({ x: 0, y: 0 });
                }}
                className={cx(
                  "ghost-control rounded-md px-2 py-0.5 text-xs",
                  zoomMode === "custom" && zoomScale === 1 && "bg-[var(--studio-selected)]",
                )}
              >
                {copy.zoomActual}
              </button>
            </div>

            <div className="flex items-center gap-3 text-[var(--studio-muted)] tabular-nums">
              {sourceDims && (
                <span>
                  {outputDims &&
                  (outputDims.width !== sourceDims.width || outputDims.height !== sourceDims.height)
                    ? `${sourceDims.width}×${sourceDims.height} → ${outputDims.width}×${outputDims.height} px`
                    : `${sourceDims.width}×${sourceDims.height} px`}
                </span>
              )}
            </div>
          </div>

          {/* SVG Vector Boundary Protection Banner */}
          {workingFile && isSvg && (
            <div
              role="alert"
              data-testid="svg-vector-protection-banner"
              className="mx-3 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-panel)] p-3"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <ExclamationTriangleIcon className="mt-0.5 size-5 shrink-0 text-[var(--button-primary)]" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-[var(--studio-text)]">
                    {copy.svgProtectionTitle}
                  </p>
                  <p className="text-xs leading-relaxed text-[var(--studio-muted)]">
                    {copy.svgProtectionBody}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-[var(--studio-muted)]">
                  <span>{copy.bitmapSizeLabel}</span>
                  <select
                    value={bitmapLongEdge}
                    disabled={controlsBusy}
                    onChange={event => setBitmapLongEdge(Number(event.target.value))}
                    className="rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] px-2 py-1 text-xs text-[var(--studio-text)]"
                  >
                    <option value={512}>{`${512} px`}</option>
                    <option value={1024}>{`${1024} px`}</option>
                    <option value={2048}>{`${2048} px`}</option>
                  </select>
                </label>
                <Button
                  size="sm"
                  variant="primary"
                  loading={creatingCopy}
                  disabled={controlsBusy}
                  data-testid="create-bitmap-copy-btn"
                  label={creatingCopy ? copy.creatingBitmapCopy : copy.createBitmapCopy}
                  onClick={() => void handleCreateBitmapCopy()}
                />
              </div>
            </div>
          )}

          {/* Checkerboard Preview Area */}
          <div
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
            className={cx(
              "relative m-3 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-[var(--studio-line)]",
              zoomMode === "custom" && !compareMode ? "cursor-grab active:cursor-grabbing" : "",
            )}
            style={{
              backgroundImage:
                "repeating-conic-gradient(var(--studio-surface) 0% 25%, var(--studio-line) 0% 50%)",
              backgroundSize: "16px 16px",
            }}
          >
            {!workingFile ? (
              <div className="flex max-w-sm flex-col items-center gap-2 rounded-xl bg-[var(--studio-panel)] p-6 text-center">
                <PhotoIcon className="size-8 text-[var(--studio-muted)]" />
                <p className="text-sm font-semibold text-[var(--studio-text)]">{copy.emptyTitle}</p>
                <p className="text-xs text-[var(--studio-muted)]">{copy.emptyHint}</p>
                <Button size="sm" variant="primary" label={copy.backToWorkbench} onClick={onBack} />
              </div>
            ) : isSvg ? (
              compareMode ? (
                <div
                  data-testid="image-editor-compare-view"
                  className="grid h-full w-full grid-cols-2 gap-3 p-3"
                >
                  <div className="flex min-h-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-[var(--studio-line)] bg-[color-mix(in_srgb,var(--studio-panel)_35%,transparent)] p-2">
                    <span className="rounded bg-[var(--studio-panel)] px-2 py-0.5 text-[11px] font-medium text-[var(--studio-text)]">
                      {copy.originalLabel}
                    </span>
                    {currentBlobUrl && (
                      <img
                        src={currentBlobUrl}
                        alt={copy.originalLabel}
                        draggable={false}
                        className="max-h-full max-w-full object-contain"
                      />
                    )}
                  </div>
                  <div className="flex min-h-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-[var(--studio-line)] bg-[color-mix(in_srgb,var(--studio-panel)_35%,transparent)] p-2">
                    <span className="rounded bg-[var(--studio-selected)] px-2 py-0.5 text-[11px] font-medium text-[var(--studio-text)]">
                      {copy.editedLabel}
                    </span>
                    {(activeSvgPreviewUrl ?? currentBlobUrl) && (
                      <img
                        src={activeSvgPreviewUrl ?? currentBlobUrl ?? undefined}
                        alt={copy.editedLabel}
                        data-testid="image-editor-svg-preview"
                        draggable={false}
                        className="max-h-full max-w-full object-contain"
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className="relative flex max-h-full max-w-full items-center justify-center p-4" style={canvasTransformStyle}>
                  <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                    {(activeSvgPreviewUrl ?? currentBlobUrl) && (
                      <img
                        src={activeSvgPreviewUrl ?? currentBlobUrl ?? undefined}
                        alt={activeObject?.name ?? workingFile.name}
                        data-testid="image-editor-svg-preview"
                        draggable={false}
                        className="block max-h-[calc(100dvh-230px)] max-w-full object-contain"
                      />
                    )}
                    {isInteractiveCropActive && geomDims && (
                      <ImageEditorCropOverlay
                        crop={adjustments.crop}
                        imageWidth={geomDims.width}
                        imageHeight={geomDims.height}
                        aspectRatio={lockedAspectRatio}
                        gridMode={cropGridMode}
                        disabled={geometryControlsDisabled}
                        onPreview={handleCropPreview}
                        onCommit={flushPendingGesture}
                        onDirectCommit={(nextCrop) =>
                          commitDiscreteChange(prev => ({ ...prev, crop: nextCrop }))
                        }
                      />
                    )}
                  </div>
                </div>
              )
            ) : compareMode ? (
              <div
                data-testid="image-editor-compare-view"
                className="grid h-full w-full grid-cols-2 gap-3 p-3"
              >
                <div className="flex min-h-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-[var(--studio-line)] bg-[color-mix(in_srgb,var(--studio-panel)_35%,transparent)] p-2">
                  <span className="rounded bg-[var(--studio-panel)] px-2 py-0.5 text-[11px] font-medium text-[var(--studio-text)]">
                    {copy.originalLabel}
                  </span>
                  {decodedBitmap ? (
                    <canvas
                      ref={originalCanvasRef}
                      data-testid="image-editor-original-canvas"
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : currentBlobUrl && !selection ? (
                    <img
                      src={currentBlobUrl}
                      alt={copy.originalLabel}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : null}
                </div>

                <div className="flex min-h-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-[var(--studio-line)] bg-[color-mix(in_srgb,var(--studio-panel)_35%,transparent)] p-2">
                  <span className="rounded bg-[var(--studio-selected)] px-2 py-0.5 text-[11px] font-medium text-[var(--studio-text)]">
                    {copy.editedLabel}
                  </span>
                  {previewResult ? (
                    <canvas
                      ref={previewCanvasRef}
                      data-testid="image-editor-preview-canvas"
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : currentBlobUrl && !selection ? (
                    <img
                      src={currentBlobUrl}
                      alt={copy.editedLabel}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : null}
                </div>
              </div>
            ) : (
              <div
                className="relative flex max-h-full max-w-full items-center justify-center p-4"
                style={canvasTransformStyle}
              >
                {previewResult ? (
                  <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                    <canvas
                      ref={previewCanvasRef}
                      data-testid="image-editor-preview-canvas"
                      className="block max-h-[calc(100dvh-230px)] max-w-full object-contain"
                    />
                    {!isSvg && (
                      <ImageEditorSelectionCanvas
                        width={previewResult.width}
                        height={previewResult.height}
                        activeSelection={selectionMask}
                        drawTool={pixelControlsDisabled || brushCount > 0 || brushHasGeometry ? "none" : selectionDrawTool}
                        wandTolerance={selectionWandTolerance}
                        wandContiguous={selectionWandContiguous}
                        rgbaData={decodedBitmap?.data ?? null}
                        disabled={pixelControlsDisabled || brushCount > 0 || brushHasGeometry}
                        onCommitMask={mask => void handleCommitDirectSelection(mask)}
                      />
                    )}
                    {activeTool === "brush" && canDrawBrush && selectionDrawTool === "none" && (
                      <ImageEditorBrushCanvas
                        key={`${draftKey}:${baseAssetId ?? converterSessionId}`}
                        width={previewResult.width}
                        height={previewResult.height}
                        brush={brush}
                        toolMode={brushToolMode}
                        straightLine={brushStraightLine}
                        onStroke={commitStroke}
                        onPickColor={handlePickBrushColor}
                      />
                    )}
                    {isInteractiveCropActive && geomDims && (
                      <ImageEditorCropOverlay
                        crop={adjustments.crop}
                        imageWidth={geomDims.width}
                        imageHeight={geomDims.height}
                        aspectRatio={lockedAspectRatio}
                        gridMode={cropGridMode}
                        disabled={pixelControlsDisabled}
                        onPreview={handleCropPreview}
                        onCommit={flushPendingGesture}
                        onDirectCommit={(nextCrop) =>
                          commitDiscreteChange(prev => ({ ...prev, crop: nextCrop }))
                        }
                      />
                    )}
                  </div>
                ) : currentBlobUrl && !selection ? (
                  <img
                    src={currentBlobUrl}
                    alt={activeObject?.name ?? workingFile.name}
                    draggable={false}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <span className="text-xs text-[var(--studio-muted)]">
                    {selectionError ?? preview.error ?? (selectionBlocked ? tr("image_editor_selection_loading") : decodeError ?? copy.loadingPreview)}
                  </span>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right Parameter Panel with Consolidated 4 Tool Tabs */}
        <aside className="studio-inspector" aria-label={copy.toolsHeading}>
          <div className="studio-inspector-tabs mt-2" role="group" aria-label={copy.toolsHeading}>
            {(
              [
                { id: "geometry", label: copy.toolGeometry },
                { id: "adjust", label: copy.toolAdjust },
                { id: "curves", label: t("image_editor_curve_title") },
                { id: "brush", label: t("image_editor_brush_tab") },
              ] as const
            ).map(item => {
              const selected = activeTool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`editor-tool-tab-${item.id}`}
                  onClick={() => { flushPendingGesture(); setActiveTool(item.id); }}
                >
                  {selected && (
                    <motion.span
                      layoutId="image-editor-tool-pill"
                      className="studio-inspector-tab-pill"
                      transition={{ type: "spring", stiffness: 560, damping: 38, mass: 0.55 }}
                    />
                  )}
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain border-t border-[var(--studio-line)] p-3.5">
            {/* Universal Selection Controls — available across EVERY tool view */}
            <section
              className="space-y-2 rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5"
              aria-label={tr("image_editor_selection_scope")}
              data-testid="image-editor-universal-selection"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--studio-text)]">
                <span className="font-semibold">{tr("image_editor_selection_scope")}</span>
                <span
                  role="status"
                  aria-live="polite"
                  className="rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--studio-muted)]"
                >
                  {selection && selectionMask
                    ? `${tr("image_editor_selection_frozen")} · ${Math.max(1, Math.round((countSelectedPixels(selectionMask) / Math.max(1, selectionMask.width * selectionMask.height)) * 100))}%`
                    : tr(selection ? "image_editor_selection_frozen" : "image_editor_selection_whole")}
                </span>
              </div>

              {/* Direct interactive selection tools usable in any view */}
              <div className="grid grid-cols-4 gap-1" role="group" aria-label={lang === "en" ? "Selection tools" : "选区工具"}>
                {(
                  [
                    { id: "rect", label: lang === "en" ? "Rect" : "矩形" },
                    { id: "ellipse", label: lang === "en" ? "Ellipse" : "椭圆" },
                    { id: "lasso", label: lang === "en" ? "Lasso" : "套索" },
                    { id: "wand", label: lang === "en" ? "Wand" : "魔棒" },
                  ] as const
                ).map(tool => {
                  const active = selectionDrawTool === tool.id;
                  return (
                    <Button
                      key={tool.id}
                      size="sm"
                      variant="ghost"
                      active={active}
                      aria-pressed={active}
                      data-testid={`image-editor-select-${tool.id}`}
                      label={tool.label}
                      disabled={pixelControlsDisabled || !activeObject || brushCount > 0 || brushHasGeometry}
                      onClick={() => setSelectionDrawTool(prev => (prev === tool.id ? "none" : tool.id))}
                    />
                  );
                })}
              </div>

              {selectionDrawTool !== "none" && (
                <div className="space-y-2 rounded-lg border border-[var(--studio-line)] bg-[var(--studio-panel)] p-2">
                  <div className="flex items-center justify-between gap-1 text-[11px]">
                    <span className="text-[var(--studio-muted)]">{lang === "en" ? "Mode" : "运算"}</span>
                    <div className="inline-flex rounded-md bg-[var(--md-surface-container)] p-0.5">
                      {(
                        [
                          { id: "replace", label: lang === "en" ? "New" : "新建" },
                          { id: "add", label: lang === "en" ? "Add" : "加选" },
                          { id: "subtract", label: lang === "en" ? "Sub" : "减选" },
                        ] as const
                      ).map(op => (
                        <button
                          key={op.id}
                          type="button"
                          onClick={() => setSelectionCombineOp(op.id)}
                          className={cx(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
                            selectionCombineOp === op.id
                              ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                              : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                          )}
                        >
                          {op.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {selectionDrawTool === "wand" && (
                    <div className="space-y-1.5">
                      <label className="flex flex-col gap-1 text-[11px] text-[var(--studio-muted)]">
                        <span className="flex justify-between">
                          <span>{lang === "en" ? "Wand Tolerance" : "魔棒容差"}</span>
                          <span className="tabular-nums text-[var(--studio-text)]">{selectionWandTolerance}</span>
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          value={selectionWandTolerance}
                          onChange={e => setSelectionWandTolerance(Number(e.target.value))}
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-[var(--studio-text)]">
                        <input
                          type="checkbox"
                          checked={selectionWandContiguous}
                          onChange={e => setSelectionWandContiguous(e.target.checked)}
                        />
                        <span>{lang === "en" ? "Contiguous region only" : "仅选择连续区域"}</span>
                      </label>
                    </div>
                  )}
                  <p className="text-[10px] text-[var(--studio-muted)]">
                    {lang === "en"
                      ? "Draw/click on canvas to select. Press Esc or click tool again to exit selection mode."
                      : "在画布上拖拽或点击创建选区，按 Esc 或再次点击工具退出选区模式。"}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  label={tr("image_editor_selection_freeze")}
                  data-testid="image-editor-freeze-selection"
                  loading={freezingSelection}
                  disabled={pixelControlsDisabled || !activeObject || brushCount > 0}
                  onClick={() => void handleFreezeSelection()}
                />
                {selection && (
                  <Button
                    size="sm"
                    variant="ghost"
                    label={lang === "en" ? "Invert" : "反选"}
                    data-testid="image-editor-invert-selection"
                    disabled={pixelControlsDisabled || !selectionMask || brushCount > 0}
                    onClick={() => void handleInvertSelection()}
                  />
                )}
                {selection && (
                  <Button
                    size="sm"
                    variant="ghost"
                    label={tr("image_editor_selection_clear")}
                    data-testid="image-editor-clear-selection-target"
                    disabled={pixelControlsDisabled || brushCount > 0}
                    onClick={() => commitDiscreteChange(prev => ({ ...prev, selection: undefined }))}
                  />
                )}
              </div>
              {(selectionError || preview.error) && (
                <p role="alert" className="text-xs text-[var(--studio-text)]">
                  {selectionError ?? preview.error}
                </p>
              )}
              {brushCount > 0 && (
                <p className="text-[11px] text-[var(--studio-muted)]">{t("image_editor_brush_selection_lock")}</p>
              )}
            </section>

            {activeTool === "brush" && (
              <section className="space-y-3.5" aria-label={t("image_editor_brush_title")}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[var(--studio-text)]">
                    {t("image_editor_brush_title")}
                  </h3>
                  <span className="text-[11px] tabular-nums text-[var(--studio-muted)]">
                    {brushCount}/{MAX_BRUSH_STROKES}
                  </span>
                </div>

                {/* Enriched 5-mode brush tool bar */}
                <div className="grid grid-cols-5 gap-1" role="group" aria-label={t("image_editor_brush_title")}>
                  {(
                    [
                      { id: "paint", label: lang === "en" ? "Paint" : "画笔", testId: "image-editor-brush-paint" },
                      { id: "erase", label: t("image_editor_eraser"), testId: "image-editor-eraser" },
                      { id: "fill", label: lang === "en" ? "Fill" : "填充", testId: "image-editor-brush-fill" },
                      { id: "blur", label: lang === "en" ? "Blur" : "柔化", testId: "image-editor-brush-blur" },
                      { id: "eyedropper", label: lang === "en" ? "Pick" : "吸管", testId: "image-editor-brush-eyedropper" },
                    ] as const
                  ).map(item => (
                    <Button
                      key={item.id}
                      size="sm"
                      variant="ghost"
                      active={brushToolMode === item.id}
                      aria-pressed={brushToolMode === item.id}
                      data-testid={item.testId}
                      label={item.label}
                      disabled={pixelControlsDisabled}
                      onClick={() => {
                        setBrushToolMode(item.id);
                        if (item.id !== "eyedropper") {
                          setBrush(prev => ({ ...prev, mode: item.id }));
                        }
                      }}
                    />
                  ))}
                </div>

                {/* Color Picker + Hex + Swatches + Recent Colors (for Paint & Fill) */}
                {(brushToolMode === "paint" || brushToolMode === "fill" || brushToolMode === "eyedropper") && (
                  <div className="space-y-2 rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[var(--studio-text)]">{t("image_editor_brush_color")}</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          aria-label={t("image_editor_brush_color")}
                          value={brush.color}
                          disabled={pixelControlsDisabled}
                          onChange={event => setBrush(previous => ({ ...previous, color: event.target.value }))}
                          className="h-6 w-8 cursor-pointer rounded border border-[var(--studio-line)] bg-transparent p-0"
                        />
                        <input
                          type="text"
                          aria-label="Hex"
                          value={brush.color.toUpperCase()}
                          disabled={pixelControlsDisabled}
                          onChange={event => {
                            const raw = event.target.value.trim();
                            if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
                              setBrush(previous => ({ ...previous, color: raw.toLowerCase() }));
                            }
                          }}
                          className="w-[74px] rounded border border-[var(--studio-line)] bg-[var(--studio-panel)] px-1.5 py-0.5 font-mono text-[11px] uppercase text-[var(--studio-text)]"
                        />
                      </div>
                    </div>

                    {/* Quick swatches */}
                    <div className="grid grid-cols-6 gap-1.5 pt-0.5">
                      {QUICK_BRUSH_SWATCHES.map(hex => (
                        <button
                          key={hex}
                          type="button"
                          title={hex.toUpperCase()}
                          disabled={pixelControlsDisabled}
                          onClick={() => {
                            setBrush(prev => ({ ...prev, color: hex }));
                            if (brushToolMode === "eyedropper") {
                              setBrushToolMode("paint");
                              setBrush(prev => ({ ...prev, mode: "paint", color: hex }));
                            }
                          }}
                          className={cx(
                            "h-5 w-full rounded border transition-transform hover:scale-105 disabled:opacity-45",
                            brush.color.toLowerCase() === hex
                              ? "border-[var(--md-pink-accent)] ring-1 ring-[var(--md-pink-accent)]"
                              : "border-[var(--studio-line)]",
                          )}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>

                    {/* Recent colors */}
                    {recentBrushColors.length > 0 && (
                      <div className="flex items-center gap-1.5 pt-1 text-[10px] text-[var(--studio-muted)]">
                        <span className="shrink-0">{lang === "en" ? "Recent" : "最近"}</span>
                        <div className="flex flex-wrap gap-1">
                          {recentBrushColors.map(hex => (
                            <button
                              key={hex}
                              type="button"
                              title={hex.toUpperCase()}
                              disabled={pixelControlsDisabled}
                              onClick={() => setBrush(prev => ({ ...prev, color: hex }))}
                              className="size-4 rounded-full border border-[var(--studio-line)]"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Tip Shape & Straight-Line Mode (for Paint / Erase / Blur) */}
                {(brushToolMode === "paint" || brushToolMode === "erase" || brushToolMode === "blur") && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-1.5 text-[11px]">
                    <div className="inline-flex rounded-md bg-[var(--md-surface-container)] p-0.5">
                      {(
                        [
                          { id: "round", label: lang === "en" ? "Round" : "圆形" },
                          { id: "square", label: lang === "en" ? "Square" : "方形" },
                        ] as const
                      ).map(item => (
                        <button
                          key={item.id}
                          type="button"
                          disabled={pixelControlsDisabled}
                          data-testid={`image-editor-brush-shape-${item.id}`}
                          onClick={() => setBrush(prev => ({ ...prev, shape: item.id }))}
                          className={cx(
                            "rounded px-2 py-0.5 font-medium transition-colors disabled:opacity-45",
                            (brush.shape ?? "round") === item.id
                              ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                              : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                          )}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={pixelControlsDisabled}
                      aria-pressed={brushStraightLine}
                      data-testid="image-editor-brush-straight-line"
                      onClick={() => setBrushStraightLine(prev => !prev)}
                      className={cx(
                        "rounded-md border px-2 py-0.5 font-medium transition-colors disabled:opacity-45",
                        brushStraightLine
                          ? "border-[var(--md-pink-accent)] bg-[var(--studio-selected)] text-[var(--studio-selected-text)]"
                          : "border-[var(--studio-line)] text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                      )}
                    >
                      {lang === "en" ? "Line (Shift)" : "直线 (Shift)"}
                    </button>
                  </div>
                )}

                {/* Diameter / Opacity / Hardness / Fill Tolerance Sliders */}
                <div className="space-y-3">
                  {(brushToolMode === "paint" || brushToolMode === "erase" || brushToolMode === "blur") && (
                    <label className="flex flex-col gap-1 text-xs">
                      <span className="flex justify-between">
                        <span>{t("image_editor_brush_diameter")}</span>
                        <span className="tabular-nums text-[var(--studio-muted)]">
                          {Math.round(brush.diameter * 1000) / 10}%
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0.2}
                        max={20}
                        step={0.1}
                        value={brush.diameter * 100}
                        disabled={pixelControlsDisabled}
                        onChange={event => setBrush(previous => ({ ...previous, diameter: Number(event.target.value) / 100 }))}
                      />
                    </label>
                  )}

                  {brushToolMode !== "eyedropper" && (
                    <label className="flex flex-col gap-1 text-xs">
                      <span className="flex justify-between">
                        <span>{lang === "en" ? "Opacity" : "不透明度"}</span>
                        <span className="tabular-nums text-[var(--studio-muted)]">
                          {Math.round((brush.opacity ?? 1) * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        min={5}
                        max={100}
                        step={1}
                        data-testid="image-editor-brush-opacity"
                        value={Math.round((brush.opacity ?? 1) * 100)}
                        disabled={pixelControlsDisabled}
                        onChange={event =>
                          setBrush(previous => ({ ...previous, opacity: Number(event.target.value) / 100 }))
                        }
                      />
                    </label>
                  )}

                  {(brushToolMode === "paint" || brushToolMode === "erase" || brushToolMode === "blur") && (
                    <label className="flex flex-col gap-1 text-xs">
                      <span className="flex justify-between">
                        <span>{lang === "en" ? "Hardness" : "边缘硬度"}</span>
                        <span className="tabular-nums text-[var(--studio-muted)]">
                          {Math.round((brush.hardness ?? 1) * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        data-testid="image-editor-brush-hardness"
                        value={Math.round((brush.hardness ?? 1) * 100)}
                        disabled={pixelControlsDisabled}
                        onChange={event =>
                          setBrush(previous => ({ ...previous, hardness: Number(event.target.value) / 100 }))
                        }
                      />
                    </label>
                  )}

                  {brushToolMode === "fill" && (
                    <label className="flex flex-col gap-1 text-xs">
                      <span className="flex justify-between">
                        <span>{lang === "en" ? "Fill Tolerance" : "填充容差"}</span>
                        <span className="tabular-nums text-[var(--studio-muted)]">
                          {brush.tolerance ?? 24}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        data-testid="image-editor-brush-tolerance"
                        value={brush.tolerance ?? 24}
                        disabled={pixelControlsDisabled}
                        onChange={event =>
                          setBrush(previous => ({ ...previous, tolerance: Number(event.target.value) }))
                        }
                      />
                    </label>
                  )}
                </div>

                {brushCount > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    label={lang === "en" ? `Clear Strokes (${brushCount})` : `清空笔触 (${brushCount})`}
                    data-testid="image-editor-brush-clear"
                    disabled={pixelControlsDisabled}
                    onClick={() => commitDiscreteChange(prev => ({ ...prev, brushStrokes: undefined }))}
                  />
                )}

                <p className="text-[11px] leading-relaxed text-[var(--studio-muted)]">
                  {lang === "en"
                    ? "Tips: [ / ] resize brush, Shift+drag draws a straight line, Alt+click samples color."
                    : "快捷键：[ / ] 缩放笔刷，Shift+拖拽画直线，Alt+点击快速吸色。"}
                </p>

                {brushHasGeometry && <p className="text-xs">{t("image_editor_brush_apply_geometry")}</p>}
                {brushCount >= MAX_BRUSH_STROKES && <p role="status" className="text-xs">{t("image_editor_brush_limit")}</p>}
              </section>
            )}
            {activeTool === "geometry" && (
              <div className="space-y-4">
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[var(--studio-text)]">
                      {lang === "en" ? "Interactive Crop" : "可视化裁剪"}
                    </h3>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={geometryControlsDisabled}
                        aria-pressed={previewCroppedInGeometry}
                        data-testid="crop-preview-result-toggle"
                        title={lang === "en" ? "Preview cropped result" : "预览裁剪后效果"}
                        onClick={() => setPreviewCroppedInGeometry(prev => !prev)}
                        className={cx(
                          "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-45",
                          previewCroppedInGeometry
                            ? "border-[var(--md-pink-accent)] bg-[var(--studio-selected)] text-[var(--studio-selected-text)]"
                            : "border-[var(--studio-line)] bg-[var(--studio-surface)] text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                        )}
                      >
                        <EyeIcon className="size-3.5" />
                        <span>{lang === "en" ? "Preview" : "预览"}</span>
                      </button>
                      <Button
                        size="sm"
                        variant="ghost"
                        label={copy.cropReset}
                        data-testid="crop-reset-btn"
                        disabled={geometryControlsDisabled || adjustments.crop === null}
                        onClick={() => {
                          setCropAspectPreset("free");
                          setCropAspectLocked(false);
                          setCropAspectSwapped(false);
                          commitDiscreteChange(prev => ({ ...prev, crop: null }));
                        }}
                      />
                    </div>
                  </div>

                  {/* Aspect Ratio Presets */}
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { id: "free", label: lang === "en" ? "Free" : "自由" },
                        { id: "original", label: lang === "en" ? "Orig" : "原图" },
                        { id: "1:1", label: "1:1" },
                        { id: "4:3", label: "4:3" },
                        { id: "3:2", label: "3:2" },
                        { id: "16:9", label: "16:9" },
                        { id: "9:16", label: "9:16" },
                      ] as const
                    ).map(preset => (
                      <Button
                        key={preset.id}
                        size="sm"
                        variant="ghost"
                        active={cropAspectPreset === preset.id}
                        data-testid={`crop-ratio-${preset.id}`}
                        label={preset.label}
                        disabled={geometryControlsDisabled}
                        onClick={() => handleSelectCropPreset(preset.id)}
                      />
                    ))}
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="crop-swap-ratio-btn"
                      label={lang === "en" ? "Swap" : "横竖"}
                      disabled={geometryControlsDisabled}
                      onClick={handleSwapCropAspect}
                    />
                  </div>

                  {/* Lock Ratio + Center + Grid */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-1.5 text-[11px]">
                    <button
                      type="button"
                      disabled={geometryControlsDisabled}
                      aria-pressed={cropAspectLocked}
                      data-testid="crop-lock-aspect-btn"
                      onClick={() => setCropAspectLocked(prev => !prev)}
                      className={cx(
                        "inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors disabled:opacity-45",
                        cropAspectLocked
                          ? "bg-[var(--studio-selected)] text-[var(--studio-selected-text)]"
                          : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                      )}
                    >
                      {cropAspectLocked ? (
                        <LockClosedIcon className="size-3.5" />
                      ) : (
                        <LockOpenIcon className="size-3.5" />
                      )}
                      <span>{lang === "en" ? "Lock Ratio" : "锁定比例"}</span>
                    </button>

                    <button
                      type="button"
                      disabled={geometryControlsDisabled || adjustments.crop === null}
                      data-testid="crop-center-btn"
                      onClick={handleCenterCrop}
                      className="rounded-md px-2 py-1 font-medium text-[var(--studio-muted)] transition-colors hover:bg-[var(--studio-panel)] hover:text-[var(--studio-text)] disabled:opacity-45"
                    >
                      {lang === "en" ? "Center" : "居中"}
                    </button>

                    <div className="inline-flex rounded-md bg-[var(--md-surface-container)] p-0.5">
                      {(
                        [
                          { id: "thirds", label: lang === "en" ? "3×3" : "三分" },
                          { id: "center", label: lang === "en" ? "Cross" : "中心" },
                          { id: "none", label: lang === "en" ? "Off" : "无" },
                        ] as const
                      ).map(grid => (
                        <button
                          key={grid.id}
                          type="button"
                          onClick={() => setCropGridMode(grid.id)}
                          className={cx(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
                            cropGridMode === grid.id
                              ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                              : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                          )}
                        >
                          {grid.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Numeric Coordinates (% | px) */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[11px] font-medium text-[var(--studio-muted)]">
                      {lang === "en" ? "Exact Coordinates" : "精确数值"}
                    </span>
                    <div className="inline-flex rounded-full bg-[var(--md-surface-container)] p-0.5 text-[10px]">
                      <button
                        type="button"
                        data-testid="crop-unit-percent"
                        onClick={() => setCropUnit("percent")}
                        className={cx(
                          "rounded-full px-2 py-0.5 font-semibold transition-colors",
                          cropUnit === "percent"
                            ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                            : "text-[var(--studio-muted)]",
                        )}
                      >
                        %
                      </button>
                      <button
                        type="button"
                        data-testid="crop-unit-px"
                        onClick={() => setCropUnit("px")}
                        className={cx(
                          "rounded-full px-2 py-0.5 font-semibold transition-colors",
                          cropUnit === "px"
                            ? "bg-[var(--md-pink)] text-[var(--md-on-pink)]"
                            : "text-[var(--studio-muted)]",
                        )}
                      >
                        px
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 text-[11px] text-[var(--studio-muted)]">
                      <span>{copy.cropX}</span>
                      <input
                        type="number"
                        min={0}
                        max={cropUnit === "px" ? Math.max(0, (geomDims?.width ?? 100) - 1) : 99}
                        step={1}
                        disabled={geometryControlsDisabled}
                        value={
                          cropUnit === "px"
                            ? Math.round(cropRect.x * (geomDims?.width ?? 100))
                            : Math.round(cropRect.x * 100)
                        }
                        onChange={event => handleCropField("x", Number(event.target.value))}
                        className="rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] px-2 py-1 text-xs tabular-nums text-[var(--studio-text)] disabled:opacity-45"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] text-[var(--studio-muted)]">
                      <span>{copy.cropY}</span>
                      <input
                        type="number"
                        min={0}
                        max={cropUnit === "px" ? Math.max(0, (geomDims?.height ?? 100) - 1) : 99}
                        step={1}
                        disabled={geometryControlsDisabled}
                        value={
                          cropUnit === "px"
                            ? Math.round(cropRect.y * (geomDims?.height ?? 100))
                            : Math.round(cropRect.y * 100)
                        }
                        onChange={event => handleCropField("y", Number(event.target.value))}
                        className="rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] px-2 py-1 text-xs tabular-nums text-[var(--studio-text)] disabled:opacity-45"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] text-[var(--studio-muted)]">
                      <span>{copy.cropW}</span>
                      <input
                        type="number"
                        min={1}
                        max={cropUnit === "px" ? Math.max(1, geomDims?.width ?? 100) : 100}
                        step={1}
                        disabled={geometryControlsDisabled}
                        value={
                          cropUnit === "px"
                            ? Math.max(1, Math.round(cropRect.width * (geomDims?.width ?? 100)))
                            : Math.round(cropRect.width * 100)
                        }
                        onChange={event => handleCropField("width", Number(event.target.value))}
                        className="rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] px-2 py-1 text-xs tabular-nums text-[var(--studio-text)] disabled:opacity-45"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] text-[var(--studio-muted)]">
                      <span>{copy.cropH}</span>
                      <input
                        type="number"
                        min={1}
                        max={cropUnit === "px" ? Math.max(1, geomDims?.height ?? 100) : 100}
                        step={1}
                        disabled={geometryControlsDisabled}
                        value={
                          cropUnit === "px"
                            ? Math.max(1, Math.round(cropRect.height * (geomDims?.height ?? 100)))
                            : Math.round(cropRect.height * 100)
                        }
                        onChange={event => handleCropField("height", Number(event.target.value))}
                        className="rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] px-2 py-1 text-xs tabular-nums text-[var(--studio-text)] disabled:opacity-45"
                      />
                    </label>
                  </div>
                </section>

                <section className="space-y-2 border-t border-[var(--studio-line)] pt-3">
                  <h3 className="text-xs font-semibold text-[var(--studio-text)]">
                    {copy.geometrySection}
                  </h3>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      size="sm"
                      label={copy.rotateLeft90}
                      data-testid="rotate-ccw-90-btn"
                      leadingIcon={<ArrowPathIcon className="size-3.5 -scale-x-100" />}
                      disabled={geometryControlsDisabled}
                      onClick={() => handleRotate(270)}
                    />
                    <Button
                      size="sm"
                      label={copy.rotateRight90}
                      data-testid="rotate-cw-90-btn"
                      leadingIcon={<ArrowPathIcon className="size-3.5" />}
                      disabled={geometryControlsDisabled}
                      onClick={() => handleRotate(90)}
                    />
                    <Button
                      size="sm"
                      label={copy.rotate180}
                      disabled={geometryControlsDisabled}
                      onClick={() => handleRotate(180)}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      active={adjustments.flipHorizontal}
                      label={copy.flipHorizontal}
                      data-testid="flip-horizontal-btn"
                      leadingIcon={<ArrowsRightLeftIcon className="size-3.5" />}
                      disabled={geometryControlsDisabled}
                      onClick={() =>
                        commitDiscreteChange(prev => ({
                          ...prev,
                          flipHorizontal: !prev.flipHorizontal,
                        }))
                      }
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      active={adjustments.flipVertical}
                      label={copy.flipVertical}
                      data-testid="flip-vertical-btn"
                      leadingIcon={<ArrowsUpDownIcon className="size-3.5" />}
                      disabled={geometryControlsDisabled}
                      onClick={() =>
                        commitDiscreteChange(prev => ({
                          ...prev,
                          flipVertical: !prev.flipVertical,
                        }))
                      }
                    />
                  </div>
                </section>
              </div>
            )}

            {activeTool === "adjust" && (
              <div className="space-y-4">
                <section className="space-y-3" aria-label={copy.toneSection}>
                  <h3 className="text-xs font-semibold text-[var(--studio-text)]">
                    {copy.toneSection}
                  </h3>
                  <EditorSlider
                    id="gamma"
                    label={copy.gamma}
                    value={adjustments.gamma}
                    min={0.2}
                    max={3.0}
                    step={0.05}
                    decimals={2}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("gamma", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("gamma", value)}
                  />
                  <EditorSlider
                    id="brightness"
                    label={copy.brightness}
                    value={adjustments.brightness}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("brightness", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("brightness", value)}
                  />
                  <EditorSlider
                    id="contrast"
                    label={copy.contrast}
                    value={adjustments.contrast}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("contrast", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("contrast", value)}
                  />
                  <EditorSlider
                    id="highlights"
                    label={copy.highlights}
                    value={adjustments.highlights}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("highlights", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("highlights", value)}
                  />
                  <EditorSlider
                    id="shadows"
                    label={copy.shadows}
                    value={adjustments.shadows}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("shadows", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("shadows", value)}
                  />
                </section>

                <section className="space-y-3 border-t border-[var(--studio-line)] pt-3.5" aria-label={copy.colorSection}>
                  <h3 className="text-xs font-semibold text-[var(--studio-text)]">
                    {copy.colorSection}
                  </h3>
                  <EditorSlider
                    id="saturation"
                    label={copy.saturation}
                    value={adjustments.saturation}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("saturation", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("saturation", value)}
                  />
                  <EditorSlider
                    id="hueDeg"
                    label={copy.hue}
                    value={adjustments.hueDeg}
                    min={-180}
                    max={180}
                    step={1}
                    unit="°"
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("hueDeg", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("hueDeg", value)}
                  />
                  <EditorSlider
                    id="temperature"
                    label={copy.temperature}
                    value={adjustments.temperature}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("temperature", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("temperature", value)}
                  />
                  <EditorSlider
                    id="tint"
                    label={copy.tint}
                    value={adjustments.tint}
                    min={-100}
                    max={100}
                    step={1}
                    disabled={pixelControlsDisabled}
                    onPreview={value => handleSliderPreview("tint", value)}
                    onCommit={flushPendingGesture}
                    onDirectCommit={value => handleSliderDirectCommit("tint", value)}
                  />
                </section>

                <section className="space-y-3 border-t border-[var(--studio-line)] pt-3.5" aria-label={copy.toolLevels}>
                  <div className="space-y-1">
                    <h3 className="text-xs font-semibold text-[var(--studio-text)]">{copy.toolLevels}</h3>
                    <p className="text-[11px] leading-relaxed text-[var(--studio-muted)]">{copy.levelsHint}</p>
                  </div>
                  {([
                    { field: "inputBlack", min: 0, max: levels.inputWhite - 1 },
                    { field: "inputWhite", min: levels.inputBlack + 1, max: 255 },
                    { field: "outputBlack", min: 0, max: levels.outputWhite },
                    { field: "outputWhite", min: levels.outputBlack, max: 255 },
                  ] as const).map(({ field, min, max }) => (
                    <EditorSlider
                      key={field}
                      id={`levels-${field}`}
                      label={copy[field]}
                      value={levels[field]}
                      min={min}
                      max={max}
                      step={1}
                      disabled={pixelControlsDisabled}
                      onPreview={value => handleSliderPreview("levels", nextLevels(field, value))}
                      onCommit={flushPendingGesture}
                      onDirectCommit={value => commitDiscreteChange(prev => ({ ...prev, levels: nextLevels(field, value) }))}
                    />
                  ))}
                </section>
              </div>
            )}

            {activeTool === "curves" && (
              <ImageEditorCurvePanel key={draftKey} curves={adjustments.curves} disabled={pixelControlsDisabled}
                onPreview={curves => handleSliderPreview("curves", normalizeImageEditCurves(curves))}
                onCommit={flushPendingGesture}
                onChange={curves => commitDiscreteChange(prev => ({ ...prev, curves: normalizeImageEditCurves(curves) }))} />
            )}

            {/* Quick status summary inside inspector */}
            {!areImageEditAdjustmentsEqual(adjustments, DEFAULT_ADJUSTMENTS_SNAPSHOT) && (
              <div className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2.5 text-[11px] text-[var(--studio-muted)]">
                <CursorArrowRaysIcon className="mr-1 inline size-3.5 align-text-bottom" />
                <span>{copy.dirtyBadge}</span>
              </div>
            )}
          </div>

        </aside>
      </div>
      )}
        </div>
      </div>

      {/* Pre-Apply Confirmation Dialog for Unmappable Local Color / Recipe Edits */}
      {pendingConfirmApply && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="image-editor-unmappable-dialog-title"
          data-testid="image-editor-unmappable-confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
        >
          <div className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-[var(--studio-line)] bg-[var(--studio-panel)] p-5 shadow-xl">
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
              <div className="flex items-start gap-3">
                <ExclamationTriangleIcon className="mt-0.5 size-5 shrink-0 text-[var(--button-primary)]" />
                <div className="min-w-0 flex-1 space-y-2">
                  <h2
                    id="image-editor-unmappable-dialog-title"
                    className="text-sm font-semibold text-[var(--studio-text)]"
                  >
                    {tr("image_editor_unmappable_dialog_title")}
                  </h2>
                  <p className="text-xs leading-relaxed text-[var(--studio-muted)]">
                    {tr("image_editor_unmappable_dialog_body").replace(
                      "{reasons}",
                      pendingConfirmApply.reasons.join(lang === "zh" ? "、" : ", "),
                    )}
                  </p>
                  {pendingConfirmApply.affectedDetails.length > 0 && (
                    <p
                      data-testid="image-editor-unmappable-affected-summary"
                      className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] px-2.5 py-2 text-[11px] text-[var(--studio-text)]"
                    >
                      {tr("image_editor_unmappable_affected_summary").replace(
                        "{details}",
                        pendingConfirmApply.affectedDetails.join(lang === "zh" ? " · " : " · "),
                      )}
                    </p>
                  )}
                </div>
              </div>
            </div>
            <div className="mt-4 flex shrink-0 items-center justify-end gap-2">
              <Button
                size="sm"
                label={tr("image_editor_unmappable_cancel")}
                data-testid="image-editor-confirm-cancel-btn"
                onClick={() => setPendingConfirmApply(null)}
              />
              <Button
                size="sm"
                variant="primary"
                tone="danger"
                label={tr("image_editor_unmappable_confirm_clear")}
                data-testid="image-editor-confirm-clear-btn"
                onClick={() => void handleConfirmClearAndApply()}
              />
            </div>
          </div>
        </div>
      )}

      {/* Bottom Compact Local History & Status Bar */}
      <footer className="studio-statusbar" data-testid="image-editor-statusbar">
        <span className="shrink-0 font-medium text-[var(--studio-text)]">{copy.scopeBadge}</span>
        <span className="shrink-0 tabular-nums" data-testid="image-editor-history-counts">
          {`${copy.undoCountPrefix} ${pastCount}${copy.stepsUnit ? ` ${copy.stepsUnit}` : ""} · ${copy.redoCountPrefix} ${futureCount}${copy.stepsUnit ? ` ${copy.stepsUnit}` : ""}`}
        </span>
        <span className="shrink-0">
          {hasChanges ? copy.dirtyBadge : copy.cleanBadge}
        </span>
        <div className="studio-operation-status" aria-live="polite">
          {errorMessage ? (
            <span role="alert">{errorMessage}</span>
          ) : decodeError ? (
            <span role="alert">{decodeError}</span>
          ) : statusMessage ? (
            <span role="status">{statusMessage}</span>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
