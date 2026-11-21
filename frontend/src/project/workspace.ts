import { createStore } from "zustand/vanilla";
import { apiErrorToVisibleMessage } from "../api/client";
import { transformEditorProject } from "../api/converter";
import { useConverterStore, DEFAULT_STATE } from "../stores/converter";
import type { ConverterState } from "../stores/converter/types";
import { DEFAULT_SETTINGS, useSettingsStore, type SettingsState } from "../stores/settingsStore";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { restoreConverterParameters } from "../recipe/importRecipe";
import { isSvgImageFile } from "../utils/imageRotation";
import { resolveSourceFile } from "../utils/sourceFileOrigins";
import { saveGeneratedFile } from "../utils/saveGeneratedFile";
import { tRuntime } from "../i18n/runtime";
import {
  ModelingMode,
  type ConvertGenerateRequest,
  type ExportMaterialSelection,
} from "../api/types";
import {
  classifyImageEditMaskImpact,
  computeTransformedObjectDimensions,
  normalizeImageEditAdjustments,
  renderEditedImageWithMetadata,
  transformMaskAssetFile,
  type ImageEditAdjustments,
  type ImageEditMaskImpact,
} from "../studio/imageEditorProcessor";
import type {
  LocalColorEdit,
  ObjectDocument,
  ObjectTransform,
  ProjectCommand,
  ProjectDocument,
} from "./types";
import { arrangeCommand, transformCommand } from "./layout";
import { applyProjectCommand, createProject } from "./document";
import { createProjectStore, hasUnsavedChanges } from "./store";
import { importProjectFiles, ProjectAssets } from "./importFiles";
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
import { registerGeneratedArtifactInvalidator } from "../stores/generatedArtifactInvalidation";
import { decodeProjectArchive, encodeProjectArchive } from "./archive";
import { createRecoveryStorage } from "./recovery";
import type { RecoveryCheckpoint } from "./recovery";
import { createModelTextureWorkspace } from "../modelTexture/workspace";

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
    source_version: converter.source_version,
    lut_name: converter.lut_name,
    lut_names: converter.lut_names,
    color_mode: converter.color_mode,
    selectedNativeBrandKey: converter.selectedNativeBrandKey,
    selectedNativeDbNames: converter.selectedNativeDbNames,
    color_layers: converter.color_layers,
    layer_height_mm: converter.layer_height_mm,
    selectedMaterialDirNames: converter.selectedMaterialDirNames,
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
    native_filament_profiles: converter.native_filament_profiles,
    nativeFilamentProfileScope: converter.nativeFilamentProfileScope,
  });
}

export interface ApplyImageEditOptions {
  adjustments: ImageEditAdjustments;
  /** Default `"reject"` blocks unmappable edits without mutating state; `"clear"` clears them atomically after user confirmation. */
  unmappablePolicy?: "reject" | "clear";
  /** Optional override for backend checkpoint migration (defaults to `transformEditorProject`). */
  transformCheckpoint?: typeof transformEditorProject;
}

