import { createStore } from "zustand/vanilla";
import { apiErrorToVisibleMessage } from "../api/client";
import { getEditorSelectionMask, transformEditorProject } from "../api/converter";
import { useConverterStore, DEFAULT_STATE } from "../stores/converter";
import { registerPlatePresetBatchListener } from "../stores/converter/generationActions";
import type { ConverterState } from "../stores/converter/types";
import { DEFAULT_SETTINGS, useSettingsStore, type SettingsState } from "../stores/settingsStore";
import { usePresetStore } from "../stores/presetStore";
import { BUILTIN_PROCESS_PRESETS, BUILTIN_PROCESS_PRESET_STANDARD_ID } from "./effectiveExportParams";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { restoreConverterParameters } from "../recipe/importRecipe";
import { base64ToFile } from "../recipe/utils";
import { isSvgImageFile } from "../utils/imageRotation";
import { resolveSourceFile } from "../utils/sourceFileOrigins";
import { saveGeneratedFile, saveGeneratedFileWithMeta, type SaveGeneratedFileResult } from "../utils/saveGeneratedFile";
import {
  importLuminaFileToSaminaProject,
  type LuminaImportReport,
} from "./luminaImport";
import {
  analyzeLuminaCompatExport,
  buildLuminaCompatExportArtifact,
  type LuminaCompatDiffManifest,
  type LuminaCompatExportTarget,
} from "./luminaCompatExport";
import { tRuntime } from "../i18n/runtime";
import {
  ModelingMode,
  type BackingOutput,
  type ConvertGenerateRequest,
  type ExportMaterialSelection,
  type SavedMaterialLibraryItem,
  type StructureMode,
} from "../api/types";
import {
  classifyImageEditMaskImpact,
  computeTransformedObjectDimensions,
  hasToneOrColorAdjustments,
  imageEditorDraftStore,
  makeStandaloneImageEditorDraftKey,
  normalizeImageEditAdjustments,
  normalizeImageEditSelectionRef,
  renderEditedImageWithMetadata,
  renderEditedSvgWithMetadata,
  transformMaskAssetFile,
  type ImageEditAdjustments,
  type ImageEditMaskImpact,
  type ImageEditSelectionMask,
  type ImageEditSelectionRef,
} from "../studio/imageEditorProcessor";
import type {
  InheritableObjectSettings,
  InheritableParamKey,
  JsonValue,
  LocalColorEdit,
  ObjectDocument,
  ObjectTransform,
  PinnedMaterialSnapshot,
  PlateMaterialSlot,
  PlatePlan,
  PlateViewDisplaySettings,
  ProjectCommand,
  ProjectDocument,
  SourceAsset,
} from "./types";
import {
  buildClearObjectParameterOverrideCommand,
  buildSetGlobalObjectDefaultsCommand,
  buildSetObjectParameterOverrideCommand,
  buildSetPlateViewDisplayCommand,
  resolveEffectiveObjectParamsForObject,
  resolvePlateGlobalDefaults,
} from "./effectiveObjectParams";
import { arrangeCommand, transformCommand } from "./layout";
import { adoptStandaloneImageEditorDraft, hydrateImageEditorDrafts, imageEditorDraftCommands } from "./imageEditorDrafts";
import { applyProjectCommand, createProject, validatePlate } from "./document";
import { createProjectStore, freezeTree, hasUnsavedChanges } from "./store";
import { importProjectFiles, ProjectAssets, readImageDimensions } from "./importFiles";
import { createSourceColorInventory } from "./sourceColorInventory";
import {
  joinConverterSettings,
  splitConverterSettings,
  syncPlatePresetSettings,
} from "./converterSettings";
import {
  applyConverterDevice,
  createConverterEditorPort,
  prepareConverterDevice,
  type PreparedConverterObject,
} from "./converterPort";
import {
  ProjectEditorBridge,
  type EditorPort,
  type PlateEditorSnapshot,
  type PlateExportRuntimeContext,
} from "./editorBridge";
import {
  executePlateExport,
  isPlateExportArtifactCurrent,
  serializePlateSignature,
  type PlateExportArtifact,
} from "./plateExport";
import {
  cancelActivePlatePreviewRun,
  rematchImageEditorCheckpoint,
  restoreCachedPreviewToConverter,
  runWholePlatePreview,
  syncActiveObjectPreviewFromConverter,
  usePlatePreviewStore,
} from "./platePreview";
import { registerGeneratedArtifactInvalidator } from "../stores/generatedArtifactInvalidation";
import { decodeProjectArchive, encodeProjectArchive } from "./archive";
import { createRecoveryStorage } from "./recovery";
import type { RecoveryCheckpoint } from "./recovery";
import { createModelTextureWorkspace } from "../modelTexture/workspace";
import {
  hydrateCreativeDraftsFromDocument,
  serializeObjectCreativeDrafts,
} from "../studio/creativeDraftStore";
import {
  buildLargeFormatTilingCommand,
  type LargeFormatTileConfig,
  type LargeFormatTilingResult,
} from "./largeFormatTiling";

const RECOVERY_IGNORED_CONVERTER_KEYS = new Set<string>([
  "isLoading",
  "isGenerating",
  "isCropping",
  "isReplacing",
  "replacePreviewLoading",
  "error",
  "sessionId",
  "previewImageUrl",
  "previewBaseImageUrl",
  "originalPreviewUrl",
  "previewGlbUrl",
  "modelUrl",
  "downloadUrl",
  "threemfDiskPath",
  "generateWarnings",
  "batchPreviewItems",
  "palette",
  "colorContours",
  "modelBounds",
  "preview_width_mm",
  "preview_height_mm",
  "previewPixelWidth",
  "previewPixelHeight",
  "layerImages",
  "layerImagesLoading",
  "layerImagesOpen",
  "layerImagesSourceKey",
  "previewPerformanceTiming",
  "generatePerformanceTiming",
  "previewSubmissionSequence",
  "previewAutoRefreshPending",
  "hasManualPreview",
  "selectedFridgeMagnetId",
  "bedSizes",
  "lutListFull",
  "legacyCatalogGroups",
  "nativeBrandGroups",
  "resolvedMaterialVersions",
  "lutMatchMode",
  "lutMatchInfo",
  "puzzleOverlayUrl",
  "puzzleWarnings",
  "puzzleResolvedRows",
  "puzzleResolvedCols",
  "puzzleResolvedPieceCount",
  "puzzleDerivedPieceWidthMm",
  "puzzleDerivedPieceHeightMm",
]);

function hasRecoveryRelevantConverterChange(
  next: ConverterState,
  previous: ConverterState,
): boolean {
  const keys = Object.keys(next) as Array<keyof ConverterState>;
  for (const key of keys) {
    if (RECOVERY_IGNORED_CONVERTER_KEYS.has(key as string)) continue;
    if (!Object.is(next[key], previous[key])) {
      return true;
    }
  }
  return false;
}

const WINDOWS_RESERVED_FILENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const MAX_PROJECT_FILENAME_BASE_LENGTH = 140;

export function sanitizeProjectFilenameBase(rawName: string): string {
  const withoutControlChars = Array.from(rawName, (ch) =>
    ch.charCodeAt(0) < 0x20 ? " " : ch,
  ).join("");
  let base = withoutControlChars
    .replace(/[\\/<>:"|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  base = base.replace(/^\.+/, "").replace(/[. ]+$/, "").trim();
  base = base.replace(/\.(?:samina\.json|lumina\.json|sami|samina|json)$/i, "").replace(/[. ]+$/, "").trim();
  if (base.length > MAX_PROJECT_FILENAME_BASE_LENGTH) {
    base = base.slice(0, MAX_PROJECT_FILENAME_BASE_LENGTH).replace(/[. ]+$/, "").trim();
  }
  if (!base || WINDOWS_RESERVED_FILENAME_RE.test(base)) {
    return "untitled";
  }
  return base;
}

function parseBedLabelDimensions(
  label: string,
): { widthMm: number; heightMm: number } | null {
  const match = label.match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (!match) return null;
  const widthMm = Number(match[1]);
  const heightMm = Number(match[2]);
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm <= 0 || heightMm <= 0) {
    return null;
  }
  return { widthMm, heightMm };
}

function resolvePlateBedDimensions(
  converterState: Pick<ConverterState, "bedSizes" | "bed_label">,
  settings: Pick<SettingsState, "printerModel" | "lastBedLabel">,
  preferPrinter: boolean,
): { widthMm: number; heightMm: number } | null {
  const byPrinter = settings.printerModel
    ? converterState.bedSizes.find((item) => item.printer_id === settings.printerModel)
    : undefined;
  const byLabel = converterState.bedSizes.find(
    (item) => item.label === converterState.bed_label,
  );
  const matched = preferPrinter ? (byPrinter ?? byLabel) : (byLabel ?? byPrinter);
  if (matched && matched.width_mm > 0 && matched.height_mm > 0) {
    return { widthMm: matched.width_mm, heightMm: matched.height_mm };
  }
  const parsedConverterLabel = parseBedLabelDimensions(converterState.bed_label);
  const parsedSettingsLabel = parseBedLabelDimensions(settings.lastBedLabel);
  if (
    preferPrinter &&
    parsedSettingsLabel &&
    settings.lastBedLabel !== DEFAULT_SETTINGS.lastBedLabel
  ) {
    return parsedSettingsLabel;
  }
  return parsedConverterLabel ?? parsedSettingsLabel;
}

function capturePlateRuntimeContext(): PlateExportRuntimeContext {
  const converter = useConverterStore.getState();
  const settings = useSettingsStore.getState();
  const presetState = usePresetStore.getState();
  const activeProcess = presetState.getActiveProcessPreset();
  const isBuiltinProcess = BUILTIN_PROCESS_PRESETS.some((p) => p.id === activeProcess.id);
  const processPresetId = isBuiltinProcess
    ? activeProcess.id
    : BUILTIN_PROCESS_PRESET_STANDARD_ID;
  const processSettingsOverrides = isBuiltinProcess
    ? Object.keys(presetState.activeProcessOverrides).length > 0
      ? { ...presetState.activeProcessOverrides }
      : null
    : {
        ...activeProcess.settings,
        ...presetState.activeProcessOverrides,
      };
  return {
    settings: {
      printerModel: settings.printerModel,
      slicerSoftware: settings.slicerSoftware,
      nozzleSize: settings.nozzleSize,
      deviceProfileId: settings.deviceProfileId,
      buildPlateId: settings.buildPlateId,
      custom3mfTemplateId: settings.custom3mfTemplateId,
      svgPixelsPerMm: settings.svgPixelsPerMm,
      materialDeltaE00Tolerance: settings.materialDeltaE00Tolerance,
      enableBaseLayerHeightModifier: settings.enableBaseLayerHeightModifier,
      enableWipeTowerAutoPlacement: settings.enableWipeTowerAutoPlacement,
      enableSolverCacheGridSelection: settings.enableSolverCacheGridSelection,
      solverCacheGridResolution: settings.solverCacheGridResolution,
      enableSmoothVectorPreview: settings.enableSmoothVectorPreview,
      theme: settings.theme,
      processPresetId,
      processSettingsOverrides,
    },
    catalog: {
      lutListFull: converter.lutListFull,
      legacyCatalogGroups: converter.legacyCatalogGroups,
      nativeBrandGroups: converter.nativeBrandGroups,
      bedSizes: converter.bedSizes,
    },
  };
}

function capturePlatePresetKey(
  converter: ConverterState,
  settings: SettingsState,
): string {
  const presetState = usePresetStore.getState();
  const activeProcess = presetState.getActiveProcessPreset();
  return JSON.stringify({
    printerModel: settings.printerModel,
    slicerSoftware: settings.slicerSoftware,
    nozzleSize: settings.nozzleSize,
    deviceProfileId: settings.deviceProfileId,
    buildPlateId: settings.buildPlateId,
    custom3mfTemplateId: settings.custom3mfTemplateId,
    enableBaseLayerHeightModifier: settings.enableBaseLayerHeightModifier,
    enableWipeTowerAutoPlacement: settings.enableWipeTowerAutoPlacement,
    materialDeltaE00Tolerance: settings.materialDeltaE00Tolerance,
    enableSolverCacheGridSelection: settings.enableSolverCacheGridSelection,
    solverCacheGridResolution: settings.solverCacheGridResolution,
    activeProcessPresetId: activeProcess.id,
    activeProcessSettings: activeProcess.settings,
    activeProcessOverrides: presetState.activeProcessOverrides,
    source_version: converter.source_version,
    lut_name: converter.lut_name,
    lut_names: converter.lut_names,
    color_mode: converter.color_mode,
    selectedNativeBrandKey: converter.selectedNativeBrandKey,
    selectedNativeDbNames: converter.selectedNativeDbNames,
    color_layers: converter.color_layers,
    layer_height_mm: converter.layer_height_mm,
    selectedMaterialDirNames: converter.selectedMaterialDirNames,
    selectedMaterialVersions: converter.selectedMaterialVersions,
    pinnedMaterialSnapshots: converter.pinnedMaterialSnapshots,
    materialLayerCount: converter.materialLayerCount,
    materialLayerHeightMm: converter.materialLayerHeightMm,
    materialBackingMaterialDirName: converter.materialBackingMaterialDirName,
    materialDynamicLayerCountEnabled: converter.materialDynamicLayerCountEnabled,
    materialMinLayerCount: converter.materialMinLayerCount,
    materialMaxLayerCount: converter.materialMaxLayerCount,
    spacer_thick: converter.spacer_thick,
    base_spacer_thick: converter.base_spacer_thick,
    backing_infill_density_percent: converter.backing_infill_density_percent,
    structure_mode: converter.structure_mode,
    separate_backing: converter.separate_backing,
    backingOutput: converter.backingOutput,
    enable_coating: converter.enable_coating,
    coating_height_mm: converter.coating_height_mm,
    native_filament_profiles: converter.native_filament_profiles,
    nativeFilamentProfileScope: converter.nativeFilamentProfileScope,
  });
}

function captureMaterialSourceKey(converter: ConverterState): string {
  return JSON.stringify({
    source_version: converter.source_version,
    lut_name: converter.lut_name,
    lut_names: converter.lut_names,
    color_mode: converter.color_mode,
    selectedNativeBrandKey: converter.selectedNativeBrandKey,
    selectedNativeDbNames: converter.selectedNativeDbNames,
    color_layers: converter.color_layers,
    layer_height_mm: converter.layer_height_mm,
    selectedMaterialDirNames: converter.selectedMaterialDirNames,
    selectedMaterialVersions: converter.selectedMaterialVersions,
    pinnedMaterialSnapshots: converter.pinnedMaterialSnapshots,
    materialLayerCount: converter.materialLayerCount,
    materialLayerHeightMm: converter.materialLayerHeightMm,
    materialBackingMaterialDirName: converter.materialBackingMaterialDirName,
    materialDynamicLayerCountEnabled: converter.materialDynamicLayerCountEnabled,
    materialMinLayerCount: converter.materialMinLayerCount,
    materialMaxLayerCount: converter.materialMaxLayerCount,
  });
}

function captureLiveExportFingerprint(
  converter: ConverterState,
  settings: SettingsState,
): string {
  return JSON.stringify({
    presetKey: capturePlatePresetKey(converter, settings),
    svgPixelsPerMm: settings.svgPixelsPerMm,
    target_width_mm: converter.target_width_mm,
    target_height_mm: converter.target_height_mm,
    enable_outline: converter.enable_outline,
    outline_width: converter.outline_width,
    quantize_colors: converter.quantize_colors,
    color_allocation_mode: converter.color_allocation_mode,
    color_budget: converter.color_budget,
    hue_enable: converter.hue_enable,
    enable_coating: converter.enable_coating,
    coating_height_mm: converter.coating_height_mm,
    enable_fridge_magnet: converter.enable_fridge_magnet,
    fridge_magnets: converter.fridge_magnets,
    add_loop: converter.add_loop,
    loop_width: converter.loop_width,
    loop_length: converter.loop_length,
    loop_hole: converter.loop_hole,
    loop_angle: converter.loop_angle,
    loop_offset_x: converter.loop_offset_x,
    loop_offset_y: converter.loop_offset_y,
    loop_position_preset: converter.loop_position_preset,
    enable_relief: converter.enable_relief,
    autoHeightMode: converter.autoHeightMode,
    color_height_map: converter.color_height_map,
    heightmap_max_height: converter.heightmap_max_height,
    enable_cloisonne: converter.enable_cloisonne,
    wire_width_mm: converter.wire_width_mm,
    wire_height_mm: converter.wire_height_mm,
    enable_cleanup: converter.enable_cleanup,
    use_lut_constrained: converter.use_lut_constrained,
    auto_dynamic_range: converter.auto_dynamic_range,
    modeling_mode: converter.modeling_mode,
    puzzleEnabled: converter.puzzleEnabled,
    largeFormatEnabled: converter.largeFormatEnabled,
    modelSurfaceEnabled: converter.modelSurfaceEnabled,
    sessionId: converter.sessionId,
    previewRequestRevision: converter.previewRequestRevision,
    regionReplacementCount: converter.regionReplacementCount,
    recipe_overrides: converter.recipe_overrides,
    replacement_regions: converter.replacement_regions,
    free_color_set: Array.from(converter.free_color_set).sort(),
    selectionRevision: converter.selectionDocument?.selection_revision ?? null,
    editorContentRevision: converter.selectionDocument?.editor_content_revision ?? null,
    imageFile: converter.imageFile
      ? [converter.imageFile.name, converter.imageFile.size, converter.imageFile.lastModified]
      : null,
    heightmapFile: converter.heightmapFile
      ? [converter.heightmapFile.name, converter.heightmapFile.size, converter.heightmapFile.lastModified]
      : null,
    pendingEditorProject: converter.pendingEditorProject
      ? [converter.pendingEditorProject.name, converter.pendingEditorProject.size]
      : null,
  });
}

export interface ApplyImageEditOptions {
  adjustments: ImageEditAdjustments;
  /** Default `"reject"` blocks unmappable edits without mutating state; `"clear"` clears them atomically after user confirmation. */
  unmappablePolicy?: "reject" | "clear";
  /** Optional override for backend checkpoint migration (defaults to `transformEditorProject`). */
  transformCheckpoint?: typeof transformEditorProject;
}

function validateImageEditSelectionMask(mask: ImageEditSelectionMask): void {
  const count = mask.width * mask.height;
  if (!Number.isSafeInteger(mask.width) || mask.width <= 0 ||
      !Number.isSafeInteger(mask.height) || mask.height <= 0 ||
      !Number.isSafeInteger(count) || mask.bits.length !== Math.ceil(count / 8)) {
    throw new Error(tRuntime("image_editor_selection_unavailable"));
  }
  const padding = (8 - count % 8) % 8;
  if ((mask.bits.at(-1)! & ((1 << padding) - 1)) !== 0 || !mask.bits.some(Boolean)) {
    throw new Error(tRuntime("image_editor_selection_unavailable"));
  }
}

/** Pillow preview matching uses the stored raster, while the browser applies EXIF orientation. */
function orientImageEditSelectionMask(mask: ImageEditSelectionMask, orientation: number): ImageEditSelectionMask {
  if (orientation === 1) return mask;
  const { width, height, bits } = mask;
  const orientedWidth = orientation >= 5 ? height : width;
  const orientedHeight = orientation >= 5 ? width : height;
  const orientedBits = new Uint8Array(bits.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if ((bits[Math.floor(index / 8)] & (0x80 >> (index % 8))) === 0) continue;
      let dx = x;
      let dy = y;
      switch (orientation) {
        case 2: dx = width - 1 - x; break;
        case 3: dx = width - 1 - x; dy = height - 1 - y; break;
        case 4: dy = height - 1 - y; break;
        case 5: dx = y; dy = x; break;
        case 6: dx = height - 1 - y; dy = x; break;
        case 7: dx = height - 1 - y; dy = width - 1 - x; break;
        case 8: dx = y; dy = width - 1 - x; break;
      }
      const destination = dy * orientedWidth + dx;
      orientedBits[Math.floor(destination / 8)] |= 0x80 >> (destination % 8);
    }
  }
  return { width: orientedWidth, height: orientedHeight, bits: orientedBits };
}

