import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/context";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import { applyProjectCommand, createProject } from "../project/document";
import { ProjectAssets } from "../project/importFiles";
import { buildLargeFormatTilingCommand } from "../project/largeFormatTiling";
import { createProjectStore } from "../project/store";
import type { ObjectDocument, PlatePlan, SourceAsset } from "../project/types";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import type { ConverterRecipe } from "../recipe/types";
import { DEFAULT_STATE } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import {
  buildCreativeDraftKey,
  hydrateCreativeDraftsFromDocument,
  serializeObjectCreativeDrafts,
  useCreativeDraftStore,
  type PuzzleDraftSnapshot,
  type ReliefDraftSnapshot,
} from "../studio/creativeDraftStore";
import ModelTextureConversionPanel from "../studio/ModelTextureConversionPanel";

const mockSplitSvgTiles = vi.fn();
const mockGetPrinters = vi.fn();
const mockGetSlicers = vi.fn();
const mockListGradientCardMaterials = vi.fn();

vi.mock("../api/converter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/converter")>();
  return {
    ...actual,
    splitSvgTiles: (...args: unknown[]) => mockSplitSvgTiles(...args),
  };
});

vi.mock("../api/system", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/system")>();
  return {
    ...actual,
    getPrinters: (...args: unknown[]) => mockGetPrinters(...args),
    getSlicers: (...args: unknown[]) => mockGetSlicers(...args),
  };
});

vi.mock("../api/extractor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/extractor")>();
  return {
    ...actual,
    listGradientCardMaterials: (...args: unknown[]) => mockListGradientCardMaterials(...args),
  };
});

function makeDefaultPlate(): PlatePlan {
  return {
    widthMm: 256,
    heightMm: 256,
    materialSlots: [],
    recipeLibraryVersion: null,
    zBoundariesUm: [],
    stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null },
  };
}

function makeObjectAndSource(
  id: string,
  name: string,
  assetId: string,
  byteLength: number,
  widthMm: number,
  heightMm: number,
  sourceKind: "svg" | "raster" = "raster",
): { object: ObjectDocument; source: SourceAsset } {
  const source: SourceAsset = {
    id: assetId,
    sha256: assetId,
    filename: `${name}.${sourceKind === "svg" ? "svg" : "png"}`,
    mimeType: sourceKind === "svg" ? "image/svg+xml" : "image/png",
    byteLength,
    kind: sourceKind,
    width: widthMm,
    height: heightMm,
  };
  const object: ObjectDocument = {
    id,
    sourceId: assetId,
    name,
    placement: "plate",
    workingImage: { assetId, revision: 0 },
    transform: {
      xMm: 10,
      yMm: 10,
      widthMm,
      heightMm,
      rotationDeg: 0,
      lockAspectRatio: true,
    },
    outline: {
      enabled: false,
      widthMm: 2,
    },
    editorCheckpointAssetId: null,
    colorEdits: [],
    toolDrafts: {},
  };
  return { object, source };
}

function makeBaseRecipe(): ConverterRecipe {
  const base = exportConverterRecipe(
    {
      ...DEFAULT_STATE,
      source_version: "material",
      selectedMaterialDirNames: ["mat-a"],
    },
    {
      ...DEFAULT_SETTINGS,
      printerModel: "bambu-h2d",
      slicerSoftware: "BambuStudio",
      nozzleSize: "0.4",
      deviceProfileId: "bambu_h2d_04",
      buildPlateId: "textured_pei",
    },
  );
  return {
    ...base,
    device: {
      ...base.device,
      printer_id: "bambu-h2d",
      slicer: "BambuStudio",
      nozzle_size: "0.4",
      device_profile_id: "bambu_h2d_04",
      build_plate_id: "textured_pei",
    },
  };
}

