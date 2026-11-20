import { createStore } from "zustand/vanilla";
import { useConverterStore, DEFAULT_STATE } from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { restoreConverterParameters } from "../recipe/importRecipe";
import { resolveSourceFile } from "../utils/sourceFileOrigins";
import { saveGeneratedFile } from "../utils/saveGeneratedFile";
import { tRuntime } from "../i18n/runtime";
import { ModelingMode } from "../api/types";
import type { ObjectDocument, ObjectTransform, ProjectDocument } from "./types";
import { arrangeCommand, transformCommand } from "./layout";
import { applyProjectCommand, createProject } from "./document";
import { createProjectStore, hasUnsavedChanges } from "./store";
import { importProjectFiles, ProjectAssets } from "./importFiles";
import { joinConverterSettings, splitConverterSettings } from "./converterSettings";
import { applyConverterDevice, createConverterEditorPort, prepareConverterDevice } from "./converterPort";
import { ProjectEditorBridge, type PlateEditorSnapshot } from "./editorBridge";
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

export function createProjectWorkspace() {
  const state = useConverterStore.getState();
  const parts = splitConverterSettings(exportConverterRecipe(state, useSettingsStore.getState()));
  const bed = state.bedSizes.find(item => item.label === state.bed_label);
  const project = createProjectStore(createProject(crypto.randomUUID(), tRuntime("project_untitled"), {
    widthMm: bed?.width_mm ?? 256, heightMm: bed?.height_mm ?? 256,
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
  const port: typeof rawPort = {
    capture: rawPort.capture,
    prepare: rawPort.prepare,
    load(prepared) {
      internalPortLoadDepth += 1;
      try {
        rawPort.load(prepared);
      } finally {
        internalPortLoadDepth -= 1;
      }
    },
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

  const unsubscribeArtifactInvalidator = registerGeneratedArtifactInvalidator(() => {
    if (internalPortLoadDepth > 0) return;
    const currentExport = ui.getState().plateExport;
    if (!currentExport) return;
    artifactExternallyInvalidated = true;
    if (!ui.getState().plateExportStale) {
      ui.setState({ plateExportStale: true });
    }
  });

  project.subscribe((next, previous) => {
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
      if (plateChanged) {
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
    catch (error) { ui.setState({ error: error instanceof Error ? error.message : tRuntime("project_operation_failed") }); return false; }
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
        useConverterStore.getState().setImageFile(null);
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
      const success = await perform(async () => {
        useConverterStore.setState({
          error: null,
          downloadUrl: null,
          threemfDiskPath: null,
          generateWarnings: [],
        });
        await adoptCurrentEditor();
        const snapshot = await bridge.capturePlate();
        const { artifact } = await executePlateExport(snapshot, project);
        result = artifact;
        artifactExternallyInvalidated = false;
        ui.setState({ plateExport: artifact, plateExportStale: false });
        useConverterStore.setState({
          downloadUrl: artifact.downloadUrl,
          threemfDiskPath: artifact.threemfDiskPath,
          generateWarnings: artifact.warnings,
        });
      });
      return success ? result : null;
    },
    disposeRuntime() {
      unsubscribeArtifactInvalidator();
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
