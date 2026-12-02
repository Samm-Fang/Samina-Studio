/**
 * Lossy Lumina 2.x compatible copy exporter with explicit 4-category diff report (P12 / R13 / A14).
 *
 * Strictly read-only with respect to the live Samina ProjectDocument, assets,
 * and undo history. Never overwrites the native Samina project file.
 */

import { buildFullRecipe, buildRecipeAssets } from "../recipe/exportRecipe";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE, RECIPE_SCHEMA_VERSION, type ConverterRecipe } from "../recipe/types";
import { useCreativeDraftStore } from "../studio/creativeDraftStore";
import { joinConverterSettings } from "./converterSettings";
import type { ProjectAssets } from "./importFiles";
import type { ObjectDocument, ProjectDocument } from "./types";

export type LuminaCompatExportTarget =
  | "lumina-json-v5-current"
  | "lumina-json-v5-per-object-zip";

export interface LuminaCompatDiffItem {
  code: string;
  label: string;
  detail: string;
}

export interface LuminaCompatDiffManifest {
  target: LuminaCompatExportTarget;
  targetVersionLabel: string;
  projectName: string;
  exportedObjectIds: string[];
  exportedObjectNames: string[];
  lossless: LuminaCompatDiffItem[];
  convertible: LuminaCompatDiffItem[];
  mustDrop: LuminaCompatDiffItem[];
  unexportable: LuminaCompatDiffItem[];
  canExport: boolean;
}

export interface LuminaCompatExportArtifact {
  manifest: LuminaCompatDiffManifest;
  blob: Blob;
  filename: string;
  purpose: "project" | "compat-zip";
  reportBlob: Blob;
  reportFilename: string;
}

