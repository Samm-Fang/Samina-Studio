import { afterEach, describe, expect, it, vi } from "vitest";
import { createProject, applyProjectCommand } from "../project/document";
import { ProjectAssets } from "../project/importFiles";
import { createProjectStore, HISTORY_MAX_ASSET_BYTES, HISTORY_MAX_STEPS } from "../project/store";
import { createRecoveryStorage } from "../project/recovery";
import { importLuminaFileToSaminaProject } from "../project/luminaImport";
import {
  analyzeLuminaCompatExport,
  buildLuminaCompatExportArtifact,
} from "../project/luminaCompatExport";
import {
  LEGACY_LUMINA_SETTINGS_STORAGE_KEY,
  SAMINA_SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from "../stores/settingsStore";
import type { ObjectDocument, ProjectDocument } from "../project/types";

function makePngFile(name = "sample.png", payload = "PNGDATA"): File {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...Array.from(payload).map((c) => c.charCodeAt(0))]);
  return new File([bytes], name, { type: "image/png" });
}

async function makeTwoObjectSaminaProject(): Promise<{ document: ProjectDocument; assets: ProjectAssets }> {
  const assets = new ProjectAssets();
  const f1 = makePngFile("hero.png", "HERO_IMG_BYTES_1");
  const f2 = makePngFile("badge.png", "BADGE_IMG_BYTES_2");
  const h1 = await assets.add(f1);
  const h2 = await assets.add(f2);

  const baseConverterObject = {
    base: {
      modeling_mode: "high-fidelity",
      quantize_colors: 8,
      enable_cleanup: true,
      hue_enable: false,
      chroma_gate: 0,
    },
    geometry: {
      add_loop: false,
      loop_width: 4,
      loop_length: 8,
      loop_hole: 2.5,
      loop_angle: 0,
      loop_offset_x: 0,
      loop_offset_y: 0,
      loop_position_preset: "top-center",
    },
    features: {
      relief: { enable_relief: false, auto_height_mode: "darker-higher", color_height_map: {}, heightmap_max_height: 2 },
      cloisonne: { enable_cloisonne: false, wire_width_mm: 0.4, wire_height_mm: 0.4 },
      coating: { enable_coating: false, coating_height_mm: 0.08 },
      color_ops: { replacement_regions: [], free_color_set: [] },
      large_format: { large_format_enabled: false, tile_width_mm: 250, tile_height_mm: 250 },
      puzzle: {
        puzzle_enabled: false,
        puzzle_style: "regular",
        puzzle_sizing_mode: "piece_size",
        piece_width_mm: 25,
        piece_height_mm: 25,
        puzzle_rows: 4,
        puzzle_cols: 4,
        target_piece_count: 16,
        connector_style: "classic",
        labels_enabled: false,
        engrave_back_labels: false,
        irregularity_strength: 0.35,
        min_neck_width_mm: 4.5,
        puzzle_seed: 42,
      },
    },
    heightmapAssetId: null,
    workshopSource: null,
  } as NonNullable<ObjectDocument["converterSettings"]>;

  const plateSettings = {
    base: {
      lut: { name: "test.npy", color_mode: "4-Color (RYBW)" },
      color_mode: "4-Color (RYBW)",
    },
    geometry: {
      spacer_thick: 0.6,
      structure_mode: "Single-sided",
      separate_backing: false,
    },
    device: {
      printer_id: "bambu-h2d",
      slicer: "BambuStudio",
      nozzle_size: "0.4",
    },
  };

  let doc = createProject("proj-a14", "MultiObjectSamina", {
    widthMm: 256,
    heightMm: 256,
    materialSlots: [
      { id: "slot-0", directoryName: "white", profileId: "white", profileVersion: "v2-td" },
    ],
    recipeLibraryVersion: null,
    zBoundariesUm: [0, 80, 160, 240, 440, 640],
    stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: "builtin-process-precision-slow" },
    converterSettings: plateSettings,
  });

  doc = applyProjectCommand(doc, {
    type: "import",
    sources: [
      { id: "src-1", sha256: h1, filename: "hero.png", mimeType: "image/png", byteLength: f1.size, kind: "raster", width: 100, height: 100 },
      { id: "src-2", sha256: h2, filename: "badge.png", mimeType: "image/png", byteLength: f2.size, kind: "raster", width: 80, height: 80 },
    ],
    objects: [
      {
        id: "obj-1",
        sourceId: "src-1",
        name: "Hero",
        placement: "plate",
        transform: { xMm: 80, yMm: 100, widthMm: 50, heightMm: 50, rotationDeg: 25, lockAspectRatio: true },
        outline: { enabled: true, widthMm: 2 },
        workingImage: { assetId: h1, revision: 0 },
        colorEdits: [],
        toolDrafts: { puzzle: { rows: 3 } },
        editorCheckpointAssetId: null,
        converterSettings: structuredClone(baseConverterObject),
      },
      {
        id: "obj-2",
        sourceId: "src-2",
        name: "Badge",
        placement: "pending",
        transform: { xMm: 160, yMm: 100, widthMm: 40, heightMm: 40, rotationDeg: 0, lockAspectRatio: true },
        outline: { enabled: false, widthMm: 2 },
        workingImage: { assetId: h2, revision: 0 },
        colorEdits: [],
        toolDrafts: {},
        editorCheckpointAssetId: null,
        converterSettings: structuredClone(baseConverterObject),
      },
    ],
  });

  return { document: doc, assets };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("A14: Lumina bidirectional compatibility (import & lossy compat export)", () => {
  it("lists all 4 diff categories accurately and keeps original Samina project immutable", async () => {
    const { document, assets } = await makeTwoObjectSaminaProject();
    const beforeSnapshot = JSON.stringify(document);

    const manifestCurrent = analyzeLuminaCompatExport(document, assets, {
      target: "lumina-json-v5-current",
      selectedObjectId: "obj-1",
      activeProcessPresetId: "builtin-process-precision-slow",
      activeProcessOverridesCount: 1,
    });
    expect(manifestCurrent.canExport).toBe(true);
    expect(manifestCurrent.unexportable).toHaveLength(0);
    expect(manifestCurrent.lossless.length).toBeGreaterThan(0);
    expect(manifestCurrent.convertible.length).toBeGreaterThan(0);
    const dropCodes = manifestCurrent.mustDrop.map((d) => d.code);
    expect(dropCodes).toContain("other_objects_excluded");
    expect(dropCodes).toContain("locked_plate_z_plan");
    expect(dropCodes).toContain("pinned_material_calibration_versions");
    expect(dropCodes).toContain("samina_process_presets");
    expect(dropCodes).toContain("unapplied_tool_drafts");

    const artifact = await buildLuminaCompatExportArtifact(document, assets, {
      target: "lumina-json-v5-current",
      selectedObjectId: "obj-1",
      activeProcessPresetId: "builtin-process-precision-slow",
    });
    expect(artifact.filename).toBe("Hero.lumina.json");
    expect(artifact.purpose).toBe("project");
    expect(JSON.stringify(document)).toBe(beforeSnapshot);

    // Re-import the exported Lumina v5 JSON back into Samina without mutating the source file
    const luminaJsonText = await artifact.blob.text();
    const luminaFile = new File([luminaJsonText], artifact.filename, { type: "application/json" });
    const imported = await importLuminaFileToSaminaProject(luminaFile, [], {
      readDimensions: async () => ({ width: 100, height: 100 }),
    });
    expect(imported.document.objects).toHaveLength(1);
    expect(imported.document.objects[0].transform.widthMm).toBe(50);
    expect(imported.report.sourceFormat).toBe("lumina-json");
    expect(imported.report.sourceSchemaVersion).toBe(5);
    expect(imported.report.losslessFields).toContain("source_asset_bytes");
    expect(await luminaFile.text()).toBe(luminaJsonText);
  });

  it("exports multi-object per-object ZIP with valid PK zip signature and compat report", async () => {
    const { document, assets } = await makeTwoObjectSaminaProject();
    const artifact = await buildLuminaCompatExportArtifact(document, assets, {
      target: "lumina-json-v5-per-object-zip",
      selectedObjectId: "obj-1",
    });
    expect(artifact.purpose).toBe("compat-zip");
    expect(artifact.filename.endsWith("-lumina-compat.zip")).toBe(true);
    const bytes = new Uint8Array(await artifact.blob.arrayBuffer());
    expect(bytes[0]).toBe(0x50); // 'P'
    expect(bytes[1]).toBe(0x4b); // 'K'
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("Hero.lumina.json");
    expect(text).toContain("Badge.lumina.json");
    expect(text).toContain("compat_report.json");
  });

  it("rejects corrupted or unsupported future Lumina schema versions explicitly", async () => {
    const corruptFile = new File(["{not valid json"], "broken.lumina.json", { type: "application/json" });
    await expect(importLuminaFileToSaminaProject(corruptFile)).rejects.toThrow();

    const futureFile = new File(
      [JSON.stringify({ format: "lumina-recipe", schema_version: 99, recipe: {} })],
      "future.lumina.json",
      { type: "application/json" },
    );
    await expect(importLuminaFileToSaminaProject(futureFile)).rejects.toThrow(/version/i);
  });
});

