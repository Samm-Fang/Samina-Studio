import { describe, expect, it } from "vitest";
import { encodeProjectArchive, decodeProjectArchive } from "../project/archive";
import { applyProjectCommand, createProject } from "../project/document";
import { resolveEffectiveObjectParams } from "../project/effectiveObjectParams";
import { ProjectAssets } from "../project/importFiles";
import {
  analyzeLuminaCompatExport,
  buildLuminaCompatExportArtifact,
} from "../project/luminaCompatExport";
import { createProjectStore } from "../project/store";
import type { ObjectDocument, ProjectDocument, ProjectHistory } from "../project/types";

function makePngFile(name: string, payload: string): File {
  const bytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...Array.from(payload).map((ch) => ch.charCodeAt(0)),
  ]);
  return new File([bytes], name, { type: "image/png" });
}

function makeObjectConverterSettings(): NonNullable<ObjectDocument["converterSettings"]> {
  return {
    base: {
      modeling_mode: "high-fidelity",
      quantize_colors: 32,
      quantize_colors_unlocked: false,
      color_allocation_mode: "detail_hue_priority",
      color_budget: null,
      enable_cleanup: true,
      hue_enable: false,
      use_lut_constrained: false,
      auto_dynamic_range: false,
      high_precision_3d_preview: false,
      chroma_gate: 18,
      svg_pixels_per_mm: 10,
      svg_hole_compensation_enabled: false,
      svg_hole_max_area_mm2: 0.5,
      svg_hole_max_width_mm: 0.5,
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
      relief: {
        enable_relief: false,
        auto_height_mode: "darker-higher",
        color_height_map: {},
        heightmap_max_height: 2,
      },
      cloisonne: {
        enable_cloisonne: false,
        wire_width_mm: 0.4,
        wire_height_mm: 0.4,
      },
      color_ops: {
        replacement_regions: [],
        free_color_set: [],
      },
      large_format: {
        large_format_enabled: false,
        tile_width_mm: 250,
        tile_height_mm: 250,
      },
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
  };
}

async function buildRichProjectFixture(): Promise<{
  document: ProjectDocument;
  assets: ProjectAssets;
  history: ProjectHistory;
}> {
  const assets = new ProjectAssets();
  const fileA = makePngFile("obj-a.png", "OBJECT_A_PNG_BYTES");
  const fileB = makePngFile("obj-b.png", "OBJECT_B_PNG_BYTES");
  const hashA = await assets.add(fileA);
  const hashB = await assets.add(fileB);

  let doc = createProject("proj-p12-matrix", "P12 Compat Matrix Project", {
    widthMm: 256,
    heightMm: 256,
    materialSlots: [
      {
        id: "slot-p08",
        directoryName: "bambu_pla_white_td",
        profileId: "bambu-pla-white",
        profileVersion: "v2-td",
        opticalFingerprint: "sha256:p08-calibrated-white",
        pinnedSnapshot: {
          profileId: "bambu-pla-white",
          profileVersion: "v2-td",
          directoryName: "bambu_pla_white_td",
          materialName: "Bambu PLA White (TD Calibrated)",
          opticalFingerprint: "sha256:p08-calibrated-white",
          opticalParams: {
            E: 1.18,
            k: 0.42,
            C0: [248, 248, 245],
          },
          secondaryCalibration: {
            version: "td-v2",
            td_mm: 2.35,
            delta_e00: 0.72,
          },
          displayRgb: [248, 248, 245],
        },
      },
      {
        id: "slot-virtual",
        directoryName: "virtual_km_cobalt",
        profileId: "virtual-cobalt",
        profileVersion: "v2-km-virtual",
        opticalFingerprint: "sha256:virtual-km-cobalt",
        pinnedSnapshot: {
          profileId: "virtual-cobalt",
          profileVersion: "v2-km-virtual",
          directoryName: "virtual_km_cobalt",
          materialName: "Virtual Cobalt Blue",
          opticalFingerprint: "sha256:virtual-km-cobalt",
          opticalParams: {
            source: "virtual_material",
            virtual_model: "kubelka_munk_td_v2",
          },
          secondaryCalibration: null,
          displayRgb: [38, 86, 178],
        },
      },
    ],
    recipeLibraryVersion: "2026.12",
    zBoundariesUm: [0, 80, 160, 240, 440, 640],
    stackingDirection: "bottom-to-top",
    presets: {
      device: "bambu-h2d-0.4",
      material: "rybw-td-set",
      process: "builtin-process-standard",
    },
    globalObjectDefaults: {
      modeling_mode: "high-fidelity",
      quantize_colors: 32,
      color_allocation_mode: "detail_hue_priority",
      enable_cleanup: true,
      chroma_gate: 18,
      enable_outline: true,
      outline_width: 1.8,
    },
    viewDisplay: {
      backgroundColor: "#242424",
      opacity: 0.75,
    },
    converterSettings: {
      base: {
        lut: { name: "standard-rybw.npy", color_mode: "4-Color (RYBW)" },
        color_mode: "4-Color (RYBW)",
      },
      geometry: {
        spacer_thick: 0.6,
        structure_mode: "Single-sided",
        separate_backing: false,
      },
      coating: {
        enable_coating: false,
        coating_height_mm: 0.08,
      },
      device: {
        printer_id: "bambu-h2d",
        slicer: "BambuStudio",
        nozzle_size: "0.4",
        device_profile_id: "bambu-h2d-bambustudio-0.4",
        build_plate_id: "textured_pei_plate",
      },
    },
  });

  doc = applyProjectCommand(doc, {
    type: "import",
    sources: [
      {
        id: "src-a",
        sha256: hashA,
        filename: "obj-a.png",
        mimeType: "image/png",
        byteLength: fileA.size,
        kind: "raster",
        width: 120,
        height: 120,
      },
      {
        id: "src-b",
        sha256: hashB,
        filename: "obj-b.png",
        mimeType: "image/png",
        byteLength: fileB.size,
        kind: "raster",
        width: 140,
        height: 100,
      },
    ],
    objects: [
      {
        id: "obj-a",
        sourceId: "src-a",
        name: "Object Alpha",
        placement: "plate",
        transform: {
          xMm: 90,
          yMm: 128,
          widthMm: 50,
          heightMm: 50,
          rotationDeg: 15,
          lockAspectRatio: true,
        },
        outline: { enabled: true, widthMm: 1.8 },
        workingImage: { assetId: hashA, revision: 0 },
        colorEdits: [],
        toolDrafts: {},
        editorCheckpointAssetId: null,
        converterSettings: makeObjectConverterSettings(),
      },
      {
        id: "obj-b",
        sourceId: "src-b",
        name: "Object Beta",
        placement: "plate",
        transform: {
          xMm: 170,
          yMm: 128,
          widthMm: 56,
          heightMm: 40,
          rotationDeg: 0,
          lockAspectRatio: true,
        },
        outline: { enabled: true, widthMm: 3.5 },
        workingImage: { assetId: hashB, revision: 0 },
        colorEdits: [],
        toolDrafts: {},
        editorCheckpointAssetId: null,
        converterSettings: makeObjectConverterSettings(),
        parameterOverrides: {
          quantize_colors: 64,
          outline_width: 3.5,
        },
      },
    ],
  });

  const history: ProjectHistory = { past: [], future: [] };
  return { document: doc, assets, history };
}

describe("P12 persistence round-trip & Lumina compat 4-level diff matrix", () => {
  it("Test A: performs 100% lossless archive round-trip and rejects corrupt/truncated archives without mutating live state", async () => {
    const { document, assets, history } = await buildRichProjectFixture();
    const store = createProjectStore(structuredClone(document));
    const liveBeforeJson = JSON.stringify(store.getState().document);

    const archiveBlob = await encodeProjectArchive(document, assets, history);
    const decoded = await decodeProjectArchive(archiveBlob);

    expect(decoded.document).toEqual(document);
    expect(decoded.history).toEqual(history);
    expect(decoded.document.plate.globalObjectDefaults).toEqual({
      modeling_mode: "high-fidelity",
      quantize_colors: 32,
      color_allocation_mode: "detail_hue_priority",
      enable_cleanup: true,
      chroma_gate: 18,
      enable_outline: true,
      outline_width: 1.8,
    });
    expect(decoded.document.plate.viewDisplay).toEqual({
      backgroundColor: "#242424",
      opacity: 0.75,
    });
    expect(decoded.document.plate.materialSlots).toHaveLength(2);
    expect(decoded.document.plate.materialSlots[0].pinnedSnapshot?.secondaryCalibration).toEqual({
      version: "td-v2",
      td_mm: 2.35,
      delta_e00: 0.72,
    });
    expect(decoded.document.plate.materialSlots[1].pinnedSnapshot?.opticalParams).toEqual({
      source: "virtual_material",
      virtual_model: "kubelka_munk_td_v2",
    });

    const effectiveA = resolveEffectiveObjectParams(decoded.document, "obj-a");
    expect(effectiveA.hasOverrides).toBe(false);
    expect(effectiveA.values.quantize_colors).toBe(32);
    expect(effectiveA.values.outline_width).toBe(1.8);
    expect(effectiveA.sources.quantize_colors).toBe("global");
    expect(effectiveA.sources.outline_width).toBe("global");

    const effectiveB = resolveEffectiveObjectParams(decoded.document, "obj-b");
    expect(effectiveB.hasOverrides).toBe(true);
    expect(effectiveB.overrideKeys).toEqual(["quantize_colors", "outline_width"]);
    expect(effectiveB.values.quantize_colors).toBe(64);
    expect(effectiveB.values.outline_width).toBe(3.5);
    expect(effectiveB.sources.quantize_colors).toBe("override");
    expect(effectiveB.sources.outline_width).toBe("override");

    for (const obj of decoded.document.objects) {
      expect(decoded.assets.has(obj.workingImage.assetId)).toBe(true);
      expect(decoded.assets.sizeOf(obj.workingImage.assetId)).toBe(
        assets.sizeOf(obj.workingImage.assetId),
      );
    }

    // Reject corrupt JSON without mutating live project state
    const corruptBlob = new Blob(["{corrupt-json:::"], { type: "application/json" });
    await expect(decodeProjectArchive(corruptBlob)).rejects.toThrow();

    // Reject truncated archive without mutating live project state
    const rawArchiveText = await archiveBlob.text();
    const truncatedBlob = new Blob(
      [rawArchiveText.slice(0, Math.floor(rawArchiveText.length / 2))],
      { type: "application/json" },
    );
    await expect(decodeProjectArchive(truncatedBlob)).rejects.toThrow();

    expect(JSON.stringify(store.getState().document)).toBe(liveBeforeJson);
    expect(JSON.stringify(document)).toBe(liveBeforeJson);
  });

  it("Test B: produces accurate 4-level Lumina compat diff reports and exports without mutating live ProjectDocument", async () => {
    const { document, assets } = await buildRichProjectFixture();
    const liveSnapshot = JSON.stringify(document);

    const currentManifest = analyzeLuminaCompatExport(document, assets, {
      target: "lumina-json-v5-current",
      selectedObjectId: "obj-b",
    });

    expect(currentManifest.canExport).toBe(true);
    expect(currentManifest.unexportable).toEqual([]);
    expect(currentManifest.convertible.map((item) => item.code)).toContain(
      "p16_scoped_param_inheritance",
    );
    const currentMustDropCodes = currentManifest.mustDrop.map((item) => item.code);
    expect(currentMustDropCodes).toContain("plate_view_display_settings");
    expect(currentMustDropCodes).toContain("pinned_material_calibration_versions");
    expect(currentMustDropCodes).toContain("virtual_filament_provenance");
    expect(currentMustDropCodes).toContain("plate_layout_and_rotation");

    const zipManifest = analyzeLuminaCompatExport(document, assets, {
      target: "lumina-json-v5-per-object-zip",
      selectedObjectId: "obj-a",
    });

    expect(zipManifest.canExport).toBe(true);
    expect(zipManifest.unexportable).toEqual([]);
    const zipConvertibleCodes = zipManifest.convertible.map((item) => item.code);
    expect(zipConvertibleCodes).toContain("p16_scoped_param_inheritance");
    expect(zipConvertibleCodes).toContain("multi_object_split_zip");
    const zipMustDropCodes = zipManifest.mustDrop.map((item) => item.code);
    expect(zipMustDropCodes).toContain("plate_view_display_settings");
    expect(zipMustDropCodes).toContain("pinned_material_calibration_versions");
    expect(zipMustDropCodes).toContain("virtual_filament_provenance");
    expect(zipMustDropCodes).toContain("plate_layout_and_rotation");

    // Missing working image asset flips canExport to false with unexportable entry
    const incompleteAssets = new ProjectAssets();
    const objA = document.objects.find((o) => o.id === "obj-a")!;
    await incompleteAssets.add(assets.get(objA.workingImage.assetId));

    const blockedManifest = analyzeLuminaCompatExport(document, incompleteAssets, {
      target: "lumina-json-v5-per-object-zip",
      selectedObjectId: "obj-a",
    });
    expect(blockedManifest.canExport).toBe(false);
    expect(blockedManifest.unexportable.map((item) => item.code)).toContain(
      "missing_working_asset",
    );

    // Building compat artifacts for both targets must never mutate the live ProjectDocument
    const currentArtifact = await buildLuminaCompatExportArtifact(document, assets, {
      target: "lumina-json-v5-current",
      selectedObjectId: "obj-b",
    });
    expect(currentArtifact.manifest.canExport).toBe(true);
    expect(JSON.stringify(document)).toBe(liveSnapshot);

    const zipArtifact = await buildLuminaCompatExportArtifact(document, assets, {
      target: "lumina-json-v5-per-object-zip",
      selectedObjectId: "obj-a",
    });
    expect(zipArtifact.manifest.canExport).toBe(true);
    expect(zipArtifact.purpose).toBe("compat-zip");
    expect(JSON.stringify(document)).toBe(liveSnapshot);
  });
});
