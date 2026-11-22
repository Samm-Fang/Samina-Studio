import type { CSSProperties } from "react"
import { useI18n } from "../../i18n/context"
import type { HoverLayerColorSample } from "./previewHoverInspectorUtils"
import { MAGNIFIER_SIZE_PX } from "./previewHoverInspectorUtils"
import { getHoverInspectorLayout } from "./previewHoverInspectorUtils"
import { formatDisplayLayerLabelParts } from "../../utils/layerLabels"

export interface EnrichedHoverLayerColorSample extends HoverLayerColorSample {
  zRangeLabel?: string | null
  physicalSliceIndex?: number | null
  isViewingSurface?: boolean
  isBuildPlate?: boolean
  materialName?: string | null
  extruderIndex?: number | null
}

interface PreviewHoverInspectorProps {
  dataTestId: string
  style: CSSProperties
  magnifierCanvasRef: React.RefObject<HTMLCanvasElement | null>
  pixelX: number
  pixelY: number
  surfaceHex: string | null
  hoverLayerColors: EnrichedHoverLayerColorSample[]
  layerImagesLoading: boolean
  showMagnifier?: boolean
  showLayerDetails?: boolean
}

export default function PreviewHoverInspector({
  dataTestId,
  style,
  magnifierCanvasRef,
  pixelX,
  pixelY,
  surfaceHex,
  hoverLayerColors,
  layerImagesLoading,
  showMagnifier = true,
  showLayerDetails = true,
}: PreviewHoverInspectorProps) {
  const { t, lang } = useI18n()
  const layerLayout = getHoverInspectorLayout(hoverLayerColors.length, showLayerDetails)

  return (
    <div
      className="pointer-events-none fixed z-[60]"
      style={style}
      data-testid={dataTestId}
    >
      <div
        className="flex flex-col overflow-hidden rounded-xl border p-2 text-slate-900 shadow-xl backdrop-blur-sm dark:text-slate-100"
        data-layout-columns={layerLayout.columns}
        data-dense-grid={layerLayout.isDenseGrid ? "true" : undefined}
        style={{
          width: `${layerLayout.widthPx}px`,
          maxWidth: "calc(100vw - 16px)",
          maxHeight: "calc(100vh - 16px)",
          borderColor: "var(--surface-outline)",
          background: "var(--surface-panel-strong)",
        }}
      >
        {showMagnifier && (
          <div
            className="relative overflow-hidden rounded-md border"
            style={{ borderColor: "var(--surface-outline)" }}
          >
            <canvas
              ref={magnifierCanvasRef}
              width={MAGNIFIER_SIZE_PX}
              height={MAGNIFIER_SIZE_PX}
              className="h-[152px] w-[152px]"
              aria-label={t("viewer_hover_magnifier")}
            />
            <span
              className="absolute left-2 top-2 rounded border px-1.5 py-0.5 text-[10px]"
              style={{
                borderColor: "var(--surface-outline)",
                background: "var(--surface-section-muted)",
              }}
            >
              {t("viewer_hover_magnifier")}
            </span>
          </div>
        )}

        <div className="mt-2 space-y-1 text-[11px]">
          <div className="flex items-center justify-between">
            <span>{t("viewer_hover_pixel")}</span>
            <span className="font-mono">({pixelX}, {pixelY})</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>{t("viewer_hover_surface_color")}</span>
            <span className="inline-flex items-center gap-1.5 font-mono">
              <span
                className="h-3 w-3 rounded border"
                style={{
                  borderColor: "var(--surface-outline)",
                  backgroundColor: surfaceHex ? `#${surfaceHex}` : "transparent",
                }}
              />
              {surfaceHex ? `#${surfaceHex}` : t("viewer_hover_transparent")}
            </span>
          </div>
        </div>

        {showLayerDetails && (
          <div
            className="mt-2 border-t pt-2"
            style={{ borderColor: "var(--surface-outline)" }}
          >
            <div className="mb-1 text-[11px] font-semibold">
              {t("viewer_hover_layers_title")}
            </div>
            {layerImagesLoading && hoverLayerColors.length === 0 ? (
              <p className="text-[11px]">{t("viewer_hover_loading_layers")}</p>
            ) : hoverLayerColors.length > 0 ? (
              <ul
                className={
                  layerLayout.isDenseGrid
                    ? layerLayout.columns >= 4
                      ? "grid grid-cols-4 gap-x-1.5 gap-y-[3px] text-[10px]"
                      : "grid grid-cols-3 gap-x-2 gap-y-[3px] text-[10px]"
                    : layerLayout.isCompactGrid
                      ? "grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]"
                      : "space-y-1 text-[11px]"
                }
              >
                {hoverLayerColors.map((layer) => {
                  const layerLabel = formatDisplayLayerLabelParts(layer.displayIndex - 1, t, lang)
                  const viewingCue =
                    layer.isViewingSurface === false
                      ? null
                      : layerLabel.viewerSuffix
                  const metaSuffixParts: string[] = []
                  if (layer.zRangeLabel) {
                    metaSuffixParts.push(layer.zRangeLabel)
                  }
                  if (layer.isBuildPlate) {
                    metaSuffixParts.push(t("stack_build_plate_badge"))
                  }
                  const extruderMaterialLabel =
                    layer.materialName && layer.extruderIndex
                      ? `E${layer.extruderIndex} ${layer.materialName}`
                      : layer.materialName ?? null
                  if (layerLayout.isDenseGrid) {
                    const denseLayerCode = `L${layer.displayIndex}`
                    const denseExtruderCode = layer.extruderIndex ? `E${layer.extruderIndex}` : null
                    const denseTitle = [
                      layerLabel.label,
                      viewingCue,
                      ...metaSuffixParts,
                      extruderMaterialLabel,
                      layer.colorHex ? `#${layer.colorHex}` : t("viewer_hover_transparent"),
                    ]
                      .filter(Boolean)
                      .join(" · ")
                    return (
                      <li
                        key={`${layer.displayIndex}-${layer.layerName}`}
                        data-testid={`hover-layer-row-${layer.displayIndex}`}
                        title={denseTitle}
                        className="flex h-[18px] min-w-0 items-center justify-between gap-1 leading-none"
                      >
                        <span className="shrink-0 font-mono text-[10px] font-medium tabular-nums">
                          {denseLayerCode}
                        </span>
                        <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[9.5px] tabular-nums">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded border"
                            style={{
                              borderColor: "var(--surface-outline)",
                              backgroundColor: layer.colorHex ? `#${layer.colorHex}` : "transparent",
                            }}
                          />
                          <span className="truncate">
                            {layer.colorHex ? `#${layer.colorHex}` : t("viewer_hover_transparent")}
                          </span>
                          {denseExtruderCode && (
                            <span
                              className="shrink-0 text-[9px]"
                              style={{ color: "var(--surface-text-muted)" }}
                            >
                              {denseExtruderCode}
                            </span>
                          )}
                        </span>
                      </li>
                    )
                  }
                  return (
                    <li
                      key={`${layer.displayIndex}-${layer.layerName}`}
                      data-testid={`hover-layer-row-${layer.displayIndex}`}
                      className={
                        layerLayout.isCompactGrid
                          ? "flex min-w-0 items-start justify-between gap-1"
                          : "flex items-start justify-between gap-2"
                      }
                    >
                      <span className="min-w-0 leading-tight">
                        <span className="block truncate">{layerLabel.label}</span>
                        {!layerLayout.isCompactGrid && viewingCue && (
                          <span
                            className="block text-[9px] font-normal leading-tight"
                            style={{ color: "var(--surface-text-muted)" }}
                          >
                            {viewingCue}
                          </span>
                        )}
                        {metaSuffixParts.length > 0 && (
                          <span
                            className="block truncate font-mono text-[9px] font-normal leading-tight tabular-nums"
                            style={{ color: "var(--surface-text-muted)" }}
                          >
                            {metaSuffixParts.join(" · ")}
                          </span>
                        )}
                      </span>
                      <span className="inline-flex min-w-0 shrink-0 flex-col items-end font-mono leading-tight">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded border"
                            style={{
                              borderColor: "var(--surface-outline)",
                              backgroundColor: layer.colorHex ? `#${layer.colorHex}` : "transparent",
                            }}
                          />
                          {layer.colorHex ? `#${layer.colorHex}` : t("viewer_hover_transparent")}
                        </span>
                        {extruderMaterialLabel && (
                          <span
                            className="max-w-[110px] truncate font-sans text-[9px]"
                            style={{ color: "var(--surface-text-muted)" }}
                            title={extruderMaterialLabel}
                          >
                            {extruderMaterialLabel}
                          </span>
                        )}
                      </span>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="text-[11px]">{t("viewer_hover_no_layer_data")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
