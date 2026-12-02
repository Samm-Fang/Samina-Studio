import { useMemo, useState, useRef, useEffect } from "react"
import { createPortal } from "react-dom"
import { useStore } from "zustand"
import { buildLayerImagesSourceKey, CONVERTER_ERROR_KEYS, resolveConverterSourceSelection, useConverterStore } from "../../stores/converter"
import Button from "../ui/Button"
import Checkbox from "../ui/Checkbox"
import { useSettingsStore } from "../../stores/settingsStore"
import { cardDividerClass } from "../ui/panelPrimitives"
import BatchResultSummary from "../ui/BatchResultSummary"
import LayerMaskViewerDialog, {
  type LayerMaskViewerDiagnosticRegion,
  type LayerMaskViewerDialogLayer,
  type LayerMaskViewerMode,
  type LayerMaskViewerOverallStatus,
} from "../ui/LayerMaskViewerDialog"
import BedSizeSelector from "./BedSizeSelector"
import SlicerSelector from "./SlicerSelector"
import { StatusBanner } from "../ui/panelPrimitives"
import { useI18n } from "../../i18n/context"
import { tRuntime } from "../../i18n/runtime"
import { useWorkspaceMode } from "../../hooks/useWorkspaceMode"
import { apiErrorToVisibleMessage } from "../../api/client"
import {
  exportShareCard,
  exportSidecar,
  MODEL_SURFACE_RECIPE_EXPORT_UNAVAILABLE_ERROR,
} from "../../recipe/importFlow"
import { getProjectWorkspace } from "../../project/workspace"
import { usePlatePreviewStore } from "../../project/platePreview"
import { resolveWorkbenchExportPlan } from "../../project/plateExport"
import {
  buildOpticalLayerZMap,
  buildOwnedLayerImagesKey,
  formatOpticalSliceZSummary,
  resolveEffectivePhysicalFace,
} from "../../project/physicalStackPlan"
import { getLayerImagesMetadata } from "../../stores/converter/previewArtifacts"
import {
  buildCreativeDraftKey,
  useCreativeDraftStore,
  writeToolSnapshotToConverter,
  type CreativeToolId,
} from "../../studio/creativeDraftStore"

const CREATIVE_DRAFT_TOOLS: readonly CreativeToolId[] = ["puzzle", "relief", "cloisonne"]

const EMPTY_LAYER_IMAGES: LayerMaskViewerDialogLayer[] = []
const EXPORT_NO_IMAGE_MESSAGE = "No image file loaded"
const EXPORT_NO_PREVIEW_MESSAGE = "No preview available — please generate a preview first"
const EXPORT_PREVIEW_LOAD_MESSAGE = "Failed to load preview image for cover"
const GENERIC_HTTP_STATUS_ERROR_RE =
  /(?:Request failed with status code|HTTP(?:\s+error)?|status(?:\s+code)?)\s*\d{3}\b/i

function hasApiErrorResponse(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "response" in error)
}

function shouldUseApiErrorLanguage(error: unknown): boolean {
  if (hasApiErrorResponse(error)) {
    return true
  }
  const message = error instanceof Error ? error.message.trim() : ""
  return GENERIC_HTTP_STATUS_ERROR_RE.test(message)
}

/** Compact stroke icons for the ghost action row. 幽灵操作行的线性图标。 */
function DownloadIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}

function EyeIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function resolveRecipeExportError(error: unknown, t: (key: string) => string): string {
  if (error instanceof Error) {
    if (error.message === 'file_save_failed' || error.message === 'file_save_too_large') return t(error.message)
    if (error.message === EXPORT_NO_IMAGE_MESSAGE) {
      return t("recipe_export_error_no_image")
    }
    if (error.message === EXPORT_NO_PREVIEW_MESSAGE) {
      return t("recipe_export_error_no_preview")
    }
    if (error.message === EXPORT_PREVIEW_LOAD_MESSAGE) {
      return t("recipe_export_error_preview_load")
    }
    if (error.message === MODEL_SURFACE_RECIPE_EXPORT_UNAVAILABLE_ERROR) {
      return t("recipe_export_model_surface_unavailable")
    }
    if (
      error.message === t("recipe_export_wait_edits") ||
      error.message === tRuntime("recipe_export_wait_edits")
    ) {
      return t("recipe_export_wait_edits")
    }
  }
  if (shouldUseApiErrorLanguage(error)) {
    return apiErrorToVisibleMessage(error, t("recipe_export_error_unknown"))
  }
  return t("recipe_export_error_unknown")
}

export interface ActionBarExternalViewerRequest {
  nonce: number
  mode?: LayerMaskViewerMode
  diagnosticId?: string | null
}

export interface ActionBarProps {
  previewContainer?: HTMLElement | null
  outputContainer?: HTMLElement | null
  externalViewerRequest?: ActionBarExternalViewerRequest | null
  hideSingleObjectPreview?: boolean
  onOpenGlobalPreview?: () => void
}