describe("Step 3 P11 core invariants (A10 / A16 / A19)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCreativeDraftStore.setState({ entries: {} });
    mockGetPrinters.mockResolvedValue([
      {
        id: "bambu-h2d",
        display_name: "Bambu Lab H2D",
        brand: "Bambu Lab",
        bed_width: 325,
        bed_depth: 320,
        bed_height: 325,
        supported_nozzle_sizes: ["0.2", "0.4"],
        supported_slicers: ["BambuStudio", "OrcaSlicer"],
        device_profiles: [
          {
            device_profile_id: "bambu_h2d_04",
            slicer_id: "BambuStudio",
            nozzle_size: "0.4",
            source_profile_name: "H2D 0.4",
            revision: "1",
            supported: true,
            default_build_plate_id: "textured_pei",
          },
        ],
      },
      {
        id: "bambu-a1",
        display_name: "Bambu Lab A1",
        brand: "Bambu Lab",
        bed_width: 256,
        bed_depth: 256,
        bed_height: 256,
        supported_nozzle_sizes: ["0.2", "0.4"],
        supported_slicers: ["BambuStudio", "OrcaSlicer"],
        device_profiles: [
          {
            device_profile_id: "bambu_a1_02",
            slicer_id: "OrcaSlicer",
            nozzle_size: "0.2",
            source_profile_name: "A1 0.2",
            revision: "1",
            supported: true,
            default_build_plate_id: "cool_plate",
          },
        ],
      },
    ]);
    mockGetSlicers.mockResolvedValue([
      { id: "BambuStudio", display_name: "Bambu Studio" },
      { id: "OrcaSlicer", display_name: "OrcaSlicer" },
    ]);
    mockListGradientCardMaterials.mockResolvedValue({ materials: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it("A16: persists unapplied puzzle & relief drafts (including heightmap asset) across .samina.json archive round-trip", async () => {
    const assets = new ProjectAssets();
    const imgFile = new File([new Uint8Array([137, 80, 78, 71])], "art.png", { type: "image/png" });
    const imgAssetId = await assets.add(imgFile);
    const heightmapFile = new File([new Uint8Array([1, 2, 3, 4, 5])], "relief-hm.png", {
      type: "image/png",
    });

    const { object: obj, source } = makeObjectAndSource(
      "obj-creative-1",
      "Creative Art",
      imgAssetId,
      imgFile.size,
      80,
      60,
      "raster",
    );
    let doc = createProject("proj-a16", "Creative Project", makeDefaultPlate());
    doc = applyProjectCommand(doc, { type: "import", sources: [source], objects: [obj] });

    const puzzleKey = buildCreativeDraftKey(doc.id, obj.id, "puzzle");
    const reliefKey = buildCreativeDraftKey(doc.id, obj.id, "relief");
    useCreativeDraftStore.getState().setEntry(puzzleKey, {
      tool: "puzzle",
      confirmed: {
        puzzleEnabled: false,
        puzzleStyle: "regular",
        puzzleSizingMode: "piece_size",
        pieceWidthMm: 22,
        pieceHeightMm: 22,
        puzzleRows: 3,
        puzzleCols: 3,
        targetPieceCount: 9,
        connectorStyle: "classic",
        labelsEnabled: false,
        engraveBackLabels: false,
        irregularityStrength: 0.35,
        minNeckWidthMm: 4.5,
      },
      draft: {
        puzzleEnabled: true,
        puzzleStyle: "irregular",
        puzzleSizingMode: "grid",
        pieceWidthMm: 22,
        pieceHeightMm: 22,
        puzzleRows: 4,
        puzzleCols: 5,
        targetPieceCount: 20,
        connectorStyle: "classic",
        labelsEnabled: true,
        engraveBackLabels: true,
        irregularityStrength: 0.5,
        minNeckWidthMm: 5.0,
      },
      dirty: true,
      updatedAt: 1000,
    });
    useCreativeDraftStore.getState().setEntry(reliefKey, {
      tool: "relief",
      confirmed: {
        enable_relief: false,
        autoHeightMode: "use-heightmap",
        color_height_map: {},
        heightmap_max_height: 5.0,
        heightmapFile: null,
        heightmapThumbnailUrl: null,
      },
      draft: {
        enable_relief: true,
        autoHeightMode: "use-heightmap",
        color_height_map: { "#112233": 2.4 },
        heightmap_max_height: 6.5,
        heightmapFile,
        heightmapThumbnailUrl: null,
      },
      dirty: true,
      updatedAt: 1001,
    });

    const serialized = await serializeObjectCreativeDrafts(doc.id, obj.id, assets);
    expect(serialized).not.toBeNull();

    const docWithDrafts = {
      ...doc,
      objects: [{ ...obj, toolDrafts: { creativeDrafts: serialized! } }],
    };

    const archiveBlob = await encodeProjectArchive(docWithDrafts, assets);
    const archiveFile = new File([archiveBlob], "creative.samina.json", {
      type: "application/json",
    });

    // Cold reopen in clean memory store
    useCreativeDraftStore.setState({ entries: {} });
    const decoded = await decodeProjectArchive(archiveFile);
    await hydrateCreativeDraftsFromDocument(decoded.document, decoded.assets);

    const restoredPuzzle = useCreativeDraftStore.getState().entries[puzzleKey];
    expect(restoredPuzzle?.tool).toBe("puzzle");
    if (restoredPuzzle?.tool === "puzzle") {
      const pDraft = restoredPuzzle.draft as PuzzleDraftSnapshot;
      expect(pDraft.puzzleEnabled).toBe(true);
      expect(pDraft.puzzleRows).toBe(4);
      expect(pDraft.puzzleCols).toBe(5);
      expect(pDraft.labelsEnabled).toBe(true);
    }

    const restoredRelief = useCreativeDraftStore.getState().entries[reliefKey];
    expect(restoredRelief?.tool).toBe("relief");
    if (restoredRelief?.tool === "relief") {
      const rDraft = restoredRelief.draft as ReliefDraftSnapshot;
      expect(rDraft.enable_relief).toBe(true);
      expect(rDraft.heightmap_max_height).toBe(6.5);
      expect(rDraft.heightmapFile).not.toBeNull();
      expect(rDraft.heightmapFile?.size).toBe(5);
    }
  });

  it("A10: native SVG large-format tiling creates undoable pending tiles without mutating source object", async () => {
    const assets = new ProjectAssets();
    const svgText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#ff0000"/></svg>`;
    const svgFile = new File([svgText], "poster.svg", { type: "image/svg+xml" });
    const svgAssetId = await assets.add(svgFile);

    mockSplitSvgTiles.mockResolvedValue({
      grid_rows: 1,
      grid_cols: 2,
      total_width_mm: 300,
      total_height_mm: 150,
      tiles: [
        {
          row: 0,
          col: 0,
          label: "R1C1",
          filename: "poster_R1C1.svg",
          x0_mm: 0,
          y0_mm: 0,
          width_mm: 150,
          height_mm: 150,
          svg_text: `<svg xmlns="http://www.w3.org/2000/svg" width="150mm" height="150mm" viewBox="0 0 150 150"><path d="M0 0H150V150H0Z" fill="#ff0000" fill-rule="evenodd"/></svg>`,
        },
        {
          row: 0,
          col: 1,
          label: "R1C2",
          filename: "poster_R1C2.svg",
          x0_mm: 150,
          y0_mm: 0,
          width_mm: 150,
          height_mm: 150,
          svg_text: `<svg xmlns="http://www.w3.org/2000/svg" width="150mm" height="150mm" viewBox="0 0 150 150"><path d="M0 0H150V150H0Z" fill="#ff0000" fill-rule="evenodd"/></svg>`,
        },
      ],
    });

    const { object: sourceObj, source: svgSource } = makeObjectAndSource(
      "obj-svg-big",
      "Big Poster",
      svgAssetId,
      svgFile.size,
      300,
      150,
      "svg",
    );
    let doc = createProject("proj-a10", "Tiling", makeDefaultPlate());
    doc = applyProjectCommand(doc, { type: "import", sources: [svgSource], objects: [sourceObj] });
    const store = createProjectStore(doc);

    const result = await buildLargeFormatTilingCommand(sourceObj, doc.plate, assets, {
      tileWidthMm: 150,
      tileHeightMm: 150,
      totalWidthMm: 300,
      totalHeightMm: 150,
    });

    expect(result.domain).toBe("native-svg");
    expect(result.tileObjectIds).toHaveLength(2);
    expect(mockSplitSvgTiles).toHaveBeenCalledTimes(1);

    store.getState().execute(result.command);
    const afterObjects = store.getState().document.objects;
    expect(afterObjects).toHaveLength(3);
    // Source object stays untouched
    expect(afterObjects[0].id).toBe("obj-svg-big");
    expect(afterObjects[0].placement).toBe("plate");
    // Generated tiles are pending and carry linked metadata
    expect(afterObjects[1].placement).toBe("pending");
    expect(afterObjects[2].placement).toBe("pending");
    expect(afterObjects[1].toolDrafts?.largeFormatTile).toMatchObject({
      sourceObjectId: "obj-svg-big",
      row: 0,
      col: 0,
      domain: "native-svg",
    });

    // Undo restores exact single source object in one step
    store.getState().undo();
    expect(store.getState().document.objects).toHaveLength(1);
    expect(store.getState().document.objects[0].id).toBe("obj-svg-big");
  });

  it("A19: ModelTextureConversionPanel device selector updates recipe device independently without mutating global 2D settingsStore", async () => {
    useSettingsStore.setState({
      printerModel: "bambu-h2d",
      slicerSoftware: "BambuStudio",
      nozzleSize: "0.4",
    });

    let currentRecipe = makeBaseRecipe();
    const handleChange = vi.fn((next: ConverterRecipe) => {
      currentRecipe = next;
    });

    const { rerender } = render(
      <I18nProvider>
        <ModelTextureConversionPanel
          active={true}
          busy={false}
          recipe={currentRecipe}
          canConfigure={true}
          artworkIsSvg={false}
          catalog={null}
          catalogLoading={false}
          catalogFailed={false}
          onRetryCatalog={vi.fn()}
          onConfigure={vi.fn()}
          onChange={handleChange}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(mockGetPrinters).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(screen.getByTestId("model-texture-slicer-select"), {
      target: { value: "OrcaSlicer" },
    });
    expect(currentRecipe.device.slicer).toBe("OrcaSlicer");

    rerender(
      <I18nProvider>
        <ModelTextureConversionPanel
          active={true}
          busy={false}
          recipe={currentRecipe}
          canConfigure={true}
          artworkIsSvg={false}
          catalog={null}
          catalogLoading={false}
          catalogFailed={false}
          onRetryCatalog={vi.fn()}
          onConfigure={vi.fn()}
          onChange={handleChange}
        />
      </I18nProvider>,
    );

    fireEvent.change(screen.getByTestId("model-texture-nozzle-select"), {
      target: { value: "0.2" },
    });
    expect(currentRecipe.device.nozzle_size).toBe("0.2");

    rerender(
      <I18nProvider>
        <ModelTextureConversionPanel
          active={true}
          busy={false}
          recipe={currentRecipe}
          canConfigure={true}
          artworkIsSvg={false}
          catalog={null}
          catalogLoading={false}
          catalogFailed={false}
          onRetryCatalog={vi.fn()}
          onConfigure={vi.fn()}
          onChange={handleChange}
        />
      </I18nProvider>,
    );

    fireEvent.change(screen.getByTestId("model-texture-printer-select"), {
      target: { value: "bambu-a1" },
    });
    expect(currentRecipe.device.printer_id).toBe("bambu-a1");
    expect(currentRecipe.device.device_profile_id).toBe("bambu_a1_02");
    expect(currentRecipe.device.build_plate_id).toBe("cool_plate");

    // Global 2D workbench settingsStore must remain completely untouched
    expect(useSettingsStore.getState().slicerSoftware).toBe("BambuStudio");
    expect(useSettingsStore.getState().nozzleSize).toBe("0.4");
    expect(useSettingsStore.getState().printerModel).toBe("bambu-h2d");
    // getPrinters should NOT have been re-fetched on every recipe edit
    expect(mockGetPrinters).toHaveBeenCalledTimes(1);
  });
});
