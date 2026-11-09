import type { ConverterRecipe } from "../recipe/types";
import type { JsonValue } from "../project/types";
import type { ModelSurfaceModelRotation, ModelSurfacePlacement } from "../stores/converter/types";

export interface ModelTextureAsset {
  assetId: string;
  filename: string;
  byteLength: number;
}

/** Only durable editing intent belongs here; backend selections are rebuilt from original bytes. */
export interface ModelTextureDocument {
  model: ModelTextureAsset | null;
  artwork: (ModelTextureAsset & { width: number; height: number }) | null;
  selection: { faceIndex: number; candidateId?: string; faceIndices: number[] } | null;
  placement: ModelSurfacePlacement;
  rotation: ModelSurfaceModelRotation;
  camera: { position: [number, number, number]; target: [number, number, number]; up: [number, number, number];
    fov: number; near: number; far: number } | null;
  conversion: ConverterRecipe | null;
  toolDrafts: Record<string, JsonValue>;
}

export function createModelTextureDocument(): ModelTextureDocument {
  return { model: null, artwork: null, selection: null,
    placement: { mode: "edge_to_edge", offset_x_mm: 0, offset_y_mm: 0, scale: 1, rotation_deg: 0, inset_mm: 0 },
    rotation: { x_deg: 0, y_deg: 0, z_deg: 0 }, camera: null, conversion: null, toolDrafts: {} };
}

export function validateModelTextureDocument(document: ModelTextureDocument): void {
  if (["model", "artwork", "selection", "camera", "conversion"].some(field => !Object.hasOwn(document, field)) ||
    (document.conversion !== null && (typeof document.conversion !== "object" || Array.isArray(document.conversion)))) {
    throw new Error("Incomplete model texture document");
  }
  for (const asset of [document.model, document.artwork]) {
    if (asset && (!/^[a-f0-9]{64}$/.test(asset.assetId) || typeof asset.filename !== "string" ||
      !Number.isSafeInteger(asset.byteLength) || asset.byteLength < 0)) throw new Error("Invalid model texture asset");
  }
  if (document.model && !/\.(stl|obj)$/i.test(document.model.filename)) throw new Error("Unsupported model texture format");
  if (document.artwork && (![document.artwork.width, document.artwork.height].every(value => Number.isFinite(value) && value > 0))) {
    throw new Error("Invalid artwork dimensions");
  }
  const { placement, rotation, selection, camera } = document;
  if (![placement.offset_x_mm, placement.offset_y_mm, placement.scale, placement.rotation_deg, placement.inset_mm,
    rotation.x_deg, rotation.y_deg, rotation.z_deg].every(Number.isFinite) ||
    !["edge_to_edge", "inset"].includes(placement.mode) || placement.scale < 0.1 || placement.scale > 10 || placement.inset_mm < 0) {
    throw new Error("Invalid model texture transform");
  }
  if (selection && (!document.model || !Number.isSafeInteger(selection.faceIndex) || selection.faceIndex < 0 ||
    (selection.candidateId !== undefined && typeof selection.candidateId !== "string") ||
    !Array.isArray(selection.faceIndices) || selection.faceIndices.length === 0 ||
    selection.faceIndices.some(index => !Number.isSafeInteger(index) || index < 0) ||
    new Set(selection.faceIndices).size !== selection.faceIndices.length)) throw new Error("Invalid saved surface selection");
  if (!document.toolDrafts || Array.isArray(document.toolDrafts) || typeof document.toolDrafts !== "object") throw new Error("Invalid model texture drafts");
  if (camera && (![camera.position, camera.target, camera.up].every(vector => Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite)) ||
    camera.up.every(value => value === 0) || ![camera.fov, camera.near, camera.far].every(Number.isFinite) ||
    camera.fov <= 0 || camera.fov >= 180 || camera.near <= 0 || camera.far <= camera.near)) throw new Error("Invalid model texture camera");
}
