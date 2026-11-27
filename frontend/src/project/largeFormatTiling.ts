/**
 * Independent Large-Format Tiling Workflow (P11 / R18 / §7.3 / A10).
 *
 * - SVG objects are sliced strictly in native vector coordinate domain via
 *   `POST /api/convert/split-svg-tiles` (NEVER rasterized screenshot cropping!).
 * - Raster objects are sliced on exact pixel boundaries preserving full alpha.
 * - All generated tiles enter the project as linked `placement: "pending"`
 *   first-class `ObjectDocument`s in a single undoable transaction, leaving
 *   the source object completely untouched.
 */

import { splitSvgTiles } from "../api/converter";
import { isSvgImageFile } from "../utils/imageRotation";
import type { ProjectAssets } from "./importFiles";
import type { JsonValue, ObjectDocument, ProjectCommand, SourceAsset } from "./types";

export interface LargeFormatTileConfig {
  tileWidthMm: number;
  tileHeightMm: number;
  totalWidthMm?: number;
  totalHeightMm?: number;
}

export interface LargeFormatTileMetadata {
  sourceObjectId: string;
  sourceName: string;
  row: number;
  col: number;
  rows: number;
  cols: number;
  x0Mm: number;
  y0Mm: number;
  widthMm: number;
  heightMm: number;
  totalWidthMm: number;
  totalHeightMm: number;
  domain: "native-svg" | "raster-pixels";
}

export interface LargeFormatTilingResult {
  command: ProjectCommand;
  tileObjectIds: string[];
  gridCols: number;
  gridRows: number;
  domain: "native-svg" | "raster-pixels";
}

function resolveAxisCount(totalMm: number, tileMm: number): number {
  let count = Math.max(1, Math.ceil(totalMm / tileMm));
  if (count > 1 && (count - 1) * tileMm >= totalMm) {
    count -= 1;
  }
  return count;
}

