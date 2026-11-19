import {
  convertGeneratePlate,
  convertPreview,
  mutateFreeColors,
  restoreEditorProject,
  uploadHeightmap,
} from "../api/converter";
import { closeSession } from "../api/session";
import type {
  ColorReplacementItem,
  ConvertGenerateRequest,
  GenerateResponse,
  PaletteEntry,
  PlateObjectPlacementRequest,
} from "../api/types";
import { buildFullRecipe, buildRecipeAssets } from "../recipe/exportRecipe";
import { restoreConverterRecipe } from "../recipe/importRecipe";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import {
  buildGenerateParams,
  buildMissingAutoReliefHeightMap,
  buildPreviewParams,
} from "../stores/converter/requests";
import { buildConversionSourceParams } from "../stores/converter/sources";
import type { ConverterState } from "../stores/converter/types";
import { useSettingsStore, type NozzleSize, type SettingsState } from "../stores/settingsStore";
import { colorRemapToReplacementRegions } from "../utils/colorUtils";
import { normalizeResourceUrl } from "../utils/resourceUrl";
import { tRuntime } from "../i18n/runtime";
import { fitsPlate } from "./document";
import type { EditorInput, PlateEditorSnapshot } from "./editorBridge";
import type { createProjectStore } from "./store";
import type { ObjectDocument, TaskIdentity } from "./types";

export type ProjectStore = ReturnType<typeof createProjectStore>;

export interface PlateExportArtifact {
  downloadUrl: string;
  threemfDiskPath: string | null;
  preview3dUrl: string | null;
  warnings: string[];
  projectId: string;
  plateSignature: string;
  objectGenerations: Record<string, number>;
}

