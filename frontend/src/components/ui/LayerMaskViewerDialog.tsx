import CloseButton from "./CloseButton"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"

import { useI18n } from "../../i18n/context"
import type { CanvasPreviewHoverSample } from "./canvasPreviewUtils"
import CanvasPreviewSurface, {
  type CanvasPreviewFocusBox,
  type CanvasPreviewSurfaceReadyPayload,
} from "./CanvasPreviewSurface"
import PreviewHoverInspector from "./PreviewHoverInspector"
import {
  HOVER_POPOVER_DELAY_MS,
  MAGNIFIER_SIZE_PX,
  MAGNIFIER_ZOOM,
  type PreviewCanvasBuffer,
  areHoverSamplesEqual,
  clampNumber,
  computeHoverInspectorStyle,
  mapPixelToBufferCoordinate,
  rgbToHex,
  setBoundedCacheValue,
} from "./previewHoverInspectorUtils"

export type LayerMaskViewerMode = "overall" | "layers"
export type LayerMaskViewerOverallStatus =
  | "ready"
  | "loading"
  | "stale"
  | "failed"
  | "unmatched"

export interface LayerMaskViewerDiagnosticRegion {
  id: string
  kind: "budget_conflict" | "vector_printability"
  title: string
  detail: string
  normalizedBox?: { x0: number; y0: number; x1: number; y1: number } | null
  targetHex?: string | null
  predictedHex?: string | null
}

export interface LayerMaskViewerSnapshotMeta {
  objectName?: string | null
  sourceKey?: string | null
  zPlanSummary?: string | null
}

export interface LayerMaskViewerDialogLayer {
  layer_index: number
  name: string
  url: string
  zRangeLabel?: string | null
  physicalSliceLabel?: string | null
  isViewingSurface?: boolean
  isBuildPlate?: boolean
}

interface LayerMaskViewerDialogProps {
  open: boolean
  layers: LayerMaskViewerDialogLayer[]
  activeIndex: number | null
  onChangeIndex: (index: number) => void
  onClose: () => void
  isCompact?: boolean
  mode?: LayerMaskViewerMode
  initialMode?: LayerMaskViewerMode
  onChangeMode?: (mode: LayerMaskViewerMode) => void
  overallPreviewUrl?: string | null
  overallStatus?: LayerMaskViewerOverallStatus
  overallStatusMessage?: string | null
  snapshotMeta?: LayerMaskViewerSnapshotMeta
  diagnosticRegions?: LayerMaskViewerDiagnosticRegion[]
  activeDiagnosticId?: string | null
  onSelectDiagnostic?: (id: string | null) => void
}

const SURFACE_CACHE_LIMIT = 256
const EMPTY_DIAGNOSTIC_REGIONS: LayerMaskViewerDiagnosticRegion[] = []