function sanitizeBaseName(raw: string): string {
  const withoutControl = Array.from(raw, (ch) =>
    ch.charCodeAt(0) < 0x20 ? "_" : ch,
  ).join("");
  const cleaned = withoutControl
    .replace(/[\\/<>:"|?*]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned || "object";
}

// Deterministic CRC-32 + uncompressed ZIP (STORE) writer — zero external dependencies.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoreZip(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.bytes;
    const checksum = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression: STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

function resolveTargetObjects(
  document: ProjectDocument,
  target: LuminaCompatExportTarget,
  selectedObjectId: string | null,
): ObjectDocument[] {
  if (target === "lumina-json-v5-per-object-zip") {
    return [...document.objects];
  }
  if (selectedObjectId) {
    const selected = document.objects.find((obj) => obj.id === selectedObjectId);
    if (selected) return [selected];
  }
  const firstOnPlate = document.objects.find((obj) => obj.placement === "plate");
  if (firstOnPlate) return [firstOnPlate];
  return document.objects.length > 0 ? [document.objects[0]] : [];
}

export function analyzeLuminaCompatExport(
  document: ProjectDocument,
  assets: ProjectAssets,
  options: {
    target: LuminaCompatExportTarget;
    selectedObjectId: string | null;
    activeProcessPresetId?: string | null;
    activeProcessOverridesCount?: number;
  },
): LuminaCompatDiffManifest {
  const targetObjects = resolveTargetObjects(document, options.target, options.selectedObjectId);
  const lossless: LuminaCompatDiffItem[] = [];
  const convertible: LuminaCompatDiffItem[] = [];
  const mustDrop: LuminaCompatDiffItem[] = [];
  const unexportable: LuminaCompatDiffItem[] = [];

  if (targetObjects.length === 0) {
    unexportable.push({
      code: "no_objects",
      label: "No objects to export",
      detail: "Project contains 0 objects; Lumina v5 recipes require at least one image object.",
    });
  }

  if (!document.plate.converterSettings) {
    unexportable.push({
      code: "missing_plate_settings",
      label: "Missing plate converter settings",
      detail: "Plate converter settings are uninitialized and cannot be mapped to Lumina v5.",
    });
  }

  for (const obj of targetObjects) {
    if (!obj.converterSettings) {
      unexportable.push({
        code: "missing_object_settings",
        label: `Object '${obj.name}' missing converter settings`,
        detail: "This object has no initialized converter settings.",
      });
    }
    if (!assets.has(obj.workingImage.assetId)) {
      unexportable.push({
        code: "missing_working_asset",
        label: `Object '${obj.name}' missing image bytes`,
        detail: `Working asset '${obj.workingImage.assetId.slice(0, 12)}' is missing from memory.`,
      });
    }
    if (obj.editorCheckpointAssetId && !assets.has(obj.editorCheckpointAssetId)) {
      unexportable.push({
        code: "missing_editor_checkpoint_asset",
        label: `Object '${obj.name}' missing editor checkpoint asset`,
        detail: `Editor checkpoint '${obj.editorCheckpointAssetId.slice(0, 12)}' is missing from memory.`,
      });
    }
    if (obj.converterSettings?.heightmapAssetId && !assets.has(obj.converterSettings.heightmapAssetId)) {
      unexportable.push({
        code: "missing_heightmap_asset",
        label: `Object '${obj.name}' missing relief heightmap asset`,
        detail: `Heightmap asset '${obj.converterSettings.heightmapAssetId.slice(0, 12)}' is missing from memory.`,
      });
    }
  }

  if (unexportable.length === 0) {
    lossless.push(
      {
        code: "working_image_bytes",
        label: "Working artwork bytes (PNG/SVG)",
        detail: `Embedded losslessly for ${targetObjects.length} object(s).`,
      },
      {
        code: "dimensions_and_outline",
        label: "Target width/height & outline settings",
        detail: "Physical width, height, and outline width preserved 1:1.",
      },
      {
        code: "color_source_and_backing",
        label: "LUT/material source, color mode & backing thickness",
        detail: "Color matching source and backing settings preserved in Lumina v5.",
      },
    );
    if (targetObjects.some((obj) => Boolean(obj.editorCheckpointAssetId))) {
      lossless.push({
        code: "editor_checkpoint_v5",
        label: "v5 spatial editor checkpoint",
        detail: "Authoritative local mask & recipe override checkpoint preserved as asset.editor.",
      });
    }
    if (targetObjects.some((obj) => Boolean(obj.converterSettings?.heightmapAssetId))) {
      lossless.push({
        code: "relief_heightmap",
        label: "Relief heightmap image",
        detail: "Embedded as Lumina v5 heightmap asset.",
      });
    }
  }

  // Convertible items
  if (options.target === "lumina-json-v5-per-object-zip" && document.objects.length > 1) {
    convertible.push({
      code: "multi_object_split_zip",
      label: "Multi-object project packaged as per-object .lumina.json ZIP",
      detail: `Each of the ${targetObjects.length} objects is written as an independent Lumina v5 file inside the ZIP (plus compat_report.json).`,
    });
  } else {
    convertible.push({
      code: "plate_to_single_recipe",
      label: "Samina plate settings mapped to single Lumina v5 device block",
      detail: "Printer, slicer, nozzle, and build plate IDs are mapped to Lumina v5 device fields.",
    });
  }

  const objectsWithOverrides = targetObjects.filter(
    (obj) => obj.parameterOverrides && Object.keys(obj.parameterOverrides).length > 0,
  );
  if (document.plate.globalObjectDefaults !== undefined || objectsWithOverrides.length > 0) {
    convertible.push({
      code: "p16_scoped_param_inheritance",
      label: "Global defaults & per-object parameter overrides flattened",
      detail: `Effective resolved parameters (${objectsWithOverrides.length} object(s) with explicit overrides) are baked into Lumina v5 recipes; Samina global/object inheritance links are not retained.`,
    });
  }

  // Must-drop items (honest, explicit disclosure — never silent!)
  if (options.target === "lumina-json-v5-current" && document.objects.length > 1) {
    const skipped = document.objects
      .filter((obj) => !targetObjects.some((t) => t.id === obj.id))
      .map((obj) => obj.name);
    mustDrop.push({
      code: "other_objects_excluded",
      label: `${skipped.length} other project object(s) excluded`,
      detail: `Lumina v5 is single-object only; omitted: ${skipped.join(", ")}. Choose Per-Object ZIP to export all objects.`,
    });
  }

  if (
    targetObjects.some(
      (obj) =>
        Math.abs(obj.transform.rotationDeg) > 1e-6 ||
        Math.abs(obj.transform.xMm - document.plate.widthMm / 2) > 0.5 ||
        Math.abs(obj.transform.yMm - document.plate.heightMm / 2) > 0.5 ||
        obj.placement === "pending" ||
        document.objects.length > 1,
    )
  ) {
    mustDrop.push({
      code: "plate_layout_and_rotation",
      label: "Build-plate (X, Y) placement, pending state & canvas rotation",
      detail: "Lumina 2.x has no multi-object layout coordinates, rotation angle, or pending queue.",
    });
  }

  if (targetObjects.some((obj) => obj.colorEdits.length > 0)) {
    mustDrop.push({
      code: "local_color_edits_metadata",
      label: "Samina object-level local color edit list",
      detail: "Per-object Samina colorEdits metadata is omitted (authoritative masks survive only via v5 editor checkpoint if present).",
    });
  }

  if (document.plate.zBoundariesUm.length > 0) {
    mustDrop.push({
      code: "locked_plate_z_plan",
      label: `Locked physical Z plan (${document.plate.zBoundariesUm.length - 1} slices)`,
      detail: "Explicit micrometer plate_z_boundaries_um is Samina-only and cannot be stored in Lumina v5.",
    });
  }

  if (
    document.plate.viewDisplay &&
    (document.plate.viewDisplay.backgroundColor !== null ||
      document.plate.viewDisplay.opacity < 0.999)
  ) {
    mustDrop.push({
      code: "plate_view_display_settings",
      label: "Global viewport display settings (background color / preview opacity)",
      detail: "Samina viewport-only display preferences are omitted in Lumina v5.",
    });
  }

  if (
    document.plate.materialSlots.some(
      (slot) => Boolean(slot.pinnedSnapshot) || (slot.profileVersion && slot.profileVersion !== "unversioned"),
    )
  ) {
    mustDrop.push({
      code: "pinned_material_calibration_versions",
      label: "Pinned filament calibration snapshots & TD secondary calibration versions",
      detail: "Immutable Samina calibration snapshots are omitted; Lumina will resolve materials by directory name.",
    });
  }

  if (
    document.plate.materialSlots.some((slot) => {
      const opt = slot.pinnedSnapshot?.opticalParams as Record<string, unknown> | undefined;
      return Boolean(opt && (opt.source === "virtual_material" || opt.virtual_model));
    })
  ) {
    mustDrop.push({
      code: "virtual_filament_provenance",
      label: "Virtual filament Kubelka-Munk provenance metadata",
      detail: "Samina virtual filament TD/Kubelka-Munk provenance is omitted; Lumina resolves the saved archive by directory name.",
    });
  }

  if (
    (options.activeProcessPresetId && options.activeProcessPresetId !== "builtin-process-standard") ||
    (options.activeProcessOverridesCount ?? 0) > 0
  ) {
    mustDrop.push({
      code: "samina_process_presets",
      label: "Samina separated process preset & custom process overrides",
      detail: "Lumina 2.x uses fixed built-in process defaults.",
    });
  }

  const liveDraftEntries = useCreativeDraftStore.getState().entries;
  const hasLiveCreativeDraft = targetObjects.some((obj) =>
    Object.entries(liveDraftEntries).some(
      ([key, entry]) => entry.dirty && key.startsWith(`${document.id}:${obj.id}:`),
    ),
  );
  if (
    hasLiveCreativeDraft ||
    targetObjects.some((obj) => Object.keys(obj.toolDrafts ?? {}).length > 0)
  ) {
    mustDrop.push({
      code: "unapplied_tool_drafts",
      label: "Unapplied creative tool drafts",
      detail: "Per-object Samina toolDrafts are not supported in Lumina v5.",
    });
  }

  if (document.modelTexture) {
    mustDrop.push({
      code: "model_texture_workspace",
      label: "3D Model Texture workspace state",
      detail: "Standalone Samina Model Texture document (model, UV selection, pose, camera) is excluded.",
    });
  }

  mustDrop.push({
    code: "project_undo_history",
    label: "Samina multi-object undo/redo history",
    detail: "Lumina v5 exports a single snapshot without Samina project-level history.",
  });

  return {
    target: options.target,
    targetVersionLabel: `Lumina v${RECIPE_SCHEMA_VERSION}`,
    projectName: document.name,
    exportedObjectIds: targetObjects.map((o) => o.id),
    exportedObjectNames: targetObjects.map((o) => o.name),
    lossless,
    convertible,
    mustDrop,
    unexportable,
    canExport: unexportable.length === 0,
  };
}

export async function buildLuminaCompatExportArtifact(
  document: ProjectDocument,
  assets: ProjectAssets,
  options: {
    target: LuminaCompatExportTarget;
    selectedObjectId: string | null;
    activeProcessPresetId?: string | null;
    activeProcessOverridesCount?: number;
  },
): Promise<LuminaCompatExportArtifact> {
  const manifest = analyzeLuminaCompatExport(document, assets, options);
  if (!manifest.canExport) {
    throw new Error(
      `Cannot export Lumina compatible copy: ${manifest.unexportable.map((u) => u.label).join("; ")}`,
    );
  }

  const targetObjects = resolveTargetObjects(document, options.target, options.selectedObjectId);
  const encoder = new TextEncoder();
  const reportJson = JSON.stringify(
    {
      format: "samina-lumina-compat-report",
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      ...manifest,
    },
    null,
    2,
  );
  const reportBlob = new Blob([reportJson], { type: "application/json" });
  const baseProjectName = sanitizeBaseName(document.name);
  const reportFilename = `${baseProjectName}-lumina-compat-report.json`;

  const buildOneRecipeJson = async (obj: ObjectDocument): Promise<string> => {
    const rawRecipe = joinConverterSettings(obj, document.plate);
    const recipe: ConverterRecipe = {
      ...rawRecipe,
      large_format: rawRecipe.large_format ?? {
        large_format_enabled: false,
        tile_width_mm: 250,
        tile_height_mm: 250,
      },
      puzzle: rawRecipe.puzzle ?? { ...DEFAULT_CONVERTER_RECIPE_PUZZLE },
    };
    const workingFile = assets.get(obj.workingImage.assetId);
    const heightmapFile = obj.converterSettings?.heightmapAssetId
      ? assets.get(obj.converterSettings.heightmapAssetId)
      : null;
    const editorFile = obj.editorCheckpointAssetId
      ? assets.get(obj.editorCheckpointAssetId)
      : null;
    const recipeAssets = await buildRecipeAssets(workingFile, heightmapFile, editorFile);
    const sourceMeta = document.sources.find((s) => s.id === obj.sourceId);
    const full = await buildFullRecipe(
      recipe,
      {
        width: sourceMeta?.width ?? 1,
        height: sourceMeta?.height ?? 1,
        mime_type: "image/png",
      },
      recipeAssets,
      obj.converterSettings?.workshopSource ?? null,
    );
    return JSON.stringify(full, null, 2);
  };

  if (options.target === "lumina-json-v5-current") {
    const obj = targetObjects[0];
    const jsonText = await buildOneRecipeJson(obj);
    return {
      manifest,
      blob: new Blob([jsonText], { type: "application/json" }),
      filename: `${sanitizeBaseName(obj.name)}.lumina.json`,
      purpose: "project",
      reportBlob,
      reportFilename,
    };
  }

  const zipEntries: Array<{ name: string; bytes: Uint8Array }> = [];
  const usedNames = new Set<string>(["compat_report"]);
  for (let i = 0; i < targetObjects.length; i += 1) {
    const obj = targetObjects[i];
    const jsonText = await buildOneRecipeJson(obj);
    const baseStem = sanitizeBaseName(obj.name);
    let stem = baseStem;
    let suffix = 2;
    while (usedNames.has(stem.toLowerCase())) {
      stem = `${baseStem}_${suffix}`;
      suffix += 1;
    }
    usedNames.add(stem.toLowerCase());
    zipEntries.push({
      name: `${stem}.lumina.json`,
      bytes: encoder.encode(jsonText),
    });
  }
  zipEntries.push({
    name: "compat_report.json",
    bytes: encoder.encode(reportJson),
  });

  const zipBytes = buildStoreZip(zipEntries);
  return {
    manifest,
    blob: new Blob([zipBytes as BlobPart], { type: "application/zip" }),
    filename: `${baseProjectName}-lumina-compat.zip`,
    purpose: "compat-zip",
    reportBlob,
    reportFilename,
  };
}