function createPlateOperationId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `plate-op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function readEditorCheckpointTargetWidthMm(editorFile: File | null): Promise<number | null> {
  if (!editorFile) return null;
  try {
    const buffer = await editorFile.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let rawText: string;
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream !== "function") return null;
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      rawText = await new Response(stream).text();
    } else {
      rawText = new TextDecoder().decode(bytes);
    }
    const parsed = JSON.parse(rawText) as { binding?: { target_width_mm?: unknown } };
    const width = Number(parsed?.binding?.target_width_mm);
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

function normalizePreviewPalette(palette: PaletteEntry[] | undefined): PaletteEntry[] {
  return (palette ?? []).map((entry) => ({
    ...entry,
    quantized_hex: entry.quantized_hex.replace(/^#/, ""),
    matched_hex: entry.matched_hex.replace(/^#/, ""),
  }));
}

function buildObjectRequestSettings(
  input: EditorInput,
  baseSettings: SettingsState,
): SettingsState {
  const { recipe } = input;
  return {
    ...baseSettings,
    printerModel: recipe.device.printer_id || baseSettings.printerModel,
    slicerSoftware: recipe.device.slicer || baseSettings.slicerSoftware,
    nozzleSize: (recipe.device.nozzle_size as NozzleSize) || baseSettings.nozzleSize,
    deviceProfileId: recipe.device.device_profile_id ?? baseSettings.deviceProfileId,
    buildPlateId: recipe.device.build_plate_id ?? baseSettings.buildPlateId,
    custom3mfTemplateId: recipe.device.custom_3mf_template_id ?? baseSettings.custom3mfTemplateId,
    svgPixelsPerMm:
      typeof recipe.base.svg_pixels_per_mm === "number"
        ? recipe.base.svg_pixels_per_mm
        : baseSettings.svgPixelsPerMm,
    enableBaseLayerHeightModifier:
      typeof recipe.device.enable_base_layer_height_modifier === "boolean"
        ? recipe.device.enable_base_layer_height_modifier
        : baseSettings.enableBaseLayerHeightModifier,
    enableWipeTowerAutoPlacement:
      typeof recipe.device.enable_wipe_tower_auto_placement === "boolean"
        ? recipe.device.enable_wipe_tower_auto_placement
        : baseSettings.enableWipeTowerAutoPlacement,
  };
}

async function prepareObjectPlacementRequest(
  object: ObjectDocument,
  input: EditorInput,
  plateZBoundariesUm: number[],
  sessionIds: string[],
): Promise<PlateObjectPlacementRequest> {
  const baseConverterState = useConverterStore.getState();
  const baseSettings = useSettingsStore.getState();
  const requestSettings = buildObjectRequestSettings(input, baseSettings);

  const assets = await buildRecipeAssets(input.workingFile, input.heightmapFile, input.editorFile);
  const fullRecipe = await buildFullRecipe(
    input.recipe,
    {
      width: 1,
      height: 1,
      mime_type: "image/png",
    },
    assets,
    input.workshopSource,
  );
  const restored = restoreConverterRecipe(fullRecipe, baseConverterState.lutListFull);

  let objectState: ConverterState = {
    ...DEFAULT_STATE,
    ...restored.state,
    lutListFull: baseConverterState.lutListFull,
    legacyCatalogGroups: baseConverterState.legacyCatalogGroups,
    nativeBrandGroups: baseConverterState.nativeBrandGroups,
    bedSizes: baseConverterState.bedSizes,
    imageFile: restored.assetFile,
    heightmapFile: restored.heightmapFile,
    target_width_mm: object.transform.widthMm,
    target_height_mm: object.transform.heightMm,
  };

  const sourceParams = buildConversionSourceParams(objectState, requestSettings);
  if (!sourceParams) {
    throw new Error(`Object "${object.name}" does not have a valid color source configured`);
  }

  const checkpointTargetWidthMm = await readEditorCheckpointTargetWidthMm(input.editorFile);
  const previewWidthMm = checkpointTargetWidthMm ?? object.transform.widthMm;
  const remapRegions = colorRemapToReplacementRegions(objectState.colorRemapMap, objectState.palette);
  const previewReplacementRegions: ColorReplacementItem[] = input.editorFile
    ? []
    : [...objectState.replacement_regions, ...remapRegions];

  const previewParams = buildPreviewParams(
    { ...objectState, target_width_mm: previewWidthMm },
    requestSettings,
    sourceParams,
    previewReplacementRegions,
  );
  const previewResponse = await convertPreview(restored.assetFile, previewParams);
  sessionIds.push(previewResponse.session_id);

  const normalizedPalette = normalizePreviewPalette(previewResponse.palette);
  let confirmedEditorContentRevision: number | undefined =
    typeof previewResponse.editor_content_revision === "number"
      ? previewResponse.editor_content_revision
      : undefined;
  let confirmedSelectionRevision: number | undefined;

  objectState = {
    ...objectState,
    sessionId: previewResponse.session_id,
    palette: normalizedPalette,
    materialDynamicRecipes: previewResponse.material_dynamic_recipes ?? objectState.materialDynamicRecipes,
  };

  if (input.editorFile) {
    const restoredCommit = await restoreEditorProject(
      previewResponse.session_id,
      input.editorFile,
      createPlateOperationId(),
    );
    if (restoredCommit.status !== "committed" || !restoredCommit.result?.preview_url) {
      throw new Error(`Failed to restore confirmed edits for object "${object.name}"`);
    }
    confirmedEditorContentRevision = restoredCommit.editor_content_revision;
    if (typeof restoredCommit.selection_revision === "number") {
      confirmedSelectionRevision = restoredCommit.selection_revision;
    }
    const commitResult = restoredCommit.result;
    objectState = {
      ...objectState,
      replacement_regions: commitResult.replacement_regions ?? objectState.replacement_regions,
      recipe_overrides: commitResult.recipe_overrides ?? objectState.recipe_overrides,
      regionReplacementCount:
        commitResult.region_replacement_count ??
        (commitResult.replacement_regions?.length ?? objectState.regionReplacementCount),
      color_layers: commitResult.color_layers ?? objectState.color_layers,
      layer_height_mm: commitResult.layer_height_mm ?? objectState.layer_height_mm,
      free_color_set: commitResult.free_color_set
        ? new Set(commitResult.free_color_set.map((hex) => hex.replace(/^#/, "")))
        : objectState.free_color_set,
      materialDynamicRecipes:
        commitResult.material_dynamic_recipes ?? objectState.materialDynamicRecipes,
    };
  } else if (objectState.free_color_set.size > 0) {
    const freeRes = await mutateFreeColors(
      previewResponse.session_id,
      "replace",
      Array.from(objectState.free_color_set).map((hex) => `#${hex.replace(/^#/, "")}`),
      createPlateOperationId(),
    );
    if (typeof freeRes.editor_content_revision === "number") {
      confirmedEditorContentRevision = freeRes.editor_content_revision;
    }
  }

  if (
    objectState.enable_relief &&
    objectState.autoHeightMode === "use-heightmap" &&
    restored.heightmapFile
  ) {
    const hmResponse = await uploadHeightmap(
      restored.heightmapFile,
      previewResponse.session_id,
      objectState.heightmap_max_height,
    );
    objectState = {
      ...objectState,
      color_height_map: hmResponse.color_height_map ?? objectState.color_height_map,
    };
  } else {
    const autoReliefMap = buildMissingAutoReliefHeightMap(objectState, normalizedPalette);
    if (autoReliefMap) {
      objectState = {
        ...objectState,
        color_height_map: autoReliefMap,
      };
    }
  }

  const mergedReplacements: ColorReplacementItem[] = [
    ...objectState.replacement_regions,
    ...colorRemapToReplacementRegions(objectState.colorRemapMap, objectState.palette),
  ];

  const generateParams = buildGenerateParams(
    {
      ...objectState,
      target_width_mm: object.transform.widthMm,
      selectionDocument:
        confirmedSelectionRevision !== undefined
          ? {
              selection_revision: confirmedSelectionRevision,
              content_revision: confirmedEditorContentRevision ?? 0,
              selected_pixel_count: 0,
              selected_component_count: 0,
              selected_color_hexes: [],
              region_ids: [],
              components: [],
              contours: [],
              can_undo: false,
              can_redo: false,
              editor_content_revision: confirmedEditorContentRevision ?? null,
            }
          : objectState.selectionDocument,
    },
    requestSettings,
    sourceParams,
    mergedReplacements.length > 0 ? mergedReplacements : undefined,
    confirmedEditorContentRevision,
  );

  const params: ConvertGenerateRequest = {
    ...generateParams,
    puzzle_enabled: Boolean(objectState.puzzleEnabled),
    ...(plateZBoundariesUm.length > 0
      ? { plate_z_boundaries_um: [...plateZBoundariesUm] }
      : {}),
  };

  return {
    object_id: object.id,
    name: object.name,
    session_id: previewResponse.session_id,
    x_mm: object.transform.xMm,
    y_mm: object.transform.yMm,
    width_mm: object.transform.widthMm,
    height_mm: object.transform.heightMm,
    rotation_deg: object.transform.rotationDeg,
    params,
  };
}