async function sliceRasterImageIntoTiles(
  sourceFile: File,
  options: {
    sourceName: string;
    totalWidthMm: number;
    totalHeightMm: number;
    tileWidthMm: number;
    tileHeightMm: number;
  },
): Promise<{
  gridCols: number;
  gridRows: number;
  tiles: Array<{
    row: number;
    col: number;
    label: string;
    file: File;
    x0Mm: number;
    y0Mm: number;
    widthMm: number;
    heightMm: number;
    pixelWidth: number;
    pixelHeight: number;
  }>;
}> {
  const url = URL.createObjectURL(sourceFile);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Unable to decode raster image '${sourceFile.name}' for tiling.`));
      el.src = url;
    });
    const imgW = img.naturalWidth;
    const imgH = img.naturalHeight;
    if (imgW <= 0 || imgH <= 0) {
      throw new Error("Raster image has invalid dimensions for tiling.");
    }
    const cols = resolveAxisCount(options.totalWidthMm, options.tileWidthMm);
    const rows = resolveAxisCount(options.totalHeightMm, options.tileHeightMm);
    const tiles: Array<{
      row: number;
      col: number;
      label: string;
      file: File;
      x0Mm: number;
      y0Mm: number;
      widthMm: number;
      heightMm: number;
      pixelWidth: number;
      pixelHeight: number;
    }> = [];

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x0Mm = c * options.tileWidthMm;
        const y0Mm = r * options.tileHeightMm;
        const x1Mm = Math.min(x0Mm + options.tileWidthMm, options.totalWidthMm);
        const y1Mm = Math.min(y0Mm + options.tileHeightMm, options.totalHeightMm);
        const wMm = x1Mm - x0Mm;
        const hMm = y1Mm - y0Mm;

        // Map bottom-left mm coordinates to top-left canvas pixel coordinates
        const px0 = Math.round((x0Mm / options.totalWidthMm) * imgW);
        const px1 = Math.max(px0 + 1, Math.round((x1Mm / options.totalWidthMm) * imgW));
        const pyTop = Math.round(((options.totalHeightMm - y1Mm) / options.totalHeightMm) * imgH);
        const pyBottom = Math.max(pyTop + 1, Math.round(((options.totalHeightMm - y0Mm) / options.totalHeightMm) * imgH));
        const cropW = Math.min(imgW - px0, px1 - px0);
        const cropH = Math.min(imgH - pyTop, pyBottom - pyTop);
        if (cropW <= 0 || cropH <= 0) continue;

        const canvas = document.createElement("canvas");
        canvas.width = cropW;
        canvas.height = cropH;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas 2D context unavailable for raster tiling.");
        ctx.clearRect(0, 0, cropW, cropH);
        ctx.drawImage(img, px0, pyTop, cropW, cropH, 0, 0, cropW, cropH);

        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Failed to encode raster tile PNG."))), "image/png");
        });
        const label = `R${r + 1}C${c + 1}`;
        const file = new File([blob], `${options.sourceName}_${label}.png`, { type: "image/png" });
        tiles.push({
          row: r + 1,
          col: c + 1,
          label,
          file,
          x0Mm,
          y0Mm,
          widthMm: wMm,
          heightMm: hMm,
          pixelWidth: cropW,
          pixelHeight: cropH,
        });
      }
    }
    return { gridCols: cols, gridRows: rows, tiles };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function buildChildConverterSettings(source: ObjectDocument): ObjectDocument["converterSettings"] {
  if (!source.converterSettings) return undefined;
  const cloned = structuredClone(source.converterSettings);
  if (cloned.features?.large_format) {
    cloned.features.large_format = {
      ...cloned.features.large_format,
      large_format_enabled: false,
    };
  }
  return cloned;
}

export async function buildLargeFormatTilingCommand(
  sourceObject: ObjectDocument,
  plate: { widthMm: number; heightMm: number },
  assets: ProjectAssets,
  config: LargeFormatTileConfig,
): Promise<LargeFormatTilingResult> {
  const tileWidthMm = Number(config.tileWidthMm);
  const tileHeightMm = Number(config.tileHeightMm);
  const totalWidthMm = Number(config.totalWidthMm ?? sourceObject.transform.widthMm);
  const totalHeightMm = Number(config.totalHeightMm ?? sourceObject.transform.heightMm);

  if (!Number.isFinite(tileWidthMm) || tileWidthMm < 10 || !Number.isFinite(tileHeightMm) || tileHeightMm < 10) {
    throw new Error("Tile width and height must be finite values >= 10 mm.");
  }
  if (!Number.isFinite(totalWidthMm) || totalWidthMm <= 0 || !Number.isFinite(totalHeightMm) || totalHeightMm <= 0) {
    throw new Error("Total tiled dimensions must be positive and finite.");
  }

  const workingFile = assets.get(sourceObject.workingImage.assetId);
  const isSvg = isSvgImageFile(workingFile);
  const newSources: SourceAsset[] = [];
  const newObjects: ObjectDocument[] = [];

  if (isSvg) {
    const response = await splitSvgTiles(workingFile, {
      totalWidthMm,
      totalHeightMm,
      tileWidthMm,
      tileHeightMm,
    });
    for (const tile of response.tiles) {
      const tileFile = new File([tile.svg_text], tile.filename, { type: "image/svg+xml" });
      const sha256 = await assets.add(tileFile);
      const sourceId = crypto.randomUUID();
      const objectId = crypto.randomUUID();

      newSources.push({
        id: sourceId,
        sha256,
        filename: tile.filename,
        mimeType: "image/svg+xml",
        byteLength: tileFile.size,
        kind: "svg",
        width: tile.width_mm,
        height: tile.height_mm,
        viewport: { x: 0, y: 0, width: tile.width_mm, height: tile.height_mm },
      });

      const meta: LargeFormatTileMetadata = {
        sourceObjectId: sourceObject.id,
        sourceName: sourceObject.name,
        row: tile.row,
        col: tile.col,
        rows: response.grid_rows,
        cols: response.grid_cols,
        x0Mm: tile.x0_mm,
        y0Mm: tile.y0_mm,
        widthMm: tile.width_mm,
        heightMm: tile.height_mm,
        totalWidthMm: response.total_width_mm,
        totalHeightMm: response.total_height_mm,
        domain: "native-svg",
      };

      newObjects.push({
        id: objectId,
        sourceId,
        name: `${sourceObject.name} (${tile.label})`,
        placement: "pending",
        transform: {
          xMm: plate.widthMm / 2,
          yMm: plate.heightMm / 2,
          widthMm: tile.width_mm,
          heightMm: tile.height_mm,
          rotationDeg: 0,
          lockAspectRatio: true,
        },
        outline: { ...sourceObject.outline },
        workingImage: { assetId: sha256, revision: 0 },
        colorEdits: [],
        toolDrafts: {
          largeFormatTile: meta as unknown as JsonValue,
        },
        editorCheckpointAssetId: null,
        converterSettings: buildChildConverterSettings(sourceObject),
      });
    }
    return {
      command: { type: "import", sources: newSources, objects: newObjects },
      tileObjectIds: newObjects.map((o) => o.id),
      gridCols: response.grid_cols,
      gridRows: response.grid_rows,
      domain: "native-svg",
    };
  }

  const sliced = await sliceRasterImageIntoTiles(workingFile, {
    sourceName: sourceObject.name,
    totalWidthMm,
    totalHeightMm,
    tileWidthMm,
    tileHeightMm,
  });
  for (const tile of sliced.tiles) {
    const sha256 = await assets.add(tile.file);
    const sourceId = crypto.randomUUID();
    const objectId = crypto.randomUUID();

    newSources.push({
      id: sourceId,
      sha256,
      filename: tile.file.name,
      mimeType: "image/png",
      byteLength: tile.file.size,
      kind: "raster",
      width: tile.pixelWidth,
      height: tile.pixelHeight,
    });

    const meta: LargeFormatTileMetadata = {
      sourceObjectId: sourceObject.id,
      sourceName: sourceObject.name,
      row: tile.row,
      col: tile.col,
      rows: sliced.gridRows,
      cols: sliced.gridCols,
      x0Mm: tile.x0Mm,
      y0Mm: tile.y0Mm,
      widthMm: tile.widthMm,
      heightMm: tile.heightMm,
      totalWidthMm,
      totalHeightMm,
      domain: "raster-pixels",
    };

    newObjects.push({
      id: objectId,
      sourceId,
      name: `${sourceObject.name} (${tile.label})`,
      placement: "pending",
      transform: {
        xMm: plate.widthMm / 2,
        yMm: plate.heightMm / 2,
        widthMm: tile.widthMm,
        heightMm: tile.heightMm,
        rotationDeg: 0,
        lockAspectRatio: true,
      },
      outline: { ...sourceObject.outline },
      workingImage: { assetId: sha256, revision: 0 },
      colorEdits: [],
      toolDrafts: {
        largeFormatTile: meta as unknown as JsonValue,
      },
      editorCheckpointAssetId: null,
      converterSettings: buildChildConverterSettings(sourceObject),
    });
  }

  return {
    command: { type: "import", sources: newSources, objects: newObjects },
    tileObjectIds: newObjects.map((o) => o.id),
    gridCols: sliced.gridCols,
    gridRows: sliced.gridRows,
    domain: "raster-pixels",
  };
}