function normalizeSwatchHex(value: string | null | undefined): string | null {
  const clean = (value ?? "").replace(/^#/, "").trim()
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toUpperCase()}` : null
}

export default function LayerMaskViewerDialog({
  open,
  layers,
  activeIndex,
  onChangeIndex,
  onClose,
  isCompact = false,
  mode,
  initialMode,
  onChangeMode,
  overallPreviewUrl,
  overallStatus,
  overallStatusMessage,
  snapshotMeta,
  diagnosticRegions = EMPTY_DIAGNOSTIC_REGIONS,
  activeDiagnosticId,
  onSelectDiagnostic,
}: LayerMaskViewerDialogProps) {
  const { t } = useI18n()
  const [internalMode, setInternalMode] = useState<LayerMaskViewerMode>(
    mode ?? initialMode ?? "layers",
  )
  const [internalActiveDiagnosticId, setInternalActiveDiagnosticId] = useState<string | null>(
    activeDiagnosticId ?? null,
  )
  const [focusNonce, setFocusNonce] = useState(0)
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState(true)
  const wasOpenRef = useRef(false)
  const lastLayerIndexRef = useRef<number>(0)

  const activeMode: LayerMaskViewerMode = mode ?? internalMode
  const resolvedActiveDiagnosticId =
    activeDiagnosticId !== undefined ? activeDiagnosticId : internalActiveDiagnosticId

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      if (mode === undefined) {
        setInternalMode(initialMode ?? "layers")
      }
      if (activeDiagnosticId === undefined) {
        setInternalActiveDiagnosticId(null)
      }
    }
    wasOpenRef.current = open
  }, [activeDiagnosticId, initialMode, mode, open])

  useEffect(() => {
    if (activeIndex !== null && layers[activeIndex]) {
      lastLayerIndexRef.current = activeIndex
    }
  }, [activeIndex, layers])

  const effectiveLayerIndex =
    activeIndex !== null && layers[activeIndex]
      ? activeIndex
      : layers.length > 0
        ? clampNumber(lastLayerIndexRef.current, 0, layers.length - 1)
        : null
  const activeLayer =
    effectiveLayerIndex !== null ? layers[effectiveLayerIndex] ?? null : null

  const resolvedOverallStatus: LayerMaskViewerOverallStatus =
    overallStatus ?? (overallPreviewUrl ? "ready" : "unmatched")
  const canRenderOverallCanvas =
    Boolean(overallPreviewUrl) &&
    (resolvedOverallStatus === "ready" || resolvedOverallStatus === "stale")
  const effectiveCanvasSrc =
    activeMode === "overall"
      ? canRenderOverallCanvas
        ? overallPreviewUrl ?? null
        : null
      : activeLayer?.url ?? null

  const [hoverSample, setHoverSample] = useState<CanvasPreviewHoverSample | null>(null)
  const [hoverSurfaceHex, setHoverSurfaceHex] = useState<string | null>(null)
  const [previewCanvasBuffer, setPreviewCanvasBuffer] = useState<PreviewCanvasBuffer | null>(null)
  const pendingHoverSampleRef = useRef<CanvasPreviewHoverSample | null>(null)
  const hoverDelayTimerRef = useRef<number | null>(null)
  const magnifierCanvasRef = useRef<HTMLCanvasElement>(null)
  const surfaceSampleCacheRef = useRef<Map<string, string | null>>(new Map())

  const clearHoverDelayTimer = useCallback(() => {
    if (hoverDelayTimerRef.current !== null) {
      window.clearTimeout(hoverDelayTimerRef.current)
      hoverDelayTimerRef.current = null
    }
  }, [])

  const handleModeChange = useCallback(
    (nextMode: LayerMaskViewerMode) => {
      if (nextMode === activeMode) {
        return
      }
      if (mode === undefined) {
        setInternalMode(nextMode)
      }
      onChangeMode?.(nextMode)
      if (nextMode === "layers" && layers.length > 0) {
        const restoreIdx =
          activeIndex !== null && layers[activeIndex]
            ? activeIndex
            : clampNumber(lastLayerIndexRef.current, 0, layers.length - 1)
        onChangeIndex(restoreIdx)
      }
    },
    [activeIndex, activeMode, layers, mode, onChangeIndex, onChangeMode],
  )

  const handleDiagnosticSelect = useCallback(
    (diagId: string) => {
      if (activeDiagnosticId === undefined) {
        setInternalActiveDiagnosticId(diagId)
      }
      setFocusNonce((prev) => prev + 1)
      onSelectDiagnostic?.(diagId)
    },
    [activeDiagnosticId, onSelectDiagnostic],
  )

  const handlePreviewSurfaceReady = useCallback((payload: CanvasPreviewSurfaceReadyPayload | null) => {
    setPreviewCanvasBuffer(payload?.previewBuffer ?? null)
    surfaceSampleCacheRef.current.clear()
  }, [])

  const handlePreviewHoverSample = useCallback((sample: CanvasPreviewHoverSample | null) => {
    pendingHoverSampleRef.current = sample
    clearHoverDelayTimer()

    if (sample === null) {
      setHoverSample((previous) => (previous === null ? previous : null))
      return
    }

    setHoverSample((previous) => (previous === null ? previous : null))
    hoverDelayTimerRef.current = window.setTimeout(() => {
      hoverDelayTimerRef.current = null
      const pending = pendingHoverSampleRef.current
      if (!pending) {
        return
      }
      setHoverSample((previous) => (areHoverSamplesEqual(previous, pending) ? previous : pending))
    }, HOVER_POPOVER_DELAY_MS)
  }, [clearHoverDelayTimer])

  useEffect(() => () => {
    clearHoverDelayTimer()
  }, [clearHoverDelayTimer])

  useEffect(() => {
    if (!open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        onClose()
        return
      }
      if (activeMode !== "layers" || effectiveLayerIndex === null) {
        return
      }
      if (event.key === "ArrowLeft" && effectiveLayerIndex > 0) {
        event.preventDefault()
        onChangeIndex(effectiveLayerIndex - 1)
        return
      }
      if (event.key === "ArrowRight" && effectiveLayerIndex < layers.length - 1) {
        event.preventDefault()
        onChangeIndex(effectiveLayerIndex + 1)
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [activeMode, effectiveLayerIndex, layers.length, onChangeIndex, onClose, open])

  useEffect(() => {
    clearHoverDelayTimer()
    pendingHoverSampleRef.current = null
    surfaceSampleCacheRef.current.clear()
    setHoverSample(null)
    setHoverSurfaceHex(null)
    setPreviewCanvasBuffer(null)
  }, [activeMode, clearHoverDelayTimer, effectiveCanvasSrc, open])

  useEffect(() => {
    if (!hoverSample) {
      setHoverSurfaceHex((previous) => (previous === null ? previous : null))
      return
    }

    const previewBuffer = previewCanvasBuffer
    if (!previewBuffer) {
      setHoverSurfaceHex((previous) => (previous === null ? previous : null))
      return
    }

    const surfaceCacheKey = `${hoverSample.pixelX},${hoverSample.pixelY}`
    const cachedSurface = surfaceSampleCacheRef.current.get(surfaceCacheKey)
    if (cachedSurface !== undefined) {
      setHoverSurfaceHex((previous) => (previous === cachedSurface ? previous : cachedSurface))
      return
    }

    let sampledSurface: string | null = null
    const x = mapPixelToBufferCoordinate(
      hoverSample.pixelX,
      hoverSample.naturalWidth,
      previewBuffer.width,
    )
    const y = mapPixelToBufferCoordinate(
      hoverSample.pixelY,
      hoverSample.naturalHeight,
      previewBuffer.height,
    )

    try {
      const rgba = previewBuffer.context.getImageData(x, y, 1, 1).data
      sampledSurface = rgba[3] <= 8 ? null : rgbToHex(rgba[0], rgba[1], rgba[2])
    } catch {
      sampledSurface = null
    }

    setBoundedCacheValue(
      surfaceSampleCacheRef.current,
      surfaceCacheKey,
      sampledSurface,
      SURFACE_CACHE_LIMIT,
    )
    setHoverSurfaceHex((previous) => (previous === sampledSurface ? previous : sampledSurface))
  }, [hoverSample, previewCanvasBuffer])

  useEffect(() => {
    const magnifierCanvas = magnifierCanvasRef.current
    const context = magnifierCanvas?.getContext("2d")
    if (!magnifierCanvas || !context) {
      return
    }

    context.clearRect(0, 0, magnifierCanvas.width, magnifierCanvas.height)

    if (!hoverSample) {
      return
    }

    const previewBuffer = previewCanvasBuffer
    if (!previewBuffer) {
      return
    }

    const centerX = mapPixelToBufferCoordinate(
      hoverSample.pixelX,
      hoverSample.naturalWidth,
      previewBuffer.width,
    )
    const centerY = mapPixelToBufferCoordinate(
      hoverSample.pixelY,
      hoverSample.naturalHeight,
      previewBuffer.height,
    )

    const sourceSize = MAGNIFIER_SIZE_PX / MAGNIFIER_ZOOM
    const maxSourceX = Math.max(0, previewBuffer.width - sourceSize)
    const maxSourceY = Math.max(0, previewBuffer.height - sourceSize)
    const sourceX = clampNumber(centerX - sourceSize / 2, 0, maxSourceX)
    const sourceY = clampNumber(centerY - sourceSize / 2, 0, maxSourceY)

    context.imageSmoothingEnabled = false
    context.drawImage(
      previewBuffer.context.canvas,
      sourceX,
      sourceY,
      sourceSize,
      sourceSize,
      0,
      0,
      magnifierCanvas.width,
      magnifierCanvas.height,
    )

    const center = magnifierCanvas.width / 2
    context.strokeStyle = "rgba(255, 255, 255, 0.9)"
    context.lineWidth = 1
    context.beginPath()
    context.moveTo(center, 0)
    context.lineTo(center, magnifierCanvas.height)
    context.moveTo(0, center)
    context.lineTo(magnifierCanvas.width, center)
    context.stroke()
  }, [hoverSample, previewCanvasBuffer])

  const activeDiagnostic = useMemo(
    () => diagnosticRegions.find((item) => item.id === resolvedActiveDiagnosticId) ?? null,
    [diagnosticRegions, resolvedActiveDiagnosticId],
  )

  const focusBox = useMemo<CanvasPreviewFocusBox | null>(() => {
    if (!activeDiagnostic?.normalizedBox) {
      return null
    }
    return {
      ...activeDiagnostic.normalizedBox,
      label: activeDiagnostic.title,
      key: `${activeDiagnostic.id}:${focusNonce}`,
    }
  }, [activeDiagnostic, focusNonce])

  const hoverInspectorStyle = hoverSample
    ? (() => {
        const baseStyle = computeHoverInspectorStyle(hoverSample, {
          layerCount: 0,
          showMagnifier: true,
          showLayerDetails: false,
        })
        return baseStyle ? { ...baseStyle, zIndex: 10000 } : null
      })()
    : null

  const hasOverallContext =
    mode !== undefined ||
    initialMode !== undefined ||
    overallPreviewUrl !== undefined ||
    overallStatus !== undefined

  if (!open || typeof document === "undefined") {
    return null
  }
  if (activeMode === "layers" && !activeLayer && !hasOverallContext) {
    return null
  }

  const currentIndex = effectiveLayerIndex ?? 0
  const totalLayers = layers.length
  const layerDialogTitle = activeLayer
    ? `${t("action_layer_nth")}${currentIndex + 1}${t("action_layer_unit")}`
    : t("viewer_mode_layers")
  const overallDialogTitle = snapshotMeta?.objectName
    ? `${t("viewer_mode_overall")} · ${snapshotMeta.objectName}`
    : t("viewer_mode_overall")
  const dialogTitle = activeMode === "overall" ? overallDialogTitle : layerDialogTitle
  const defaultEnglishLayerName = `Layer ${currentIndex + 1}`
  const customSubtitle =
    activeMode === "layers" &&
    activeLayer?.name &&
    activeLayer.name.trim().toLowerCase() !== defaultEnglishLayerName.toLowerCase() &&
    activeLayer.name.trim() !== layerDialogTitle.trim()
      ? activeLayer.name
      : null
  const canGoPrev = activeMode === "layers" && currentIndex > 0
  const canGoNext = activeMode === "layers" && currentIndex < totalLayers - 1
  const dialogWidthClass = isCompact
    ? "w-[94vw] max-w-[94vw]"
    : "w-[90vw] max-w-[1200px]"
  const dialogHeightClass = isCompact
    ? "h-[78vh] max-h-[95vh]"
    : "h-[84vh] max-h-[95vh]"
  const iconButtonClass =
    "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm transition-colors hover:bg-slate-200/60 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-slate-700/50"

  const overallStatusFallbackKey =
    resolvedOverallStatus === "loading"
      ? "viewer_overall_status_loading"
      : resolvedOverallStatus === "failed"
        ? "viewer_overall_status_failed"
        : resolvedOverallStatus === "stale"
          ? "viewer_overall_status_stale"
          : "viewer_overall_status_unmatched"
  const overallStatusText = overallStatusMessage?.trim() || t(overallStatusFallbackKey)

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm"
        style={{ background: "var(--surface-scrim)" }}
        onClick={onClose}
        data-testid="layer-mask-viewer-overlay"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={dialogTitle}
          className={`relative flex flex-col overflow-hidden rounded-2xl border shadow-2xl ${dialogWidthClass} ${dialogHeightClass}`}
          style={{
            borderColor: "var(--surface-outline)",
            background: "var(--surface-panel-strong)",
          }}
          onClick={(event) => event.stopPropagation()}
          data-testid="layer-mask-viewer-dialog"
        >
          <div
            className="flex shrink-0 flex-wrap items-center gap-2.5 border-b px-4 py-2.5"
            style={{ borderColor: "var(--surface-outline)" }}
          >
            <div
              role="tablist"
              aria-label={t("action_preview")}
              className="inline-flex shrink-0 items-center rounded-xl border p-0.5"
              style={{
                borderColor: "var(--surface-outline)",
                background:
                  "color-mix(in srgb, var(--surface-panel-strong) 65%, transparent)",
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === "overall"}
                data-testid="viewer-mode-overall"
                onClick={() => handleModeChange("overall")}
                className="rounded-lg px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  background:
                    activeMode === "overall"
                      ? "var(--studio-accent, #99b2c9)"
                      : "transparent",
                  color:
                    activeMode === "overall"
                      ? "#0f172a"
                      : "var(--surface-text-muted)",
                }}
              >
                {t("viewer_mode_overall")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === "layers"}
                data-testid="viewer-mode-layers"
                onClick={() => handleModeChange("layers")}
                className="rounded-lg px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  background:
                    activeMode === "layers"
                      ? "var(--studio-accent, #99b2c9)"
                      : "transparent",
                  color:
                    activeMode === "layers"
                      ? "#0f172a"
                      : "var(--surface-text-muted)",
                }}
              >
                {t("viewer_mode_layers")}
              </button>
            </div>

            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                className="inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold"
                style={{
                  background:
                    "color-mix(in srgb, var(--surface-text-muted) 16%, transparent)",
                  color: "var(--surface-text-muted)",
                }}
              >
                {activeMode === "overall" ? t("viewer_mode_overall") : layerDialogTitle}
              </span>
              {activeMode === "overall" && snapshotMeta?.objectName ? (
                <span
                  className="truncate text-xs font-medium"
                  style={{ color: "var(--surface-text)" }}
                  title={snapshotMeta.objectName}
                >
                  {snapshotMeta.objectName}
                </span>
              ) : null}
              {activeMode === "overall" && snapshotMeta?.zPlanSummary ? (
                <span
                  className="shrink-0 font-mono text-[11px] tabular-nums"
                  style={{ color: "var(--surface-text-muted)" }}
                >
                  {snapshotMeta.zPlanSummary}
                </span>
              ) : null}
              {activeMode === "layers" && activeLayer?.isViewingSurface && (
                <span
                  data-testid="layer-mask-viewing-badge"
                  className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background:
                      "color-mix(in srgb, var(--surface-text-muted) 14%, transparent)",
                    color: "var(--surface-text)",
                  }}
                >
                  {t("stack_viewing_face_badge")}
                </span>
              )}
              {activeMode === "layers" && activeLayer?.isBuildPlate && (
                <span
                  data-testid="layer-mask-bed-badge"
                  className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background:
                      "color-mix(in srgb, var(--surface-text-muted) 12%, transparent)",
                    color: "var(--surface-text-muted)",
                  }}
                >
                  {t("stack_build_plate_badge")}
                </span>
              )}
              {activeMode === "layers" && activeLayer?.zRangeLabel && (
                <span
                  data-testid="layer-mask-z-range"
                  className="shrink-0 font-mono text-xs tabular-nums"
                  style={{ color: "var(--surface-text-muted)" }}
                >
                  {activeLayer.zRangeLabel}
                </span>
              )}
              {!isCompact && customSubtitle ? (
                <span
                  className="truncate text-sm"
                  style={{ color: "var(--surface-text-muted)" }}
                  title={customSubtitle}
                >
                  {customSubtitle}
                </span>
              ) : null}
            </div>

            {activeMode === "layers" && totalLayers > 0 && (
              <div
                className="inline-flex shrink-0 items-center gap-0.5 rounded-xl border p-1"
                style={{
                  borderColor: "var(--surface-outline)",
                  background:
                    "color-mix(in srgb, var(--surface-panel-strong) 55%, transparent)",
                }}
              >
                <button
                  type="button"
                  className={iconButtonClass}
                  style={{ color: "var(--surface-text-muted)" }}
                  onClick={() => onChangeIndex(Math.max(0, currentIndex - 1))}
                  disabled={!canGoPrev}
                  aria-label={t("action_layer_prev")}
                  title={t("action_layer_prev")}
                >
                  {t("action_layer_prev_arrow")}
                </button>
                <span
                  className="min-w-[3.25rem] select-none px-1 text-center text-xs font-medium tabular-nums"
                  style={{ color: "var(--surface-text-muted)" }}
                >
                  {currentIndex + 1} / {totalLayers}
                </span>
                <button
                  type="button"
                  className={iconButtonClass}
                  style={{ color: "var(--surface-text-muted)" }}
                  onClick={() =>
                    onChangeIndex(Math.min(totalLayers - 1, currentIndex + 1))
                  }
                  disabled={!canGoNext}
                  aria-label={t("action_layer_next")}
                  title={t("action_layer_next")}
                >
                  {t("action_layer_next_arrow")}
                </button>
              </div>
            )}

            <CloseButton label={t("action_close_overlay")} onClick={onClose} />
          </div>

          {activeMode === "overall" &&
            resolvedOverallStatus === "stale" &&
            overallPreviewUrl && (
              <div
                role="status"
                data-testid="viewer-stale-banner"
                className="shrink-0 border-b border-amber-500/40 bg-amber-500/15 px-4 py-2 text-xs font-medium text-amber-900 dark:text-amber-100"
              >
                {overallStatusMessage?.trim() || t("viewer_overall_stale_banner")}
              </div>
            )}

          <div className="relative min-h-0 flex-1 overflow-hidden">
            {effectiveCanvasSrc ? (
              <CanvasPreviewSurface
                src={effectiveCanvasSrc}
                preserveCameraOnSrcChange={true}
                focusNormalizedBox={focusBox}
                alt={dialogTitle}
                className="h-full w-full checkerboard-bg"
                surfaceClassName="cursor-grab active:cursor-grabbing"
                resetLabel={t("zoom_reset")}
                showZoomControls={true}
                resetOnDoubleClick={true}
                minScale={0.25}
                maxScale={8}
                onHoverSample={handlePreviewHoverSample}
                onSurfaceReady={handlePreviewSurfaceReady}
              />
            ) : activeMode === "overall" ? (
              <div
                data-testid="viewer-overall-status"
                data-status={resolvedOverallStatus}
                role="status"
                className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center checkerboard-bg"
              >
                <div
                  className="max-w-md rounded-xl border px-4 py-3 text-sm"
                  style={{
                    borderColor: "var(--surface-outline)",
                    background: "var(--surface-panel-strong)",
                    color: "var(--surface-text)",
                  }}
                >
                  <p className="font-semibold">
                    {t(
                      resolvedOverallStatus === "loading"
                        ? "viewer_overall_status_loading"
                        : resolvedOverallStatus === "failed"
                          ? "viewer_overall_status_failed"
                          : "viewer_overall_status_unmatched",
                    )}
                  </p>
                  {overallStatusText && (
                    <p
                      className="mt-1 text-xs"
                      style={{ color: "var(--surface-text-muted)" }}
                    >
                      {overallStatusText}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div
                data-testid="viewer-layers-empty"
                role="status"
                className="flex h-full w-full items-center justify-center p-6 text-sm checkerboard-bg"
                style={{ color: "var(--surface-text-muted)" }}
              >
                {t("viewer_layers_empty")}
              </div>
            )}
          </div>

          {diagnosticRegions.length > 0 && (
            <div
              data-testid="viewer-diagnostics-strip"
              className="shrink-0 border-t px-4 py-2"
              style={{
                borderColor: "var(--surface-outline)",
                background: "var(--surface-panel)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-xs font-semibold"
                  style={{ color: "var(--surface-text)" }}
                >
                  {t("viewer_diag_strip_title")} ({diagnosticRegions.length})
                </span>
                <button
                  type="button"
                  onClick={() => setDiagnosticsExpanded((prev) => !prev)}
                  className="rounded px-2 py-0.5 text-[11px] hover:bg-slate-200/50 dark:hover:bg-slate-700/40"
                  style={{ color: "var(--surface-text-muted)" }}
                >
                  {diagnosticsExpanded
                    ? t("viewer_diag_collapse")
                    : t("viewer_diag_expand")}
                </button>
              </div>
              {diagnosticsExpanded && (
                <div className="mt-1.5 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto pr-1">
                  {diagnosticRegions.map((item) => {
                    const selected = item.id === resolvedActiveDiagnosticId
                    const targetSwatch = normalizeSwatchHex(item.targetHex)
                    const predictedSwatch = normalizeSwatchHex(item.predictedHex)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid="viewer-diagnostic-item"
                        data-diagnostic-id={item.id}
                        onClick={() => handleDiagnosticSelect(item.id)}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-[11px] transition-colors"
                        style={{
                          borderColor: selected
                            ? "#d97706"
                            : "var(--surface-outline)",
                          background: selected
                            ? "rgba(245, 158, 11, 0.14)"
                            : "var(--surface-panel-strong)",
                          color: "var(--surface-text)",
                        }}
                        title={item.detail}
                      >
                        <span className="shrink-0 rounded bg-amber-500/20 px-1 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
                          {item.kind === "budget_conflict"
                            ? t("viewer_diag_budget_badge")
                            : t("viewer_diag_vector_badge")}
                        </span>
                        {targetSwatch && (
                          <span
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-black/20"
                            style={{ backgroundColor: targetSwatch }}
                            aria-hidden="true"
                          />
                        )}
                        {predictedSwatch && (
                          <span
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-black/20"
                            style={{ backgroundColor: predictedSwatch }}
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate font-medium">{item.title}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {hoverSample && hoverInspectorStyle ? (
        <PreviewHoverInspector
          dataTestId="layer-mask-hover-inspector"
          style={hoverInspectorStyle}
          magnifierCanvasRef={magnifierCanvasRef}
          pixelX={hoverSample.pixelX}
          pixelY={hoverSample.pixelY}
          surfaceHex={hoverSurfaceHex}
          hoverLayerColors={[]}
          layerImagesLoading={false}
          showLayerDetails={false}
          surfaceLabelKey={
            activeMode === "overall"
              ? "viewer_hover_predicted_color"
              : "viewer_hover_surface_color"
          }
          showColorConcepts={activeMode === "overall"}
        />
      ) : null}
    </>,
    document.body,
  )
}
