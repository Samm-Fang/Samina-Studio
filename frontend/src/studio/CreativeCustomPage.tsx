import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create, useStore } from "zustand";
import { ArrowLeftIcon, ArrowPathIcon, CheckIcon } from "@heroicons/react/24/outline";
import {
  ColorMode,
  ModelingMode,
  StructureMode,
  type AutoHeightMode,
  type PuzzleConnectorStyle,
  type PuzzleSizingMode,
  type PuzzleStyle,
} from "../api/types";
import CloisonneSettings from "../components/sections/CloisonneSettings";
import PuzzleSettings from "../components/sections/PuzzleSettings";
import ReliefSettings from "../components/sections/ReliefSettings";
import Button from "../components/ui/Button";
import Switch from "../components/ui/Switch";
import { StatusBanner, cx, wellPadClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import type { ProjectAssets } from "../project/importFiles";
import type { ObjectDocument } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE } from "../recipe/types";
import { useConverterStore, type ConverterState } from "../stores/converter";
import "./studio.css";

export type CreativeToolId = "puzzle" | "relief" | "cloisonne";

export interface CreativeCustomPageProps {
  tool: CreativeToolId;
  onSelectTool?: (tool: CreativeToolId) => void;
  onBack: () => void;
}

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
  markApplied: (key: string, snapshot: CreativeToolDraftSnapshot) => void;
  clearAll: () => void;
}

const TOOL_ORDER: readonly CreativeToolId[] = ["puzzle", "relief", "cloisonne"];

export function buildCreativeDraftKey(
  projectId: string,
  objectId: string,
  tool: CreativeToolId,
): string {
  return `${projectId}:${objectId}:${tool}`;
}

function cloneToolSnapshot(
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

function snapshotsEqual(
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
      left.heightmapFile !== right.heightmapFile ||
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
  markApplied: (key, snapshot) => {
    const existing = get().entries[key];
    const tool = existing?.tool ?? "puzzle";
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          tool,
          draft: cloneToolSnapshot(tool, snapshot),
          confirmed: cloneToolSnapshot(tool, snapshot),
          dirty: false,
          updatedAt: Date.now(),
        },
      },
    }));
  },
  clearAll: () => set({ entries: {} }),
}));