function serializePlateSignature(snapshotOrDoc: {
  plate: PlateEditorSnapshot["document"]["plate"];
  objects: ObjectDocument[];
}): string {
  const placed = snapshotOrDoc.objects
    .filter((object) => object.placement === "plate")
    .map((object) => ({
      id: object.id,
      name: object.name,
      sourceId: object.sourceId,
      workingImage: object.workingImage,
      transform: object.transform,
      outline: object.outline,
      converterSettings: object.converterSettings,
      editorCheckpointAssetId: object.editorCheckpointAssetId,
    }));
  return JSON.stringify({
    plate: snapshotOrDoc.plate,
    placed,
  });
}

export function isPlateExportArtifactCurrent(
  artifact: PlateExportArtifact | null,
  project: ProjectStore,
): boolean {
  if (!artifact) return false;
  const { document } = project.getState();
  if (document.id !== artifact.projectId) {
    return false;
  }
  return serializePlateSignature(document) === artifact.plateSignature;
}

export function findPlatePuzzleConflictNames(
  objects: readonly ObjectDocument[],
): string[] {
  return objects
    .filter((object) => Boolean(object.converterSettings?.features?.puzzle?.puzzle_enabled))
    .map((object) => object.name);
}

export function formatPlatePuzzleUnsupportedError(
  names: readonly string[],
  usesLockedZPlan = false,
): string {
  const joined = names.join(", ");
  return tRuntime(usesLockedZPlan ? "project_plate_z_puzzle_unsupported" : "project_plate_puzzle_unsupported")
    .replace("{names}", joined);
}