export interface ImageEditMaskMigrationSummary {
  impact: ImageEditMaskImpact | "rematch";
  hadLocalEdits: boolean;
  clearedLocalEdits: boolean;
  hasSurvivingEdits: boolean;
  retainedRecipeOverrides: number;
  clippedRecipeOverrides: number;
  prunedRecipeOverrides: number;
  selectionRetained: boolean;
  migratedColorEdits: number;
  clippedColorEdits: number;
  prunedColorEdits: number;
}

export interface ApplyImageEditResult {
  objectId: string;
  workingAssetId: string;
  revision: number;
  widthMm: number;
  heightMm: number;
  migration: ImageEditMaskMigrationSummary;
}

export interface ReplaceObjectAssetWithSvgOptions {
  /** Must be true when the bitmap has existing local color/recipe edits to clear into Undo history. */
  clearLocalEdits?: boolean;
  /** Optional custom display name (defaults to original stem + ".svg"). */
  svgFileName?: string;
  expectedWorkingAssetId?: string;
  keepSelection?: boolean;
}

export interface ReplaceObjectAssetWithSvgResult {
  objectId: string;
  sourceId: string;
  workingAssetId: string;
  revision: number;
  hadLocalEdits: boolean;
  clearedLocalEdits: boolean;
}

export interface PlateMaterialUpgradeCandidate {
  slotId: string;
  directoryName: string;
  materialName: string;
  profileId: string;
  currentVersionId: string;
  latestVersionId: string;
  opticalFingerprint?: string;
  latestSummary?: SavedMaterialLibraryItem["secondary_calibration_summary"];
  hasSecondaryCalibration: boolean;
  affectedObjectIds: string[];
  affectedObjectNames: string[];
}

function extractFingerprintFromVersionId(versionId: string): string | undefined {
  const match = /(?:^ver_\d+_([a-f0-9]+)$|^legacy_([a-f0-9]+)$)/i.exec(versionId.trim());
  return match?.[1] ?? match?.[2] ?? undefined;
}

function buildPinnedSnapshotFromLibraryItem(
  item: SavedMaterialLibraryItem,
  profileId: string,
  profileVersion: string,
): PinnedMaterialSnapshot {
  const opticalFingerprint = extractFingerprintFromVersionId(profileVersion);
  return {
    profileId,
    profileVersion,
    directoryName: item.directory_name,
    materialName: item.material_name,
    ...(opticalFingerprint ? { opticalFingerprint } : {}),
    displayRgb: (item.display_rgb ?? item.estimated_rgb) as JsonValue as number[],
    secondaryCalibration: (item.secondary_calibration_summary ?? null) as Record<string, JsonValue> | null,
  };
}

export function buildPlateMaterialSlots(
  currentSlots: readonly PlateMaterialSlot[],
  converter: Pick<
    ConverterState,
    "source_version" | "selectedMaterialDirNames" | "selectedMaterialVersions" | "pinnedMaterialSnapshots"
  >,
  libraryItems?: readonly SavedMaterialLibraryItem[],
): PlateMaterialSlot[] {
  if (converter.source_version !== "material" || converter.selectedMaterialDirNames.length === 0) {
    return [];
  }
  const libraryByDir = new Map(
    (libraryItems ?? []).map((item) => [item.directory_name, item]),
  );
  return converter.selectedMaterialDirNames.map((dirName, index) => {
    const existing = currentSlots.find(
      (slot) => slot.directoryName === dirName || slot.profileId === dirName,
    );
    const libItem = libraryByDir.get(dirName);
    const profileId =
      existing?.profileId ||
      libItem?.profile_id ||
      libItem?.material_profile_id ||
      dirName;
    const explicitVer = converter.selectedMaterialVersions?.[dirName]?.trim();
    const existingConcreteVer =
      existing?.profileVersion && existing.profileVersion !== "unversioned"
        ? existing.profileVersion
        : undefined;
    const libVer = libItem?.active_version_id?.trim();
    const profileVersion =
      explicitVer ||
      existingConcreteVer ||
      libVer ||
      existing?.profileVersion ||
      "unversioned";

    const snapshotFromConverter = converter.pinnedMaterialSnapshots?.[dirName] as unknown as
      | PinnedMaterialSnapshot
      | undefined;
    const pinnedSnapshot =
      snapshotFromConverter && snapshotFromConverter.profileVersion === profileVersion
        ? structuredClone(snapshotFromConverter)
        : existing?.pinnedSnapshot && existing.pinnedSnapshot.profileVersion === profileVersion
          ? structuredClone(existing.pinnedSnapshot)
          : libItem && (!libVer || libVer === profileVersion)
            ? buildPinnedSnapshotFromLibraryItem(libItem, profileId, profileVersion)
            : undefined;
    const opticalFingerprint =
      pinnedSnapshot?.opticalFingerprint ||
      (existing?.profileVersion === profileVersion ? existing.opticalFingerprint : undefined) ||
      extractFingerprintFromVersionId(profileVersion);

    return {
      id: existing?.id ?? `slot-${index}`,
      directoryName: dirName,
      profileId,
      profileVersion,
      ...(opticalFingerprint ? { opticalFingerprint } : {}),
      ...(pinnedSnapshot ? { pinnedSnapshot } : {}),
    };
  });
}

function extractMaterialSlotMaps(slots: readonly PlateMaterialSlot[]): {
  selectedMaterialVersions: Record<string, string>;
  pinnedMaterialSnapshots: Record<string, Record<string, unknown>>;
} {
  const selectedMaterialVersions: Record<string, string> = {};
  const pinnedMaterialSnapshots: Record<string, Record<string, unknown>> = {};
  for (const slot of slots) {
    const key = slot.directoryName ?? slot.profileId;
    if (!key) continue;
    if (slot.profileVersion && slot.profileVersion !== "unversioned") {
      selectedMaterialVersions[key] = slot.profileVersion;
    }
    if (slot.pinnedSnapshot) {
      pinnedMaterialSnapshots[key] = structuredClone(slot.pinnedSnapshot) as unknown as Record<string, unknown>;
    }
  }
  return { selectedMaterialVersions, pinnedMaterialSnapshots };
}

export function inspectPlateMaterialUpgrades(
  document: ProjectDocument,
  libraryItems: readonly SavedMaterialLibraryItem[],
): PlateMaterialUpgradeCandidate[] {
  const byDir = new Map(libraryItems.map((item) => [item.directory_name, item]));
  const byProfile = new Map<string, SavedMaterialLibraryItem>();
  for (const item of libraryItems) {
    const pid = item.profile_id ?? item.material_profile_id;
    if (pid) byProfile.set(pid, item);
  }
  const plateSourceVersion = document.plate.converterSettings?.source?.source_version ?? "material";
  const materialObjects = document.objects.filter((obj) => {
    const objSource = obj.converterSettings?.source as { source_version?: string } | undefined;
    const effectiveSource = objSource?.source_version ?? plateSourceVersion;
    return effectiveSource === "material";
  });
  const affectedObjectIds = materialObjects.map((obj) => obj.id);
  const affectedObjectNames = materialObjects.map((obj) => obj.name);

  const candidates: PlateMaterialUpgradeCandidate[] = [];
  for (const slot of document.plate.materialSlots) {
    const libItem =
      (slot.directoryName ? byDir.get(slot.directoryName) : undefined) ??
      byProfile.get(slot.profileId);
    if (!libItem || !libItem.active_version_id) continue;
    if (libItem.active_version_id === slot.profileVersion) continue;
    candidates.push({
      slotId: slot.id,
      directoryName: libItem.directory_name,
      materialName: libItem.material_name,
      profileId: libItem.profile_id ?? slot.profileId,
      currentVersionId: slot.profileVersion,
      latestVersionId: libItem.active_version_id,
      opticalFingerprint: extractFingerprintFromVersionId(libItem.active_version_id),
      latestSummary: libItem.secondary_calibration_summary ?? null,
      hasSecondaryCalibration: Boolean(libItem.has_secondary_calibration),
      affectedObjectIds,
      affectedObjectNames,
    });
  }
  return candidates;
}

