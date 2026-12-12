/**
 * Lumina 2.x (.lumina.json / share card PNG) -> Samina Project importer (P12 / R13 / A14).
 *
 * Never mutates the source file. Rejects corrupt or unsupported schema versions
 * explicitly instead of silently opening an empty project.
 */

import type { LutInfo } from "../api/types";
import { parseRecipeFile, restoreConverterRecipe } from "../recipe/importRecipe";
import { RECIPE_FORMAT, RECIPE_SCHEMA_VERSION, type LuminaRecipe } from "../recipe/types";
import { createProject } from "./document";
import { splitConverterSettings } from "./converterSettings";
import { ProjectAssets, readImageDimensions } from "./importFiles";
import type { ObjectDocument, ProjectDocument, SourceAsset } from "./types";

export interface LuminaImportReport {
  sourceFilename: string;
  sourceFormat: "lumina-json" | "lumina-share-card";
  sourceSchemaVersion: number;
  losslessFields: string[];
  convertedFields: string[];
  unrecoverableFields: string[];
  warnings: string[];
}

export interface LuminaImportResult {
  document: ProjectDocument;
  assets: ProjectAssets;
  report: LuminaImportReport;
}

function isSvgAsset(file: File): boolean {
  return file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
}

function deriveProjectName(filename: string): string {
  const cleaned = filename
    .replace(/\.(lumina|samina)\.json$/i, "")
    .replace(/\.(json|png)$/i, "")
    .trim();
  return cleaned || "Imported Lumina Project";
}