export interface ImageEditMaskMigrationSummary {
  impact: ImageEditMaskImpact;
  hadLocalEdits: boolean;
  clearedLocalEdits: boolean;
  hasSurvivingEdits: boolean;
  retainedRecipeOverrides: number;
  clippedRecipeOverrides: number;
  prunedRecipeOverrides: number;
  selectionRetained: boolean;
  migratedColorEdits: number;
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

export function createProjectWorkspace() {
  const state = useConverterStore.getState();
  const initialSettings = useSettingsStore.getState();
  const parts = splitConverterSettings(exportConverterRecipe(state, initialSettings));
  const bed = resolvePlateBedDimensions(state, initialSettings, true);
  const project = createProjectStore(createProject(crypto.randomUUID(), tRuntime("project_untitled"), {
    widthMm: bed?.widthMm ?? 256, heightMm: bed?.heightMm ?? 256,
    materialSlots: [], recipeLibraryVersion: null, zBoundariesUm: [], stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null }, converterSettings: parts.plate,
  }));
  const assets = new ProjectAssets();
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
    saved: boolean;
    recovery: RecoveryCheckpoint | null;
    plateExport: PlateExportArtifact | null;
    plateExportStale: boolean;
  }>(() => ({
    busy: false,
    error: null,
    saved: false,
    recovery: null,
    plateExport: null,
    plateExportStale: false,
  }));
  const recoveryStorage = createRecoveryStorage();
  let recoveryEnabled = false;
  let recoveryReady = false;
  let artifactExternallyInvalidated = false;
  let lastPlatePresetKey = capturePlatePresetKey(state, initialSettings);

  function markPlateExportStaleFromPresetChange(): void {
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

  function syncPlateBedSize(preferPrinter: boolean): void {
    if (internalPortLoadDepth > 0) return;
    const nextBed = resolvePlateBedDimensions(
      useConverterStore.getState(),
      useSettingsStore.getState(),
      preferPrinter,
    );
    if (!nextBed) return;
    const currentPlate = project.getState().document.plate;
    if (
      currentPlate.widthMm === nextBed.widthMm &&
      currentPlate.heightMm === nextBed.heightMm
    ) {
      return;
    }
    project.getState().execute({
      type: "set-plate",
      plate: {
        ...currentPlate,
        widthMm: nextBed.widthMm,
        heightMm: nextBed.heightMm,
      },
    });
  }

  function syncPlatePresetsToDocument(): void {
    if (internalPortLoadDepth > 0) return;
    const currentPlate = project.getState().document.plate;
    const syncedSettings = syncPlatePresetSettings(
      currentPlate.converterSettings,
      useSettingsStore.getState(),
      useConverterStore.getState(),
    );
    if (!syncedSettings) return;
    if (JSON.stringify(syncedSettings) === JSON.stringify(currentPlate.converterSettings)) {
      return;
    }
    project.getState().execute({
      type: "set-plate",
      plate: {
        ...currentPlate,
        converterSettings: syncedSettings,
      },
    });
  }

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
    if (
      next.printerModel !== previous.printerModel ||
      next.lastBedLabel !== previous.lastBedLabel
    ) {
      syncPlateBedSize(true);
    }
    if (nextKey !== lastPlatePresetKey) {
      lastPlatePresetKey = nextKey;
      syncPlatePresetsToDocument();
      markPlateExportStaleFromPresetChange();
    }
  });

  const unsubscribeConverter = useConverterStore.subscribe((next, previous) => {
    const nextKey = capturePlatePresetKey(next, useSettingsStore.getState());
    if (internalPortLoadDepth > 0) {
      lastPlatePresetKey = nextKey;
      return;
    }
    if (next.bed_label !== previous.bed_label) {
      syncPlateBedSize(false);
    } else if (next.bedSizes !== previous.bedSizes) {
      syncPlateBedSize(true);
    }
    if (nextKey !== lastPlatePresetKey) {
      lastPlatePresetKey = nextKey;
      if (
        next.native_filament_profiles !== previous.native_filament_profiles ||
        next.nativeFilamentProfileScope !== previous.nativeFilamentProfileScope
      ) {
        syncPlatePresetsToDocument();
      }
      markPlateExportStaleFromPresetChange();
    }
  });

  const unsubscribeProject = project.subscribe((next, previous) => {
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
    if (next.document !== previous.document || next.projectEpoch !== previous.projectEpoch) {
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
    }
  });

  async function persistRecovery() {
    if (!recoveryEnabled || !recoveryReady || ui.getState().recovery) return;
    const { document, past, future } = project.getState();
    if (document.objects.length === 0 && past.length === 0) return;
    const archive = await encodeProjectArchive(document, assets, { past, future });
    await recoveryStorage.write({ projectId: document.id, name: document.name, savedAt: new Date().toISOString(), archive });
  }

  async function perform(action: () => Promise<void | false>) {
    if (ui.getState().busy) { ui.setState({ error: tRuntime("project_wait_operation") }); return false; }
    ui.setState({ busy: true, error: null, saved: false });
    try {
      if (await action() === false) return false;
      try { await persistRecovery(); }
      catch (error) { ui.setState({ error: `${tRuntime("project_recovery_failed")}: ${String(error)}` }); }
      return true;
    }
    catch (error) {
      ui.setState({
        error: apiErrorToVisibleMessage(error, tRuntime("project_operation_failed")),
      });
      return false;
    }
    finally { ui.setState({ busy: false }); }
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
    const original = resolveSourceFile(capture.workingFile)!;
    const ids = await importProjectFiles(project, assets, [original], {
      widthMm: capture.recipe.base.target_width_mm, configureObject: object => configureObject(object, capture.recipe),
    });
    bridge.bindCurrentObject(ids[0]);
    await bridge.flush();
  }

  async function loadDocument(document: ProjectDocument, nextAssets: ProjectAssets, commit: () => void) {
    const owner = project.getState();
    const target = document.objects.find(object => object.id === owner.selectedObjectId) ?? document.objects[0];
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
      if (prepared) port.load(prepared);
      else {
        if (empty) applyConverterDevice(empty.recipe, empty.machineProfileId);
        useConverterStore.getState().setImageFile(null);
        if (empty) useConverterStore.setState({ ...empty.restored.state, conversionParameterContext: "project" });
      }
    } catch (error) {
      if (rollback) port.load(rollback);
      else {
        useSettingsStore.setState(settingsBefore);
        useConverterStore.setState(editorBefore);
      }
      throw error;
    } finally {
      lastPlatePresetKey = capturePlatePresetKey(
        useConverterStore.getState(),
        useSettingsStore.getState(),
      );
      internalPortLoadDepth -= 1;
    }
    commit();
    bridge.clearBinding();
    if (target) bridge.bindCurrentObject(target.id);
  }

  function moveHistory(direction: "undo" | "redo") {
    return perform(async () => {
      await bridge.flush();
      const current = project.getState();
      const target = (direction === "undo" ? current.past : current.future).at(-1);
      if (target) await loadDocument(target, assets, () => project.getState()[direction]());
    });
  }

  const workspace = {
    project, assets, bridge, ui, modelTexture,
    startRecovery() {
      if (recoveryEnabled) return () => {};
      recoveryEnabled = true;
      let disposed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      void recoveryStorage.read().then(async checkpoints => {
        for (const checkpoint of checkpoints) {
          try {
            await decodeProjectArchive(checkpoint.archive);
            if (!disposed) ui.setState({ recovery: checkpoint });
            break;
          } catch { /* Keep the corrupt record, but try the previous complete transaction. */ }
        }
        if (!disposed) {
          const corrupt = checkpoints.length > 0 && !ui.getState().recovery;
          recoveryReady = !corrupt;
          if (corrupt) ui.setState({ error: tRuntime("project_recovery_corrupt") });
        }
      }).catch(error => {
        if (!disposed) ui.setState({ error: `${tRuntime("project_recovery_failed")}: ${String(error)}` });
      });
      const unsubscribe = useConverterStore.subscribe(() => {
        if (ui.getState().busy || !recoveryReady || ui.getState().recovery) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (!disposed && !ui.getState().busy && useConverterStore.getState().imageFile) {
            void perform(async () => { await adoptCurrentEditor(); await bridge.flush(); });
          }
        }, 1200);
      });
      const unsubscribeModel = project.subscribe((next, previous) => {
        if (
          (JSON.stringify(next.document.modelTexture) === JSON.stringify(previous.document.modelTexture) &&
            JSON.stringify(next.document.plate) === JSON.stringify(previous.document.plate)) ||
          ui.getState().busy || !recoveryReady || ui.getState().recovery
        ) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (!disposed && !ui.getState().busy) void perform(async () => { await bridge.flush(); });
        }, 1200);
      });
      return () => { disposed = true; recoveryEnabled = false; if (timer) clearTimeout(timer); unsubscribe(); unsubscribeModel(); };
    },
    async restoreRecovery(confirmReplace: () => boolean) {
      const checkpoint = ui.getState().recovery;
      if (!checkpoint) return;
      const success = await workspace.open(new File([checkpoint.archive], "recovery.samina.json"), confirmReplace);
      if (success && project.getState().document.id === checkpoint.projectId) {
        ui.setState({ recovery: null });
        project.setState({ savedDocument: null });
      }
    },
    dismissRecovery() {
      return perform(async () => { await recoveryStorage.clear(); ui.setState({ recovery: null }); recoveryReady = true; });
    },
    importFiles(files: File[]) {
      return perform(async () => {
        await adoptCurrentEditor();
        await bridge.flush();
        const current = useConverterStore.getState();
        if (bridge.activeObjectId === null) {
          project.getState().execute({ type: "set-plate", plate: {
            ...project.getState().document.plate,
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
            }
            return configured;
          },
        });
        if (ids.length > 0) await bridge.activate(ids[0]);
      });
    },
    activate(objectId: string) { return perform(() => bridge.activate(objectId)); },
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
    async applyImageEdit(
      objectId: string,
      options: ApplyImageEditOptions,
    ): Promise<ApplyImageEditResult | null> {
      let result: ApplyImageEditResult | null = null;
      const success = await perform(async () => {
        if (!project.getState().document.objects.some(item => item.id === objectId)) {
          throw new Error("Object no longer exists");
        }
        if (bridge.activeObjectId !== objectId) {
          await bridge.activate(objectId);
        }
        await bridge.flush();

        const current = project.getState().document;
        const object = current.objects.find(item => item.id === objectId);
        if (!object) throw new Error("Object no longer exists");
        const source = current.sources.find(item => item.id === object.sourceId);
        if (!source) throw new Error("Missing object source");
        const workingFile = assets.get(object.workingImage.assetId);
        if (source.kind === "svg" || isSvgImageFile(workingFile)) {
          throw new Error("SVG vector files must not be silently overwritten with pixel edits");
        }

        const converterState = useConverterStore.getState();
        const hasLiveSpatialEdits =
          converterState.regionReplacementCount > 0 ||
          converterState.recipe_overrides.length > 0 ||
          (converterState.selectionDocument?.selected_pixel_count ?? 0) > 0 ||
          converterState.pendingEditorProject !== null;
        const hadLocalEdits = Boolean(
          object.editorCheckpointAssetId ||
            object.colorEdits.length > 0 ||
            hasLiveSpatialEdits,
        );

        const normalizedAdjustments = normalizeImageEditAdjustments(options.adjustments);
        const impact = classifyImageEditMaskImpact(normalizedAdjustments, hadLocalEdits);
        if (impact === "confirm-clear" && options.unmappablePolicy !== "clear") {
          throw new Error(tRuntime("image_editor_unmappable_requires_confirm"));
        }

        const originalFile = assets.get(source.sha256);
        const rendered = await renderEditedImageWithMetadata(
          workingFile,
          normalizedAdjustments,
          originalFile,
        );
        const dims = computeTransformedObjectDimensions(
          { widthMm: object.transform.widthMm, heightMm: object.transform.heightMm },
          rendered.sourceWidthPx,
          rendered.sourceHeightPx,
          normalizedAdjustments,
        );

        const nextRevision = object.workingImage.revision + 1;
        let nextCheckpointId: string | null = object.editorCheckpointAssetId;
        let nextColorEdits: LocalColorEdit[] = object.colorEdits;
        const nextConverterSettings = object.converterSettings
          ? structuredClone(object.converterSettings)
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
          prunedColorEdits: 0,
        };

        if (impact === "migrate") {
          // Spatial recipe overrides are carried authoritatively inside the migrated
          // checkpoint until the next preview restores them (`importRecipe.ts` clears
          // live `recipe_overrides` on load); clearing the mirror here prevents the next
          // `bridge.flush()` (e.g. before Undo) from recording a phantom history step.
          if (nextConverterSettings) {
            nextConverterSettings.features.color_ops.recipe_overrides = [];
          }
          if (object.editorCheckpointAssetId) {
            const checkpointFile = assets.get(object.editorCheckpointAssetId);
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

          if (object.colorEdits.length > 0) {
            const migratedEdits: LocalColorEdit[] = [];
            for (const edit of object.colorEdits) {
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
              migration.migratedColorEdits += 1;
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

        const workingAssetId = await assets.add(rendered.file);
        const command: ProjectCommand = {
          type: "edit-object",
          objectId,
          changes: {
            workingImage: { assetId: workingAssetId, revision: nextRevision },
            transform: {
              ...object.transform,
              widthMm: dims.widthMm,
              heightMm: dims.heightMm,
            },
            editorCheckpointAssetId: nextCheckpointId,
            colorEdits: nextColorEdits,
            ...(nextConverterSettings ? { converterSettings: nextConverterSettings } : {}),
          },
        };
        const target = applyProjectCommand(current, command);
        await loadDocument(target, assets, () => project.getState().execute(command));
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
        const presetKeyAtCapture = capturePlatePresetKey(
          useConverterStore.getState(),
          useSettingsStore.getState(),
        );
        const execution = await executePlateExport(snapshot, project);
        if (execution.status === "material_selection_required") {
          pendingSelection = {
            selection: execution.selection,
            params: execution.params,
            projectId: snapshot.document.id,
            projectEpoch: snapshot.projectEpoch,
          };
          return false;
        }
        const { artifact } = execution;
        result = artifact;
        const currentPresetKey = capturePlatePresetKey(
          useConverterStore.getState(),
          useSettingsStore.getState(),
        );
        lastPlatePresetKey = currentPresetKey;
        const stillCurrent =
          currentPresetKey === presetKeyAtCapture &&
          isPlateExportArtifactCurrent(artifact, project);
        artifactExternallyInvalidated = !stillCurrent;
        ui.setState({ plateExport: artifact, plateExportStale: !stillCurrent });
        if (stillCurrent) {
          useConverterStore.setState({
            downloadUrl: artifact.downloadUrl,
            threemfDiskPath: artifact.threemfDiskPath,
            generateWarnings: artifact.warnings,
          });
        }
      });
      if (pendingSelection) {
        const currentSelection = pendingSelection as {
          selection: ExportMaterialSelection;
          params: ConvertGenerateRequest;
          projectId: string;
          projectEpoch: number;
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
              currentState.projectEpoch === currentSelection.projectEpoch
            );
          },
        );
        return null;
      }
      return success ? result : null;
    },
    disposeRuntime() {
      unsubscribeArtifactInvalidator();
      unsubscribeSettings();
      unsubscribeConverter();
      unsubscribeProject();
    },
    save() {
      return perform(async () => {
        await adoptCurrentEditor();
        await bridge.flush();
        const { document, past, future } = project.getState();
        const blob = await encodeProjectArchive(document, assets, { past, future });
        const outcome = await saveGeneratedFile(blob, `${document.name}.samina.json`, "project");
        if (outcome === "saved") { project.getState().markSaved(document); ui.setState({ saved: true }); }
      });
    },
    open(file: File, confirmReplace: () => boolean) {
      return perform(async () => {
        // A corrupt archive must fail before touching the current editor or asking to discard it.
        const candidate = await decodeProjectArchive(file);
        await adoptCurrentEditor();
        await bridge.flush();
        if ((project.getState().document.objects.length > 0 || project.getState().document.modelTexture) &&
          hasUnsavedChanges(project.getState()) && !confirmReplace()) return false;
        await loadDocument(candidate.document, candidate.assets, () => {
          assets.replaceFrom(candidate.assets);
          project.getState().replace(candidate.document, candidate.history);
        });
      });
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