export function createProjectWorkspace() {
  const state = useConverterStore.getState();
  const initialSettings = useSettingsStore.getState();
  const parts = splitConverterSettings(exportConverterRecipe(state, initialSettings));
  const bed = resolvePlateBedDimensions(state, initialSettings, true);
  const assets = new ProjectAssets();
  const project = createProjectStore(
    createProject(crypto.randomUUID(), tRuntime("project_untitled"), {
      widthMm: bed?.widthMm ?? 256, heightMm: bed?.heightMm ?? 256,
      materialSlots: buildPlateMaterialSlots([], state),
      recipeLibraryVersion: null, zBoundariesUm: [], stackingDirection: "bottom-to-top",
      presets: { device: null, material: null, process: null }, converterSettings: parts.plate,
    }),
    { getAssetSize: (id) => assets.sizeOf(id) },
  );
  const sourceColorInventory = createSourceColorInventory(project, assets);
  const unsubscribeSourceColorInventory = sourceColorInventory.store.subscribe((stats) => {
    if (stats.pending) return;
    useConverterStore.getState().setQuantizeSourceColorLimit(stats.maxObjectColors);
  });
  const modelTexture = createModelTextureWorkspace(project, assets);
  const rawPort = createConverterEditorPort(() => ({
    projectId: project.getState().document.id,
    objectId: project.getState().selectedObjectId,
  }));
  let internalPortLoadDepth = 0;
  const port: EditorPort<PreparedConverterObject> = {
    async capture() {
      const captured = await rawPort.capture();
      const converter = useConverterStore.getState();
      const activeId = bridge.activeObjectId;
      if (
        activeId &&
        !converter.sessionId &&
        converter.pendingEditorProject &&
        (captured.recipe.color_ops.recipe_overrides?.length ?? 0) === 0
      ) {
        const activeObject = project
          .getState()
          .document.objects.find((item) => item.id === activeId);
        const persistedOverrides =
          activeObject?.converterSettings?.features.color_ops.recipe_overrides;
        if (
          activeObject?.editorCheckpointAssetId &&
          persistedOverrides &&
          persistedOverrides.length > 0
        ) {
          return {
            ...captured,
            recipe: {
              ...captured.recipe,
              color_ops: {
                ...captured.recipe.color_ops,
                recipe_overrides: structuredClone(persistedOverrides),
              },
            },
          };
        }
      }
      return captured;
    },
    prepare: rawPort.prepare,
    load(prepared) {
      internalPortLoadDepth += 1;
      try {
        rawPort.load(prepared);
      } finally {
        internalPortLoadDepth -= 1;
      }
    },
    capturePlateSettings: () =>
      splitConverterSettings(
        exportConverterRecipe(useConverterStore.getState(), useSettingsStore.getState()),
      ).plate,
    captureRuntimeContext: capturePlateRuntimeContext,
  };
  const bridge = new ProjectEditorBridge(project, assets, port);
  const ui = createStore<{
    busy: boolean;
    error: string | null;
    recoveryWarning: string | null;
    recoveryCorrupt: boolean;
    recoveryReady: boolean;
    saved: boolean;
    recovery: RecoveryCheckpoint | null;
    plateExport: PlateExportArtifact | null;
    plateExportStale: boolean;
    lastImportReport: LuminaImportReport | null;
    saveConflict: {
      filePath: string;
      diskMtimeMs: number | null;
      diskSha256: string;
      pendingFilename: string;
      pendingBlob: Blob;
      pendingDocument: ProjectDocument;
    } | null;
  }>(() => ({
    busy: false,
    error: null,
    recoveryWarning: null,
    recoveryCorrupt: false,
    recoveryReady: false,
    saved: false,
    recovery: null,
    plateExport: null,
    plateExportStale: false,
    lastImportReport: null,
    saveConflict: null,
  }));
  type ProjectFileMeta = { filePath: string; mtimeMs: number | null; sha256: string };
  let lastSavedFileMeta: ProjectFileMeta | null = null;

  function commitProjectSave(
    document: ProjectDocument,
    outcome: Extract<SaveGeneratedFileResult, { status: "saved" }>,
  ) {
    // An older desktop bridge may not return metadata. Never send the next
    // Ctrl+S to the previous file after a successful Save As in that case.
    lastSavedFileMeta = outcome.filePath && outcome.sha256
      ? { filePath: outcome.filePath, mtimeMs: outcome.mtimeMs ?? null, sha256: outcome.sha256 }
      : null;
    project.getState().markSaved(document);
    ui.setState({ saved: true, saveConflict: null });
  }

  const recoveryStorage = createRecoveryStorage();
  let recoveryEnabled = false;
  let recoveryReady = false;
  let artifactExternallyInvalidated = false;
  let localInvalidationRevision = 0;
  let platePresetBatchDepth = 0;
  let pendingPlateSync: { bed: boolean; preferPrinter: boolean; presets: boolean } | null = null;
  let lastPlatePresetKey = capturePlatePresetKey(state, initialSettings);

  function markPlateExportStaleFromPresetChange(): void {
    localInvalidationRevision += 1;
    const currentExport = ui.getState().plateExport;
    if (!currentExport) return;
    artifactExternallyInvalidated = true;
    if (!ui.getState().plateExportStale) {
      ui.setState({ plateExportStale: true });
    }
    if (useConverterStore.getState().downloadUrl === currentExport.downloadUrl) {
      useConverterStore.setState({
        downloadUrl: null,
        threemfDiskPath: null,
        generateWarnings: [],
      });
    }
  }

  function applyPlateSync(request: { bed: boolean; preferPrinter: boolean; presets: boolean }): void {
    if (internalPortLoadDepth > 0) return;
    if (ui.getState().busy || bridge.isBusy || platePresetBatchDepth > 0) {
      pendingPlateSync = pendingPlateSync
        ? {
            bed: pendingPlateSync.bed || request.bed,
            preferPrinter: request.bed ? request.preferPrinter : pendingPlateSync.preferPrinter,
            presets: pendingPlateSync.presets || request.presets,
          }
        : { ...request };
      return;
    }
    const projectState = project.getState();
    const currentPlate = projectState.document.plate;
    let nextWidthMm = currentPlate.widthMm;
    let nextHeightMm = currentPlate.heightMm;
    if (request.bed) {
      const nextBed = resolvePlateBedDimensions(
        useConverterStore.getState(),
        useSettingsStore.getState(),
        request.preferPrinter,
      );
      if (nextBed) {
        nextWidthMm = nextBed.widthMm;
        nextHeightMm = nextBed.heightMm;
      }
    }
    let nextConverterSettings = currentPlate.converterSettings;
    let nextMaterialSlots = currentPlate.materialSlots;
    if (request.presets) {
      const converterSnapshot = useConverterStore.getState();
      const syncedSettings = syncPlatePresetSettings(
        currentPlate.converterSettings,
        useSettingsStore.getState(),
        converterSnapshot,
      );
      if (syncedSettings) {
        nextConverterSettings = syncedSettings;
      }
      nextMaterialSlots = buildPlateMaterialSlots(
        currentPlate.materialSlots,
        converterSnapshot,
      );
    }
    const nextPlate = {
      ...currentPlate,
      widthMm: nextWidthMm,
      heightMm: nextHeightMm,
      materialSlots: nextMaterialSlots,
      converterSettings: nextConverterSettings,
    };
    if (JSON.stringify(nextPlate) === JSON.stringify(currentPlate)) {
      return;
    }
    const isEmptyUntouched =
      projectState.document.objects.length === 0 &&
      !projectState.document.modelTexture &&
      projectState.past.length === 0 &&
      projectState.future.length === 0 &&
      projectState.savedDocument === null;
    if (isEmptyUntouched) {
      validatePlate(nextPlate);
      const nextDocument = freezeTree(
        structuredClone({ ...projectState.document, plate: nextPlate }),
      );
      project.setState({ document: nextDocument });
      return;
    }
    project.getState().execute({
      type: "set-plate",
      plate: nextPlate,
    });
  }

  function flushPendingPlateSync(): void {
    if (
      !pendingPlateSync ||
      internalPortLoadDepth > 0 ||
      ui.getState().busy ||
      bridge.isBusy ||
      platePresetBatchDepth > 0
    ) {
      return;
    }
    const request = pendingPlateSync;
    pendingPlateSync = null;
    applyPlateSync(request);
  }

  function syncPlatePresetsToDocument(): void {
    applyPlateSync({ bed: false, preferPrinter: false, presets: true });
  }

  const unsubscribePlateBatch = registerPlatePresetBatchListener((active) => {
    if (active) {
      platePresetBatchDepth += 1;
    } else {
      platePresetBatchDepth = Math.max(0, platePresetBatchDepth - 1);
      if (platePresetBatchDepth === 0) {
        flushPendingPlateSync();
      }
    }
  });

  const unsubscribeArtifactInvalidator = registerGeneratedArtifactInvalidator(() => {
    if (internalPortLoadDepth > 0) return;
    markPlateExportStaleFromPresetChange();
  });

  const unsubscribeSettings = useSettingsStore.subscribe((next, previous) => {
    const nextKey = capturePlatePresetKey(useConverterStore.getState(), next);
    if (internalPortLoadDepth > 0) {
      lastPlatePresetKey = nextKey;
      return;
    }
    const bedChanged =
      next.printerModel !== previous.printerModel ||
      next.lastBedLabel !== previous.lastBedLabel;
    const presetChanged = nextKey !== lastPlatePresetKey;
    if (presetChanged) {
      lastPlatePresetKey = nextKey;
      markPlateExportStaleFromPresetChange();
    }
    if (bedChanged || presetChanged) {
      applyPlateSync({
        bed: bedChanged,
        preferPrinter: true,
        presets: presetChanged,
      });
    }
  });

  const unsubscribeConverter = useConverterStore.subscribe((next, previous) => {
    const nextKey = capturePlatePresetKey(next, useSettingsStore.getState());
    if (internalPortLoadDepth > 0) {
      lastPlatePresetKey = nextKey;
      return;
    }
    const bedLabelChanged = next.bed_label !== previous.bed_label;
    const bedSizesChanged = next.bedSizes !== previous.bedSizes;
    const bedChanged = bedLabelChanged || bedSizesChanged;
    const presetChanged = nextKey !== lastPlatePresetKey;
    const nativeProfilesChanged =
      next.native_filament_profiles !== previous.native_filament_profiles ||
      next.nativeFilamentProfileScope !== previous.nativeFilamentProfileScope;
    const materialBindingsChanged =
      next.source_version !== previous.source_version ||
      next.selectedMaterialDirNames !== previous.selectedMaterialDirNames ||
      next.selectedMaterialVersions !== previous.selectedMaterialVersions ||
      next.pinnedMaterialSnapshots !== previous.pinnedMaterialSnapshots;
    if (presetChanged) {
      lastPlatePresetKey = nextKey;
      markPlateExportStaleFromPresetChange();
    }
    if (bedChanged || (presetChanged && (nativeProfilesChanged || materialBindingsChanged))) {
      applyPlateSync({
        bed: bedChanged,
        preferPrinter: !bedLabelChanged,
        presets: presetChanged && (nativeProfilesChanged || materialBindingsChanged),
      });
    }
    const previewFinishedLoading = previous.isLoading && !next.isLoading;
    const previewArtifactChanged =
      previewFinishedLoading ||
      next.sessionId !== previous.sessionId ||
      next.previewImageUrl !== previous.previewImageUrl ||
      next.previewBaseImageUrl !== previous.previewBaseImageUrl ||
      next.previewGlbUrl !== previous.previewGlbUrl ||
      next.palette !== previous.palette ||
      next.colorContours !== previous.colorContours;
    if (
      previewArtifactChanged &&
      bridge.activeObjectId !== null &&
      next.sessionId &&
      (next.previewImageUrl || next.previewBaseImageUrl) &&
      !next.isLoading
    ) {
      const proj = project.getState();
      syncActiveObjectPreviewFromConverter(
        proj.document,
        proj.projectEpoch,
        bridge.activeObjectId,
        next,
      );
    }
  });

  const unsubscribePresets = usePresetStore.subscribe(() => {
    const nextKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
    if (internalPortLoadDepth > 0) {
      lastPlatePresetKey = nextKey;
      return;
    }
    if (nextKey !== lastPlatePresetKey) {
      lastPlatePresetKey = nextKey;
      markPlateExportStaleFromPresetChange();
    }
  });

  const unsubscribeProject = project.subscribe((next, previous) => {
    // Derived task and selection updates leave the immutable document
    // untouched. Re-serializing every object for every task is quadratic.
    if (next.document === previous.document && next.projectEpoch === previous.projectEpoch) return;
    const currentExport = ui.getState().plateExport;
    if (currentExport) {
      const isCurrent =
        !artifactExternallyInvalidated && isPlateExportArtifactCurrent(currentExport, project);
      const nextStale = !isCurrent;
      if (ui.getState().plateExportStale !== nextStale) {
        ui.setState({ plateExportStale: nextStale });
        if (nextStale && useConverterStore.getState().downloadUrl === currentExport.downloadUrl) {
          useConverterStore.setState({
            downloadUrl: null,
            threemfDiskPath: null,
            generateWarnings: [],
          });
        }
      }
    }
    usePlatePreviewStore.getState().pruneToObjects(
      next.document.id,
      next.projectEpoch,
      new Set(next.document.objects.map((o) => o.id)),
    );
    const plateChanged =
      next.document.id !== previous.document.id ||
      next.projectEpoch !== previous.projectEpoch ||
      serializePlateSignature(next.document) !== serializePlateSignature(previous.document);
    const ownsDownloads =
      next.document.objects.length > 0 ||
      previous.document.objects.length > 0 ||
      Boolean(currentExport);
    if (plateChanged && ownsDownloads) {
      const converterState = useConverterStore.getState();
      const matchesCurrentArtifact = Boolean(
        currentExport &&
          !ui.getState().plateExportStale &&
          converterState.downloadUrl === currentExport.downloadUrl,
      );
      if (
        !matchesCurrentArtifact &&
        (converterState.downloadUrl || converterState.threemfDiskPath)
      ) {
        useConverterStore.setState({
          downloadUrl: null,
          threemfDiskPath: null,
          generateWarnings: [],
        });
      }
    }
  });

  async function flushCreativeDraftsIntoDocument(): Promise<void> {
    const currentDoc = project.getState().document;
    for (const obj of currentDoc.objects) {
      const serialized = await serializeObjectCreativeDrafts(currentDoc.id, obj.id, assets);
      const existingCreative = obj.toolDrafts?.creativeDrafts ?? null;
      if (JSON.stringify(serialized) === JSON.stringify(existingCreative)) continue;
      const nextToolDrafts: Record<string, JsonValue> = { ...(obj.toolDrafts ?? {}) };
      if (serialized) {
        nextToolDrafts.creativeDrafts = serialized;
      } else {
        delete nextToolDrafts.creativeDrafts;
      }
      project.getState().syncDocumentInPlace({
        type: "edit-object",
        objectId: obj.id,
        changes: { toolDrafts: nextToolDrafts },
      });
    }
  }

  function flushImageEditorDraftsIntoDocument(previous?: ReturnType<typeof imageEditorDraftStore.getState>["drafts"]): boolean {
    const state = project.getState();
    const commands = imageEditorDraftCommands(state.document, imageEditorDraftStore.getState().drafts, previous);
    if (!commands.length) return false;
    state.syncDocumentInPlace({ type: "transaction", commands });
    return true;
  }

  async function persistRecovery() {
    if (!recoveryEnabled || !recoveryReady || ui.getState().recovery) return;
    flushImageEditorDraftsIntoDocument();
    await flushCreativeDraftsIntoDocument();
    const { document, past, future } = project.getState();
    if (document.objects.length === 0 && !document.modelTexture && past.length === 0) return;
    const archive = await encodeProjectArchive(document, assets, { past, future });
    await recoveryStorage.write({ projectId: document.id, name: document.name, savedAt: new Date().toISOString(), archive });
  }

  async function perform(action: () => Promise<void | false>) {
    if (ui.getState().busy) { ui.setState({ error: tRuntime("project_wait_operation") }); return false; }
    ui.setState({ busy: true, error: null, recoveryWarning: null, saved: false });
    try {
      if (await action() === false) return false;
      try { await persistRecovery(); }
      catch (error) {
        const recoveryMsg = `${tRuntime("project_recovery_failed")}: ${String(error)}`;
        if (ui.getState().saved) {
          ui.setState({ recoveryWarning: recoveryMsg });
        } else {
          ui.setState({ error: recoveryMsg, recoveryWarning: recoveryMsg });
        }
      }
      return true;
    }
    catch (error) {
      ui.setState({
        error: apiErrorToVisibleMessage(error, tRuntime("project_operation_failed")),
      });
      return false;
    }
    finally {
      ui.setState({ busy: false });
      flushPendingPlateSync();
    }
  }

  function configureObject(object: ObjectDocument, recipe = exportConverterRecipe(DEFAULT_STATE, useSettingsStore.getState())) {
    const local = splitConverterSettings(recipe).object;
    return { ...object, converterSettings: { ...local, heightmapAssetId: null, workshopSource: null } };
  }

  async function adoptCurrentEditor() {
    if (bridge.activeObjectId !== null) return;
    const current = useConverterStore.getState();
    if (!current.imageFile) return;
    const capture = await port.capture();
    const original = resolveSourceFile(capture.workingFile) ?? capture.workingFile;
    const ids = await importProjectFiles(project, assets, [original], {
      widthMm: capture.recipe.base.target_width_mm, configureObject: object => configureObject(object, capture.recipe),
    });
    bridge.bindCurrentObject(ids[0]);
    await bridge.flush();
    const { document } = project.getState();
    const object = document.objects.find(item => item.id === ids[0]);
    if (object && adoptStandaloneImageEditorDraft(document.id, object, current.imageFile)) {
      flushImageEditorDraftsIntoDocument();
    }
  }

  async function loadDocument(
    document: ProjectDocument,
    nextAssets: ProjectAssets,
    commit: () => void,
    preferredObjectId?: string,
  ) {
    const owner = project.getState();
    const target =
      (preferredObjectId
        ? document.objects.find(object => object.id === preferredObjectId)
        : undefined) ??
      document.objects.find(object => object.id === owner.selectedObjectId) ??
      document.objects[0];
    const captured = useConverterStore.getState().imageFile ? await port.capture() : null;
    const editorBefore = useConverterStore.getState();
    const settingsBefore = useSettingsStore.getState();
    const shared = document.plate.converterSettings;
    const defaults = exportConverterRecipe(DEFAULT_STATE, settingsBefore);
    const emptyRecipe = !target && shared ? {
      ...defaults,
      base: { ...defaults.base, ...shared.base },
      geometry: { ...defaults.geometry, ...shared.geometry },
      source: shared.source ? { model_enable: false, model_only: false, model_threshold: null, model_margin: null,
        ...defaults.source, ...shared.source } : undefined,
      device: shared.device,
    } : null;
    const empty = emptyRecipe ? {
      recipe: emptyRecipe,
      restored: restoreConverterParameters(emptyRecipe, editorBefore.lutListFull),
      machineProfileId: await prepareConverterDevice(emptyRecipe),
    } : null;
    const prepared = target ? await port.prepare({
      recipe: joinConverterSettings(target, document.plate),
      originalFile: nextAssets.get(document.sources.find(source => source.id === target.sourceId)!.sha256),
      workingFile: nextAssets.get(target.workingImage.assetId),
      heightmapFile: target.converterSettings?.heightmapAssetId ? nextAssets.get(target.converterSettings.heightmapAssetId) : null,
      editorFile: target.editorCheckpointAssetId ? nextAssets.get(target.editorCheckpointAssetId) : null,
      workshopSource: target.converterSettings?.workshopSource ?? null,
    }) : null;
    const rollback = captured ? await port.prepare({ ...captured, originalFile: captured.originalFile ?? captured.workingFile }) : null;
    if (project.getState().document !== owner.document || project.getState().projectEpoch !== owner.projectEpoch ||
        (captured && !captured.isCurrent()) || (!captured &&
          (useConverterStore.getState() !== editorBefore || useSettingsStore.getState() !== settingsBefore))) {
      throw new Error("Editor changed while restoring the project");
    }
    internalPortLoadDepth += 1;
    try {
      const slotMaps = extractMaterialSlotMaps(document.plate.materialSlots);
      if (prepared) {
        port.load(prepared);
        useConverterStore.setState({
          selectedMaterialVersions: slotMaps.selectedMaterialVersions,
          pinnedMaterialSnapshots: slotMaps.pinnedMaterialSnapshots,
          resolvedMaterialVersions: null,
        });
      } else {
        if (empty) applyConverterDevice(empty.recipe, empty.machineProfileId);
        useConverterStore.getState().setImageFile(null);
        if (empty) {
          useConverterStore.setState({
            ...empty.restored.state,
            selectedMaterialVersions: slotMaps.selectedMaterialVersions,
            pinnedMaterialSnapshots: slotMaps.pinnedMaterialSnapshots,
            resolvedMaterialVersions: null,
            conversionParameterContext: "project",
          });
        }
      }
    } catch (error) {
      if (rollback) port.load(rollback);
      else {
        useSettingsStore.setState(settingsBefore);
        useConverterStore.setState(editorBefore);
      }
      throw error;
    } finally {
      pendingPlateSync = null;
      lastPlatePresetKey = capturePlatePresetKey(
        useConverterStore.getState(),
        useSettingsStore.getState(),
      );
      internalPortLoadDepth -= 1;
    }
    commit();
    const committed = project.getState();
    hydrateImageEditorDrafts(
      committed.document,
      committed.projectEpoch === owner.projectEpoch ? owner.document : undefined,
    );
    hydrateCreativeDraftsFromDocument(document, nextAssets);
    bridge.clearBinding();
    if (target) bridge.bindCurrentObject(target.id);
  }

  function moveHistory(direction: "undo" | "redo") {
    return perform(async () => {
      if (direction === "undo") {
        const preFlushDoc = project.getState().document;
        const preFlushPast = project.getState().past;
        const preFlushFuture = project.getState().future;
        await bridge.flush();
        if (
          project.getState().past.length > preFlushPast.length &&
          JSON.stringify(project.getState().document) === JSON.stringify(preFlushDoc)
        ) {
          // captureActive() unconditionally emits a transaction when an object is bound;
          // drop a no-op flush so Undo steps directly to the real user history entry.
          project.setState({
            document: preFlushDoc,
            past: preFlushPast,
            future: preFlushFuture,
          });
        }
      }
      const current = project.getState();
      const target = (direction === "undo" ? current.past : current.future).at(-1);
      if (target) await loadDocument(target, assets, () => project.getState()[direction]());
    });
  }

  const workspace = {
    project, assets, bridge, ui, modelTexture, sourceColorInventory,
    startRecovery() {
      if (recoveryEnabled) return () => {};
      recoveryEnabled = true;
      let disposed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      void recoveryStorage.readWithDiagnostics().then(async ({ checkpoints, corruptSlots }) => {
        for (const checkpoint of checkpoints) {
          try {
            await decodeProjectArchive(checkpoint.archive);
            if (!disposed) ui.setState({ recovery: checkpoint, recoveryCorrupt: false });
            break;
          } catch { /* Keep the corrupt record, but try the previous complete transaction. */ }
        }
        if (!disposed) {
          const corrupt = (checkpoints.length > 0 || corruptSlots.length > 0) && !ui.getState().recovery;
          recoveryReady = !corrupt;
          ui.setState({
            recoveryReady,
            recoveryCorrupt: corrupt,
            ...(corrupt ? { error: tRuntime("project_recovery_corrupt") } : {}),
          });
        }
      }).catch(error => {
        if (!disposed) ui.setState({ error: `${tRuntime("project_recovery_failed")}: ${String(error)}` });
      });
      const unsubscribe = useConverterStore.subscribe((next, previous) => {
        if (next.contentCommitStatus === "unknown") {
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          return;
        }
        if (!hasRecoveryRelevantConverterChange(next, previous)) {
          return;
        }
        if (ui.getState().busy || !recoveryReady || ui.getState().recovery) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (
            !disposed &&
            !ui.getState().busy &&
            useConverterStore.getState().imageFile &&
            useConverterStore.getState().contentCommitStatus !== "unknown"
          ) {
            void perform(async () => { await adoptCurrentEditor(); await bridge.flush(); });
          }
        }, 1200);
      });
      const unsubscribeModel = project.subscribe((next, previous) => {
        if (next.document === previous.document) return;
        if (
          (JSON.stringify(next.document.modelTexture) === JSON.stringify(previous.document.modelTexture) &&
            JSON.stringify(next.document.plate) === JSON.stringify(previous.document.plate)) ||
          ui.getState().busy || !recoveryReady || ui.getState().recovery ||
          useConverterStore.getState().contentCommitStatus === "unknown"
        ) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (
            !disposed &&
            !ui.getState().busy &&
            useConverterStore.getState().contentCommitStatus !== "unknown"
          ) {
            void perform(async () => { await bridge.flush(); });
          }
        }, 1200);
      });
      const unsubscribeDrafts = imageEditorDraftStore.subscribe((next, previous) => {
        if (next.drafts === previous.drafts || ui.getState().busy) return;
        const { document } = project.getState();
        const standaloneKey = makeStandaloneImageEditorDraftKey(document.id);
        const standalone = next.drafts[standaloneKey];
        const standaloneChanged = Boolean(standalone?.standaloneFile &&
          standalone.standaloneFile === useConverterStore.getState().imageFile &&
          (standalone.past.length || standalone.future.length) &&
          (standalone.past !== previous.drafts[standaloneKey]?.past ||
            standalone.future !== previous.drafts[standaloneKey]?.future));
        const documentChanged = flushImageEditorDraftsIntoDocument(previous.drafts);
        if ((!documentChanged && !standaloneChanged) || !recoveryReady || ui.getState().recovery) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (!disposed && !ui.getState().busy &&
              useConverterStore.getState().contentCommitStatus !== "unknown") {
            void perform(async () => { await adoptCurrentEditor(); await bridge.flush(); });
          }
        }, 1200);
      });
      return () => {
        disposed = true;
        recoveryEnabled = false;
        if (timer) clearTimeout(timer);
        unsubscribe();
        unsubscribeModel();
        unsubscribeDrafts();
      };
    },
    async restoreRecovery(confirmReplace: () => boolean) {
      const checkpoint = ui.getState().recovery;
      if (!checkpoint) return;
      const success = await workspace.open(new File([checkpoint.archive], "recovery.sami"), confirmReplace);
      if (success && project.getState().document.id === checkpoint.projectId) {
        ui.setState({ recovery: null, recoveryCorrupt: false });
        project.setState({ savedDocument: null });
      }
    },
    dismissRecovery() {
      return perform(async () => {
        await recoveryStorage.clear();
        recoveryReady = true;
        ui.setState({ recovery: null, recoveryCorrupt: false, recoveryReady: true, recoveryWarning: null });
      });
    },
    importFiles(files: File[]) {
      return perform(async () => {
        await adoptCurrentEditor();
        await bridge.flush();
        const current = useConverterStore.getState();
        if (bridge.activeObjectId === null) {
          project.getState().execute({ type: "set-plate", plate: {
            ...project.getState().document.plate,
            materialSlots: buildPlateMaterialSlots(project.getState().document.plate.materialSlots, current),
            converterSettings: splitConverterSettings(exportConverterRecipe(current, useSettingsStore.getState())).plate,
          } });
        }
        const ids = await importProjectFiles(project, assets, files, {
          widthMm: current.target_width_mm,
          configureObject: object => {
            const configured = configureObject(object);
            const file = assets.get(object.workingImage.assetId);
            if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name)) {
              configured.converterSettings.base.modeling_mode = ModelingMode.VECTOR;
              const plateGlobalMode = project.getState().document.plate.globalObjectDefaults?.modeling_mode;
              if (plateGlobalMode !== undefined && plateGlobalMode !== ModelingMode.VECTOR) {
                configured.parameterOverrides = {
                  ...configured.parameterOverrides,
                  modeling_mode: ModelingMode.VECTOR,
                };
              }
            }
            return configured;
          },
        });
        if (ids.length > 0) await bridge.activate(ids[0]);
      });
    },
    activate(objectId: string) {
      return perform(async () => {
        const prevActiveId = bridge.activeObjectId;
        if (prevActiveId && prevActiveId !== objectId) {
          const prevProj = project.getState();
          syncActiveObjectPreviewFromConverter(
            prevProj.document,
            prevProj.projectEpoch,
            prevActiveId,
          );
        }
        await bridge.activate(objectId);
        internalPortLoadDepth += 1;
        try {
          const nextProj = project.getState();
          restoreCachedPreviewToConverter(
            nextProj.document,
            nextProj.projectEpoch,
            objectId,
          );
        } finally {
          lastPlatePresetKey = capturePlatePresetKey(
            useConverterStore.getState(),
            useSettingsStore.getState(),
          );
          internalPortLoadDepth -= 1;
        }
      });
    },
    previewPlate(options?: { forceActive?: boolean; forcePeers?: boolean; switchTo3D?: boolean }) {
      return runWholePlatePreview({
        getDocument: () => project.getState().document,
        getProjectEpoch: () => project.getState().projectEpoch,
        getActiveObjectId: () => bridge.activeObjectId ?? project.getState().selectedObjectId,
        assets,
        flushActive: async () => {
          if (ui.getState().busy || bridge.isBusy) return;
          await adoptCurrentEditor();
          await bridge.flush();
        },
        forceActive: options?.forceActive ?? true,
        forcePeers: options?.forcePeers ?? false,
        switchTo3D: options?.switchTo3D ?? true,
      });
    },
    cancelPlatePreview() {
      cancelActivePlatePreviewRun();
    },
    deselect() {
      return perform(async () => {
        await bridge.flush();
        const prevContext = useConverterStore.getState().conversionParameterContext;
        internalPortLoadDepth += 1;
        try {
          if (prevContext === "project") {
            useConverterStore.setState({ conversionParameterContext: "restoring" });
          }
          useConverterStore.getState().setImageFile(null);
          if (prevContext === "project") {
            useConverterStore.setState({ conversionParameterContext: "project" });
          }
        } finally {
          lastPlatePresetKey = capturePlatePresetKey(
            useConverterStore.getState(),
            useSettingsStore.getState(),
          );
          internalPortLoadDepth -= 1;
        }
        bridge.clearBinding();
      });
    },
    transformObject(objectId: string, patch: Partial<ObjectTransform>, expected?: ObjectTransform) {
      return perform(async () => {
        await bridge.flush();
        const current = project.getState().document;
        const object = current.objects.find(item => item.id === objectId);
        if (!object) throw new Error("Object no longer exists");
        if (expected && JSON.stringify(object.transform) !== JSON.stringify(expected)) {
          throw new Error("Object changed while editing its layout");
        }
        const command = transformCommand(object, patch);
        const target = applyProjectCommand(current, command);
        const next = target.objects.find(item => item.id === objectId)!;
        if (bridge.activeObjectId === objectId && (next.transform.widthMm !== object.transform.widthMm ||
          next.transform.heightMm !== object.transform.heightMm)) {
          await loadDocument(target, assets, () => project.getState().execute(command));
        } else project.getState().execute(command);
      });
    },
    async adoptCurrentEditor(): Promise<string | null> {
      let adoptedId: string | null = bridge.activeObjectId;
      const success = await perform(async () => {
        await adoptCurrentEditor();
        adoptedId = bridge.activeObjectId;
      });
      return success ? adoptedId : null;
    },
    async freezeImageEditSelection(objectId: string): Promise<ImageEditSelectionRef | null> {
      let reference: ImageEditSelectionRef | null = null;
      const success = await perform(async () => {
        const owner = project.getState();
        const object = owner.document.objects.find(item => item.id === objectId);
        const editor = useConverterStore.getState();
        const sessionId = editor.sessionId;
        if (!object || bridge.activeObjectId !== objectId || !sessionId || !editor.imageFile ||
            isSvgImageFile(editor.imageFile) || editor.modelSurfaceEnabled || editor.isLoading ||
            editor.contentCommitStatus === "unknown" || editor.contentCommitStatus === "pending") {
          throw new Error(tRuntime("image_editor_selection_unavailable"));
        }
        const working = object.workingImage;
        const matchesOwner = (): boolean => {
          const state = project.getState();
          const current = state.document.objects.find(item => item.id === objectId)?.workingImage;
          const converter = useConverterStore.getState();
          return state.projectEpoch === owner.projectEpoch && state.document.id === owner.document.id &&
            state.selectedObjectId === objectId && bridge.activeObjectId === objectId &&
            current?.assetId === working.assetId && current.revision === working.revision &&
            converter.sessionId === sessionId && converter.imageFile === editor.imageFile &&
            converter.previewRequestRevision === editor.previewRequestRevision && !converter.isLoading &&
            converter.contentCommitStatus !== "pending" && converter.contentCommitStatus !== "unknown";
        };
        await editor.hydrateSelectionDocument();
        const selection = useConverterStore.getState().selectionDocument;
        if (!matchesOwner()) throw new Error(tRuntime("image_editor_selection_stale"));
        if (!selection?.selected_pixel_count || selection.editor_content_revision == null) {
          throw new Error(tRuntime("image_editor_selection_unavailable"));
        }
        const versions = {
          selection_revision: selection.selection_revision,
          content_revision: selection.content_revision,
          editor_content_revision: selection.editor_content_revision,
        };
        const matchesSelection = () => {
          const current = useConverterStore.getState().selectionDocument;
          return matchesOwner() && current?.selection_revision === versions.selection_revision &&
            current.content_revision === versions.content_revision &&
            current.editor_content_revision === versions.editor_content_revision;
        };
        const snapshot = await getEditorSelectionMask(sessionId, versions);
        if (!matchesSelection() || snapshot.source_sha256 !== working.assetId ||
            snapshot.selection_revision !== versions.selection_revision ||
            snapshot.content_revision !== versions.content_revision ||
            snapshot.editor_content_revision !== versions.editor_content_revision ||
            snapshot.width !== editor.previewPixelWidth || snapshot.height !== editor.previewPixelHeight) {
          throw new Error(tRuntime("image_editor_selection_stale"));
        }
        if (snapshot.coordinate_space !== "raster-full-extent-v1" ||
            !Number.isSafeInteger(snapshot.source_width) || snapshot.source_width <= 0 ||
            !Number.isSafeInteger(snapshot.source_height) || snapshot.source_height <= 0 ||
            !Number.isInteger(snapshot.source_orientation) ||
            snapshot.source_orientation < 1 || snapshot.source_orientation > 8) {
          throw new Error(tRuntime("image_editor_selection_unavailable"));
        }
        const packed = base64ToFile(snapshot.mask_b64, "image-editor-selection.bin", "application/octet-stream");
        const raw = { width: snapshot.width, height: snapshot.height, bits: new Uint8Array(await packed.arrayBuffer()) };
        validateImageEditSelectionMask(raw);
        const mask = orientImageEditSelectionMask(raw, snapshot.source_orientation);
        const file = mask === raw ? packed : new File([new Uint8Array(mask.bits)], packed.name, { type: packed.type });
        const assetId = await assets.add(file);
        if (!matchesSelection()) throw new Error(tRuntime("image_editor_selection_stale"));
        reference = { assetId, width: mask.width, height: mask.height,
          sourceAssetId: working.assetId, sourceRevision: working.revision };
      });
      return success ? reference : null;
    },
    async readImageEditSelectionMask(reference: ImageEditSelectionRef): Promise<ImageEditSelectionMask> {
      const checked = normalizeImageEditSelectionRef(reference);
      if (!checked || !assets.has(checked.assetId)) {
        throw new Error(tRuntime("image_editor_selection_unavailable"));
      }
      const mask = {
        width: checked.width,
        height: checked.height,
        bits: new Uint8Array(await assets.get(checked.assetId).arrayBuffer()),
      };
      validateImageEditSelectionMask(mask);
      return mask;
    },
    async storeImageEditSelectionMask(
      objectId: string,
      mask: ImageEditSelectionMask,
    ): Promise<ImageEditSelectionRef | null> {
      let reference: ImageEditSelectionRef | null = null;
      const success = await perform(async () => {
        const current = project.getState().document;
        const target = current.objects.find((entry) => entry.id === objectId);
        if (!target) {
          throw new Error(tRuntime("image_editor_selection_stale"));
        }
        validateImageEditSelectionMask(mask);
        const file = new File(
          [new Uint8Array(mask.bits)],
          "image-editor-selection.bin",
          { type: "application/octet-stream" },
        );
        const assetId = await assets.add(file);
        const latest = project.getState().document.objects.find((entry) => entry.id === objectId);
        if (
          !latest ||
          latest.workingImage.assetId !== target.workingImage.assetId ||
          latest.workingImage.revision !== target.workingImage.revision
        ) {
          throw new Error(tRuntime("image_editor_selection_stale"));
        }
        reference = {
          assetId,
          width: mask.width,
          height: mask.height,
          sourceAssetId: target.workingImage.assetId,
          sourceRevision: target.workingImage.revision,
        };
      });
      return success ? reference : null;
    },
    async applyImageEdit(
      objectId: string,
      options: ApplyImageEditOptions,
    ): Promise<ApplyImageEditResult | null> {
      let result: ApplyImageEditResult | null = null;
      const success = await perform(async () => {
        if (useConverterStore.getState().contentCommitStatus === "unknown") {
          throw new Error(tRuntime("recipe_export_wait_edits"));
        }
        const initialState = project.getState();
        const initialDoc = initialState.document;
        const initialObject = initialDoc.objects.find(item => item.id === objectId);
        if (!initialObject) throw new Error("Object no longer exists");
        const source = initialDoc.sources.find(item => item.id === initialObject.sourceId);
        if (!source) throw new Error("Missing object source");
        const initialWorkingFile = assets.get(initialObject.workingImage.assetId);
        const isSvgTarget = source.kind === "svg" || isSvgImageFile(initialWorkingFile);

        const isTargetActive = bridge.activeObjectId === objectId;
        const liveConverterState = isTargetActive ? useConverterStore.getState() : null;
        const hasLiveSpatialEdits = Boolean(
          liveConverterState &&
            (liveConverterState.regionReplacementCount > 0 ||
              liveConverterState.recipe_overrides.length > 0 ||
              (liveConverterState.selectionDocument?.selected_pixel_count ?? 0) > 0 ||
              liveConverterState.pendingEditorProject !== null),
        );
        const hadLocalEdits = Boolean(
          initialObject.editorCheckpointAssetId ||
            initialObject.colorEdits.length > 0 ||
            hasLiveSpatialEdits,
        );

        const normalizedAdjustments = normalizeImageEditAdjustments(options.adjustments);
        const selection = normalizedAdjustments.selection;
        if (isSvgTarget && (hasToneOrColorAdjustments(normalizedAdjustments) || selection)) {
          throw new Error("SVG vector files must not be silently overwritten with pixel edits");
        }
        if (selection && (selection.sourceAssetId !== initialObject.workingImage.assetId ||
            selection.sourceRevision !== initialObject.workingImage.revision)) {
          throw new Error(tRuntime("image_editor_selection_stale"));
        }
        if (selection && (normalizedAdjustments.crop || normalizedAdjustments.rotationDeg ||
            normalizedAdjustments.flipHorizontal || normalizedAdjustments.flipVertical)) {
          throw new Error(tRuntime("image_editor_selection_geometry"));
        }
        const impact = selection
          ? "rematch"
          : isSvgTarget
            ? (hadLocalEdits ? "confirm-clear" : "none")
            : classifyImageEditMaskImpact(normalizedAdjustments, hadLocalEdits);
        if (impact === "confirm-clear" && options.unmappablePolicy !== "clear") {
          throw new Error(tRuntime("image_editor_unmappable_requires_confirm"));
        }

        // Capture live edits locally without mutating project history or switching active object
        // until rendering and mask/checkpoint migration have succeeded.
        let effectiveWorkingAssetId = initialObject.workingImage.assetId;
        let effectiveWorkingFile = initialWorkingFile;
        let effectiveCheckpointId = initialObject.editorCheckpointAssetId;
        let effectiveWidthMm = initialObject.transform.widthMm;
        let effectiveHeightMm = initialObject.transform.heightMm;
        let effectiveOutline = initialObject.outline;
        let baseConverterSettings = initialObject.converterSettings
          ? structuredClone(initialObject.converterSettings)
          : undefined;
        let capturedPlateSettings: ProjectDocument["plate"]["converterSettings"] | null = null;

        if (isTargetActive) {
          const captured = await port.capture();
          if (captured.originalFile) {
            const originalHash = await assets.add(captured.originalFile);
            if (source.sha256 !== originalHash) {
              throw new Error("The editor source changed outside the current project object");
            }
          }
          const [capturedWorkingId, capturedHeightmapId, capturedCheckpointId] = await Promise.all([
            assets.add(captured.workingFile),
            captured.heightmapFile ? assets.add(captured.heightmapFile) : Promise.resolve(null),
            captured.editorFile ? assets.add(captured.editorFile) : Promise.resolve(null),
          ]);
          if (
            !captured.isCurrent() ||
            project.getState().document !== initialDoc ||
            project.getState().projectEpoch !== initialState.projectEpoch
          ) {
            throw new Error("Editor changed while capturing the object");
          }
          const split = splitConverterSettings(captured.recipe);
          effectiveWorkingAssetId = capturedWorkingId;
          effectiveWorkingFile = assets.get(capturedWorkingId);
          if (!isSvgTarget && isSvgImageFile(effectiveWorkingFile)) {
            throw new Error("SVG vector files must not be silently overwritten with pixel edits");
          }
          effectiveCheckpointId = capturedCheckpointId;
          effectiveWidthMm = captured.recipe.base.target_width_mm;
          effectiveHeightMm = captured.recipe.base.target_height_mm;
          effectiveOutline = {
            enabled: captured.recipe.outline.enable_outline,
            widthMm: captured.recipe.outline.outline_width,
          };
          baseConverterSettings = {
            ...split.object,
            heightmapAssetId: capturedHeightmapId,
            workshopSource: structuredClone(captured.workshopSource),
          };
          capturedPlateSettings = split.plate;
        }

        if (selection && selection.sourceAssetId !== effectiveWorkingAssetId) {
          throw new Error(tRuntime("image_editor_selection_stale"));
        }
        const mask = selection ? await workspace.readImageEditSelectionMask(selection) : undefined;
        const originalFile = assets.get(source.sha256);
        const rendered = isSvgTarget
          ? await renderEditedSvgWithMetadata(
              effectiveWorkingFile,
              normalizedAdjustments,
              originalFile,
            )
          : await renderEditedImageWithMetadata(
              effectiveWorkingFile,
              normalizedAdjustments,
              originalFile,
              mask,
            );
        const dims = isSvgTarget
          ? (() => {
              const swapped =
                normalizedAdjustments.rotationDeg === 90 ||
                normalizedAdjustments.rotationDeg === 270;
              const rotWidthMm = swapped ? effectiveHeightMm : effectiveWidthMm;
              const rotHeightMm = swapped ? effectiveWidthMm : effectiveHeightMm;
              const scaleX = rendered.outputWidthPx / Math.max(1e-6, rendered.geomWidthPx);
              const scaleY = rendered.outputHeightPx / Math.max(1e-6, rendered.geomHeightPx);
              return {
                widthMm: Math.max(0.5, Number((rotWidthMm * scaleX).toFixed(4))),
                heightMm: Math.max(0.5, Number((rotHeightMm * scaleY).toFixed(4))),
              };
            })()
          : computeTransformedObjectDimensions(
              { widthMm: effectiveWidthMm, heightMm: effectiveHeightMm },
              rendered.sourceWidthPx,
              rendered.sourceHeightPx,
              normalizedAdjustments,
            );

        const nextRevision = initialObject.workingImage.revision + 1;
        let nextCheckpointId: string | null = effectiveCheckpointId;
        let nextColorEdits: LocalColorEdit[] = initialObject.colorEdits;
        const nextConverterSettings = baseConverterSettings
          ? structuredClone(baseConverterSettings)
          : undefined;

        const migration: ImageEditMaskMigrationSummary = {
          impact,
          hadLocalEdits,
          clearedLocalEdits: false,
          hasSurvivingEdits: false,
          retainedRecipeOverrides: 0,
          clippedRecipeOverrides: 0,
          prunedRecipeOverrides: 0,
          selectionRetained: false,
          migratedColorEdits: 0,
          clippedColorEdits: 0,
          prunedColorEdits: 0,
        };

        const workingAssetId = await assets.add(rendered.file);
        if (impact === "rematch") {
          if (effectiveCheckpointId) {
            const rematchDocument = capturedPlateSettings ?
              { ...initialDoc, plate: { ...initialDoc.plate, converterSettings: capturedPlateSettings } } : initialDoc;
            const rebound = await rematchImageEditorCheckpoint(rematchDocument, {
              ...initialObject,
              workingImage: { assetId: workingAssetId, revision: nextRevision },
              transform: { ...initialObject.transform, widthMm: dims.widthMm, heightMm: dims.heightMm },
              outline: effectiveOutline,
              editorCheckpointAssetId: effectiveCheckpointId,
              ...(nextConverterSettings ? { converterSettings: nextConverterSettings } : {}),
            }, assets, effectiveWorkingAssetId);
            nextCheckpointId = await assets.add(rebound.checkpointFile);
            migration.selectionRetained = rebound.selectionRetained;
            migration.retainedRecipeOverrides = rebound.retainedRecipeOverrides;
            migration.hasSurvivingEdits = rebound.selectionRetained || rebound.retainedRecipeOverrides > 0;
            if (nextConverterSettings) nextConverterSettings.features.color_ops.recipe_overrides = [];
          } else if (nextConverterSettings?.features.color_ops.recipe_overrides?.length ||
              liveConverterState?.regionReplacementCount) {
            throw new Error(tRuntime("image_editor_selection_replay_failed"));
          }
          nextColorEdits = nextColorEdits.map(edit => ({ ...edit, sourceRevision: nextRevision }));
          migration.migratedColorEdits = nextColorEdits.length;
          migration.hasSurvivingEdits ||= nextColorEdits.length > 0;
        } else if (impact === "migrate") {
          // Spatial recipe overrides are carried authoritatively inside the migrated
          // checkpoint until the next preview restores them (`importRecipe.ts` clears
          // live `recipe_overrides` on load); clearing the mirror here prevents the next
          // `bridge.flush()` (e.g. before Undo) from recording a phantom history step.
          if (nextConverterSettings) {
            nextConverterSettings.features.color_ops.recipe_overrides = [];
          }
          if (effectiveCheckpointId) {
            const checkpointFile = assets.get(effectiveCheckpointId);
            const transformFn = options.transformCheckpoint ?? transformEditorProject;
            const transformed = await transformFn({
              checkpointFile,
              newWorkingImage: rendered.file,
              sourceWidthPx: rendered.sourceWidthPx,
              sourceHeightPx: rendered.sourceHeightPx,
              rotationDeg: normalizedAdjustments.rotationDeg,
              cropXPx: rendered.cropXPx,
              cropYPx: rendered.cropYPx,
              cropWidthPx: rendered.outputWidthPx,
              cropHeightPx: rendered.outputHeightPx,
              newTargetWidthMm: dims.widthMm,
            });
            migration.retainedRecipeOverrides = transformed.retainedRecipeOverrides;
            migration.clippedRecipeOverrides = transformed.clippedRecipeOverrides;
            migration.prunedRecipeOverrides = transformed.prunedRecipeOverrides;
            migration.selectionRetained = transformed.selectionRetained;
            if (transformed.hasSurvivingEdits && transformed.checkpointFile) {
              nextCheckpointId = await assets.add(transformed.checkpointFile);
              migration.hasSurvivingEdits = true;
            } else {
              nextCheckpointId = null;
            }
          } else {
            nextCheckpointId = null;
          }

          if (initialObject.colorEdits.length > 0) {
            const migratedEdits: LocalColorEdit[] = [];
            for (const edit of initialObject.colorEdits) {
              if (edit.coordinateSpace !== "working-pixels") {
                throw new Error("Only working-pixel color masks can be migrated by raster edits");
              }
              const maskFile = assets.get(edit.maskAssetId);
              const migratedMask = await transformMaskAssetFile(maskFile, normalizedAdjustments);
              if (!migratedMask.file) {
                migration.prunedColorEdits += 1;
                continue;
              }
              const nextMaskAssetId = await assets.add(migratedMask.file);
              migratedEdits.push({
                ...edit,
                maskAssetId: nextMaskAssetId,
                sourceRevision: nextRevision,
              });
              if (migratedMask.status === "clipped") {
                migration.clippedColorEdits += 1;
              } else {
                migration.migratedColorEdits += 1;
              }
              migration.hasSurvivingEdits = true;
            }
            nextColorEdits = migratedEdits;
          }
        } else if (impact === "confirm-clear") {
          nextCheckpointId = null;
          nextColorEdits = [];
          migration.clearedLocalEdits = true;
          migration.hasSurvivingEdits = false;
          if (nextConverterSettings) {
            nextConverterSettings.features.color_ops.recipe_overrides = [];
            nextConverterSettings.features.color_ops.replacement_regions = [];
            nextConverterSettings.features.color_ops.free_color_set = [];
          }
        } else {
          nextCheckpointId = null;
          nextColorEdits = [];
        }

        const latestState = project.getState();
        if (latestState.projectEpoch !== initialState.projectEpoch) {
          throw new Error("Project changed while applying image edits");
        }
        const latestDoc = latestState.document;
        const latestObject = latestDoc.objects.find(item => item.id === objectId);
        if (!latestObject) throw new Error("Object no longer exists");
        if (selection && (latestObject.workingImage.assetId !== selection.sourceAssetId ||
            latestObject.workingImage.revision !== selection.sourceRevision)) {
          throw new Error(tRuntime("image_editor_selection_stale"));
        }

        // Build updated plate settings from the latest live settings/plate so any mid-flight
        // preset/bed updates are never reverted by a stale pre-await plate snapshot.
        let nextPlate = latestDoc.plate;
        if (pendingPlateSync) {
          const syncedBed = pendingPlateSync.bed
            ? resolvePlateBedDimensions(
                useConverterStore.getState(),
                useSettingsStore.getState(),
                pendingPlateSync.preferPrinter,
              )
            : null;
          const syncedPresets = pendingPlateSync.presets
            ? syncPlatePresetSettings(
                nextPlate.converterSettings,
                useSettingsStore.getState(),
                useConverterStore.getState(),
              )
            : nextPlate.converterSettings;
          nextPlate = {
            ...nextPlate,
            ...(syncedBed ? { widthMm: syncedBed.widthMm, heightMm: syncedBed.heightMm } : {}),
            converterSettings: syncedPresets,
          };
        } else if (
          capturedPlateSettings &&
          JSON.stringify(capturedPlateSettings) !== JSON.stringify(nextPlate.converterSettings)
        ) {
          nextPlate = { ...nextPlate, converterSettings: capturedPlateSettings };
        }

        const editCommand: ProjectCommand = {
          type: "edit-object",
          objectId,
          changes: {
            workingImage: { assetId: workingAssetId, revision: nextRevision },
            transform: {
              ...latestObject.transform,
              widthMm: dims.widthMm,
              heightMm: dims.heightMm,
            },
            outline: effectiveOutline,
            editorCheckpointAssetId: nextCheckpointId,
            colorEdits: nextColorEdits,
            ...(nextConverterSettings ? { converterSettings: nextConverterSettings } : {}),
          },
        };
        const command: ProjectCommand =
          JSON.stringify(nextPlate) !== JSON.stringify(latestDoc.plate)
            ? {
                type: "transaction",
                commands: [{ type: "set-plate", plate: nextPlate }, editCommand],
              }
            : editCommand;

        let preEditSyncCommand: ProjectCommand | null = null;
        if (isTargetActive) {
          const preEditObjectCommand: ProjectCommand = {
            type: "edit-object",
            objectId,
            changes: {
              workingImage: {
                assetId: effectiveWorkingAssetId,
                revision: latestObject.workingImage.revision,
              },
              transform: {
                ...latestObject.transform,
                widthMm: effectiveWidthMm,
                heightMm: effectiveHeightMm,
              },
              outline: effectiveOutline,
              editorCheckpointAssetId: effectiveCheckpointId,
              ...(baseConverterSettings
                ? { converterSettings: structuredClone(baseConverterSettings) }
                : {}),
            },
          };
          if (
            !pendingPlateSync &&
            capturedPlateSettings &&
            JSON.stringify(capturedPlateSettings) !==
              JSON.stringify(latestDoc.plate.converterSettings)
          ) {
            preEditSyncCommand = {
              type: "transaction",
              commands: [
                {
                  type: "set-plate",
                  plate: { ...latestDoc.plate, converterSettings: capturedPlateSettings },
                },
                preEditObjectCommand,
              ],
            };
          } else {
            preEditSyncCommand = preEditObjectCommand;
          }
        }

        const preEditDoc = preEditSyncCommand
          ? applyProjectCommand(latestDoc, preEditSyncCommand)
          : latestDoc;
        const target = applyProjectCommand(preEditDoc, command);
        await loadDocument(
          target,
          assets,
          () => {
            if (preEditSyncCommand) {
              project.getState().syncDocumentInPlace(preEditSyncCommand);
            }
            project.getState().execute(command);
          },
          objectId,
        );
        result = {
          objectId,
          workingAssetId,
          revision: nextRevision,
          widthMm: dims.widthMm,
          heightMm: dims.heightMm,
          migration,
        };
      });
      return success ? result : null;
    },
    async replaceObjectAssetWithSvg(
      objectId: string,
      svgFile: File,
      options: ReplaceObjectAssetWithSvgOptions = {},
    ): Promise<ReplaceObjectAssetWithSvgResult | null> {
      let result: ReplaceObjectAssetWithSvgResult | null = null;
      const success = await perform(async () => {
        if (useConverterStore.getState().contentCommitStatus === "unknown") {
          throw new Error(tRuntime("recipe_export_wait_edits"));
        }
        const initialState = project.getState();
        const initialDoc = initialState.document;
        const initialObject = initialDoc.objects.find(item => item.id === objectId);
        if (!initialObject) throw new Error("Object no longer exists");
        const oldSource = initialDoc.sources.find(item => item.id === initialObject.sourceId);
        if (options.expectedWorkingAssetId && initialObject.workingImage.assetId !== options.expectedWorkingAssetId) {
          throw new Error(tRuntime("image_editor_vec_result_stale"));
        }
        if (!oldSource) throw new Error("Missing object source");
        const initialWorkingFile = assets.get(initialObject.workingImage.assetId);
        if (oldSource.kind === "svg" || isSvgImageFile(initialWorkingFile)) {
          throw new Error("Object is already a native SVG asset");
        }

        // Validate SVG payload before mutating anything
        const svgText = await svgFile.text();
        if (!/<svg[\s>]/i.test(svgText)) {
          throw new Error("Replacement file is not a valid SVG document");
        }
        const normalizedFileName =
          options.svgFileName?.trim() ||
          `${initialObject.name.replace(/\.[^/.]+$/, "")}.svg`;
        const canonicalSvgFile = new File([svgText], normalizedFileName, {
          type: "image/svg+xml",
        });
        const svgDims = await readImageDimensions(canonicalSvgFile);

        const isTargetActive = bridge.activeObjectId === objectId;
        const liveConverterState = isTargetActive ? useConverterStore.getState() : null;
        const hasLiveSpatialEdits = Boolean(
          liveConverterState &&
            (liveConverterState.regionReplacementCount > 0 ||
              liveConverterState.recipe_overrides.length > 0 ||
              (liveConverterState.selectionDocument?.selected_pixel_count ?? 0) > 0 ||
              liveConverterState.pendingEditorProject !== null),
        );
        const hadLocalEdits = Boolean(
          initialObject.editorCheckpointAssetId ||
            initialObject.colorEdits.length > 0 ||
            hasLiveSpatialEdits,
        );
        if (hadLocalEdits && options.clearLocalEdits !== true) {
          throw new Error("svg_replace_requires_confirm");
        }

        // Capture confirmed live edits into pre-replace baseline so Undo restores them intact
        let effectiveWorkingAssetId = initialObject.workingImage.assetId;
        let effectiveCheckpointId = initialObject.editorCheckpointAssetId;
        let effectiveWidthMm = initialObject.transform.widthMm;
        let effectiveHeightMm = initialObject.transform.heightMm;
        let effectiveOutline = initialObject.outline;
        let baseConverterSettings = initialObject.converterSettings
          ? structuredClone(initialObject.converterSettings)
          : undefined;
        let capturedPlateSettings: ProjectDocument["plate"]["converterSettings"] | null = null;

        if (isTargetActive) {
          const captured = await port.capture();
          const [capturedWorkingId, capturedHeightmapId, capturedCheckpointId] = await Promise.all([
            assets.add(captured.workingFile),
            captured.heightmapFile ? assets.add(captured.heightmapFile) : Promise.resolve(null),
            captured.editorFile ? assets.add(captured.editorFile) : Promise.resolve(null),
          ]);
          if (
            !captured.isCurrent() ||
            project.getState().document !== initialDoc ||
            project.getState().projectEpoch !== initialState.projectEpoch
          ) {
            throw new Error("Editor changed while capturing the object");
          }
          const split = splitConverterSettings(captured.recipe);
          effectiveWorkingAssetId = capturedWorkingId;
          effectiveCheckpointId = capturedCheckpointId ?? initialObject.editorCheckpointAssetId;
          effectiveWidthMm = captured.recipe.base.target_width_mm;
          effectiveHeightMm = captured.recipe.base.target_height_mm;
          effectiveOutline = {
            enabled: captured.recipe.outline.enable_outline,
            widthMm: captured.recipe.outline.outline_width,
          };
          baseConverterSettings = {
            ...split.object,
            heightmapAssetId: capturedHeightmapId,
            workshopSource: structuredClone(captured.workshopSource),
          };
          capturedPlateSettings = split.plate;
        }

        const svgAssetId = await assets.add(canonicalSvgFile);
        const latestState = project.getState();
        if (latestState.projectEpoch !== initialState.projectEpoch) {
          throw new Error("Project changed while replacing object with SVG");
        }
        const latestDoc = latestState.document;
        const latestObject = latestDoc.objects.find(item => item.id === objectId);
        if (!latestObject) throw new Error("Object no longer exists");
        if (options.expectedWorkingAssetId && effectiveWorkingAssetId !== options.expectedWorkingAssetId) {
          throw new Error(tRuntime("image_editor_vec_result_stale"));
        }

        const nextSourceId = crypto.randomUUID();
        const nextSource: SourceAsset = {
          id: nextSourceId,
          kind: "svg",
          filename: normalizedFileName,
          mimeType: "image/svg+xml",
          byteLength: canonicalSvgFile.size,
          sha256: svgAssetId,
          width: svgDims.width,
          height: svgDims.height,
          ...(svgDims.viewport ? { viewport: svgDims.viewport } : {}),
        };

        const nextConverterSettings = baseConverterSettings
          ? structuredClone(baseConverterSettings)
          : undefined;
        if (nextConverterSettings) {
          nextConverterSettings.base.modeling_mode = ModelingMode.VECTOR;
          nextConverterSettings.features.color_ops.recipe_overrides = [];
          nextConverterSettings.features.color_ops.replacement_regions = [];
          nextConverterSettings.features.color_ops.free_color_set = [];
        }

        const nextParameterOverrides = latestObject.parameterOverrides
          ? { ...latestObject.parameterOverrides }
          : undefined;
        const svgGlobalMode = latestDoc.plate.globalObjectDefaults?.modeling_mode;
        const resolvedSvgOverrides =
          svgGlobalMode !== undefined && svgGlobalMode !== ModelingMode.VECTOR
            ? { ...(nextParameterOverrides ?? {}), modeling_mode: ModelingMode.VECTOR }
            : nextParameterOverrides;

        const nextRevision = latestObject.workingImage.revision + 1;
        const toolDrafts: ObjectDocument["toolDrafts"] = {
          ...latestObject.toolDrafts, vectorizerBitmapAssetId: effectiveWorkingAssetId,
        };
        delete toolDrafts.imageEditorV1;
        const replaceCommand: ProjectCommand = {
          type: "replace-object-source",
          objectId,
          source: nextSource,
          changes: {
            name: normalizedFileName,
            // Strictly preserve placement, transform (position/size/rotation/aspect lock), and outline
            placement: latestObject.placement,
            transform: {
              ...latestObject.transform,
              widthMm: effectiveWidthMm,
              heightMm: effectiveHeightMm,
            },
            outline: effectiveOutline,
            workingImage: { assetId: svgAssetId, revision: nextRevision },
            toolDrafts,
            editorCheckpointAssetId: null,
            colorEdits: [],
            ...(resolvedSvgOverrides ? { parameterOverrides: resolvedSvgOverrides } : {}),
            ...(nextConverterSettings ? { converterSettings: nextConverterSettings } : {}),
          },
        };

        let preEditSyncCommand: ProjectCommand | null = null;
        if (isTargetActive) {
          const preEditObjectCommand: ProjectCommand = {
            type: "edit-object",
            objectId,
            changes: {
              workingImage: {
                assetId: effectiveWorkingAssetId,
                revision: latestObject.workingImage.revision,
              },
              transform: {
                ...latestObject.transform,
                widthMm: effectiveWidthMm,
                heightMm: effectiveHeightMm,
              },
              outline: effectiveOutline,
              editorCheckpointAssetId: effectiveCheckpointId,
              ...(baseConverterSettings
                ? { converterSettings: structuredClone(baseConverterSettings) }
                : {}),
            },
          };
          if (
            capturedPlateSettings &&
            JSON.stringify(capturedPlateSettings) !==
              JSON.stringify(latestDoc.plate.converterSettings)
          ) {
            preEditSyncCommand = {
              type: "transaction",
              commands: [
                {
                  type: "set-plate",
                  plate: { ...latestDoc.plate, converterSettings: capturedPlateSettings },
                },
                preEditObjectCommand,
              ],
            };
          } else {
            preEditSyncCommand = preEditObjectCommand;
          }
        }

        const preEditDoc = preEditSyncCommand
          ? applyProjectCommand(latestDoc, preEditSyncCommand)
          : latestDoc;
        const target = applyProjectCommand(preEditDoc, replaceCommand);
        await loadDocument(
          target,
          assets,
          () => {
            if (preEditSyncCommand) {
              project.getState().syncDocumentInPlace(preEditSyncCommand);
            }
            project.getState().execute(replaceCommand);
          },
          options.keepSelection ? latestState.selectedObjectId ?? undefined : objectId,
        );
        result = {
          objectId,
          sourceId: nextSourceId,
          workingAssetId: svgAssetId,
          revision: nextRevision,
          hadLocalEdits,
          clearedLocalEdits: hadLocalEdits,
        };
      });
      return success ? result : null;
    },
    async replaceObjectFile(
      objectId: string,
      file: File,
      options: { expectedWorkingAssetId?: string; preserveDimensions?: boolean } = {},
    ): Promise<boolean> {
      return perform(async () => {
        if (useConverterStore.getState().contentCommitStatus === "unknown") {
          throw new Error(tRuntime("recipe_export_wait_edits"));
        }
        await bridge.flush();
        const initialState = project.getState();
        const initialDoc = initialState.document;
        const initialObject = initialDoc.objects.find(item => item.id === objectId);
        if (!initialObject) throw new Error("Object no longer exists");
        if (options.expectedWorkingAssetId && initialObject.workingImage.assetId !== options.expectedWorkingAssetId) {
          throw new Error(tRuntime("image_editor_vec_result_stale"));
        }

        const isSvg = isSvgImageFile(file);
        const dims = await readImageDimensions(file);
        const nextAssetId = await assets.add(file);

        const latestState = project.getState();
        if (latestState.projectEpoch !== initialState.projectEpoch) {
          throw new Error("Project changed while replacing object");
        }
        const latestDoc = latestState.document;
        const latestObject = latestDoc.objects.find(item => item.id === objectId);
        if (!latestObject) throw new Error("Object no longer exists");

        const nextWidthMm = latestObject.transform.widthMm;
        const nextHeightMm =
          !options.preserveDimensions && latestObject.transform.lockAspectRatio && dims.width > 0 && dims.height > 0
            ? Number(((nextWidthMm * dims.height) / dims.width).toFixed(3))
            : latestObject.transform.heightMm;

        const nextSourceId = crypto.randomUUID();
        const nextSource: SourceAsset = {
          id: nextSourceId,
          kind: isSvg ? "svg" : "raster",
          filename: file.name,
          mimeType: file.type || (isSvg ? "image/svg+xml" : "image/png"),
          byteLength: file.size,
          sha256: nextAssetId,
          width: dims.width,
          height: dims.height,
          ...(dims.viewport ? { viewport: dims.viewport } : {}),
        };

        const nextConverterSettings = latestObject.converterSettings
          ? structuredClone(latestObject.converterSettings)
          : undefined;
        if (nextConverterSettings) {
          if (isSvg) {
            nextConverterSettings.base.modeling_mode = ModelingMode.VECTOR;
          } else if (nextConverterSettings.base.modeling_mode === ModelingMode.VECTOR) {
            nextConverterSettings.base.modeling_mode = ModelingMode.HIGH_FIDELITY;
          }
          nextConverterSettings.features.color_ops.recipe_overrides = [];
          nextConverterSettings.features.color_ops.replacement_regions = [];
          nextConverterSettings.features.color_ops.free_color_set = [];
        }

        const nextOverrides = latestObject.parameterOverrides
          ? { ...latestObject.parameterOverrides }
          : undefined;
        const replaceGlobalMode = latestDoc.plate.globalObjectDefaults?.modeling_mode;
        let resolvedReplaceOverrides = nextOverrides;
        if (isSvg) {
          if (replaceGlobalMode !== undefined && replaceGlobalMode !== ModelingMode.VECTOR) {
            resolvedReplaceOverrides = {
              ...(nextOverrides ?? {}),
              modeling_mode: ModelingMode.VECTOR,
            };
          }
        } else if (resolvedReplaceOverrides?.modeling_mode === ModelingMode.VECTOR ||
                   (resolvedReplaceOverrides?.modeling_mode === undefined && replaceGlobalMode === ModelingMode.VECTOR)) {
          if (replaceGlobalMode === undefined || replaceGlobalMode === ModelingMode.VECTOR) {
            resolvedReplaceOverrides = {
              ...resolvedReplaceOverrides,
              modeling_mode: ModelingMode.HIGH_FIDELITY,
            };
          } else {
            delete resolvedReplaceOverrides?.modeling_mode;
          }
        }

        const nextRevision = latestObject.workingImage.revision + 1;
        const toolDrafts = { ...latestObject.toolDrafts };
        delete toolDrafts.imageEditorV1;
        delete toolDrafts.vectorizerBitmapAssetId;
        const replaceCommand: ProjectCommand = {
          type: "replace-object-source",
          objectId,
          source: nextSource,
          changes: {
            name: file.name,
            placement: latestObject.placement,
            transform: {
              ...latestObject.transform,
              widthMm: nextWidthMm,
              heightMm: nextHeightMm,
            },
            outline: latestObject.outline,
            workingImage: { assetId: nextAssetId, revision: nextRevision },
            toolDrafts,
            editorCheckpointAssetId: null,
            colorEdits: [],
            ...(resolvedReplaceOverrides ? { parameterOverrides: resolvedReplaceOverrides } : {}),
            ...(nextConverterSettings ? { converterSettings: nextConverterSettings } : {}),
          },
        };

        const target = applyProjectCommand(latestDoc, replaceCommand);
        await loadDocument(
          target,
          assets,
          () => {
            project.getState().execute(replaceCommand);
          },
          objectId,
        );
      });
    },
    commitActiveCreativeDraft() {
      return perform(async () => {
        await bridge.flush();
        await flushCreativeDraftsIntoDocument();
      });
    },
    arrange({ gapMm }: { gapMm: number }) {
      return perform(async () => {
        await bridge.flush();
        project.getState().execute(arrangeCommand(project.getState().document, gapMm));
      });
    },
    undo() { return moveHistory("undo"); },
    redo() { return moveHistory("redo"); },
    remove(objectId: string) {
      return perform(async () => {
        await bridge.flush();
        const command = { type: "delete" as const, objectId };
        const target = applyProjectCommand(project.getState().document, command);
        await loadDocument(target, assets, () => project.getState().execute(command));
      });
    },
    duplicate(objectId: string) {
      return perform(async () => {
        await bridge.flush();
        const newId = crypto.randomUUID();
        project.getState().execute({ type: "duplicate", objectId, newId });
        await bridge.activate(newId);
      });
    },
    togglePlacement(objectId: string) {
      return perform(async () => {
        await bridge.flush();
        const object = project.getState().document.objects.find(item => item.id === objectId);
        if (!object) return;
        project.getState().execute({ type: "edit-object", objectId, changes: {
          placement: object.placement === "plate" ? "pending" : "plate",
        } });
      });
    },
    async capturePlateInputs(): Promise<PlateEditorSnapshot | null> {
      let snapshot: PlateEditorSnapshot | null = null;
      const success = await perform(async () => {
        await adoptCurrentEditor();
        snapshot = await bridge.capturePlate();
      });
      return success ? snapshot : null;
    },
    async exportPlate(): Promise<PlateExportArtifact | null> {
      let result: PlateExportArtifact | null = null;
      let pendingSelection: {
        selection: ExportMaterialSelection;
        params: ConvertGenerateRequest;
        projectId: string;
        projectEpoch: number;
        plateSignature: string;
        materialSourceKey: string;
      } | null = null;
      const success = await perform(async () => {
        useConverterStore.setState({
          error: null,
          downloadUrl: null,
          threemfDiskPath: null,
          generateWarnings: [],
        });
        await adoptCurrentEditor();
        const snapshot = await bridge.capturePlate();
        const invalidationRevisionAtCapture = localInvalidationRevision;
        const converterAtCapture = useConverterStore.getState();
        const settingsAtCapture = useSettingsStore.getState();
        const presetKeyAtCapture = capturePlatePresetKey(
          converterAtCapture,
          settingsAtCapture,
        );
        const liveFingerprintAtCapture = captureLiveExportFingerprint(
          converterAtCapture,
          settingsAtCapture,
        );
        const snapshotSignature = serializePlateSignature(snapshot.document);
        const materialSourceKeyAtCapture = captureMaterialSourceKey(converterAtCapture);

        const isCaptureStillCurrent = (artifact?: PlateExportArtifact): boolean => {
          const currentConverter = useConverterStore.getState();
          const currentSettings = useSettingsStore.getState();
          const currentPresetKey = capturePlatePresetKey(currentConverter, currentSettings);
          const currentLiveFingerprint = captureLiveExportFingerprint(
            currentConverter,
            currentSettings,
          );
          const docMatches = artifact
            ? isPlateExportArtifactCurrent(artifact, project)
            : project.getState().document.id === snapshot.document.id &&
              project.getState().projectEpoch === snapshot.projectEpoch &&
              serializePlateSignature(project.getState().document) === snapshotSignature;
          return (
            invalidationRevisionAtCapture === localInvalidationRevision &&
            currentPresetKey === presetKeyAtCapture &&
            currentLiveFingerprint === liveFingerprintAtCapture &&
            docMatches
          );
        };

        const execution = await executePlateExport(snapshot, project);
        if (execution.status === "material_selection_required") {
          if (isCaptureStillCurrent()) {
            pendingSelection = {
              selection: execution.selection,
              params: execution.params,
              projectId: snapshot.document.id,
              projectEpoch: snapshot.projectEpoch,
              plateSignature: snapshotSignature,
              materialSourceKey: materialSourceKeyAtCapture,
            };
          }
          return false;
        }
        const { artifact } = execution;
        const stillCurrent = isCaptureStillCurrent(artifact);
        lastPlatePresetKey = capturePlatePresetKey(
          useConverterStore.getState(),
          useSettingsStore.getState(),
        );
        artifactExternallyInvalidated = !stillCurrent;
        ui.setState({ plateExport: artifact, plateExportStale: !stillCurrent });
        if (!stillCurrent) {
          result = null;
          return;
        }
        result = artifact;
        useConverterStore.setState({
          downloadUrl: artifact.downloadUrl,
          threemfDiskPath: artifact.threemfDiskPath,
          generateWarnings: artifact.warnings,
        });
      });
      if (pendingSelection) {
        const currentSelection = pendingSelection as {
          selection: ExportMaterialSelection;
          params: ConvertGenerateRequest;
          projectId: string;
          projectEpoch: number;
          plateSignature: string;
          materialSourceKey: string;
        };
        useConverterStore.getState().presentPlateNativeMaterialSelection(
          currentSelection.selection,
          currentSelection.params,
          async () => {
            syncPlatePresetsToDocument();
            const retryArtifact = await workspace.exportPlate();
            if (!retryArtifact) {
              const retryError = ui.getState().error;
              if (retryError) {
                useConverterStore.setState({ error: retryError });
              }
            }
          },
          () => {
            const currentState = project.getState();
            return (
              currentState.document.id === currentSelection.projectId &&
              currentState.projectEpoch === currentSelection.projectEpoch &&
              serializePlateSignature(currentState.document) === currentSelection.plateSignature &&
              captureMaterialSourceKey(useConverterStore.getState()) === currentSelection.materialSourceKey
            );
          },
        );
        return null;
      }
      return success ? result : null;
    },
    disposeRuntime() {
      unsubscribeSourceColorInventory();
      sourceColorInventory.dispose();
      cancelActivePlatePreviewRun();
      unsubscribePlateBatch();
      unsubscribeArtifactInvalidator();
      unsubscribeSettings();
      unsubscribeConverter();
      unsubscribePresets();
      unsubscribeProject();
    },
    save(options?: { saveAs?: boolean }) {
      const saveAs = Boolean(options?.saveAs);
      return perform(async () => {
        await adoptCurrentEditor();
        await bridge.flush();
        flushImageEditorDraftsIntoDocument();
        await flushCreativeDraftsIntoDocument();
        const { document, past, future } = project.getState();
        const blob = await encodeProjectArchive(document, assets, { past, future });
        const safeName = sanitizeProjectFilenameBase(document.name);
        const filename = `${safeName}.sami`;
        let outcome: SaveGeneratedFileResult;
        try {
          outcome = await saveGeneratedFileWithMeta(blob, filename, "project", {
            returnMetadata: true,
            ...(!saveAs && lastSavedFileMeta
              ? {
                  saveInPlace: true,
                  expectedFilePath: lastSavedFileMeta.filePath,
                  expectedMtimeMs: lastSavedFileMeta.mtimeMs,
                  expectedSha256: lastSavedFileMeta.sha256,
                }
              : {}),
          });
        } catch (error) {
          if (
            error instanceof Error &&
            (error.message === "file_save_failed" || error.message === "file_save_too_large")
          ) {
            throw new Error(tRuntime(error.message));
          }
          throw error;
        }
        if (outcome.status === "conflict") {
          ui.setState({
            saved: false,
            saveConflict: {
              filePath: outcome.filePath,
              diskMtimeMs: outcome.diskMtimeMs,
              diskSha256: outcome.diskSha256,
              pendingFilename: filename,
              pendingBlob: blob,
              pendingDocument: document,
            },
          });
          return false;
        }
        if (outcome.status === "saved") {
          commitProjectSave(document, outcome);
        } else if (outcome.status === "canceled") {
          ui.setState({ saved: false });
          return false;
        } else {
          ui.setState({ saved: false });
        }
      });
    },
    saveAs() {
      return this.save({ saveAs: true });
    },
    resolveSaveConflict(action: "overwrite" | "save-as" | "cancel") {
      return perform(async () => {
        const conflict = ui.getState().saveConflict;
        if (!conflict) return false;
        if (action === "cancel") {
          ui.setState({ saveConflict: null });
          return false;
        }
        const filename =
          action === "save-as"
            ? /\.(?:samina\.json|sami|samina|json)$/i.test(conflict.pendingFilename)
              ? conflict.pendingFilename.replace(/\.(?:samina\.json|sami|samina|json)$/i, "-copy.sami")
              : `${conflict.pendingFilename}-copy.sami`
            : conflict.pendingFilename;
        let outcome: SaveGeneratedFileResult;
        try {
          outcome = await saveGeneratedFileWithMeta(
            conflict.pendingBlob,
            filename,
            "project",
            {
              returnMetadata: true,
              forceOverwrite: action === "overwrite",
              ...(action === "overwrite" ? { expectedFilePath: conflict.filePath } : {}),
            },
          );
        } catch (error) {
          if (
            error instanceof Error &&
            (error.message === "file_save_failed" || error.message === "file_save_too_large")
          ) {
            throw new Error(tRuntime(error.message));
          }
          throw error;
        }
        if (outcome.status === "saved") {
          commitProjectSave(conflict.pendingDocument, outcome);
          return;
        }
        if (outcome.status === "canceled") {
          return false;
        }
        ui.setState({ saveConflict: null });
      });
    },
    async splitObjectIntoLargeFormatTiles(
      objectId: string,
      config: LargeFormatTileConfig,
    ): Promise<LargeFormatTilingResult | null> {
      let tilingResult: LargeFormatTilingResult | null = null;
      const ok = await perform(async () => {
        await adoptCurrentEditor();
        await bridge.flush();
        const currentDoc = project.getState().document;
        const sourceObj = currentDoc.objects.find((o) => o.id === objectId);
        if (!sourceObj) {
          throw new Error("Selected object no longer exists");
        }
        const built = await buildLargeFormatTilingCommand(
          sourceObj,
          currentDoc.plate,
          assets,
          config,
        );
        project.getState().execute(built.command);
        tilingResult = built;
      });
      return ok ? tilingResult : null;
    },
    open(
      file: File,
      confirmReplace: () => boolean,
      sourceFileMeta?: ProjectFileMeta | null,
    ) {
      return perform(async () => {
        // A corrupt archive must fail before touching the current editor or asking to discard it.
        const candidate = await decodeProjectArchive(file);
        await adoptCurrentEditor();
        await bridge.flush();
        flushImageEditorDraftsIntoDocument();
        if ((project.getState().document.objects.length > 0 || project.getState().document.modelTexture) &&
          hasUnsavedChanges(project.getState()) && !confirmReplace()) return false;
        await loadDocument(candidate.document, candidate.assets, () => {
          assets.replaceFrom(candidate.assets);
          project.getState().replace(candidate.document, candidate.history);
          // Device restoration may fail after archive decoding. The save
          // destination must switch only when the document actually does.
          lastSavedFileMeta = sourceFileMeta ? { ...sourceFileMeta } : null;
          ui.setState({ lastImportReport: null, saveConflict: null });
        });
      });
    },
    importLumina(file: File, confirmReplace: () => boolean) {
      return perform(async () => {
        const lutListFull = useConverterStore.getState().lutListFull;
        const currentPlate = project.getState().document.plate;
        const imported = await importLuminaFileToSaminaProject(file, lutListFull, {
          plateWidthMm: currentPlate.widthMm,
          plateHeightMm: currentPlate.heightMm,
        });
        await adoptCurrentEditor();
        await bridge.flush();
        flushImageEditorDraftsIntoDocument();
        if (
          (project.getState().document.objects.length > 0 || project.getState().document.modelTexture) &&
          hasUnsavedChanges(project.getState()) &&
          !confirmReplace()
        ) {
          return false;
        }
        await loadDocument(imported.document, imported.assets, () => {
          assets.replaceFrom(imported.assets);
          project.getState().replace(imported.document, { past: [], future: [] });
          lastSavedFileMeta = null;
          ui.setState({ lastImportReport: imported.report, saveConflict: null, saved: false });
        });
      });
    },
    clearImportReport() {
      ui.setState({ lastImportReport: null });
    },
    analyzeLuminaCompat(target: LuminaCompatExportTarget): LuminaCompatDiffManifest {
      const state = project.getState();
      const presetState = usePresetStore.getState();
      return analyzeLuminaCompatExport(state.document, assets, {
        target,
        selectedObjectId: state.selectedObjectId,
        activeProcessPresetId: presetState.activeProcessPresetId,
        activeProcessOverridesCount: Object.keys(presetState.activeProcessOverrides).length,
      });
    },
    exportLuminaCompat(
      target: LuminaCompatExportTarget,
      options: { exportReport?: boolean } = {},
    ) {
      return perform(async () => {
        // Build a read-only ephemeral snapshot without mutating live project/history so
        // clicking Cancel in the Save Dialog causes zero side effects.
        const state = project.getState();
        const presetState = usePresetStore.getState();
        const exportDoc: ProjectDocument = structuredClone(state.document);
        const exportAssets = assets.clone();
        const activeId = bridge.activeObjectId;
        if (activeId && useConverterStore.getState().imageFile) {
          try {
            const captured = await port.capture();
            const split = splitConverterSettings(captured.recipe);
            const workingAssetId = await exportAssets.add(captured.workingFile);
            const editorCheckpointAssetId = captured.editorFile
              ? await exportAssets.add(captured.editorFile)
              : null;
            const heightmapAssetId = captured.heightmapFile
              ? await exportAssets.add(captured.heightmapFile)
              : null;
            exportDoc.plate = {
              ...exportDoc.plate,
              converterSettings: split.plate,
            };
            exportDoc.objects = exportDoc.objects.map((obj) =>
              obj.id === activeId
                ? {
                    ...obj,
                    workingImage: { ...obj.workingImage, assetId: workingAssetId },
                    editorCheckpointAssetId: editorCheckpointAssetId ?? obj.editorCheckpointAssetId,
                    converterSettings: {
                      ...split.object,
                      heightmapAssetId: heightmapAssetId ?? obj.converterSettings?.heightmapAssetId ?? null,
                      workshopSource: obj.converterSettings?.workshopSource ?? null,
                    },
                  }
                : obj,
            );
          } catch {
            // Fall back to committed project snapshot if live capture is unavailable.
          }
        }
        const artifact = await buildLuminaCompatExportArtifact(exportDoc, exportAssets, {
          target,
          selectedObjectId: state.selectedObjectId,
          activeProcessPresetId: presetState.activeProcessPresetId,
          activeProcessOverridesCount: Object.keys(presetState.activeProcessOverrides).length,
        });
        const outcome = await saveGeneratedFile(artifact.blob, artifact.filename, artifact.purpose);
        if (outcome === "canceled") return false;
        if (options.exportReport) {
          await saveGeneratedFile(artifact.reportBlob, artifact.reportFilename, "compat-report");
        }
      });
    },
    syncMaterialLibraryBindings(libraryItems: readonly SavedMaterialLibraryItem[]) {
      const currentDoc = project.getState().document;
      const converter = useConverterStore.getState();
      if (converter.source_version !== "material" || converter.selectedMaterialDirNames.length === 0) {
        return;
      }
      const nextSlots = buildPlateMaterialSlots(currentDoc.plate.materialSlots, converter, libraryItems);
      const nextMaps = extractMaterialSlotMaps(nextSlots);
      const versionsChanged =
        JSON.stringify(nextMaps.selectedMaterialVersions) !== JSON.stringify(converter.selectedMaterialVersions);
      const snapshotsChanged =
        JSON.stringify(nextMaps.pinnedMaterialSnapshots) !== JSON.stringify(converter.pinnedMaterialSnapshots);
      const slotsChanged =
        JSON.stringify(nextSlots) !== JSON.stringify(currentDoc.plate.materialSlots);
      if (!versionsChanged && !snapshotsChanged && !slotsChanged) {
        return;
      }
      internalPortLoadDepth += 1;
      try {
        if (versionsChanged || snapshotsChanged) {
          useConverterStore.setState({
            selectedMaterialVersions: nextMaps.selectedMaterialVersions,
            pinnedMaterialSnapshots: nextMaps.pinnedMaterialSnapshots,
          });
        }
        if (slotsChanged) {
          const nextPlate: PlatePlan = {
            ...currentDoc.plate,
            materialSlots: nextSlots,
            ...(currentDoc.plate.converterSettings?.source?.source_version === "material"
              ? {
                  converterSettings: {
                    ...currentDoc.plate.converterSettings,
                    source: {
                      ...currentDoc.plate.converterSettings.source,
                      ...(Object.keys(nextMaps.selectedMaterialVersions).length > 0
                        ? { selected_material_versions: nextMaps.selectedMaterialVersions }
                        : {}),
                    },
                  },
                }
              : {}),
          };
          validatePlate(nextPlate);
          const nextDoc = freezeTree(structuredClone({ ...currentDoc, plate: nextPlate }));
          project.setState({
            document: nextDoc,
            ...(project.getState().savedDocument === currentDoc ? { savedDocument: nextDoc } : {}),
          });
        }
        lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
      } finally {
        internalPortLoadDepth -= 1;
      }
    },
    runPlatePresetBatch<T>(fn: () => T): T {
      platePresetBatchDepth += 1;
      try {
        return fn();
      } finally {
        platePresetBatchDepth = Math.max(0, platePresetBatchDepth - 1);
        if (platePresetBatchDepth === 0) {
          flushPendingPlateSync();
        }
      }
    },
    upgradePlateMaterials(
      upgrades: readonly PlateMaterialUpgradeCandidate[],
      libraryItems?: readonly SavedMaterialLibraryItem[],
    ) {
      return perform(async () => {
        if (upgrades.length === 0) return false;
        await adoptCurrentEditor();
        await bridge.flush();
        const currentDoc = project.getState().document;
        const upgradeBySlotId = new Map(upgrades.map((u) => [u.slotId, u]));
        const upgradeByDir = new Map(upgrades.map((u) => [u.directoryName, u]));
        const libraryByDir = new Map((libraryItems ?? []).map((item) => [item.directory_name, item]));

        const nextSlots: PlateMaterialSlot[] = currentDoc.plate.materialSlots.map((slot) => {
          const upgrade =
            upgradeBySlotId.get(slot.id) ??
            (slot.directoryName ? upgradeByDir.get(slot.directoryName) : undefined);
          if (!upgrade) return structuredClone(slot);
          const libItem = libraryByDir.get(upgrade.directoryName);
          const nextProfileId = upgrade.profileId || slot.profileId;
          const nextFingerprint =
            upgrade.opticalFingerprint ?? extractFingerprintFromVersionId(upgrade.latestVersionId);
          const nextSnapshot: PinnedMaterialSnapshot | undefined = libItem
            ? buildPinnedSnapshotFromLibraryItem(libItem, nextProfileId, upgrade.latestVersionId)
            : {
                profileId: nextProfileId,
                profileVersion: upgrade.latestVersionId,
                directoryName: upgrade.directoryName,
                materialName: upgrade.materialName,
                ...(nextFingerprint ? { opticalFingerprint: nextFingerprint } : {}),
                secondaryCalibration: (upgrade.latestSummary ?? null) as Record<string, JsonValue> | null,
              };
          return {
            ...slot,
            directoryName: upgrade.directoryName,
            profileId: nextProfileId,
            profileVersion: upgrade.latestVersionId,
            ...(nextFingerprint ? { opticalFingerprint: nextFingerprint } : {}),
            ...(nextSnapshot ? { pinnedSnapshot: nextSnapshot } : {}),
          };
        });

        const nextMaps = extractMaterialSlotMaps(nextSlots);
        const nextPlate: PlatePlan = {
          ...currentDoc.plate,
          materialSlots: nextSlots,
          ...(currentDoc.plate.converterSettings?.source?.source_version === "material"
            ? {
                converterSettings: {
                  ...currentDoc.plate.converterSettings,
                  source: {
                    ...currentDoc.plate.converterSettings.source,
                    selected_material_versions: nextMaps.selectedMaterialVersions,
                  },
                },
              }
            : {}),
        };
        if (JSON.stringify(nextPlate) === JSON.stringify(currentDoc.plate)) {
          return false;
        }

        // Single undoable set-plate transaction: project.store.execute marks objects dirty
        // and preserves transforms, sources, local color edits, recipe overrides, and drafts.
        project.getState().execute({ type: "set-plate", plate: nextPlate });

        localInvalidationRevision += 1;
        if (ui.getState().plateExport) {
          artifactExternallyInvalidated = true;
          ui.setState({ plateExportStale: true });
        }

        internalPortLoadDepth += 1;
        try {
          const live = useConverterStore.getState();
          useConverterStore.setState({
            selectedMaterialVersions: nextMaps.selectedMaterialVersions,
            pinnedMaterialSnapshots: nextMaps.pinnedMaterialSnapshots,
            resolvedMaterialVersions: null,
            downloadUrl: null,
            threemfDiskPath: null,
            generateWarnings: [],
            previewAutoRefreshPending: Boolean(live.imageFile && live.hasManualPreview),
          });
          lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
        } finally {
          internalPortLoadDepth -= 1;
        }
      });
    },
    updateGlobalObjectDefaults(patch: Partial<InheritableObjectSettings>): Promise<boolean> {
      return perform(async () => {
        if (bridge.activeObjectId !== null) {
          await bridge.flush();
        }
        const currentDoc = project.getState().document;
        const command = buildSetGlobalObjectDefaultsCommand(currentDoc, patch);
        project.getState().execute(command);
        const updatedDoc = project.getState().document;
        if (updatedDoc === currentDoc) return false;

        localInvalidationRevision += 1;
        if (ui.getState().plateExport) {
          artifactExternallyInvalidated = true;
          ui.setState({ plateExportStale: true });
        }

        const activeId = bridge.activeObjectId ?? project.getState().selectedObjectId;
        const activeObj = activeId
          ? updatedDoc.objects.find((item) => item.id === activeId) ?? null
          : null;
        const effective = activeObj
          ? resolveEffectiveObjectParamsForObject(activeObj, updatedDoc.plate).values
          : resolvePlateGlobalDefaults(updatedDoc.plate);
        internalPortLoadDepth += 1;
        try {
          useConverterStore.setState({
            modeling_mode: effective.modeling_mode as ModelingMode,
            quantize_colors: effective.quantize_colors,
            quantize_colors_unlocked: effective.quantize_colors_unlocked,
            color_allocation_mode: effective.color_allocation_mode,
            color_budget: effective.color_budget,
            enable_cleanup: effective.enable_cleanup,
            hue_enable: effective.hue_enable,
            use_lut_constrained: effective.use_lut_constrained,
            auto_dynamic_range: effective.auto_dynamic_range,
            high_precision_3d_preview: effective.high_precision_3d_preview,
            chroma_gate: effective.chroma_gate,
            svg_hole_compensation_enabled: effective.svg_hole_compensation_enabled,
            svg_hole_max_area_mm2: effective.svg_hole_max_area_mm2,
            svg_hole_max_width_mm: effective.svg_hole_max_width_mm,
            enable_outline: effective.enable_outline,
            outline_width: effective.outline_width,
            downloadUrl: null,
            threemfDiskPath: null,
            generateWarnings: [],
          });
          lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
        } finally {
          internalPortLoadDepth -= 1;
        }
      });
    },
    setObjectParameterOverride(
      objectId: string,
      patch: Partial<InheritableObjectSettings>,
    ): Promise<boolean> {
      return perform(async () => {
        if (bridge.activeObjectId === objectId) {
          await bridge.flush();
        }
        const currentDoc = project.getState().document;
        const command = buildSetObjectParameterOverrideCommand(currentDoc, objectId, patch);
        project.getState().execute(command);
        const updatedDoc = project.getState().document;
        if (updatedDoc === currentDoc) return false;

        localInvalidationRevision += 1;
        if (ui.getState().plateExport) {
          artifactExternallyInvalidated = true;
          ui.setState({ plateExportStale: true });
        }

        if ((bridge.activeObjectId ?? project.getState().selectedObjectId) === objectId) {
          const activeObj = updatedDoc.objects.find((item) => item.id === objectId);
          if (activeObj) {
            const effective = resolveEffectiveObjectParamsForObject(activeObj, updatedDoc.plate).values;
            internalPortLoadDepth += 1;
            try {
              useConverterStore.setState({
                modeling_mode: effective.modeling_mode as ModelingMode,
                quantize_colors: effective.quantize_colors,
                quantize_colors_unlocked: effective.quantize_colors_unlocked,
                color_allocation_mode: effective.color_allocation_mode,
                color_budget: effective.color_budget,
                enable_cleanup: effective.enable_cleanup,
                hue_enable: effective.hue_enable,
                use_lut_constrained: effective.use_lut_constrained,
                auto_dynamic_range: effective.auto_dynamic_range,
                high_precision_3d_preview: effective.high_precision_3d_preview,
                chroma_gate: effective.chroma_gate,
                svg_hole_compensation_enabled: effective.svg_hole_compensation_enabled,
                svg_hole_max_area_mm2: effective.svg_hole_max_area_mm2,
                svg_hole_max_width_mm: effective.svg_hole_max_width_mm,
                enable_outline: effective.enable_outline,
                outline_width: effective.outline_width,
                downloadUrl: null,
                threemfDiskPath: null,
                generateWarnings: [],
              });
              lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
            } finally {
              internalPortLoadDepth -= 1;
            }
          }
        }
      });
    },
    clearObjectParameterOverrides(
      objectId: string,
      keys?: readonly InheritableParamKey[],
    ): Promise<boolean> {
      return perform(async () => {
        if (bridge.activeObjectId === objectId) {
          await bridge.flush();
        }
        const currentDoc = project.getState().document;
        const command = buildClearObjectParameterOverrideCommand(currentDoc, objectId, keys);
        project.getState().execute(command);
        const updatedDoc = project.getState().document;
        if (updatedDoc === currentDoc) return false;

        localInvalidationRevision += 1;
        if (ui.getState().plateExport) {
          artifactExternallyInvalidated = true;
          ui.setState({ plateExportStale: true });
        }

        if ((bridge.activeObjectId ?? project.getState().selectedObjectId) === objectId) {
          const activeObj = updatedDoc.objects.find((item) => item.id === objectId);
          if (activeObj) {
            const effective = resolveEffectiveObjectParamsForObject(activeObj, updatedDoc.plate).values;
            internalPortLoadDepth += 1;
            try {
              useConverterStore.setState({
                modeling_mode: effective.modeling_mode as ModelingMode,
                quantize_colors: effective.quantize_colors,
                quantize_colors_unlocked: effective.quantize_colors_unlocked,
                color_allocation_mode: effective.color_allocation_mode,
                color_budget: effective.color_budget,
                enable_cleanup: effective.enable_cleanup,
                hue_enable: effective.hue_enable,
                use_lut_constrained: effective.use_lut_constrained,
                auto_dynamic_range: effective.auto_dynamic_range,
                high_precision_3d_preview: effective.high_precision_3d_preview,
                chroma_gate: effective.chroma_gate,
                svg_hole_compensation_enabled: effective.svg_hole_compensation_enabled,
                svg_hole_max_area_mm2: effective.svg_hole_max_area_mm2,
                svg_hole_max_width_mm: effective.svg_hole_max_width_mm,
                enable_outline: effective.enable_outline,
                outline_width: effective.outline_width,
                downloadUrl: null,
                threemfDiskPath: null,
                generateWarnings: [],
              });
              lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
            } finally {
              internalPortLoadDepth -= 1;
            }
          }
        }
      });
    },
    updateGlobalPlateGeometry(patch: {
      structure_mode?: StructureMode;
      spacer_thick?: number;
      backing_infill_density_percent?: number;
      separate_backing?: boolean;
      backing_output?: BackingOutput;
    }): Promise<boolean> {
      return perform(async () => {
        if (bridge.activeObjectId !== null) {
          await bridge.flush();
        }
        const currentDoc = project.getState().document;
        const live = useConverterStore.getState();
        const settingsState = useSettingsStore.getState();
        const synced =
          syncPlatePresetSettings(currentDoc.plate.converterSettings, settingsState, live) ??
          splitConverterSettings(exportConverterRecipe(live, settingsState)).plate;
        const nextGeometry = {
          ...synced.geometry,
          ...(patch.structure_mode !== undefined ? { structure_mode: patch.structure_mode } : {}),
          ...(patch.spacer_thick !== undefined ? { spacer_thick: patch.spacer_thick } : {}),
          ...(patch.backing_infill_density_percent !== undefined
            ? { backing_infill_density_percent: Math.round(patch.backing_infill_density_percent) }
            : {}),
          ...(patch.separate_backing !== undefined ? { separate_backing: patch.separate_backing } : {}),
          ...(patch.backing_output !== undefined ? { backing_output: patch.backing_output } : {}),
        };
        const nextPlate: PlatePlan = {
          ...currentDoc.plate,
          converterSettings: {
            ...synced,
            geometry: nextGeometry,
          },
        };
        project.getState().execute({ type: "set-plate", plate: nextPlate });

        localInvalidationRevision += 1;
        if (ui.getState().plateExport) {
          artifactExternallyInvalidated = true;
          ui.setState({ plateExportStale: true });
        }

        internalPortLoadDepth += 1;
        try {
          useConverterStore.setState({
            ...(patch.structure_mode !== undefined ? { structure_mode: patch.structure_mode } : {}),
            ...(patch.spacer_thick !== undefined ? { spacer_thick: patch.spacer_thick } : {}),
            ...(patch.backing_infill_density_percent !== undefined
              ? { backing_infill_density_percent: Math.round(patch.backing_infill_density_percent) }
              : {}),
            ...(patch.separate_backing !== undefined ? { separate_backing: patch.separate_backing } : {}),
            ...(patch.backing_output !== undefined ? { backingOutput: patch.backing_output } : {}),
            downloadUrl: null,
            threemfDiskPath: null,
            generateWarnings: [],
          });
          lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
        } finally {
          internalPortLoadDepth -= 1;
        }
      });
    },
    applyGlobalPrintWidth(widthMm: number): Promise<boolean> {
      return perform(async () => {
        if (!Number.isFinite(widthMm) || widthMm < 10 || widthMm > 500) {
          throw new Error("Invalid print width");
        }
        if (bridge.activeObjectId !== null) {
          await bridge.flush();
        }
        const rounded = Math.round(widthMm * 100) / 100;
        const currentDoc = project.getState().document;
        if (currentDoc.objects.length > 0) {
          const commands: ProjectCommand[] = currentDoc.objects.map((object) =>
            transformCommand(object, { widthMm: rounded }),
          );
          project.getState().execute({ type: "transaction", commands });
        }

        localInvalidationRevision += 1;
        if (ui.getState().plateExport) {
          artifactExternallyInvalidated = true;
          ui.setState({ plateExportStale: true });
        }

        const updatedDoc = project.getState().document;
        const activeId = bridge.activeObjectId ?? project.getState().selectedObjectId;
        const activeObj = activeId
          ? updatedDoc.objects.find((item) => item.id === activeId) ?? null
          : null;
        internalPortLoadDepth += 1;
        try {
          useConverterStore.setState({
            target_width_mm: activeObj ? activeObj.transform.widthMm : rounded,
            ...(activeObj ? { target_height_mm: activeObj.transform.heightMm } : {}),
            downloadUrl: null,
            threemfDiskPath: null,
            generateWarnings: [],
          });
          lastPlatePresetKey = capturePlatePresetKey(useConverterStore.getState(), useSettingsStore.getState());
        } finally {
          internalPortLoadDepth -= 1;
        }
      });
    },
    updatePlateViewDisplay(patch: Partial<PlateViewDisplaySettings>): boolean {
      const currentDoc = project.getState().document;
      const command = buildSetPlateViewDisplayCommand(currentDoc, patch);
      project.getState().execute(command);
      return project.getState().document !== currentDoc;
    },
  };
  return workspace;
}

let workspace: ReturnType<typeof createProjectWorkspace> | undefined;
export function getProjectWorkspace() {
  if (!workspace) {
    workspace = createProjectWorkspace();
    const cleanup = workspace.startRecovery();
    import.meta.hot?.dispose(() => { cleanup(); workspace?.disposeRuntime(); workspace?.modelTexture.dispose(); });
  }
  return workspace;
}

export function importProjectImages(files: File[]): Promise<boolean> {
  return getProjectWorkspace().importFiles(files);
}