function validateRawSchemaVersion(recipe: LuminaRecipe): number {
  if (!recipe || typeof recipe !== "object") {
    throw new Error("Invalid Lumina file: expected a JSON object.");
  }
  if (recipe.format !== RECIPE_FORMAT) {
    throw new Error(`Unsupported Lumina file format: '${String(recipe.format ?? "unknown")}'.`);
  }
  const version = Number(recipe.schema_version);
  if (!Number.isInteger(version) || version < 1 || version > RECIPE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported Lumina schema version ${String(recipe.schema_version)} (supported: v1–v${RECIPE_SCHEMA_VERSION}).`,
    );
  }
  return version;
}

export async function importLuminaFileToSaminaProject(
  file: File,
  lutListFull: LutInfo[] = [],
  options: {
    plateWidthMm?: number;
    plateHeightMm?: number;
    readDimensions?: (f: File) => Promise<{ width: number; height: number; viewport?: { x: number; y: number; width: number; height: number } }>;
  } = {},
): Promise<LuminaImportResult> {
  // Pre-check JSON files for explicit version/format diagnostics before parseRecipeFile migrates them.
  const lowerName = file.name.toLowerCase();
  const isJsonLike =
    lowerName.endsWith(".json") ||
    lowerName.endsWith(".sami") ||
    lowerName.endsWith(".samina") ||
    file.type === "application/json";
  if (isJsonLike) {
    let rawObj: unknown;
    try {
      rawObj = JSON.parse(await file.text());
    } catch {
      throw new Error("Invalid Lumina JSON file: malformed JSON syntax.");
    }
    if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
      throw new Error("Invalid Lumina JSON file: top-level value must be an object.");
    }
    const rawRec = rawObj as Record<string, unknown>;
    if (rawRec.format === "samina-project-archive") {
      throw new Error("This is a Samina native project archive (.sami / .samina.json); open it via Open Project.");
    }
    if (rawRec.format !== RECIPE_FORMAT) {
      throw new Error(`Unsupported Lumina file format: '${String(rawRec.format ?? "unknown")}'.`);
    }
    const rawVer = Number(rawRec.schema_version);
    if (!Number.isInteger(rawVer) || rawVer < 1 || rawVer > RECIPE_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported Lumina schema version ${String(rawRec.schema_version)} (supported: v1–v${RECIPE_SCHEMA_VERSION}).`,
      );
    }
  }
  const parsed = await parseRecipeFile(file);
  const version = validateRawSchemaVersion(parsed.recipe);
  const restored = restoreConverterRecipe(parsed.recipe, lutListFull);
  const converterRecipe = restored.recipe.recipe.converter;
  if (!converterRecipe) {
    throw new Error("Lumina file does not contain a supported converter recipe.");
  }

  const assets = new ProjectAssets();
  const primaryFile = restored.assetFile;
  const primaryHash = await assets.add(primaryFile);

  let heightmapAssetId: string | null = null;
  if (restored.heightmapFile) {
    heightmapAssetId = await assets.add(restored.heightmapFile);
  }

  let editorCheckpointAssetId: string | null = null;
  if (restored.state.pendingEditorProject) {
    const editorFile = restored.state.pendingEditorProject;
    editorCheckpointAssetId = await assets.add(editorFile);
  }

  let dims: { width: number; height: number; viewport?: { x: number; y: number; width: number; height: number } } = {
    width: Math.max(1, Math.round(restored.recipe.cover?.width ?? 100)),
    height: Math.max(1, Math.round(restored.recipe.cover?.height ?? 100)),
  };
  try {
    const reader = options.readDimensions ?? readImageDimensions;
    dims = await reader(primaryFile);
  } catch {
    // Fall back to cover dimensions when browser Image decode is unavailable (e.g. headless/test)
  }

  const plateWidthMm = options.plateWidthMm ?? 256;
  const plateHeightMm = options.plateHeightMm ?? 256;
  const split = splitConverterSettings(converterRecipe);

  const sourceId = crypto.randomUUID();
  const objectId = crypto.randomUUID();
  const sourceAsset: SourceAsset = {
    id: sourceId,
    sha256: primaryHash,
    filename: primaryFile.name,
    mimeType: primaryFile.type || (isSvgAsset(primaryFile) ? "image/svg+xml" : "image/png"),
    byteLength: primaryFile.size,
    kind: isSvgAsset(primaryFile) ? "svg" : "raster",
    width: Math.max(1, dims.width),
    height: Math.max(1, dims.height),
    ...(dims.viewport ? { viewport: dims.viewport } : {}),
  };

  const targetW =
    Number.isFinite(converterRecipe.base.target_width_mm) && converterRecipe.base.target_width_mm > 0
      ? converterRecipe.base.target_width_mm
      : 60;
  const targetH =
    Number.isFinite(converterRecipe.base.target_height_mm) && converterRecipe.base.target_height_mm > 0
      ? converterRecipe.base.target_height_mm
      : Number(((targetW * sourceAsset.height) / sourceAsset.width).toFixed(4));

  const objectDoc: ObjectDocument = {
    id: objectId,
    sourceId,
    name: primaryFile.name.replace(/\.[^.]+$/, "") || deriveProjectName(file.name),
    placement: targetW <= plateWidthMm && targetH <= plateHeightMm ? "plate" : "pending",
    transform: {
      xMm: plateWidthMm / 2,
      yMm: plateHeightMm / 2,
      widthMm: targetW,
      heightMm: targetH,
      rotationDeg: 0,
      lockAspectRatio: true,
    },
    outline: {
      enabled: Boolean(converterRecipe.outline?.enable_outline),
      widthMm:
        Number.isFinite(converterRecipe.outline?.outline_width) &&
        (converterRecipe.outline?.outline_width ?? 0) >= 0
          ? converterRecipe.outline.outline_width
          : 2,
    },
    workingImage: { assetId: primaryHash, revision: 0 },
    colorEdits: [],
    toolDrafts: {},
    editorCheckpointAssetId,
    converterSettings: {
      ...split.object,
      heightmapAssetId,
      workshopSource: restored.state.workshopSource ?? null,
    },
  };

  const baseDoc = createProject(crypto.randomUUID(), deriveProjectName(file.name), {
    widthMm: plateWidthMm,
    heightMm: plateHeightMm,
    materialSlots: (converterRecipe.source?.selected_material_dir_names ?? []).map((dir, index) => ({
      id: `slot-${index}`,
      directoryName: dir,
      profileId: dir,
      profileVersion:
        converterRecipe.source?.selected_material_versions?.[dir] ?? "unversioned",
    })),
    recipeLibraryVersion: null,
    zBoundariesUm: [],
    stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null },
    converterSettings: split.plate,
  });

  const document: ProjectDocument = {
    ...baseDoc,
    sources: [sourceAsset],
    objects: [objectDoc],
  };

  const losslessFields: string[] = [
    "source_asset_bytes",
    "target_dimensions_mm",
    "color_source_and_mode",
    "backing_and_structure",
    "outline_settings",
  ];
  if (editorCheckpointAssetId) {
    losslessFields.push("editor_checkpoint_masks_and_history");
  }
  if (heightmapAssetId) {
    losslessFields.push("relief_heightmap_asset");
  }
  if ((converterRecipe.color_ops?.replacement_regions?.length ?? 0) > 0) {
    losslessFields.push("global_color_replacements");
  }

  const convertedFields: string[] = [
    "single_recipe_to_samina_object_document",
    "device_settings_to_plate_plan",
  ];
  if (objectDoc.placement === "pending") {
    convertedFields.push("oversized_object_placed_in_pending_list");
  }

  const unrecoverableFields: string[] = [];
  for (const warning of restored.warnings) {
    unrecoverableFields.push(warning);
  }
  if (!editorCheckpointAssetId && (converterRecipe.color_ops?.recipe_overrides?.length ?? 0) > 0) {
    unrecoverableFields.push("legacy_recipe_overrides_without_v5_spatial_masks");
  }

  return {
    document,
    assets,
    report: {
      sourceFilename: file.name,
      sourceFormat: parsed.source === "png" ? "lumina-share-card" : "lumina-json",
      sourceSchemaVersion: version,
      losslessFields,
      convertedFields,
      unrecoverableFields,
      warnings: [...restored.warnings],
    },
  };
}