export default function ActionBar({
  previewContainer,
  outputContainer,
  externalViewerRequest = null,
  hideSingleObjectPreview = false,
  onOpenGlobalPreview,
}: ActionBarProps = {}) {
  const { t } = useI18n()
  const workspace = useWorkspaceMode()
  const projectWorkspace = getProjectWorkspace()
  const projectId = useStore(projectWorkspace.project, (s) => s.document.id)
  const projectEpoch = useStore(projectWorkspace.project, (s) => s.projectEpoch)
  const projectObjects = useStore(projectWorkspace.project, (s) => s.document.objects)
  const projectPlate = useStore(projectWorkspace.project, (s) => s.document.plate)
  const selectedObjectId = useStore(projectWorkspace.project, (s) => s.selectedObjectId)
  const workingImageRevision = useMemo(
    () => projectObjects.find((obj) => obj.id === selectedObjectId)?.workingImage.revision ?? null,
    [projectObjects, selectedObjectId],
  )
  const plateExport = useStore(projectWorkspace.ui, (s) => s.plateExport)
  const plateExportStale = useStore(projectWorkspace.ui, (s) => s.plateExportStale)
  const projectBusy = useStore(projectWorkspace.ui, (s) => s.busy)
  const platePreviewRunning = usePlatePreviewStore((s) => s.isRunning)
  const placedObjectCount = useMemo(
    () => projectObjects.filter((obj) => obj.placement === "plate").length,
    [projectObjects],
  )
  const objectDerived = useStore(projectWorkspace.project, (s) =>
    selectedObjectId ? s.derived[selectedObjectId] ?? null : null,
  )
  // Subscribe to creative draft changes so confirmed vs unapplied tool flags re-evaluate immediately.
  useCreativeDraftStore((s) => s.entries)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerMode, setViewerMode] = useState<LayerMaskViewerMode>("layers")
  const [zoomedLayerIdx, setZoomedLayerIdx] = useState<number | null>(null)
  const [activeDiagnosticId, setActiveDiagnosticId] = useState<string | null>(null)
  const lastExternalViewerNonceRef = useRef<number | null>(null)
  const fetchedLayerSourceRef = useRef<string | null>(null)

  const imageFile = useConverterStore((s) => s.imageFile)
  const lut_name = useConverterStore((s) => s.lut_name)
  const lut_names = useConverterStore((s) => s.lut_names)
  const lutListFull = useConverterStore((s) => s.lutListFull)
  const legacyCatalogGroups = useConverterStore((s) => s.legacyCatalogGroups)
  const sourceVersion = useConverterStore((s) => s.source_version)
  const autoReplaceGradientBanding = useSettingsStore((s) => s.autoReplaceGradientBanding)
  const setAutoReplaceGradientBanding = useSettingsStore((s) => s.setAutoReplaceGradientBanding)
  const selectedNativeBrandKey = useConverterStore((s) => s.selectedNativeBrandKey)
  const selectedNativeDbNames = useConverterStore((s) => s.selectedNativeDbNames)
  const nativeBrandGroups = useConverterStore((s) => s.nativeBrandGroups)
  const nativeColorLayers = useConverterStore((s) => s.color_layers)
  const nativeLayerHeightMm = useConverterStore((s) => s.layer_height_mm)
  const selectedMaterialDirNames = useConverterStore((s) => s.selectedMaterialDirNames)
  const materialLayerCount = useConverterStore((s) => s.materialLayerCount)
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm)
  const isLoading = useConverterStore((s) => s.isLoading)
  const isGenerating = useConverterStore((s) => s.isGenerating)
  const replacePreviewLoading = useConverterStore((s) => s.replacePreviewLoading)
  const previewAutoRefreshPending = useConverterStore((s) => s.previewAutoRefreshPending)
  const contentCommitStatus = useConverterStore((s) => s.contentCommitStatus)
  const reconcileUnknownContentCommit = useConverterStore((s) => s.reconcileUnknownContentCommit)
  const error = useConverterStore((s) => s.error)
  const previewImageUrl = useConverterStore((s) => s.previewImageUrl)
  const previewBaseImageUrl = useConverterStore((s) => s.previewBaseImageUrl)
  const previewPixelWidth = useConverterStore((s) => s.previewPixelWidth)
  const previewPixelHeight = useConverterStore((s) => s.previewPixelHeight)
  const previewWidthMm = useConverterStore((s) => s.preview_width_mm)
  const previewHeightMm = useConverterStore((s) => s.preview_height_mm)
  const targetWidthMm = useConverterStore((s) => s.target_width_mm)
  const targetHeightMm = useConverterStore((s) => s.target_height_mm)
  const colorAllocationDiagnostics = useConverterStore((s) => s.colorAllocationDiagnostics)
  const vectorDiagnostics = useConverterStore((s) => s.vectorDiagnostics)
  const submitPreview = useConverterStore((s) => s.submitPreview)
  const openNativeMaterialSelection = useConverterStore((s) => s.openNativeMaterialSelection)
  const nativeMaterialSelectionLoading = useConverterStore((s) => s.nativeMaterialSelectionLoading)
  const submitFullPipeline = useConverterStore((s) => s.submitFullPipeline)
  const threemfDiskPath = useConverterStore((s) => s.threemfDiskPath)
  const downloadUrl = useConverterStore((s) => s.downloadUrl)
  const backingOutput = useConverterStore((s) => s.backingOutput)
  const separatedBacking = useConverterStore((s) => s.separate_backing)
  const backingInfillDensityPercent = useConverterStore((s) => s.backing_infill_density_percent)
  const modelingMode = useConverterStore((s) => s.modeling_mode)
  const puzzleEnabled = useConverterStore((s) => s.puzzleEnabled)
  const enableRelief = useConverterStore((s) => s.enable_relief)
  const enableCloisonne = useConverterStore((s) => s.enable_cloisonne)
  const enableFridgeMagnet = useConverterStore((s) => s.enable_fridge_magnet)
  const enableCoating = useConverterStore((s) => s.enable_coating)
  const enableOutline = useConverterStore((s) => s.enable_outline)
  const addLoop = useConverterStore((s) => s.add_loop)
  const generateWarnings = useConverterStore((s) => s.generateWarnings)
  const sessionId = useConverterStore((s) => s.sessionId)
  const largeFormatEnabled = useConverterStore((s) => s.largeFormatEnabled)
  const modelSurfaceEnabled = useConverterStore((s) => s.modelSurfaceEnabled)

  const batchMode = useConverterStore((s) => s.batchMode)
  const batchFiles = useConverterStore((s) => s.batchFiles)
  const batchLoading = useConverterStore((s) => s.batchLoading)
  const batchResult = useConverterStore((s) => s.batchResult)
  const submitBatch = useConverterStore((s) => s.submitBatch)

  const fetchLayerImages = useConverterStore((s) => s.fetchLayerImages)
  const layerImagesLoading = useConverterStore((s) => s.layerImagesLoading)
  const layerImages = useConverterStore((s) => s.layerImages)
  const layerImagesSourceKey = useConverterStore((s) => s.layerImagesSourceKey)
  const colorMode = useConverterStore((s) => s.color_mode)
  const structureMode = useConverterStore((s) => s.structure_mode)
  const spacerThick = useConverterStore((s) => s.spacer_thick)
  const selectedLutInfo = useConverterStore((s) => s.selectedLutInfo)
  const materialDynamicLayerCountEnabled = useConverterStore((s) => s.materialDynamicLayerCountEnabled)
  const materialMaxLayerCount = useConverterStore((s) => s.materialMaxLayerCount)
  const materialBackingMaterialDirName = useConverterStore((s) => s.materialBackingMaterialDirName)
  const selectionDocument = useConverterStore((s) => s.selectionDocument)
  const regionReplacementCount = useConverterStore((s) => s.regionReplacementCount)
  const layerImagesBaseKey = useMemo(
    () =>
      buildLayerImagesSourceKey({
        sessionId,
        previewBaseImageUrl,
        previewImageUrl,
        selectionDocument,
        regionReplacementCount,
        source_version: sourceVersion,
        color_mode: colorMode,
        color_layers: nativeColorLayers,
        layer_height_mm: nativeLayerHeightMm,
        materialLayerCount,
        materialLayerHeightMm,
        materialDynamicLayerCountEnabled,
        materialMaxLayerCount,
        materialBackingMaterialDirName,
        selectedLutInfo,
      }),
    [
      colorMode,
      materialBackingMaterialDirName,
      materialDynamicLayerCountEnabled,
      materialLayerCount,
      materialLayerHeightMm,
      materialMaxLayerCount,
      nativeColorLayers,
      nativeLayerHeightMm,
      previewBaseImageUrl,
      previewImageUrl,
      regionReplacementCount,
      selectedLutInfo,
      selectionDocument,
      sessionId,
      sourceVersion,
    ],
  )
  const layerImagesCurrentKey = useMemo(
    () =>
      buildOwnedLayerImagesKey(layerImagesBaseKey, {
        projectId,
        projectEpoch,
        objectId: selectedObjectId,
        workingImageRevision,
        plateZBoundariesUm: projectPlate.zBoundariesUm,
      }),
    [
      layerImagesBaseKey,
      projectEpoch,
      projectId,
      projectPlate.zBoundariesUm,
      selectedObjectId,
      workingImageRevision,
    ],
  )
  const sourceSelection = useMemo(
    () =>
      resolveConverterSourceSelection({
        source_version: sourceVersion,
        lut_name,
        lut_names,
        nativeBrandGroups,
        selectedNativeBrandKey,
        selectedNativeDbNames,
        color_layers: nativeColorLayers,
        layer_height_mm: nativeLayerHeightMm,
        selectedMaterialDirNames,
        materialLayerCount,
        materialLayerHeightMm,
        lutListFull,
        legacyCatalogGroups,
      }),
    [
      sourceVersion,
      lut_name,
      lut_names,
      nativeBrandGroups,
      selectedNativeBrandKey,
      selectedNativeDbNames,
      nativeColorLayers,
      nativeLayerHeightMm,
      selectedMaterialDirNames,
      materialLayerCount,
      materialLayerHeightMm,
      lutListFull,
      legacyCatalogGroups,
    ],
  )

  const [isExporting, setIsExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const canSubmit = !!imageFile && sourceSelection.isReady
  const canPreviewPlate =
    Boolean(previewContainer) && placedObjectCount > 0 && sourceSelection.isReady
  const canRunPreview = canSubmit || canPreviewPlate
  const previewBusy = isLoading || platePreviewRunning
  const largeFormatModelSurfaceConflict = largeFormatEnabled && modelSurfaceEnabled
  const canBatchSubmit = batchFiles.length > 0 && sourceSelection.isReady
  const activeObjectId = projectWorkspace.bridge.activeObjectId ?? selectedObjectId
  const exportPlan = resolveWorkbenchExportPlan({
    inWorkbench: Boolean(outputContainer),
    projectId,
    objects: projectObjects,
    plate: projectPlate,
    activeObjectId,
    liveState: {
      batchMode,
      puzzleEnabled,
      largeFormatEnabled,
      modelSurfaceEnabled,
      separate_backing: separatedBacking,
      backingOutput,
      backing_infill_density_percent: backingInfillDensityPercent,
      modeling_mode: modelingMode,
      enable_relief: enableRelief,
      enable_cloisonne: enableCloisonne,
      enable_fridge_magnet: enableFridgeMagnet,
      enable_coating: enableCoating,
      enable_outline: enableOutline,
      add_loop: addLoop,
    },
    hasActiveImage: !!imageFile,
    sourceReady: sourceSelection.isReady,
    batchReady: canBatchSubmit,
    largeFormatModelSurfaceConflict,
  })
  const reusablePlateOutput = Boolean(
    !plateExportStale && plateExport && downloadUrl === plateExport.downloadUrl,
  )
  const dedicatedTargetMatchesActive =
    exportPlan.kind !== "dedicated-single" ||
    !exportPlan.targetObjectId ||
    activeObjectId === exportPlan.targetObjectId
  const outputDownloadUrl =
    exportPlan.kind === "blocked"
      ? null
      : exportPlan.kind === "plate"
        ? (reusablePlateOutput ? downloadUrl : null)
        : (dedicatedTargetMatchesActive ? downloadUrl : null)
  const outputDiskPath =
    exportPlan.kind === "blocked"
      ? null
      : exportPlan.kind === "plate"
        ? (reusablePlateOutput ? threemfDiskPath : null)
        : (dedicatedTargetMatchesActive ? threemfDiskPath : null)
  // Retained downloads remain available when the current modes cannot generate.
  const retainedDownloadAllowed =
    exportPlan.kind === "dedicated-single" && Boolean(outputDownloadUrl || outputDiskPath)
  const canSubmitSlicerOutput = exportPlan.canSubmit || retainedDownloadAllowed
  const singleSourceHintKey =
    sourceVersion === "material"
      ? "action_select_material_hint"
      : sourceVersion === "native"
        ? "action_select_native_hint"
        : "action_select_lut_hint"
  const singleCombinedHintKey =
    sourceVersion === "material"
      ? "action_upload_hint_material"
      : sourceVersion === "native"
        ? "action_upload_hint_native"
        : "action_upload_hint"
  const singleSubmitHintKey = canSubmit
    ? null
    : imageFile
      ? singleSourceHintKey
      : sourceSelection.isReady
        ? "action_upload_image_hint"
        : singleCombinedHintKey
  const batchUploadHintKey =
    sourceVersion === "material"
      ? "action_batch_upload_hint_material"
      : sourceVersion === "native"
        ? "action_batch_upload_hint_native"
        : "action_batch_upload_hint"
  const previewDisplayUrl = previewBaseImageUrl ?? previewImageUrl
  const rawActiveLayerImages = useMemo(
    () =>
      layerImagesSourceKey === layerImagesCurrentKey ? layerImages : EMPTY_LAYER_IMAGES,
    [layerImages, layerImagesCurrentKey, layerImagesSourceKey],
  )
  const effectiveFace = useMemo(
    () =>
      resolveEffectivePhysicalFace({
        sourceVersion,
        colorMode,
        structureMode,
        enableRelief,
        enableCloisonne,
      }),
    [colorMode, enableCloisonne, enableRelief, sourceVersion, structureMode],
  )
  const activeLayerImages = useMemo<LayerMaskViewerDialogLayer[]>(() => {
    if (rawActiveLayerImages.length === 0) return EMPTY_LAYER_IMAGES
    const layerMeta = getLayerImagesMetadata(layerImagesSourceKey)
    const effectiveLayerHeightMm =
      layerMeta?.layerHeightMm ??
      (sourceVersion === "material"
        ? materialLayerHeightMm > 0
          ? materialLayerHeightMm
          : 0.08
        : nativeLayerHeightMm ?? selectedLutInfo?.layer_height_mm ?? 0.08)
    const plan = buildOpticalLayerZMap({
      opticalLayerCount: rawActiveLayerImages.length,
      opticalLayerHeightMm: effectiveLayerHeightMm,
      backingThicknessMm: spacerThick,
      face: effectiveFace,
      plateZBoundariesUm: projectPlate.zBoundariesUm,
    })
    return rawActiveLayerImages.map((layer, idx) => {
      const opticalIdx =
        typeof layer.layer_index === "number" && layer.layer_index >= 0
          ? layer.layer_index
          : idx
      const slices = plan.opticalSlicesByMatrixIndex.get(opticalIdx)
      return {
        ...layer,
        zRangeLabel: formatOpticalSliceZSummary(slices),
        isViewingSurface: Boolean(slices?.some((slice) => slice.isViewingSurface)),
        isBuildPlate: Boolean(slices?.some((slice) => slice.isBuildPlate)),
      }
    })
  }, [
    effectiveFace,
    layerImagesSourceKey,
    materialLayerHeightMm,
    nativeLayerHeightMm,
    projectPlate.zBoundariesUm,
    rawActiveLayerImages,
    selectedLutInfo?.layer_height_mm,
    sourceVersion,
    spacerThick,
  ])
  const activeObject = useMemo(
    () => projectObjects.find((obj) => obj.id === selectedObjectId) ?? null,
    [projectObjects, selectedObjectId],
  )
  const noActiveObjectInProject =
    projectObjects.length > 0 && selectedObjectId === null && imageFile === null
  const hasPreview = !!previewDisplayUrl && !!sessionId && !noActiveObjectInProject

  const isObjectDerivedStale = Boolean(
    selectedObjectId &&
      objectDerived?.status === "dirty" &&
      Object.keys(objectDerived.artifacts ?? {}).length > 0,
  )
  const isLayerKeyStale = Boolean(
    layerImagesSourceKey !== null &&
      layerImagesSourceKey !== layerImagesCurrentKey &&
      !layerImagesLoading,
  )
  const isPreviewStale = Boolean(
    hasPreview &&
      (previewAutoRefreshPending || isObjectDerivedStale || isLayerKeyStale),
  )
  const overallStatus: LayerMaskViewerOverallStatus =
    isLoading || replacePreviewLoading
      ? "loading"
      : error && !hasPreview
        ? "failed"
        : !hasPreview
          ? "unmatched"
          : isPreviewStale
            ? "stale"
            : "ready"
  const overallStatusMessage =
    overallStatus === "failed" && error
      ? t(error)
      : overallStatus === "stale"
        ? t("viewer_overall_stale_banner")
        : overallStatus === "loading"
          ? t("viewer_overall_status_loading")
          : overallStatus === "unmatched"
            ? t("viewer_overall_status_unmatched")
            : null

  const diagnosticRegions = useMemo<LayerMaskViewerDiagnosticRegion[]>(() => {
    const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
    const items: LayerMaskViewerDiagnosticRegion[] = []

    const physW =
      (previewWidthMm && previewWidthMm > 0 ? previewWidthMm : null) ??
      (activeObject && activeObject.transform.widthMm > 0 ? activeObject.transform.widthMm : null) ??
      (targetWidthMm > 0 ? targetWidthMm : null)
    const physH =
      (previewHeightMm && previewHeightMm > 0 ? previewHeightMm : null) ??
      (activeObject && activeObject.transform.heightMm > 0 ? activeObject.transform.heightMm : null) ??
      (targetHeightMm > 0 ? targetHeightMm : null) ??
      (physW && previewPixelWidth && previewPixelHeight && previewPixelWidth > 0 && previewPixelHeight > 0
        ? physW * (previewPixelHeight / previewPixelWidth)
        : null)

    const conflictRegions = colorAllocationDiagnostics?.budget_conflict_regions ?? []
    // extract_vector_region_features encodes synthetic bbox_px at 10 px/mm in vector mode
    // regardless of svg_pixels_per_mm or the 1600px preview cap; normalize against physW/physH * 10.
    const conflictNormW =
      modelingMode === "vector" && physW && physW > 0
        ? physW * 10
        : previewPixelWidth
    const conflictNormH =
      modelingMode === "vector" && physH && physH > 0
        ? physH * 10
        : previewPixelHeight
    for (const region of conflictRegions) {
      let normalizedBox: { x0: number; y0: number; x1: number; y1: number } | null = null
      if (
        Array.isArray(region.bbox_px) &&
        region.bbox_px.length >= 4 &&
        conflictNormW &&
        conflictNormW > 0 &&
        conflictNormH &&
        conflictNormH > 0
      ) {
        const [bx0, by0, bx1, by1] = region.bbox_px
        if ([bx0, by0, bx1, by1].every((n) => typeof n === "number" && Number.isFinite(n))) {
          normalizedBox = {
            x0: clamp01(bx0 / conflictNormW),
            y0: clamp01(by0 / conflictNormH),
            x1: clamp01(bx1 / conflictNormW),
            y1: clamp01(by1 / conflictNormH),
          }
        }
      }
      items.push({
        id: `p06-${String(region.region_id)}`,
        kind: "budget_conflict",
        title: `${region.source_hex} → ${region.merged_into_hex}`,
        detail: t("palette_budget_conflict_lost_de00").replace(
          "{de00}",
          region.lost_contrast_de00.toFixed(2),
        ),
        normalizedBox,
        targetHex: region.target_hex ?? region.source_hex,
        predictedHex: region.merged_into_hex,
      })
    }

    vectorDiagnostics.forEach((diag, idx) => {
      let normalizedBox: { x0: number; y0: number; x1: number; y1: number } | null = null
      if (
        Array.isArray(diag.bbox_mm) &&
        diag.bbox_mm.length >= 4 &&
        physW &&
        physW > 0 &&
        physH &&
        physH > 0
      ) {
        const [mx0, my0, mx1, my1] = diag.bbox_mm
        if (
          [mx0, my0, mx1, my1].every((n) => typeof n === "number" && Number.isFinite(n)) &&
          (mx1 > mx0 || my1 > my0)
        ) {
          normalizedBox = {
            x0: clamp01(mx0 / physW),
            y0: clamp01(my0 / physH),
            x1: clamp01(mx1 / physW),
            y1: clamp01(my1 / physH),
          }
        }
      }
      items.push({
        id: `p07-${diag.kind}-${diag.region_index}-${idx}`,
        kind: "vector_printability",
        title: `${diag.kind} #${diag.region_index}`,
        detail: diag.message,
        normalizedBox,
      })
    })

    return items
  }, [
    activeObject,
    colorAllocationDiagnostics?.budget_conflict_regions,
    modelingMode,
    previewHeightMm,
    previewPixelHeight,
    previewPixelWidth,
    previewWidthMm,
    t,
    targetHeightMm,
    targetWidthMm,
    vectorDiagnostics,
  ])

  const zPlanSummary = useMemo(() => {
    if (activeLayerImages.length === 0) return null
    const first = activeLayerImages[0]?.zRangeLabel
    const last = activeLayerImages[activeLayerImages.length - 1]?.zRangeLabel
    if (first && last && first !== last) {
      return `${first} … ${last}`
    }
    return first ?? last ?? null
  }, [activeLayerImages])

  useEffect(() => {
    if (!sessionId || !layerImagesCurrentKey) {
      fetchedLayerSourceRef.current = null
      return
    }

    if (
      !hasPreview ||
      isLoading ||
      layerImagesLoading ||
      activeLayerImages.length > 0
    ) {
      return
    }

    if (fetchedLayerSourceRef.current === layerImagesCurrentKey) {
      return
    }

    const requestedKey = layerImagesCurrentKey
    fetchedLayerSourceRef.current = requestedKey
    void Promise.resolve(fetchLayerImages(requestedKey)).catch(() => {
      // Keep fetchedLayerSourceRef pinned to requestedKey so transient/404
      // failures do not trigger an unbounded retry loop; a new key or manual
      // preview re-run will trigger a fresh fetch.
    })
  }, [
    activeLayerImages.length,
    fetchLayerImages,
    hasPreview,
    isLoading,
    layerImagesCurrentKey,
    layerImagesLoading,
    sessionId,
  ])

  useEffect(() => {
    setViewerOpen(false)
    setZoomedLayerIdx(null)
    setActiveDiagnosticId(null)
  }, [selectedObjectId, projectEpoch, workingImageRevision])

  useEffect(() => {
    setActiveDiagnosticId(null)
  }, [sessionId, layerImagesCurrentKey])

  useEffect(() => {
    if (
      !externalViewerRequest ||
      externalViewerRequest.nonce === lastExternalViewerNonceRef.current
    ) {
      return
    }
    lastExternalViewerNonceRef.current = externalViewerRequest.nonce
    const nextMode = externalViewerRequest.mode ?? "overall"
    setViewerMode(nextMode)
    if (nextMode === "layers") {
      setZoomedLayerIdx((prev) =>
        prev !== null && activeLayerImages[prev]
          ? prev
          : activeLayerImages.length > 0
            ? 0
            : null,
      )
    }
    setActiveDiagnosticId(externalViewerRequest.diagnosticId ?? null)
    setViewerOpen(true)
  }, [activeLayerImages, externalViewerRequest])

  useEffect(() => {
    setZoomedLayerIdx((previous) => {
      if (previous === null) {
        return previous
      }
      return activeLayerImages[previous] ? previous : null
    })
  }, [activeLayerImages])

  const previewControl = (
    <div
      data-tutorial="preview-button"
      className={previewContainer ? "flex min-w-0 w-full items-stretch gap-1" : "grid"}
    >
      <Button
        label={t(previewBusy && sourceSelection.isMaterial && autoReplaceGradientBanding ? "action_preview_with_gradient" : "action_preview")}
        variant={previewContainer ? "tonal" : "primary"}
        onClick={() => {
          fetchedLayerSourceRef.current = null
          if (previewContainer && placedObjectCount > 0) {
            void projectWorkspace.previewPlate({
              forceActive: true,
              forcePeers: false,
              switchTo3D: true,
            })
            return
          }
          void submitPreview()
        }}
        disabled={!canRunPreview || previewBusy}
        loading={previewBusy}
        className={previewContainer ? "min-w-0 flex-1" : "w-full"}
      />
      {previewContainer && (hideSingleObjectPreview ? placedObjectCount > 0 : hasPreview) && (
        <Button
          label={t(hideSingleObjectPreview ? "plate_layer_preview_open_btn" : "viewer_overall_open_btn")}
          title={t(hideSingleObjectPreview ? "plate_layer_preview_open_btn" : "viewer_overall_open_btn")}
          variant="tonal"
          size="icon"
          data-testid="footer-open-overall-preview-btn"
          icon={<EyeIcon />}
          onClick={() => {
            if (hideSingleObjectPreview && onOpenGlobalPreview) {
              onOpenGlobalPreview()
              return
            }
            setActiveDiagnosticId(null)
            setViewerMode("overall")
            setViewerOpen(true)
          }}
          className="h-auto w-8 shrink-0 p-0"
        />
      )}
    </div>
  )

  return (
    <div className="flex flex-col gap-3">
      {!batchMode && previewContainer ? createPortal(previewControl, previewContainer) : null}
      {batchMode ? (
        <>
          {!canBatchSubmit && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t(batchUploadHintKey)}
            </p>
          )}

          <div className={`gap-2 ${workspace.isCompact ? "grid grid-cols-1" : "flex flex-wrap"}`}>
            <Button
              label={t("action_batch_generate")}
              variant="primary"
              onClick={() => void submitBatch()}
              disabled={!canBatchSubmit || batchLoading}
              loading={batchLoading}
            />
          </div>

          {batchResult && <BatchResultSummary result={batchResult} />}
        </>
      ) : (
        <>
          {contentCommitStatus === "unknown" && outputContainer === undefined && (
            <StatusBanner tone="warning" title={t("action_sync_editor_commit") }>
              <div className="flex flex-col gap-2">
                <span>{t("action_sync_editor_commit_hint")}</span>
                <Button
                  label={t("action_sync_editor_commit")}
                  variant="secondary"
                  onClick={() => void reconcileUnknownContentCommit()}
                  disabled={replacePreviewLoading || isGenerating}
                  className="w-full"
                />
              </div>
            </StatusBanner>
          )}
          {!canSubmit && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {singleSubmitHintKey ? t(singleSubmitHintKey) : null}
            </p>
          )}

          <div className="grid grid-cols-1 gap-2">
            {!previewContainer && previewControl}
            {sourceSelection.isMaterial && (
              <div>
                <Checkbox
                  label={t("settings.auto_replace_gradient_heading")}
                  checked={autoReplaceGradientBanding}
                  onChange={setAutoReplaceGradientBanding}
                  disabled={isLoading || isGenerating || replacePreviewLoading}
                  tooltip={t("settings.auto_replace_gradient_description")}
                />
                {autoReplaceGradientBanding && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t("action_auto_gradient_hint")}
                  </p>
                )}
              </div>
            )}
            {largeFormatModelSurfaceConflict && error !== CONVERTER_ERROR_KEYS.largeFormatModelSurfaceConflict && (
              <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
                {t("large_format_model_surface_conflict")}
              </p>
            )}
            <Button
              label={t("native_material_edit_button")}
              variant="secondary"
              onClick={() => void openNativeMaterialSelection()}
              disabled={!hasPreview || !sourceSelection.isReady || isLoading || isGenerating || batchLoading || replacePreviewLoading || contentCommitStatus === "unknown"}
              loading={nativeMaterialSelectionLoading}
              className="w-full min-h-9 px-4 py-2"
            />
            {hasPreview && (
              <>
                <div className={cardDividerClass} aria-hidden="true" />
                <div className="flex gap-2">
                  <Button
                    label={isExporting ? t("recipe_export_loading") : t("recipe_export_btn")}
                    variant="secondary"
                    onClick={() => {
                      setIsExporting(true)
                      setExportError(null)
                      exportShareCard()
                        .then((outcome) => setExportNotice(outcome === 'canceled' ? null : t(outcome === 'saved' ? 'file_save_saved' : 'file_save_download_started')))
                        .catch((err: unknown) => {
                          setExportError(resolveRecipeExportError(err, t))
                        })
                        .finally(() => setIsExporting(false))
                    }}
                    disabled={isExporting || modelSurfaceEnabled || isLoading || replacePreviewLoading}
                    loading={isExporting}
                    leadingIcon={<DownloadIcon />}
                    title={modelSurfaceEnabled ? t("recipe_export_model_surface_unavailable") : undefined}
                    className="flex-1"
                  />
                  <Button
                    label={t("recipe_export_sidecar_btn")}
                    variant="secondary"
                    onClick={() => {
                      setIsExporting(true)
                      setExportError(null)
                      exportSidecar()
                        .then((outcome) => setExportNotice(outcome === 'canceled' ? null : t(outcome === 'saved' ? 'file_save_saved' : 'file_save_download_started')))
                        .catch((err: unknown) => {
                          setExportError(resolveRecipeExportError(err, t))
                        })
                        .finally(() => setIsExporting(false))
                    }}
                    disabled={isExporting || modelSurfaceEnabled || isLoading || replacePreviewLoading}
                    leadingIcon={<DownloadIcon />}
                    title={modelSurfaceEnabled ? t("recipe_export_model_surface_unavailable") : undefined}
                    className="flex-1"
                  />
                </div>
              </>
            )}
            {hasPreview && modelSurfaceEnabled && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t("recipe_export_model_surface_unavailable")}
              </p>
            )}
            {exportError && (
              <div className="text-xs text-red-500 dark:text-red-400">
                {t("recipe_export_error").replace("{error}", exportError)}
              </div>
            )}
            {!isExporting && !exportError && exportNotice && <p role="status" className="text-xs">{exportNotice}</p>}
          </div>
        </>
      )}

      {error && (
        <div className="text-xs text-red-500 dark:text-red-400">{t(error)}</div>
      )}

      <BedSizeSelector />

      {!batchMode && !hideSingleObjectPreview && (
        <div className="flex flex-col gap-2">
          <div
            data-testid="preview-overall-status-banner"
            data-status={overallStatus}
            data-owned-key={layerImagesCurrentKey ?? ""}
            role="status"
            className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-xs ${
              overallStatus === "failed"
                ? "border-[var(--error-border)] bg-[var(--error-soft)] text-[var(--error-text)]"
                : overallStatus === "stale"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                  : overallStatus === "loading"
                    ? "border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                    : "border-[var(--studio-line)] bg-[var(--md-surface-container)] text-[var(--studio-text)]"
            }`}
          >
            <span className="min-w-0 truncate">
              {overallStatus === "ready"
                ? t("viewer_overall_status_ready")
                : overallStatusMessage}
            </span>
          </div>
          <Button
            label={t("viewer_overall_open_btn")}
            variant="secondary"
            data-testid="open-overall-preview-btn"
            onClick={() => {
              setActiveDiagnosticId(null)
              setViewerMode("overall")
              setViewerOpen(true)
            }}
            className="w-full"
          />
          {diagnosticRegions.length > 0 && (
            <div className="flex flex-col gap-1.5" data-testid="preview-diagnostics-list">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                {t("viewer_diag_strip_title")} ({diagnosticRegions.length})
              </div>
              {diagnosticRegions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid="preview-diagnostic-item"
                  data-diagnostic-id={item.id}
                  onClick={() => {
                    setActiveDiagnosticId(item.id)
                    setViewerMode("overall")
                    setViewerOpen(true)
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-amber-500/10"
                  style={{
                    borderColor: "var(--surface-outline)",
                    background: "var(--surface-panel)",
                  }}
                  title={item.detail}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded bg-amber-500/20 px-1 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
                      {item.kind === "budget_conflict"
                        ? t("viewer_diag_budget_badge")
                        : t("viewer_diag_vector_badge")}
                    </span>
                    <span className="truncate font-medium">{item.title}</span>
                  </span>
                  <span className="shrink-0 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                    {t("viewer_diag_locate_btn")}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <LayerMaskViewerDialog
        open={viewerOpen}
        mode={viewerMode}
        onChangeMode={setViewerMode}
        overallPreviewUrl={hasPreview ? previewDisplayUrl : null}
        overallStatus={overallStatus}
        overallStatusMessage={overallStatusMessage}
        snapshotMeta={{
          objectName: activeObject?.name ?? imageFile?.name ?? null,
          sourceKey: layerImagesCurrentKey,
          zPlanSummary,
        }}
        diagnosticRegions={diagnosticRegions}
        activeDiagnosticId={activeDiagnosticId}
        onSelectDiagnostic={setActiveDiagnosticId}
        layers={activeLayerImages}
        activeIndex={zoomedLayerIdx}
        onChangeIndex={setZoomedLayerIdx}
        onClose={() => {
          setViewerOpen(false)
          setActiveDiagnosticId(null)
        }}
        isCompact={workspace.isCompact}
      />

      {!hideSingleObjectPreview && activeLayerImages.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className={cardDividerClass} aria-hidden="true" />
          <h4 className="text-xs font-medium text-slate-600 dark:text-slate-400">
            {t("action_layers_title")}
          </h4>
          <div
            className={`grid gap-2 ${workspace.isCompact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-3 sm:grid-cols-4 md:grid-cols-5"}`}
          >
            {activeLayerImages.map((layer, idx) => (
              <div
                key={layer.layer_index}
                className="group flex cursor-pointer flex-col items-center gap-1"
                onClick={() => {
                  setActiveDiagnosticId(null)
                  setZoomedLayerIdx(idx)
                  setViewerMode("layers")
                  setViewerOpen(true)
                }}
              >
                <div className="relative w-full overflow-hidden rounded-lg border border-slate-200/70 dark:border-slate-700/70">
                  <img
                    src={layer.url}
                    alt={`${t("action_layer_nth")}${idx + 1}${t("action_layer_unit")}`}
                    className="w-full transition-transform group-hover:scale-105"
                    draggable={false}
                  />
                  <div className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/20">
                    <span className="text-sm text-white opacity-0 transition-opacity group-hover:opacity-100">
                      {t("action_zoom_icon")}
                    </span>
                  </div>
                </div>
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  {t("action_layer_nth")}{idx + 1}{t("action_layer_unit")}
                </span>
                {layer.zRangeLabel && (
                  <span className="font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400">
                    {layer.zRangeLabel}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {outputDownloadUrl &&
        generateWarnings.includes("wipe_tower_manual_adjustment_required") && (
          <StatusBanner
            tone="warning"
            title={t("wipe_tower_manual_adjustment_title")}
          >
            {t("wipe_tower_manual_adjustment_warning")}
          </StatusBanner>
        )}

      {(() => {
        const output = <div data-tutorial="print-output" className="flex flex-col gap-2">
        {exportPlan.kind === "blocked" && exportPlan.warningMessage && (
          <StatusBanner
            tone="warning"
            data-testid={
              exportPlan.reasonCode === "puzzle"
                ? "action-bar-plate-puzzle-warning"
                : "action-bar-plate-export-warning"
            }
          >
            {exportPlan.warningMessage}
          </StatusBanner>
        )}
        <SlicerSelector
          threemfDiskPath={outputDiskPath}
          downloadUrl={outputDownloadUrl}
          canSubmit={!nativeMaterialSelectionLoading && (!outputContainer || !projectBusy) && (exportPlan.kind === "batch" ? canSubmitSlicerOutput && !batchLoading : canSubmitSlicerOutput && !isLoading && !replacePreviewLoading && contentCommitStatus !== "unknown")}
          largeFormat={exportPlan.largeFormatZip}
          onAutoGenerate={async () => {
            if (exportPlan.kind === "blocked") {
              useConverterStore.setState({
                error: exportPlan.message,
                downloadUrl: null,
                threemfDiskPath: null,
                generateWarnings: [],
              })
              return null
            }
            if (exportPlan.kind === "plate") {
              useConverterStore.setState({ error: null, downloadUrl: null, threemfDiskPath: null })
              const artifact = await projectWorkspace.exportPlate()
              if (!artifact) {
                const workspaceError = projectWorkspace.ui.getState().error
                if (workspaceError) {
                  useConverterStore.setState({ error: workspaceError })
                }
                return null
              }
              return artifact.downloadUrl ?? artifact.threemfDiskPath ?? null
            }
            if (exportPlan.kind === "batch") {
              await submitBatch()
              const state = useConverterStore.getState()
              return state.downloadUrl ?? state.threemfDiskPath ?? null
            }
            if (
              exportPlan.targetObjectId &&
              projectWorkspace.bridge.activeObjectId !== exportPlan.targetObjectId
            ) {
              const activated = await projectWorkspace.activate(exportPlan.targetObjectId)
              if (!activated) {
                const workspaceError = projectWorkspace.ui.getState().error
                if (workspaceError) {
                  useConverterStore.setState({ error: workspaceError })
                }
                return null
              }
            }
            const maskedTools: CreativeToolId[] = []
            const activeProjectId = projectWorkspace.project.getState().document.id
            const targetObjId = exportPlan.targetObjectId ?? projectWorkspace.bridge.activeObjectId
            if (
              exportPlan.kind === "dedicated-single" &&
              activeProjectId &&
              targetObjId &&
              projectWorkspace.bridge.activeObjectId === targetObjId
            ) {
              const entries = useCreativeDraftStore.getState().entries
              for (const tool of CREATIVE_DRAFT_TOOLS) {
                const entry = entries[buildCreativeDraftKey(activeProjectId, targetObjId, tool)]
                if (entry?.dirty) {
                  writeToolSnapshotToConverter(tool, entry.confirmed)
                  maskedTools.push(tool)
                }
              }
            }
            try {
              await submitFullPipeline()
              const state = useConverterStore.getState()
              return state.downloadUrl ?? state.threemfDiskPath ?? null
            } finally {
              if (
                maskedTools.length > 0 &&
                activeProjectId &&
                targetObjId &&
                projectWorkspace.project.getState().document.id === activeProjectId &&
                projectWorkspace.bridge.activeObjectId === targetObjId
              ) {
                const latestEntries = useCreativeDraftStore.getState().entries
                for (const tool of maskedTools) {
                  const latestEntry =
                    latestEntries[buildCreativeDraftKey(activeProjectId, targetObjId, tool)]
                  if (latestEntry?.dirty) {
                    writeToolSnapshotToConverter(tool, latestEntry.draft)
                  }
                }
              }
            }
          }}
        />
      </div>
        return outputContainer ? createPortal(output, outputContainer) : output
      })()}
    </div>
  )
}