/**
 * Execute whole-plate multi-object generation from a confirmed PlateEditorSnapshot.
 * Each placed object runs in an isolated preview session that is always closed on exit.
 */
export async function executePlateExport(
  snapshot: PlateEditorSnapshot,
  project: ProjectStore,
): Promise<{ response: GenerateResponse; artifact: PlateExportArtifact }> {
  if (snapshot.objects.length === 0) {
    throw new Error("No objects are placed on the build plate");
  }

  const resolvedObjects: Array<{
    object: ObjectDocument;
    generation: number;
    input: EditorInput;
  }> = [];

  for (const item of snapshot.objects) {
    const object = snapshot.document.objects.find((entry) => entry.id === item.objectId);
    if (!object) {
      throw new Error(`Placed object "${item.objectId}" no longer exists in the project`);
    }
    if (!fitsPlate(object, snapshot.document.plate)) {
      throw new Error(`Object "${object.name}" exceeds the build plate boundary`);
    }
    resolvedObjects.push({
      object,
      generation: item.generation,
      input: item.input,
    });
  }

  const puzzleConflictNames = findPlatePuzzleConflictNames(
    resolvedObjects.map((entry) => entry.object),
  );
  if (puzzleConflictNames.length > 0) {
    throw new Error(formatPlatePuzzleUnsupportedError(
      puzzleConflictNames,
      snapshot.document.plate.zBoundariesUm.length > 0,
    ));
  }

  const activeTasks: TaskIdentity[] = [];
  for (const { object } of resolvedObjects) {
    activeTasks.push(project.getState().beginTask(object.id));
  }

  const sessionIds: string[] = [];
  try {
    const placements: PlateObjectPlacementRequest[] = [];
    const plateZBoundariesUm = snapshot.document.plate.zBoundariesUm;
    for (const { object, input } of resolvedObjects) {
      const placement = await prepareObjectPlacementRequest(
        object,
        input,
        plateZBoundariesUm,
        sessionIds,
      );
      placements.push(placement);
    }

    const response = await convertGeneratePlate({
      plate_width_mm: snapshot.document.plate.widthMm,
      plate_depth_mm: snapshot.document.plate.heightMm,
      ...(plateZBoundariesUm.length > 0
        ? { plate_z_boundaries_um: [...plateZBoundariesUm] }
        : {}),
      objects: placements,
    });

    const downloadUrl = normalizeResourceUrl(response.download_url) ?? response.download_url;
    if (!downloadUrl) {
      throw new Error("Plate generation completed without a download URL");
    }

    const objectGenerations: Record<string, number> = {};
    for (let i = 0; i < resolvedObjects.length; i += 1) {
      const { object, generation } = resolvedObjects[i];
      objectGenerations[object.id] = generation;
      project.getState().finishTask(activeTasks[i], { modelUrl: downloadUrl });
    }

    const artifact: PlateExportArtifact = {
      downloadUrl,
      threemfDiskPath: response.threemf_disk_path ?? null,
      preview3dUrl:
        (response.preview_3d_url ? normalizeResourceUrl(response.preview_3d_url) : null) ??
        response.preview_3d_url ??
        null,
      warnings: response.warnings ?? [],
      projectId: snapshot.document.id,
      plateSignature: serializePlateSignature(snapshot.document),
      objectGenerations,
    };

    return { response, artifact };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const task of activeTasks) {
      project.getState().failTask(task, message);
    }
    throw error;
  } finally {
    await Promise.allSettled(sessionIds.map((sessionId) => closeSession(sessionId)));
  }
}
