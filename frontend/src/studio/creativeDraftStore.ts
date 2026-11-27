import { create } from "zustand";
import {
  ModelingMode,
  type AutoHeightMode,
  type PuzzleConnectorStyle,
  type PuzzleSizingMode,
  type PuzzleStyle,
} from "../api/types";
import type { ProjectAssets } from "../project/importFiles";
import type { JsonValue, ObjectDocument, ProjectDocument } from "../project/types";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE } from "../recipe/types";
import { useConverterStore, type ConverterState } from "../stores/converter";

export type CreativeToolId = "puzzle" | "relief" | "cloisonne";

export interface PuzzleDraftSnapshot {
  puzzleEnabled: boolean;
  puzzleStyle: PuzzleStyle;
  puzzleSizingMode: PuzzleSizingMode;
  pieceWidthMm: number;
  pieceHeightMm: number;
  puzzleRows: number;
  puzzleCols: number;
  targetPieceCount: number;
  connectorStyle: PuzzleConnectorStyle;
  labelsEnabled: boolean;
  engraveBackLabels: boolean;
  irregularityStrength: number;
  minNeckWidthMm: number;
}

export interface ReliefDraftSnapshot {
  enable_relief: boolean;
  heightmap_max_height: number;
  autoHeightMode: AutoHeightMode;
  color_height_map: Record<string, number>;
  heightmapFile: File | null;
  heightmapThumbnailUrl: string | null;
}

export interface CloisonneDraftSnapshot {
  enable_cloisonne: boolean;
  wire_width_mm: number;
  wire_height_mm: number;
}

export type CreativeToolDraftSnapshot =
  | PuzzleDraftSnapshot
  | ReliefDraftSnapshot
  | CloisonneDraftSnapshot;

export interface CreativeDraftEntry<T = CreativeToolDraftSnapshot> {
  tool: CreativeToolId;
  draft: T;
  confirmed: T;
  dirty: boolean;
  updatedAt: number;
}

interface CreativeDraftStoreState {
  entries: Record<string, CreativeDraftEntry>;
  setEntry: (key: string, entry: CreativeDraftEntry) => void;
  updateDraft: (key: string, tool: CreativeToolId, draft: CreativeToolDraftSnapshot) => void;
  resetDraft: (key: string) => void;
  markApplied: (
    key: string,
    snapshot: CreativeToolDraftSnapshot,
    tool?: CreativeToolId,
  ) => void;
  clearAll: () => void;
}

export function buildCreativeDraftKey(
  projectId: string,
  objectId: string,
  tool: CreativeToolId,
): string {
  return `${projectId}:${objectId}:${tool}`;
}

export function cloneToolSnapshot(
  tool: CreativeToolId,
  snapshot: CreativeToolDraftSnapshot,
): CreativeToolDraftSnapshot {
  if (tool === "relief") {
    const relief = snapshot as ReliefDraftSnapshot;
    return {
      ...relief,
      color_height_map: { ...relief.color_height_map },
    };
  }
  return { ...snapshot };
}