function readToolSnapshotFromConverter(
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

function readConfirmedSnapshotFromObject(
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
      heightmapThumbnailUrl:
        heightmapFile === fallbackState.heightmapFile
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

function writeToolSnapshotToConverter(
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

function useAssetUrl(file: File | null): string | null {
  const [resource, setResource] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setResource({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return resource?.file === file ? resource.url : null;
}

function PuzzlePreviewPanel({
  previewUrl,
  objectWidthMm,
  objectHeightMm,
  label,
}: {
  previewUrl: string | null;
  objectWidthMm: number;
  objectHeightMm: number;
  label: (zh: string, en: string) => string;
}) {
  const puzzleEnabled = useConverterStore((s) => s.puzzleEnabled);
  const puzzleStyle = useConverterStore((s) => s.puzzleStyle);
  const puzzleSizingMode = useConverterStore((s) => s.puzzleSizingMode);
  const pieceWidthMm = useConverterStore((s) => s.pieceWidthMm);
  const pieceHeightMm = useConverterStore((s) => s.pieceHeightMm);
  const puzzleRows = useConverterStore((s) => s.puzzleRows);
  const puzzleCols = useConverterStore((s) => s.puzzleCols);
  const targetPieceCount = useConverterStore((s) => s.targetPieceCount);
  const connectorStyle = useConverterStore((s) => s.connectorStyle);
  const puzzleOverlayUrl = useConverterStore((s) => s.puzzleOverlayUrl);
  const puzzleResolvedRows = useConverterStore((s) => s.puzzleResolvedRows);
  const puzzleResolvedCols = useConverterStore((s) => s.puzzleResolvedCols);
  const puzzleResolvedPieceCount = useConverterStore((s) => s.puzzleResolvedPieceCount);
  const puzzleDerivedPieceWidthMm = useConverterStore((s) => s.puzzleDerivedPieceWidthMm);
  const puzzleDerivedPieceHeightMm = useConverterStore((s) => s.puzzleDerivedPieceHeightMm);

  const metrics = useMemo(() => {
    const safeW = Math.max(1, objectWidthMm || 100);
    const safeH = Math.max(1, objectHeightMm || 100);
    let rows: number;
    let cols: number;
    if (puzzleResolvedRows && puzzleResolvedCols) {
      rows = puzzleResolvedRows;
      cols = puzzleResolvedCols;
    } else if (puzzleSizingMode === "grid") {
      rows = Math.max(1, Math.round(puzzleRows));
      cols = Math.max(1, Math.round(puzzleCols));
    } else if (puzzleSizingMode === "piece_size") {
      cols = Math.max(1, Math.round(safeW / Math.max(1, pieceWidthMm)));
      rows = Math.max(1, Math.round(safeH / Math.max(1, pieceHeightMm)));
    } else {
      const target = Math.max(2, Math.round(targetPieceCount));
      cols = Math.max(1, Math.round(Math.sqrt(target * (safeW / safeH))));
      rows = Math.max(1, Math.ceil(target / cols));
    }
    const pieceCount = puzzleResolvedPieceCount ?? rows * cols;
    const estWidthMm = puzzleDerivedPieceWidthMm ?? safeW / cols;
    const estHeightMm = puzzleDerivedPieceHeightMm ?? safeH / rows;
    return { rows, cols, pieceCount, estWidthMm, estHeightMm };
  }, [
    objectWidthMm,
    objectHeightMm,
    puzzleResolvedRows,
    puzzleResolvedCols,
    puzzleSizingMode,
    puzzleRows,
    puzzleCols,
    pieceWidthMm,
    pieceHeightMm,
    targetPieceCount,
    puzzleResolvedPieceCount,
    puzzleDerivedPieceWidthMm,
    puzzleDerivedPieceHeightMm,
  ]);

  const clampedCols = Math.min(16, metrics.cols);
  const clampedRows = Math.min(16, metrics.rows);

  return (
    <div className="flex flex-col gap-4" data-testid="creative-preview-puzzle">
      <div
        className="relative flex min-h-[260px] items-center justify-center overflow-hidden rounded-xl border p-4"
        style={{
          borderColor: "var(--studio-line)",
          background: "var(--studio-surface)",
        }}
      >
        <div className="relative flex max-h-[340px] max-w-full items-center justify-center overflow-hidden rounded-lg">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={label("拼图对象预览", "Puzzle object preview")}
              className="block max-h-[320px] max-w-full object-contain"
              draggable={false}
            />
          ) : (
            <div
              className="flex h-52 w-72 items-center justify-center rounded-lg border border-dashed text-xs"
              style={{
                borderColor: "var(--studio-line)",
                color: "var(--studio-muted)",
              }}
            >
              {label("暂无对象预览图（以当前尺寸估算刀线）", "No preview image yet (estimating cut lines)")}
            </div>
          )}

          {puzzleOverlayUrl ? (
            <img
              src={puzzleOverlayUrl}
              alt={label("拼图刀线叠层", "Puzzle cut-line overlay")}
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              draggable={false}
            />
          ) : (
            <svg
              aria-label={label("拼图网格刀线示意", "Puzzle grid cut-line schematic")}
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full"
              style={{ opacity: puzzleEnabled ? 0.92 : 0.35 }}
            >
              <rect
                x="0.5"
                y="0.5"
                width="99"
                height="99"
                fill="none"
                stroke="var(--focus-ring)"
                strokeWidth="1"
              />
              {Array.from({ length: Math.max(0, clampedCols - 1) }).map((_, idx) => {
                const x = ((idx + 1) / clampedCols) * 100;
                return (
                  <line
                    key={`v-${idx}`}
                    x1={x}
                    y1={0}
                    x2={x}
                    y2={100}
                    stroke="var(--button-primary)"
                    strokeWidth="0.8"
                    strokeDasharray={puzzleStyle === "irregular" ? "3 2" : undefined}
                  />
                );
              })}
              {Array.from({ length: Math.max(0, clampedRows - 1) }).map((_, idx) => {
                const y = ((idx + 1) / clampedRows) * 100;
                return (
                  <line
                    key={`h-${idx}`}
                    x1={0}
                    y1={y}
                    x2={100}
                    y2={y}
                    stroke="var(--button-primary)"
                    strokeWidth="0.8"
                    strokeDasharray={puzzleStyle === "irregular" ? "3 2" : undefined}
                  />
                );
              })}
            </svg>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className={cx(wellPadClass, "flex flex-col gap-1")}>
          <span className="text-xs" style={{ color: "var(--studio-muted)" }}>
            {label("拼图块数", "Piece count")}
          </span>
          <strong className="font-mono text-sm tabular-nums">
            {`${metrics.pieceCount} ${label("块", "pcs")}`}
          </strong>
        </div>
        <div className={cx(wellPadClass, "flex flex-col gap-1")}>
          <span className="text-xs" style={{ color: "var(--studio-muted)" }}>
            {label("行列网格", "Grid (C × R)")}
          </span>
          <strong className="font-mono text-sm tabular-nums">
            {`${metrics.cols} × ${metrics.rows}`}
          </strong>
        </div>
        <div className={cx(wellPadClass, "flex flex-col gap-1")}>
          <span className="text-xs" style={{ color: "var(--studio-muted)" }}>
            {label("单块尺寸估算", "Estimated piece size")}
          </span>
          <strong className="font-mono text-sm tabular-nums">
            {`${metrics.estWidthMm.toFixed(1)} × ${metrics.estHeightMm.toFixed(1)} mm`}
          </strong>
        </div>
        <div className={cx(wellPadClass, "flex flex-col gap-1")}>
          <span className="text-xs" style={{ color: "var(--studio-muted)" }}>
            {label("拼图风格 / 榫卯", "Style / Connector")}
          </span>
          <strong className="text-sm">
            {`${puzzleStyle === "irregular" ? label("异形", "Irregular") : label("规则", "Regular")} · ${connectorStyle === "easy_cut" ? label("易切", "Easy-cut") : label("经典", "Classic")}`}
          </strong>
        </div>
      </div>

      <StatusBanner tone="info" title={label("全盘 Z 层计划共享", "Shared Plate Z-Plan")}>
        {label(
          "拼图切割仅对当前对象执行平面分块，全盘材料槽位与 Z 轴层边界计划由项目统一共享，不会绕过或改写全盘 Z 层计划。",
          "Puzzle cutting partitions only the current object in XY. Material slots and Z-layer boundaries remain shared across the entire plate.",
        )}
      </StatusBanner>
    </div>
  );
}

function ReliefPreviewPanel({
  previewUrl,
  label,
}: {
  previewUrl: string | null;
  label: (zh: string, en: string) => string;
}) {
  const enable_relief = useConverterStore((s) => s.enable_relief);
  const heightmapThumbnailUrl = useConverterStore((s) => s.heightmapThumbnailUrl);
  const heightmap_max_height = useConverterStore((s) => s.heightmap_max_height);
  const spacer_thick = useConverterStore((s) => s.spacer_thick);
  const autoHeightMode = useConverterStore((s) => s.autoHeightMode);
  const color_height_map = useConverterStore((s) => s.color_height_map);

  const activePreviewUrl = heightmapThumbnailUrl ?? previewUrl;
  const effectiveReliefMm = enable_relief ? heightmap_max_height : 0;
  const totalHeightMm = spacer_thick + effectiveReliefMm;
  const baseRatioPct = totalHeightMm > 0 ? (spacer_thick / totalHeightMm) * 100 : 100;
  const reliefRatioPct = totalHeightMm > 0 ? (effectiveReliefMm / totalHeightMm) * 100 : 0;

  const colorEntries = useMemo(() => {
    return Object.entries(color_height_map)
      .map(([hex, height]) => ({
        hex: hex.replace(/^#/, "").toUpperCase(),
        height: Number.isFinite(height) ? height : 0,
      }))
      .sort((a, b) => b.height - a.height);
  }, [color_height_map]);

  const maxBarScale = Math.max(heightmap_max_height, 0.04);
  const modeText =
    autoHeightMode === "use-heightmap"
      ? label("自定义高度图", "Custom heightmap")
      : autoHeightMode === "lighter-higher"
        ? label("浅色更高", "Lighter higher")
        : label("深色更高", "Darker higher");

  return (
    <div className="flex flex-col gap-4" data-testid="creative-preview-relief">
      <div
        className="relative flex min-h-[240px] flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border p-4"
        style={{
          borderColor: "var(--studio-line)",
          background: "var(--studio-surface)",
        }}
      >
        <div className="flex w-full items-center justify-between text-xs" style={{ color: "var(--studio-muted)" }}>
          <span>
            {heightmapThumbnailUrl
              ? label("高度图缩略预览", "Heightmap thumbnail preview")
              : label("对象图像预览", "Object image preview")}
          </span>
          <span>{modeText}</span>
        </div>
        {activePreviewUrl ? (
          <img
            src={activePreviewUrl}
            alt={label("浮雕高度预览图", "Relief height preview")}
            className="block max-h-[260px] max-w-full rounded-lg object-contain"
            draggable={false}
          />
        ) : (
          <div
            className="flex h-44 w-72 items-center justify-center rounded-lg border border-dashed text-xs"
            style={{
              borderColor: "var(--studio-line)",
              color: "var(--studio-muted)",
            }}
          >
            {label("暂无对象或高度图预览", "No object or heightmap preview yet")}
          </div>
        )}
      </div>

      <div className={cx(wellPadClass, "flex flex-col gap-2.5")}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold">
            {label("Z 轴总高度概览", "Total Z-Axis Height Overview")}
          </span>
          <span className="font-mono tabular-nums">
            {`${label("底板", "Base")} ${spacer_thick.toFixed(2)} mm + ${label("浮雕", "Relief")} ${effectiveReliefMm.toFixed(2)} mm = ${totalHeightMm.toFixed(2)} mm`}
          </span>
        </div>
        <div
          className="flex h-4 w-full overflow-hidden rounded-full border"
          style={{
            borderColor: "var(--studio-line)",
            background: "var(--studio-canvas)",
          }}
        >
          <div
            style={{
              width: `${baseRatioPct}%`,
              background: "var(--studio-muted)",
            }}
            title={`${label("底板厚度", "Backing thickness")}: ${spacer_thick.toFixed(2)} mm`}
          />
          {effectiveReliefMm > 0 ? (
            <div
              style={{
                width: `${reliefRatioPct}%`,
                background: "var(--focus-ring)",
              }}
              title={`${label("最大浮雕高度", "Max relief height")}: ${effectiveReliefMm.toFixed(2)} mm`}
            />
          ) : null}
        </div>
      </div>

      <div className={cx(wellPadClass, "flex flex-col gap-2.5")} data-testid="relief-color-height-bars">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold">
            {label("颜色高度分布条形概览", "Color Height Distribution")}
          </span>
          <span className="font-mono tabular-nums" style={{ color: "var(--studio-muted)" }}>
            {`${colorEntries.length} ${label("色", "colors")}`}
          </span>
        </div>
        {colorEntries.length > 0 ? (
          <div className="flex flex-col gap-2">
            {colorEntries.map((item) => {
              const pct = Math.min(100, Math.max(4, (item.height / maxBarScale) * 100));
              const swatchHex = `#${item.hex}`;
              return (
                <div key={item.hex} className="grid grid-cols-[auto_72px_1fr_64px] items-center gap-2 text-xs">
                  <span
                    className="h-4 w-4 rounded border"
                    style={{
                      backgroundColor: swatchHex,
                      borderColor: "var(--studio-line)",
                    }}
                    aria-hidden="true"
                  />
                  <span className="font-mono">{swatchHex}</span>
                  <div
                    className="h-2.5 overflow-hidden rounded-full"
                    style={{ background: "var(--studio-canvas)" }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${pct}%`,
                        background: "var(--focus-ring)",
                      }}
                    />
                  </div>
                  <span className="text-right font-mono tabular-nums">
                    {`${item.height.toFixed(2)} mm`}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs" style={{ color: "var(--studio-muted)" }}>
            {label(
              "暂无颜色高度分布数据；启用浮雕并生成预览或自动计算高度后将在此展示各色高度条形图。",
              "No color-height distribution yet. Enable relief and preview or compute auto heights to inspect per-color Z bars.",
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function CloisonnePreviewPanel({
  previewUrl,
  label,
}: {
  previewUrl: string | null;
  label: (zh: string, en: string) => string;
}) {
  const enable_cloisonne = useConverterStore((s) => s.enable_cloisonne);
  const wire_width_mm = useConverterStore((s) => s.wire_width_mm);
  const wire_height_mm = useConverterStore((s) => s.wire_height_mm);
  const spacer_thick = useConverterStore((s) => s.spacer_thick);
  const modeling_mode = useConverterStore((s) => s.modeling_mode);
  const setModelingMode = useConverterStore((s) => s.setModelingMode);

  const isVectorMode = modeling_mode === ModelingMode.VECTOR;
  const wireWidthPx = Math.max(12, Math.min(72, wire_width_mm * 52));
  const wireHeightPx = Math.max(8, Math.min(54, wire_height_mm * 48));

  return (
    <div className="flex flex-col gap-4" data-testid="creative-preview-cloisonne">
      {isVectorMode ? (
        <StatusBanner
          tone="warning"
          title={label("矢量模式下掐丝珐琅兼容提示", "Vector Mode Compatibility Notice")}
          data-testid="cloisonne-vector-warning"
          action={
            <Button
              size="sm"
              variant="primary"
              data-testid="cloisonne-switch-bitmap-btn"
              label={label("一键切换到高密度位图模式", "Switch to High-Fidelity Bitmap")}
              onClick={() => setModelingMode(ModelingMode.HIGH_FIDELITY)}
            />
          }
        >
          {label(
            "当前对象处于矢量模式（Vector），掐丝珐琅铜丝挤出路径仅支持位图轮廓提取；可一键切换到高密度位图模式以启用，或保持矢量模式仅查看说明。",
            "The current object is in Vector mode. Cloisonné wire extrusion requires bitmap contour extraction. Switch to High-Fidelity Bitmap mode to enable, or stay in Vector mode for reference only.",
          )}
        </StatusBanner>
      ) : null}

      <div
        className="relative flex min-h-[210px] items-center justify-center overflow-hidden rounded-xl border p-4"
        style={{
          borderColor: "var(--studio-line)",
          background: "var(--studio-surface)",
        }}
      >
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={label("掐丝珐琅对象预览", "Cloisonné object preview")}
            className="block max-h-[240px] max-w-full rounded-lg object-contain"
            draggable={false}
          />
        ) : (
          <div
            className="flex h-40 w-72 items-center justify-center rounded-lg border border-dashed text-xs"
            style={{
              borderColor: "var(--studio-line)",
              color: "var(--studio-muted)",
            }}
          >
            {label("暂无对象预览图", "No object preview yet")}
          </div>
        )}
      </div>

      <div className={cx(wellPadClass, "flex flex-col gap-3")} data-testid="cloisonne-cross-section">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold">
            {label("铜丝截面示意", "Cloisonné Wire Cross-Section")}
          </span>
          <span className="font-mono tabular-nums" style={{ color: "var(--studio-muted)" }}>
            {enable_cloisonne ? label("已启用掐丝", "Cloisonné active") : label("预览示意（未启用）", "Schematic (disabled)")}
          </span>
        </div>

        <svg
          aria-label={label("铜丝线宽与丝高截面示意图", "Wire width and height cross-section diagram")}
          viewBox="0 0 320 120"
          className="h-28 w-full rounded-lg border"
          style={{
            borderColor: "var(--studio-line)",
            background: "var(--studio-canvas)",
          }}
        >
          {/* Base plate */}
          <rect
            x="24"
            y="84"
            width="272"
            height="22"
            rx="2"
            fill="var(--studio-selected)"
            stroke="var(--studio-line)"
            strokeWidth="1"
          />
          {/* Enamel fill regions */}
          <rect
            x="24"
            y="66"
            width={136 - wireWidthPx / 2}
            height="18"
            fill="var(--studio-panel)"
            stroke="var(--studio-line)"
            strokeWidth="0.8"
          />
          <rect
            x={160 + wireWidthPx / 2}
            y="66"
            width={136 - wireWidthPx / 2}
            height="18"
            fill="var(--studio-panel)"
            stroke="var(--studio-line)"
            strokeWidth="0.8"
          />
          {/* Raised copper wire ridge */}
          <rect
            x={160 - wireWidthPx / 2}
            y={84 - wireHeightPx}
            width={wireWidthPx}
            height={wireHeightPx}
            rx="2"
            fill="var(--button-primary)"
            opacity={enable_cloisonne ? 0.9 : 0.45}
          />
          {/* Width callout */}
          <line
            x1={160 - wireWidthPx / 2}
            y1={Math.max(12, 76 - wireHeightPx)}
            x2={160 + wireWidthPx / 2}
            y2={Math.max(12, 76 - wireHeightPx)}
            stroke="var(--studio-text)"
            strokeWidth="1"
          />
          {/* Height callout */}
          <line
            x1={160 + wireWidthPx / 2 + 10}
            y1={84 - wireHeightPx}
            x2={160 + wireWidthPx / 2 + 10}
            y2={84}
            stroke="var(--studio-text)"
            strokeWidth="1"
          />
        </svg>

        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="flex flex-col gap-0.5">
            <span style={{ color: "var(--studio-muted)" }}>{label("铜丝线宽", "Wire width")}</span>
            <strong className="font-mono tabular-nums">{`${wire_width_mm.toFixed(2)} mm`}</strong>
          </div>
          <div className="flex flex-col gap-0.5">
            <span style={{ color: "var(--studio-muted)" }}>{label("铜丝丝高", "Wire height")}</span>
            <strong className="font-mono tabular-nums">{`${wire_height_mm.toFixed(2)} mm`}</strong>
          </div>
          <div className="flex flex-col gap-0.5">
            <span style={{ color: "var(--studio-muted)" }}>{label("底板厚度", "Base thickness")}</span>
            <strong className="font-mono tabular-nums">{`${spacer_thick.toFixed(2)} mm`}</strong>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function CreativeCustomPage({
  tool,
  onSelectTool,
  onBack,
}: CreativeCustomPageProps) {
  const { lang } = useI18n();
  const label = useCallback(
    (zh: string, en: string) => (lang === "en" ? en : zh),
    [lang],
  );

  const [fallbackTool, setFallbackTool] = useState<CreativeToolId>(tool);
  useEffect(() => {
    setFallbackTool(tool);
  }, [tool]);
  const activeTool = onSelectTool ? tool : fallbackTool;

  const workspace = getProjectWorkspace();
  const projectId = useStore(workspace.project, (s) => s.document.id);
  const objects = useStore(workspace.project, (s) => s.document.objects);
  const selectedObjectId = useStore(workspace.project, (s) => s.selectedObjectId);
  const workspaceBusy = useStore(workspace.ui, (s) => s.busy);

  const activeObject = useMemo(
    () => objects.find((obj) => obj.id === selectedObjectId) ?? objects[0] ?? null,
    [objects, selectedObjectId],
  );
  const effectiveObjectId = activeObject?.id ?? "__active__";
  const currentKey = buildCreativeDraftKey(projectId, effectiveObjectId, activeTool);

  const draftEntry = useCreativeDraftStore((s) => s.entries[currentKey]);
  const isDirty = Boolean(draftEntry?.dirty);

  const imageFile = useConverterStore((s) => s.imageFile);
  const imagePreviewUrl = useConverterStore((s) => s.imagePreviewUrl);
  const previewImageUrl = useConverterStore((s) => s.previewImageUrl);
  const targetWidthMm = useConverterStore((s) => s.target_width_mm);
  const targetHeightMm = useConverterStore((s) => s.target_height_mm);
  const modelingMode = useConverterStore((s) => s.modeling_mode);
  const colorMode = useConverterStore((s) => s.color_mode);
  const structureMode = useConverterStore((s) => s.structure_mode);
  const batchMode = useConverterStore((s) => s.batchMode);

  const puzzleEnabled = useConverterStore((s) => s.puzzleEnabled);
  const enableRelief = useConverterStore((s) => s.enable_relief);
  const enableCloisonne = useConverterStore((s) => s.enable_cloisonne);

  const setPuzzleEnabled = useConverterStore((s) => s.setPuzzleEnabled);
  const setEnableRelief = useConverterStore((s) => s.setEnableRelief);
  const setEnableCloisonne = useConverterStore((s) => s.setEnableCloisonne);

  const activeWorkingFile = useMemo(() => {
    if (!activeObject) return null;
    try {
      return workspace.assets.get(activeObject.workingImage.assetId);
    } catch {
      return null;
    }
  }, [activeObject, workspace.assets]);
  const fallbackAssetUrl = useAssetUrl(
    previewImageUrl || imagePreviewUrl ? null : activeWorkingFile,
  );
  const resolvedPreviewUrl = previewImageUrl ?? imagePreviewUrl ?? fallbackAssetUrl;

  const [applying, setApplying] = useState(false);
  const [switchingObject, setSwitchingObject] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);

  const hydratingRef = useRef(false);

  // Sync/initialize draft entry whenever project, active object, or active tool changes.
  useEffect(() => {
    const storeState = useConverterStore.getState();
    const draftStore = useCreativeDraftStore.getState();
    const existing = draftStore.entries[currentKey];
    const confirmedFromObject = readConfirmedSnapshotFromObject(
      activeTool,
      activeObject,
      storeState,
      workspace.assets,
    );

    if (existing) {
      if (existing.dirty) {
        hydratingRef.current = true;
        try {
          writeToolSnapshotToConverter(activeTool, existing.draft);
        } finally {
          hydratingRef.current = false;
        }
      } else if (!snapshotsEqual(activeTool, confirmedFromObject, existing.confirmed)) {
        draftStore.setEntry(currentKey, {
          tool: activeTool,
          draft: confirmedFromObject,
          confirmed: confirmedFromObject,
          dirty: false,
          updatedAt: Date.now(),
        });
      }
      return;
    }

    const currentSnapshot = readToolSnapshotFromConverter(activeTool, storeState);
    const hasObjectBaseline = Boolean(activeObject?.converterSettings?.features);
    const confirmed = hasObjectBaseline ? confirmedFromObject : currentSnapshot;
    const dirty = hasObjectBaseline
      ? !snapshotsEqual(activeTool, currentSnapshot, confirmed)
      : false;
    draftStore.setEntry(currentKey, {
      tool: activeTool,
      draft: currentSnapshot,
      confirmed,
      dirty,
      updatedAt: Date.now(),
    });
  }, [activeObject, activeTool, currentKey, workspace.assets]);

  // Mirror converter store mutations for the active tool into the draft store.
  useEffect(() => {
    const unsubscribe = useConverterStore.subscribe((state) => {
      if (hydratingRef.current || workspace.bridge.isBusy) return;
      const snapshot = readToolSnapshotFromConverter(activeTool, state);
      useCreativeDraftStore.getState().updateDraft(currentKey, activeTool, snapshot);
    });
    return unsubscribe;
  }, [activeTool, currentKey, workspace.bridge]);

  const flushCurrentSnapshotToDraft = useCallback(() => {
    const snapshot = readToolSnapshotFromConverter(
      activeTool,
      useConverterStore.getState(),
    );
    useCreativeDraftStore.getState().updateDraft(currentKey, activeTool, snapshot);
  }, [activeTool, currentKey]);

  const handleSelectTool = useCallback(
    (nextTool: CreativeToolId) => {
      if (nextTool === activeTool) return;
      flushCurrentSnapshotToDraft();
      setActionError(null);
      setActionStatus(null);
      setFallbackTool(nextTool);
      onSelectTool?.(nextTool);
    },
    [activeTool, flushCurrentSnapshotToDraft, onSelectTool],
  );

  const handleObjectSwitch = useCallback(
    async (nextObjectId: string) => {
      if (!nextObjectId || nextObjectId === effectiveObjectId) return;
      setActionError(null);
      setActionStatus(null);
      flushCurrentSnapshotToDraft();

      const previousEntry = useCreativeDraftStore.getState().entries[currentKey];
      setSwitchingObject(true);
      hydratingRef.current = true;
      try {
        if (previousEntry?.dirty) {
          // Temporarily restore confirmed values so workspace.activate's flush does not commit an unapplied draft.
          writeToolSnapshotToConverter(activeTool, previousEntry.confirmed);
        }
        const ok = await workspace.activate(nextObjectId);
        if (ok === false) {
          if (previousEntry?.dirty) {
            writeToolSnapshotToConverter(activeTool, previousEntry.draft);
          }
          const uiErr = workspace.ui.getState().error;
          setActionError(
            uiErr ?? label("切换对象失败，已保留当前草稿。", "Failed to switch object; draft preserved."),
          );
        }
      } catch (err) {
        if (previousEntry?.dirty) {
          writeToolSnapshotToConverter(activeTool, previousEntry.draft);
        }
        setActionError(
          err instanceof Error
            ? err.message
            : label("切换对象失败，已保留当前草稿。", "Failed to switch object; draft preserved."),
        );
      } finally {
        hydratingRef.current = false;
        setSwitchingObject(false);
      }
    },
    [activeTool, currentKey, effectiveObjectId, flushCurrentSnapshotToDraft, label, workspace],
  );

  const handleResetDraft = useCallback(() => {
    const entry = useCreativeDraftStore.getState().entries[currentKey];
    if (entry) {
      hydratingRef.current = true;
      try {
        writeToolSnapshotToConverter(activeTool, entry.confirmed);
      } finally {
        hydratingRef.current = false;
      }
      useCreativeDraftStore.getState().resetDraft(currentKey);
    }
    setActionError(null);
    setActionStatus(label("已重置当前草稿", "Draft reset to confirmed state"));
  }, [activeTool, currentKey, label]);

  const handleApplyDraft = useCallback(async () => {
    setActionError(null);
    setActionStatus(null);
    setApplying(true);
    try {
      const entry = useCreativeDraftStore.getState().entries[currentKey];
      if (entry) {
        hydratingRef.current = true;
        try {
          writeToolSnapshotToConverter(activeTool, entry.draft);
        } finally {
          hydratingRef.current = false;
        }
      }
      await workspace.bridge.flush();
      const applied = readToolSnapshotFromConverter(
        activeTool,
        useConverterStore.getState(),
      );
      useCreativeDraftStore.getState().markApplied(currentKey, applied);
      setActionStatus(label("已应用到当前对象", "Applied to current object"));
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : label("应用失败，请检查当前对象状态。", "Failed to apply changes."),
      );
    } finally {
      setApplying(false);
    }
  }, [activeTool, currentKey, label, workspace]);

  const handleBack = useCallback(() => {
    flushCurrentSnapshotToDraft();
    onBack();
  }, [flushCurrentSnapshotToDraft, onBack]);

  const toolTitle = useCallback(
    (id: CreativeToolId) => {
      if (id === "puzzle") return label("拼图定制", "Puzzle Customization");
      if (id === "relief") return label("浮雕定制", "Relief Customization");
      return label("掐丝珐琅定制", "Cloisonné Customization");
    },
    [label],
  );

  const isUnsupportedVectorRelief =
    modelingMode === ModelingMode.VECTOR &&
    (colorMode === ColorMode.FIVE_COLOR_EXT ||
      structureMode !== StructureMode.SINGLE_SIDED);
  const isVectorMode = modelingMode === ModelingMode.VECTOR;

  const effectEnabled =
    activeTool === "puzzle"
      ? puzzleEnabled
      : activeTool === "relief"
        ? enableRelief
        : enableCloisonne;

  const effectToggleDisabled =
    activeTool === "puzzle"
      ? batchMode
      : activeTool === "relief"
        ? isUnsupportedVectorRelief
        : isVectorMode;

  const handleEffectToggle = useCallback(
    (checked: boolean) => {
      if (activeTool === "puzzle") setPuzzleEnabled(checked);
      else if (activeTool === "relief") setEnableRelief(checked);
      else setEnableCloisonne(checked);
    },
    [activeTool, setEnableCloisonne, setEnableRelief, setPuzzleEnabled],
  );

  const busy = workspaceBusy || applying || switchingObject;
  const activeObjectDisplayName =
    activeObject?.name ?? imageFile?.name ?? label("当前工作图", "Current artwork");

  return (
    <div
      className="studio-workspace"
      data-testid="creative-custom-page"
      data-creative-tool={activeTool}
    >
      {/* 顶部工具栏 */}
      <header
        className="studio-project-toolbar flex-wrap"
        role="toolbar"
        aria-label={toolTitle(activeTool)}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-sm font-semibold">
            {toolTitle(activeTool)}
          </h1>
          {isDirty ? (
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-medium"
              style={{
                background: "var(--studio-selected)",
                color: "var(--studio-text)",
              }}
              data-testid="creative-draft-dirty-badge"
            >
              {label("未应用草稿", "Draft")}
            </span>
          ) : null}
        </div>

        {/* 工具快速切换按钮组 */}
        <div
          className="studio-view-switch"
          role="group"
          aria-label={label("切换创意工具", "Switch creative tool")}
        >
          {TOOL_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              className="ghost-control"
              aria-pressed={activeTool === id}
              disabled={busy}
              onClick={() => handleSelectTool(id)}
            >
              {toolTitle(id)}
            </button>
          ))}
        </div>

        {/* 目标对象选择器 */}
        <div className="flex min-w-0 items-center gap-2">
          <label
            htmlFor="creative-target-object-select"
            className="shrink-0 text-xs font-medium"
            style={{ color: "var(--studio-muted)" }}
          >
            {label("目标对象", "Target object")}
          </label>
          <select
            id="creative-target-object-select"
            aria-label={label("目标对象", "Target object")}
            value={activeObject?.id ?? ""}
            disabled={busy || objects.length === 0}
            onChange={(event) => void handleObjectSwitch(event.target.value)}
            className="min-h-8 max-w-[200px] rounded-lg border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            style={{
              borderColor: "var(--studio-line)",
              background: "var(--studio-surface)",
              color: "var(--studio-text)",
            }}
          >
            {objects.length > 0 ? (
              objects.map((obj) => (
                <option key={obj.id} value={obj.id}>
                  {obj.name}
                </option>
              ))
            ) : (
              <option value="">{activeObjectDisplayName}</option>
            )}
          </select>
        </div>

        {/* 固定可达操作按钮 */}
        <div className="studio-history-actions">
          <Button
            size="sm"
            label={label("重置当前草稿", "Reset draft")}
            leadingIcon={<ArrowPathIcon className="size-3.5" />}
            disabled={busy || !isDirty}
            onClick={handleResetDraft}
          />
          <Button
            size="sm"
            variant="primary"
            label={label("应用到当前对象", "Apply to object")}
            leadingIcon={<CheckIcon className="size-3.5" />}
            disabled={busy}
            loading={applying}
            onClick={() => void handleApplyDraft()}
          />
          <Button
            size="sm"
            label={label("返回工作台", "Back to workbench")}
            leadingIcon={<ArrowLeftIcon className="size-3.5" />}
            disabled={applying || switchingObject}
            onClick={handleBack}
          />
        </div>
      </header>

      {/* 主体：中央专属预览区 + 右侧独立滚动参数区 */}
      <div
        className="grid min-h-0 min-w-0 flex-1 overflow-hidden"
        style={{
          gridTemplateColumns: "minmax(0, 1fr) clamp(300px, 28vw, 380px)",
          gridTemplateRows: "minmax(0, 1fr)",
        }}
      >
        {/* 中央专属预览区 */}
        <section
          className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          style={{ background: "var(--studio-canvas)" }}
          aria-label={label("专属预览区", "Dedicated preview")}
        >
          <div
            className="flex flex-none items-center justify-between border-b px-4 py-2 text-xs"
            style={{
              borderColor: "var(--studio-line)",
              color: "var(--studio-muted)",
            }}
          >
            <span className="truncate font-medium" style={{ color: "var(--studio-text)" }}>
              {activeObjectDisplayName}
            </span>
            <span className="font-mono tabular-nums">
              {`${(activeObject?.transform.widthMm ?? targetWidthMm).toFixed(1)} × ${(activeObject?.transform.heightMm ?? targetHeightMm).toFixed(1)} mm`}
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-4">
            {activeTool === "puzzle" ? (
              <PuzzlePreviewPanel
                previewUrl={resolvedPreviewUrl}
                objectWidthMm={activeObject?.transform.widthMm ?? targetWidthMm}
                objectHeightMm={activeObject?.transform.heightMm ?? targetHeightMm}
                label={label}
              />
            ) : activeTool === "relief" ? (
              <ReliefPreviewPanel previewUrl={resolvedPreviewUrl} label={label} />
            ) : (
              <CloisonnePreviewPanel previewUrl={resolvedPreviewUrl} label={label} />
            )}
          </div>
        </section>

        {/* 右侧专属参数区（独立内部滚动） */}
        <aside
          className="flex min-h-0 min-w-0 flex-col overflow-hidden border-l"
          style={{
            borderColor: "var(--studio-line)",
            background: "var(--studio-panel)",
          }}
          aria-label={label("专属参数区", "Dedicated parameters")}
          data-testid="creative-parameters-panel"
        >
          <div
            className="flex flex-none items-center justify-between gap-2 border-b px-3 py-2.5"
            style={{ borderColor: "var(--studio-line)" }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <strong className="truncate text-sm">
                {label("启用此效果", "Enable this effect")}
              </strong>
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                style={{
                  background: effectEnabled ? "var(--studio-selected)" : "var(--studio-surface)",
                  color: "var(--studio-text)",
                }}
                data-testid="creative-effect-status"
              >
                {effectEnabled ? label("已启用", "Enabled") : label("未启用", "Disabled")}
              </span>
            </div>
            <Switch
              checked={effectEnabled}
              onChange={handleEffectToggle}
              disabled={effectToggleDisabled || busy}
              ariaLabel={label("启用此效果", "Enable this effect")}
            />
          </div>

          <div
            className="min-h-0 flex-1 overflow-auto overscroll-contain p-3"
            data-testid="creative-parameters-scroll"
          >
            {activeTool === "puzzle" ? <PuzzleSettings /> : null}
            {activeTool === "relief" ? <ReliefSettings /> : null}
            {activeTool === "cloisonne" ? <CloisonneSettings /> : null}
          </div>
        </aside>
      </div>

      {/* 底部状态栏 */}
      <footer className="studio-statusbar">
        <span className="truncate font-medium">{activeObjectDisplayName}</span>
        <div className="studio-operation-status" aria-live="polite">
          {actionError ? (
            <span role="alert">{actionError}</span>
          ) : actionStatus ? (
            <span role="status">{actionStatus}</span>
          ) : isDirty ? (
            <span>
              {label(
                "当前参数为草稿，返回或切对象不会丢失；点击“应用到当前对象”写入对象历史。",
                "Changes are kept as a draft; click Apply to commit to object history.",
              )}
            </span>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