describe("P12 §15.3–15.5: History 256 MiB budget, Samina namespace migration, and Electron disk recovery bridge", () => {
  it("enforces 100-step / 256 MiB history budget and tracks truncation count", () => {
    expect(HISTORY_MAX_STEPS).toBe(100);
    expect(HISTORY_MAX_ASSET_BYTES).toBe(256 * 1024 * 1024);

    const doc = createProject("p-hist", "Hist", {
      widthMm: 256,
      heightMm: 256,
      materialSlots: [],
      recipeLibraryVersion: null,
      zBoundariesUm: [],
      stackingDirection: "bottom-to-top",
      presets: { device: null, material: null, process: null },
    });
    const store = createProjectStore(doc);
    for (let i = 1; i <= 105; i += 1) {
      store.getState().execute({ type: "rename", name: `Hist-${i}` });
    }
    expect(store.getState().past).toHaveLength(100);
    expect(store.getState().historyTruncatedTotal).toBe(5);
  });

  it("migrates legacy lumina-settings into samina-settings without mutating legacy key", () => {
    const legacyRaw = JSON.stringify({
      state: {
        language: "en",
        theme: "dark",
        printerModel: "bambu-x1c",
        unknownLegacyField: 42,
      },
      version: 1,
    });
    localStorage.setItem(LEGACY_LUMINA_SETTINGS_STORAGE_KEY, legacyRaw);
    useSettingsStore.setState({ migratedFromLuminaAt: null, language: "zh", theme: "light" });

    expect(useSettingsStore.getState().hasLegacyLuminaSettings()).toBe(true);
    const report = useSettingsStore.getState().importLegacyLuminaSettings();
    expect(report.status).toBe("migrated");
    expect(report.legacyPreserved).toBe(true);
    expect(report.migratedFields).toContain("language");
    expect(report.migratedFields).toContain("theme");
    expect(report.unknownFields).toContain("unknownLegacyField");
    expect(useSettingsStore.getState().language).toBe("en");
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(localStorage.getItem(LEGACY_LUMINA_SETTINGS_STORAGE_KEY)).toBe(legacyRaw);
    expect(localStorage.getItem(SAMINA_SETTINGS_STORAGE_KEY)).toContain('"language":"en"');
  });

  it("uses Electron atomic disk recovery IPC when available", async () => {
    const writeProjectRecovery = vi.fn().mockResolvedValue({ status: "saved" });
    const readProjectRecovery = vi.fn().mockResolvedValue({
      status: "ok",
      checkpoints: [
        {
          slot: "latest",
          projectId: "p1",
          name: "Recovered",
          savedAt: "2026-11-27T01:00:00Z",
          bytes: new TextEncoder().encode('{"ok":true}'),
        },
      ],
      corruptSlots: [],
    });
    const clearProjectRecovery = vi.fn().mockResolvedValue({ status: "ok" });
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      writeProjectRecovery,
      readProjectRecovery,
      clearProjectRecovery,
    };

    try {
      const storage = createRecoveryStorage();
      await storage.write({
        projectId: "p1",
        name: "Recovered",
        savedAt: "2026-11-27T01:00:00Z",
        archive: new Blob(['{"ok":true}'], { type: "application/json" }),
      });
      expect(writeProjectRecovery).toHaveBeenCalledTimes(1);

      const list = await storage.read();
      expect(list).toHaveLength(1);
      expect(list[0].source).toBe("electron-disk");
      expect(list[0].name).toBe("Recovered");

      await storage.clear();
      expect(clearProjectRecovery).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });
});
