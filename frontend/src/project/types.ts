import type { ObjectConverterSettings, PlateConverterSettings } from "./converterSettings";
import type { ModelTextureDocument } from "../modelTexture/document";

/** Persistent project data. Session IDs, requests and preview URLs live elsewhere. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface SourceAsset {
  id: string;
  sha256: string;
  filename: string;
  mimeType: string;
  byteLength: number;
  kind: "raster" | "svg";
  /** Pixel dimensions for raster; source viewport dimensions for SVG. */
  width: number;
  height: number;
  viewport?: { x: number; y: number; width: number; height: number };
}

export interface ObjectTransform {
  /** Plate coordinates in mm, origin bottom-left, anchor and rotation at object centre. */
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  rotationDeg: number;
  lockAspectRatio: boolean;
}

export interface LocalColorEdit {
  id: string;
  enabled: boolean;
  sourceRevision: number;
  /** Persisted mask asset, never the current transient selection. */
  maskAssetId: string;
  coordinateSpace: "working-pixels" | "svg-source";
  constraint: { kind: "target"; hex: string } | { kind: "recipe"; recipeId: string };
}

export interface ObjectDocument {
  id: string;
  sourceId: string;
  name: string;
  placement: "plate" | "pending";
  transform: ObjectTransform;
  outline: { enabled: boolean; widthMm: number };
  workingImage: { assetId: string; revision: number };
  colorEdits: LocalColorEdit[];
  toolDrafts: Record<string, JsonValue>;
  /** Reference to the existing portable editor checkpoint asset. */
  editorCheckpointAssetId: string | null;
  converterSettings?: ObjectConverterSettings;
}

export interface PinnedMaterialSnapshot {
  profileId: string;
  profileVersion: string;
  directoryName: string;
  materialName?: string;
  opticalFingerprint?: string;
  opticalParams?: Record<string, JsonValue>;
  secondaryCalibration?: Record<string, JsonValue> | null;
  displayRgb?: number[] | null;
}

export interface PlateMaterialSlot {
  id: string;
  directoryName?: string;
  profileId: string;
  profileVersion: string;
  opticalFingerprint?: string;
  pinnedSnapshot?: PinnedMaterialSnapshot;
}

export interface PlatePlan {
  widthMm: number;
  heightMm: number;
  materialSlots: PlateMaterialSlot[];
  recipeLibraryVersion: string | null;
  /** Integer micrometres; empty means not configured, never exportable. */
  zBoundariesUm: number[];
  stackingDirection: "bottom-to-top" | "top-to-bottom";
  presets: { device: string | null; material: string | null; process: string | null };
  converterSettings?: PlateConverterSettings;
}

export interface ProjectDocument {
  format: "samina-project";
  schemaVersion: 1;
  id: string;
  name: string;
  sources: SourceAsset[];
  objects: ObjectDocument[];
  plate: PlatePlan;
  modelTexture?: ModelTextureDocument;
}

export interface ProjectHistory {
  past: ProjectDocument[];
  future: ProjectDocument[];
}

export type ObjectChanges = Partial<Pick<ObjectDocument,
  "name" | "placement" | "transform" | "outline" | "workingImage" |
  "colorEdits" | "toolDrafts" | "editorCheckpointAssetId" | "converterSettings"
>>;

export type ProjectCommand =
  | { type: "transaction"; commands: ProjectCommand[] }
  | { type: "import"; sources: SourceAsset[]; objects: ObjectDocument[] }
  | { type: "edit-object"; objectId: string; changes: ObjectChanges }
  | {
      type: "replace-object-source";
      objectId: string;
      source: SourceAsset;
      changes: ObjectChanges;
    }
  | { type: "duplicate"; objectId: string; newId: string }
  | { type: "delete"; objectId: string }
  | { type: "set-plate"; plate: PlatePlan }
  | { type: "rename"; name: string }
  | { type: "set-model-texture"; document: ModelTextureDocument };

export interface TaskIdentity {
  projectId: string;
  objectId: string;
  /** Monotonic runtime generation, including undo/redo and project replacement. */
  generation: number;
  taskId: string;
}

export interface DerivedResult {
  status: "dirty" | "processing" | "ready" | "failed";
  task: TaskIdentity | null;
  /** Relative resource locations only; not authoritative persisted content. */
  artifacts: Record<string, string>;
  error: string | null;
}