function filesMatch(a: File | null, b: File | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

export function snapshotsEqual(
  tool: CreativeToolId,
  a: CreativeToolDraftSnapshot,
  b: CreativeToolDraftSnapshot,
): boolean {
  if (tool === "puzzle") {
    const left = a as PuzzleDraftSnapshot;
    const right = b as PuzzleDraftSnapshot;
    return (
      left.puzzleEnabled === right.puzzleEnabled &&
      left.puzzleStyle === right.puzzleStyle &&
      left.puzzleSizingMode === right.puzzleSizingMode &&
      left.pieceWidthMm === right.pieceWidthMm &&
      left.pieceHeightMm === right.pieceHeightMm &&
      left.puzzleRows === right.puzzleRows &&
      left.puzzleCols === right.puzzleCols &&
      left.targetPieceCount === right.targetPieceCount &&
      left.connectorStyle === right.connectorStyle &&
      left.labelsEnabled === right.labelsEnabled &&
      left.engraveBackLabels === right.engraveBackLabels &&
      left.irregularityStrength === right.irregularityStrength &&
      left.minNeckWidthMm === right.minNeckWidthMm
    );
  }
  if (tool === "relief") {
    const left = a as ReliefDraftSnapshot;
    const right = b as ReliefDraftSnapshot;
    if (
      left.enable_relief !== right.enable_relief ||
      left.heightmap_max_height !== right.heightmap_max_height ||
      left.autoHeightMode !== right.autoHeightMode ||
      !filesMatch(left.heightmapFile, right.heightmapFile) ||
      left.heightmapThumbnailUrl !== right.heightmapThumbnailUrl
    ) {
      return false;
    }
    const leftKeys = Object.keys(left.color_height_map);
    const rightKeys = Object.keys(right.color_height_map);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) => left.color_height_map[key] === right.color_height_map[key],
    );
  }
  const left = a as CloisonneDraftSnapshot;
  const right = b as CloisonneDraftSnapshot;
  return (
    left.enable_cloisonne === right.enable_cloisonne &&
    left.wire_width_mm === right.wire_width_mm &&
    left.wire_height_mm === right.wire_height_mm
  );
}

export const useCreativeDraftStore = create<CreativeDraftStoreState>((set, get) => ({
  entries: {},
  setEntry: (key, entry) =>
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...entry,
          draft: cloneToolSnapshot(entry.tool, entry.draft),
          confirmed: cloneToolSnapshot(entry.tool, entry.confirmed),
        },
      },
    })),
  updateDraft: (key, tool, draft) => {
    const existing = get().entries[key];
    const confirmed = existing
      ? existing.confirmed
      : cloneToolSnapshot(tool, draft);
    const dirty = !snapshotsEqual(tool, draft, confirmed);
    if (
      existing &&
      existing.dirty === dirty &&
      snapshotsEqual(tool, existing.draft, draft)
    ) {
      return;
    }
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          tool,
          draft: cloneToolSnapshot(tool, draft),
          confirmed: cloneToolSnapshot(tool, confirmed),
          dirty,
          updatedAt: Date.now(),
        },
      },
    }));
  },
  resetDraft: (key) => {
    const existing = get().entries[key];
    if (!existing) return;
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...existing,
          draft: cloneToolSnapshot(existing.tool, existing.confirmed),
          dirty: false,
          updatedAt: Date.now(),
        },
      },
    }));
  },
  markApplied: (key, snapshot, tool) => {
    const existing = get().entries[key];
    const resolvedTool = existing?.tool ?? tool ?? "puzzle";
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          tool: resolvedTool,
          draft: cloneToolSnapshot(resolvedTool, snapshot),
          confirmed: cloneToolSnapshot(resolvedTool, snapshot),
          dirty: false,
          updatedAt: Date.now(),
        },
      },
    }));
  },
  clearAll: () => set({ entries: {} }),
}));

export function readToolSnapshotFromConverter(
  tool: CreativeToolId,
  state: ConverterState,
): CreativeToolDraftSnapshot {
  if (tool === "puzzle") {
    return {
      puzzleEnabled: state.puzzleEnabled,
      puzzleStyle: state.puzzleStyle,
      puzzleSizingMode: state.puzzleSizingMode,
      pieceWidthMm: state.pieceWidthMm,
      pieceHeightMm: state.pieceHeightMm,
      puzzleRows: state.puzzleRows,
      puzzleCols: state.puzzleCols,
      targetPieceCount: state.targetPieceCount,
      connectorStyle: state.connectorStyle,
      labelsEnabled: state.labelsEnabled,
      engraveBackLabels: state.engraveBackLabels,
      irregularityStrength: state.irregularityStrength,
      minNeckWidthMm: state.minNeckWidthMm,
    };
  }
  if (tool === "relief") {
    return {
      enable_relief: state.enable_relief,
      heightmap_max_height: state.heightmap_max_height,
      autoHeightMode: state.autoHeightMode,
      color_height_map: { ...state.color_height_map },
      heightmapFile: state.heightmapFile,
      heightmapThumbnailUrl: state.heightmapThumbnailUrl,
    };
  }
  return {
    enable_cloisonne: state.enable_cloisonne,
    wire_width_mm: state.wire_width_mm,
    wire_height_mm: state.wire_height_mm,
  };
}

export function readConfirmedSnapshotFromObject(
  tool: CreativeToolId,
  object: ObjectDocument | null,
  fallbackState: ConverterState,
  assets: ProjectAssets,
): CreativeToolDraftSnapshot {
  const features = object?.converterSettings?.features;
  if (!features) {
    return readToolSnapshotFromConverter(tool, fallbackState);
  }
  if (tool === "puzzle") {
    const p = features.puzzle ?? DEFAULT_CONVERTER_RECIPE_PUZZLE;
    return {
      puzzleEnabled: Boolean(p.puzzle_enabled),
      puzzleStyle: (p.puzzle_style as PuzzleStyle) ?? "regular",
      puzzleSizingMode: (p.puzzle_sizing_mode as PuzzleSizingMode) ?? "piece_size",
      pieceWidthMm: p.piece_width_mm ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.piece_width_mm,
      pieceHeightMm: p.piece_height_mm ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.piece_height_mm,
      puzzleRows: p.puzzle_rows ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.puzzle_rows,
      puzzleCols: p.puzzle_cols ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.puzzle_cols,
      targetPieceCount:
        p.target_piece_count ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.target_piece_count,
      connectorStyle: (p.connector_style as PuzzleConnectorStyle) ?? "classic",
      labelsEnabled: Boolean(p.labels_enabled),
      engraveBackLabels: Boolean(p.engrave_back_labels),
      irregularityStrength:
        p.irregularity_strength ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.irregularity_strength,
      minNeckWidthMm:
        p.min_neck_width_mm ?? DEFAULT_CONVERTER_RECIPE_PUZZLE.min_neck_width_mm,
    };
  }
  if (tool === "relief") {
    const r = features.relief;
    const normalizedMap: Record<string, number> = {};
    for (const [hex, height] of Object.entries(r?.color_height_map ?? {})) {
      normalizedMap[hex.replace(/^#/, "")] = height;
    }
    let heightmapFile: File | null = null;
    const assetId = object?.converterSettings?.heightmapAssetId;
    if (assetId) {
      try {
        heightmapFile = assets.get(assetId);
      } catch {
        heightmapFile = null;
      }
    }
    return {
      enable_relief: Boolean(r?.enable_relief),
      heightmap_max_height: r?.heightmap_max_height ?? fallbackState.heightmap_max_height,
      autoHeightMode:
        (r?.auto_height_mode as AutoHeightMode) ?? fallbackState.autoHeightMode,
      color_height_map: normalizedMap,
      heightmapFile,
      heightmapThumbnailUrl: filesMatch(heightmapFile, fallbackState.heightmapFile)
        ? fallbackState.heightmapThumbnailUrl
        : null,
    };
  }
  const c = features.cloisonne;
  return {
    enable_cloisonne: Boolean(c?.enable_cloisonne),
    wire_width_mm: c?.wire_width_mm ?? fallbackState.wire_width_mm,
    wire_height_mm: c?.wire_height_mm ?? fallbackState.wire_height_mm,
  };
}

export function writeToolSnapshotToConverter(
  tool: CreativeToolId,
  snapshot: CreativeToolDraftSnapshot,
): void {
  if (tool === "puzzle") {
    const s = snapshot as PuzzleDraftSnapshot;
    useConverterStore.setState({
      puzzleEnabled: s.puzzleEnabled,
      puzzleStyle: s.puzzleStyle,
      puzzleSizingMode: s.puzzleSizingMode,
      pieceWidthMm: s.pieceWidthMm,
      pieceHeightMm: s.pieceHeightMm,
      puzzleRows: s.puzzleRows,
      puzzleCols: s.puzzleCols,
      targetPieceCount: s.targetPieceCount,
      connectorStyle: s.connectorStyle,
      labelsEnabled: s.labelsEnabled,
      engraveBackLabels: s.engraveBackLabels,
      irregularityStrength: s.irregularityStrength,
      minNeckWidthMm: s.minNeckWidthMm,
    });
    return;
  }
  if (tool === "relief") {
    const s = snapshot as ReliefDraftSnapshot;
    useConverterStore.setState({
      enable_relief: s.enable_relief,
      heightmap_max_height: s.heightmap_max_height,
      autoHeightMode: s.autoHeightMode,
      color_height_map: { ...s.color_height_map },
      heightmapFile: s.heightmapFile,
      heightmapThumbnailUrl: s.heightmapThumbnailUrl,
    });
    return;
  }
  const s = snapshot as CloisonneDraftSnapshot;
  useConverterStore.setState({
    enable_cloisonne: s.enable_cloisonne,
    wire_width_mm: s.wire_width_mm,
    wire_height_mm: s.wire_height_mm,
  });
}

/**
 * Overlay confirmed creative tool snapshots onto a live ConverterState when any tool
 * has an unapplied dirty draft for the active object. Prevents auto-recovery, save,
 * object switching, and plate export from committing or exporting unapplied creative drafts.
 */
export function maskUnappliedCreativeDrafts(
  state: ConverterState,
  projectId: string | null,
  objectId: string | null,
): ConverterState {
  if (!projectId || !objectId) return state;
  const entries = useCreativeDraftStore.getState().entries;
  const puzzleEntry = entries[buildCreativeDraftKey(projectId, objectId, "puzzle")];
  const reliefEntry = entries[buildCreativeDraftKey(projectId, objectId, "relief")];
  const cloisonneEntry = entries[buildCreativeDraftKey(projectId, objectId, "cloisonne")];

  const hasDirty =
    Boolean(puzzleEntry?.dirty) ||
    Boolean(reliefEntry?.dirty) ||
    Boolean(cloisonneEntry?.dirty);
  if (!hasDirty) return state;

  let next: ConverterState = { ...state };
  if (puzzleEntry?.dirty) {
    const s = puzzleEntry.confirmed as PuzzleDraftSnapshot;
    next = {
      ...next,
      puzzleEnabled: s.puzzleEnabled,
      puzzleStyle: s.puzzleStyle,
      puzzleSizingMode: s.puzzleSizingMode,
      pieceWidthMm: s.pieceWidthMm,
      pieceHeightMm: s.pieceHeightMm,
      puzzleRows: s.puzzleRows,
      puzzleCols: s.puzzleCols,
      targetPieceCount: s.targetPieceCount,
      connectorStyle: s.connectorStyle,
      labelsEnabled: s.labelsEnabled,
      engraveBackLabels: s.engraveBackLabels,
      irregularityStrength: s.irregularityStrength,
      minNeckWidthMm: s.minNeckWidthMm,
    };
  }
  if (reliefEntry?.dirty) {
    const s = reliefEntry.confirmed as ReliefDraftSnapshot;
    next = {
      ...next,
      enable_relief: s.enable_relief,
      heightmap_max_height: s.heightmap_max_height,
      autoHeightMode: s.autoHeightMode,
      color_height_map: { ...s.color_height_map },
      heightmapFile: s.heightmapFile,
      heightmapThumbnailUrl: s.heightmapThumbnailUrl,
    };
  }
  if (cloisonneEntry?.dirty) {
    const s = cloisonneEntry.confirmed as CloisonneDraftSnapshot;
    next = {
      ...next,
      enable_cloisonne: s.enable_cloisonne,
      wire_width_mm: s.wire_width_mm,
      wire_height_mm: s.wire_height_mm,
    };
  }
  return next;
}

const ALL_CREATIVE_TOOLS: readonly CreativeToolId[] = ["puzzle", "relief", "cloisonne"];

async function serializeSnapshotForArchive(
  tool: CreativeToolId,
  snapshot: CreativeToolDraftSnapshot,
  assets: ProjectAssets,
): Promise<Record<string, JsonValue>> {
  if (tool === "relief") {
    const r = snapshot as ReliefDraftSnapshot;
    let heightmapAssetId: string | null = null;
    if (r.heightmapFile) {
      heightmapAssetId = await assets.add(r.heightmapFile);
    }
    return {
      enable_relief: Boolean(r.enable_relief),
      heightmap_max_height: r.heightmap_max_height,
      autoHeightMode: r.autoHeightMode,
      color_height_map: { ...r.color_height_map },
      heightmapAssetId,
    };
  }
  return structuredClone(snapshot) as unknown as Record<string, JsonValue>;
}

function deserializeSnapshotFromArchive(
  tool: CreativeToolId,
  raw: Record<string, unknown>,
  assets: ProjectAssets,
): CreativeToolDraftSnapshot {
  if (tool === "relief") {
    let heightmapFile: File | null = null;
    if (typeof raw.heightmapAssetId === "string" && raw.heightmapAssetId) {
      try {
        heightmapFile = assets.get(raw.heightmapAssetId);
      } catch {
        heightmapFile = null;
      }
    }
    const rawMap =
      raw.color_height_map && typeof raw.color_height_map === "object"
        ? (raw.color_height_map as Record<string, number>)
        : {};
    return {
      enable_relief: Boolean(raw.enable_relief),
      heightmap_max_height: Number(raw.heightmap_max_height ?? 2.0),
      autoHeightMode: (raw.autoHeightMode as AutoHeightMode) ?? "darker-higher",
      color_height_map: { ...rawMap },
      heightmapFile,
      heightmapThumbnailUrl: null,
    };
  }
  return structuredClone(raw) as unknown as CreativeToolDraftSnapshot;
}

/**
 * Persist all creative drafts for one object into a JSON-serializable `toolDrafts.creativeDrafts`
 * payload (embedding any relief heightmap file into `ProjectAssets`).
 */
export async function serializeObjectCreativeDrafts(
  projectId: string,
  objectId: string,
  assets: ProjectAssets,
): Promise<Record<string, JsonValue> | null> {
  const entries = useCreativeDraftStore.getState().entries;
  const serialized: Record<string, JsonValue> = {};
  let hasAny = false;
  for (const tool of ALL_CREATIVE_TOOLS) {
    const entry = entries[buildCreativeDraftKey(projectId, objectId, tool)];
    if (!entry || !entry.dirty) continue;
    serialized[tool] = {
      tool,
      dirty: true,
      updatedAt: entry.updatedAt,
      draft: await serializeSnapshotForArchive(tool, entry.draft, assets),
      confirmed: await serializeSnapshotForArchive(tool, entry.confirmed, assets),
    };
    hasAny = true;
  }
  return hasAny ? serialized : null;
}

/**
 * Hydrate persisted `object.toolDrafts.creativeDrafts` back into `useCreativeDraftStore`
 * when opening a `.samina.json` project, switching projects, or stepping Undo/Redo.
 * Replaces stale entries from previous projects or removed/undone objects.
 */
export function hydrateCreativeDraftsFromDocument(
  document: ProjectDocument,
  assets: ProjectAssets,
): void {
  const nextEntries: Record<string, CreativeDraftEntry> = {};
  for (const object of document.objects) {
    const rawCreative = object.toolDrafts?.creativeDrafts;
    if (!rawCreative || typeof rawCreative !== "object" || Array.isArray(rawCreative)) {
      continue;
    }
    const map = rawCreative as Record<string, unknown>;
    for (const tool of ALL_CREATIVE_TOOLS) {
      const item = map[tool];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (!rec.draft || typeof rec.draft !== "object" || !rec.confirmed || typeof rec.confirmed !== "object") {
        continue;
      }
      const key = buildCreativeDraftKey(document.id, object.id, tool);
      const draft = deserializeSnapshotFromArchive(tool, rec.draft as Record<string, unknown>, assets);
      const confirmed = deserializeSnapshotFromArchive(tool, rec.confirmed as Record<string, unknown>, assets);
      nextEntries[key] = {
        tool,
        draft,
        confirmed,
        dirty: Boolean(rec.dirty),
        updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
      };
    }
  }
  useCreativeDraftStore.setState({ entries: nextEntries });
}

export { ModelingMode };
