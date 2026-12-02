import React from "react";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MaterialLibraryPanel from "../components/MaterialLibraryPanel";
import { I18nProvider } from "../i18n/context";
import * as calibrationApi from "../api/calibration";
import apiClient from "../api/client";
import * as extractorApi from "../api/extractor";
import * as systemApi from "../api/system";
import type {
  MaterialProfileVersion,
  MaterialSecondaryCalibrationPreviewLayer,
  MaterialSecondaryCalibrationPreviewResponse,
  PromoteVirtualMaterialResponse,
  SavedMaterialLibraryItem,
} from "../api/types";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import type { ObjectDocument, SourceAsset } from "../project/types";
import {
  createProjectWorkspace,
  inspectPlateMaterialUpgrades,
} from "../project/workspace";
import { splitConverterSettings } from "../project/converterSettings";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import type { ConverterState } from "../stores/converter/store";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { useSingleStageStore } from "../stores/singleStageStore";
import { useWidgetStore } from "../stores/widgetStore";
import { useCreativeDraftStore } from "../studio/creativeDraftStore";

vi.mock("../hooks/useConverterDataInit", () => ({
  useConverterDataInit: () => {},
}));

vi.mock("../api/extractor", async () => {
  const actual = await vi.importActual<typeof import("../api/extractor")>("../api/extractor");
  return {
    ...actual,
    listGradientCardMaterials: vi.fn(),
    previewMaterialSecondaryCalibration: vi.fn(),
    updateGradientCardMaterial: vi.fn(),
    deleteGradientCardMaterial: vi.fn(),
    exportGradientCardMaterials: vi.fn(),
    importGradientCardMaterials: vi.fn(),
  };
});

vi.mock("../api/calibration", async () => {
  const actual = await vi.importActual<typeof import("../api/calibration")>("../api/calibration");
  return {
    ...actual,
    listMaterialVersions: vi.fn(),
    createMaterialSecondaryCalibration: vi.fn(),
    activateMaterialVersion: vi.fn(),
    updateMaterialArchiveMetadata: vi.fn(),
  };
});

function makeRedV1(): SavedMaterialLibraryItem {
  return {
    material_name: "Matte Crimson",
    directory_name: "Bambu/Matte Crimson",
    brand: "Bambu",
    material_type: "PLA",
    profile_id: "prof-crimson-01",
    active_version_id: "ver_1_aaaa1111",
    version_count: 1,
    has_secondary_calibration: false,
    material_file_url: "/api/files/crimson/material.json",
    stage_a_params_url: "/api/files/crimson/stage_a.json",
    estimated_rgb: [195, 38, 42],
    display_rgb: [195, 38, 42],
    layer_height_mm: 0.08,
    mean_delta_e: 1.05,
    verification_count: 1,
    verification_history: [],
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };
}

function makeRedV2Km(): SavedMaterialLibraryItem {
  return {
    ...makeRedV1(),
    active_version_id: "ver_2_bbbb2222",
    version_count: 2,
    has_secondary_calibration: true,
    estimated_rgb: [224, 49, 49],
    display_rgb: [224, 49, 49],
    secondary_calibration_summary: {
      calibrated_hex: "#E03131",
      calibrated_srgb: [224, 49, 49],
      td_mm: 1.8,
      source_type: "instrument",
      instrument: "X-Rite i1",
      adapter_id: "kubelka_munk_secondary_v2",
      adapter_version: "2.0.0",
      confidence_level: "approximate_secondary_calibration",
      approximation_disclosure: "Kubelka-Munk physics secondary calibration.",
    },
    updated_at: "2026-12-01T12:00:00Z",
  };
}

function makeVirtualYellowV1(): SavedMaterialLibraryItem {
  return {
    material_name: "Sun Yellow",
    directory_name: "Polymaker/Sun Yellow",
    brand: "Polymaker",
    material_type: "PLA",
    profile_id: "prof-yellow-01",
    active_version_id: "ver_1_cccc3333",
    version_count: 1,
    has_secondary_calibration: false,
    material_file_url: "/api/files/yellow/material.json",
    stage_a_params_url: "/api/files/yellow/stage_a.json",
    estimated_rgb: [242, 201, 76],
    display_rgb: [242, 201, 76],
    layer_height_mm: 0.08,
    mean_delta_e: 2.4,
    verification_count: 0,
    verification_history: [],
    virtual_material: {
      hex_color: "#F2C94C",
      td_mm: 2.5,
      model: "kubelka_munk_td_srgb",
    },
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };
}

function makeMeasuredPromotedYellowV2(): SavedMaterialLibraryItem {
  const base = makeVirtualYellowV1();
  return {
    ...base,
    active_version_id: "ver_2_dddd4444",
    version_count: 2,
    has_secondary_calibration: false,
    estimated_rgb: [246, 205, 70],
    display_rgb: [246, 205, 70],
    mean_delta_e: 0.85,
    verification_count: 1,
    virtual_material: null,
    updated_at: "2026-12-01T15:00:00Z",
  };
}

function makePreviewLayers(): MaterialSecondaryCalibrationPreviewLayer[] {
  return Array.from({ length: 10 }, (_, idx) => {
    const layer = idx + 1;
    const channel = Math.max(40, 235 - layer * 16);
    const origHex = `#${channel.toString(16).padStart(2, "0").toUpperCase()}4040`;
    const calHex = `#${Math.min(255, channel + 12).toString(16).padStart(2, "0").toUpperCase()}3131`;
    return {
      layer,
      thickness_mm: Number((layer * 0.08).toFixed(2)),
      original_white_srgb: [channel, 64, 64],
      original_white_hex: origHex,
      adapted_white_srgb: [Math.min(255, channel + 12), 49, 49],
      adapted_white_hex: calHex,
      white_delta_e00: Number((1.2 + layer * 0.15).toFixed(2)),
      original_black_srgb: [Math.max(20, channel - 40), 28, 28],
      original_black_hex: "#451C1C",
      adapted_black_srgb: [Math.max(20, channel - 30), 22, 22],
      adapted_black_hex: "#521616",
      black_delta_e00: Number((0.9 + layer * 0.1).toFixed(2)),
    };
  });
}

function makePreviewResponse(
  adapterId: "kubelka_munk_secondary_v2" | "td_srgb_constrained_v1" = "kubelka_munk_secondary_v2",
): MaterialSecondaryCalibrationPreviewResponse {
  return {
    status: "ok",
    directory_name: "Bambu/Matte Crimson",
    material_name: "Matte Crimson",
    adapter_id: adapterId,
    adapter_version: adapterId === "kubelka_munk_secondary_v2" ? "2.0.0" : "1.0.0",
    confidence_level: "approximate_secondary_calibration",
    approximation_disclosure: "Preview reflects 1-10 layer forward Kubelka-Munk comparison.",
    layer_height_mm: 0.08,
    max_layers: 10,
    original_optical_params: { E: [0.2, 0.8, 0.8], k: [1.1, 1.2, 1.3], layer_height_mm: 0.08 },
    adapted_optical_params: { E: [0.18, 0.78, 0.81], k: [1.4, 1.5, 1.6], layer_height_mm: 0.08 },
    k_scale_factor: 1.25,
    e_blend_weight: 0.5,
    reference_td_mm: 1.8,
    mean_delta_e00: 1.73,
    max_delta_e00: 2.7,
    white_mean_delta_e00: 2.02,
    black_mean_delta_e00: 1.45,
    layers: makePreviewLayers(),
    diagnostics: {},
  };
}

describe("P08 A11 E2E: secondary calibration v2 preview, archive pinning, upgrade, undo/redo, and cold reopen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:p08-a11");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    localStorage.clear();
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      buildPlateId: "",
      buildPlateSelections: {},
    });
    useWidgetStore.setState({ activeTab: "material-library" });
    useSingleStageStore.setState({
      materialName: "",
      verificationTargetDirectoryName: null,
      verificationTargetCount: 0,
    });
    useCreativeDraftStore.setState({ entries: {} });
    vi.spyOn(systemApi, "getPrinters").mockResolvedValue([]);
    vi.spyOn(systemApi, "saveSettings").mockResolvedValue({ status: "success", message: "saved" });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps v1 pinned across cold reopen, detects kubelka_munk_secondary_v2 & measured_promotion upgrades, upgrades atomically, and undo/redo cleanly", async () => {
    const redV1 = makeRedV1();
    const redV2 = makeRedV2Km();
    const yellowV1 = makeVirtualYellowV1();
    const yellowV2 = makeMeasuredPromotedYellowV2();

    const workspace = createProjectWorkspace();

    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#C3262A"/></svg>'],
      "emblem.svg",
      { type: "image/svg+xml" },
    );
    const assetId = await workspace.assets.add(svgFile);
    const maskFile = new File(["mask-bytes"], "edit-mask.png", { type: "image/png" });
    const maskAssetId = await workspace.assets.add(maskFile);
    const checkpointFile = new File(["{}"], "emblem-checkpoint.lcp", {
      type: "application/json",
    });
    const checkpointAssetId = await workspace.assets.add(checkpointFile);

    const source: SourceAsset = {
      id: assetId,
      sha256: assetId,
      filename: "emblem.svg",
      mimeType: "image/svg+xml",
      byteLength: svgFile.size,
      kind: "svg",
      width: 120,
      height: 120,
    };

    const converterRecipe = exportConverterRecipe(
      {
        ...DEFAULT_STATE,
        source_version: "material",
        selectedMaterialDirNames: [redV1.directory_name, yellowV1.directory_name],
        selectedMaterialVersions: {
          [redV1.directory_name]: redV1.active_version_id!,
          [yellowV1.directory_name]: yellowV1.active_version_id!,
        },
        replacement_regions: [
          { quantized_hex: "#C3262A", matched_hex: "#B82529", replacement_hex: "#E03131" },
        ],
        free_color_set: new Set(["C3262A"]),
        recipe_overrides: [
          { region_id: "region-emblem", recipe: [0, 1, 0], layer_order: "bottom_to_top" },
        ],
      } as ConverterState,
      useSettingsStore.getState(),
      "",
    );
    const split = splitConverterSettings(converterRecipe);

    const objA: ObjectDocument = {
      id: "obj-emblem",
      sourceId: assetId,
      name: "Emblem A",
      placement: "plate",
      transform: {
        xMm: 42,
        yMm: 58,
        widthMm: 90,
        heightMm: 90,
        rotationDeg: 22.5,
        lockAspectRatio: true,
      },
      outline: { enabled: true, widthMm: 0.8 },
      workingImage: { assetId, revision: 1 },
      colorEdits: [
        {
          id: "local-edit-1",
          enabled: true,
          sourceRevision: 1,
          maskAssetId,
          coordinateSpace: "svg-source",
          constraint: { kind: "target", hex: "#E03131" },
        },
      ],
      toolDrafts: { brush: { strokeCount: 3 } },
      editorCheckpointAssetId: checkpointAssetId,
      converterSettings: {
        ...split.object,
        heightmapAssetId: null,
        workshopSource: null,
      },
    };

    workspace.project.getState().execute({
      type: "import",
      sources: [source],
      objects: [objA],
    });
    workspace.project.getState().execute({
      type: "set-plate",
      plate: {
        ...workspace.project.getState().document.plate,
        converterSettings: split.plate,
        materialSlots: [
          {
            id: redV1.directory_name,
            directoryName: redV1.directory_name,
            profileId: redV1.profile_id!,
            profileVersion: redV1.active_version_id!,
            opticalFingerprint: "aaaa1111",
            pinnedSnapshot: {
              directoryName: redV1.directory_name,
              profileId: redV1.profile_id!,
              profileVersion: redV1.active_version_id!,
              opticalFingerprint: "aaaa1111",
              displayRgb: [195, 38, 42],
            },
          },
          {
            id: yellowV1.directory_name,
            directoryName: yellowV1.directory_name,
            profileId: yellowV1.profile_id!,
            profileVersion: yellowV1.active_version_id!,
            opticalFingerprint: "cccc3333",
            pinnedSnapshot: {
              directoryName: yellowV1.directory_name,
              profileId: yellowV1.profile_id!,
              profileVersion: yellowV1.active_version_id!,
              opticalFingerprint: "cccc3333",
              displayRgb: [242, 201, 76],
            },
          },
        ],
      },
    });

    // Save .samina.json pinned at v1 while library advances to v2 (KM v2 + measured_promotion).
    const encodedV1 = await encodeProjectArchive(
      workspace.project.getState().document,
      workspace.assets,
    );
    workspace.disposeRuntime();

    // Verify encodeProjectArchive / decodeProjectArchive preserves pinned fields directly.
    const decodedV1 = await decodeProjectArchive(encodedV1);
    expect(decodedV1.document.plate.materialSlots[0]).toMatchObject({
      profileVersion: "ver_1_aaaa1111",
      opticalFingerprint: "aaaa1111",
      pinnedSnapshot: {
        profileVersion: "ver_1_aaaa1111",
        opticalFingerprint: "aaaa1111",
      },
    });
    expect(decodedV1.document.plate.materialSlots[1]).toMatchObject({
      profileVersion: "ver_1_cccc3333",
      opticalFingerprint: "cccc3333",
      pinnedSnapshot: {
        profileVersion: "ver_1_cccc3333",
        opticalFingerprint: "cccc3333",
      },
    });

    // Cold reopen into a fresh workspace when library is now at v2.
    const reopened = createProjectWorkspace();
    const archiveFile = new File([encodedV1], "a11-pinned-v1.samina.json", {
      type: "application/json",
    });
    expect(await reopened.open(archiveFile, () => true)).toBe(true);

    // Mark object ready and export valid so we can prove upgrade invalidates derived + plateExportStale.
    const readyTask = reopened.project.getState().beginTask("obj-emblem");
    reopened.project.getState().finishTask(readyTask, { previewUrl: "/preview-v1.png" });
    reopened.ui.setState({
      plateExport: {
        downloadUrl: "/api/files/plate-v1.3mf",
        preview3dUrl: null,
        threemfDiskPath: null,
        warnings: [],
        projectId: reopened.project.getState().document.id,
        projectEpoch: reopened.project.getState().projectEpoch,
        plateSignature: "sig-v1",
        objectGenerations: {
          "obj-emblem": reopened.project.getState().generations["obj-emblem"] ?? 1,
        },
      },
      plateExportStale: false,
    });

    // Sync library metadata -> MUST stay pinned on v1!
    reopened.syncMaterialLibraryBindings([redV2, yellowV2]);
    const pinnedSlots = reopened.project.getState().document.plate.materialSlots;
    expect(pinnedSlots[0]?.profileVersion).toBe("ver_1_aaaa1111");
    expect(pinnedSlots[0]?.opticalFingerprint).toBe("aaaa1111");
    expect(pinnedSlots[1]?.profileVersion).toBe("ver_1_cccc3333");
    expect(pinnedSlots[1]?.opticalFingerprint).toBe("cccc3333");

    // Inspect available upgrades -> detects both KM v2 and measured_promotion upgrades.
    const candidates = inspectPlateMaterialUpgrades(reopened.project.getState().document, [
      redV2,
      yellowV2,
    ]);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      directoryName: "Bambu/Matte Crimson",
      currentVersionId: "ver_1_aaaa1111",
      latestVersionId: "ver_2_bbbb2222",
      opticalFingerprint: "bbbb2222",
      hasSecondaryCalibration: true,
      affectedObjectIds: ["obj-emblem"],
    });
    expect(candidates[1]).toMatchObject({
      directoryName: "Polymaker/Sun Yellow",
      currentVersionId: "ver_1_cccc3333",
      latestVersionId: "ver_2_dddd4444",
      opticalFingerprint: "dddd4444",
      hasSecondaryCalibration: false,
      affectedObjectIds: ["obj-emblem"],
    });

    // Atomic upgrade to v2
    expect(await reopened.upgradePlateMaterials(candidates, [redV2, yellowV2])).toBe(true);
    const afterUpgrade = reopened.project.getState().document;
    expect(afterUpgrade.plate.materialSlots[0]).toMatchObject({
      profileVersion: "ver_2_bbbb2222",
      opticalFingerprint: "bbbb2222",
      pinnedSnapshot: {
        profileVersion: "ver_2_bbbb2222",
        opticalFingerprint: "bbbb2222",
        displayRgb: [224, 49, 49],
      },
    });
    expect(afterUpgrade.plate.materialSlots[1]).toMatchObject({
      profileVersion: "ver_2_dddd4444",
      opticalFingerprint: "dddd4444",
      pinnedSnapshot: {
        profileVersion: "ver_2_dddd4444",
        opticalFingerprint: "dddd4444",
        displayRgb: [246, 205, 70],
      },
    });
    expect(afterUpgrade.plate.converterSettings?.source?.selected_material_versions).toEqual({
      "Bambu/Matte Crimson": "ver_2_bbbb2222",
      "Polymaker/Sun Yellow": "ver_2_dddd4444",
    });
    expect(reopened.project.getState().derived["obj-emblem"]?.status).toBe("dirty");
    expect(reopened.ui.getState().plateExportStale).toBe(true);

    // Object transform & local edits preserved verbatim
    expect(afterUpgrade.objects[0]?.transform).toEqual(objA.transform);
    expect(afterUpgrade.objects[0]?.outline).toEqual(objA.outline);
    expect(afterUpgrade.objects[0]?.colorEdits).toEqual(objA.colorEdits);
    expect(afterUpgrade.objects[0]?.toolDrafts).toEqual(objA.toolDrafts);
    expect(afterUpgrade.objects[0]?.converterSettings?.features.color_ops.replacement_regions).toEqual(
      objA.converterSettings?.features.color_ops.replacement_regions,
    );
    expect(afterUpgrade.objects[0]?.converterSettings?.features.color_ops.recipe_overrides).toEqual(
      objA.converterSettings?.features.color_ops.recipe_overrides,
    );

    // Undo -> restores v1 cleanly
    expect(await reopened.undo()).toBe(true);
    const afterUndo = reopened.project.getState().document;
    expect(afterUndo.plate.materialSlots[0]?.profileVersion).toBe("ver_1_aaaa1111");
    expect(afterUndo.plate.materialSlots[0]?.opticalFingerprint).toBe("aaaa1111");
    expect(afterUndo.plate.materialSlots[0]?.pinnedSnapshot?.profileVersion).toBe("ver_1_aaaa1111");
    expect(afterUndo.plate.materialSlots[1]?.profileVersion).toBe("ver_1_cccc3333");
    expect(afterUndo.plate.converterSettings?.source?.selected_material_versions).toEqual({
      "Bambu/Matte Crimson": "ver_1_aaaa1111",
      "Polymaker/Sun Yellow": "ver_1_cccc3333",
    });
    expect(afterUndo.objects[0]?.transform).toEqual(objA.transform);
    expect(afterUndo.objects[0]?.colorEdits).toEqual(objA.colorEdits);
    expect(reopened.project.getState().derived["obj-emblem"]?.status).toBe("dirty");

    // Redo -> restores v2 cleanly
    expect(await reopened.redo()).toBe(true);
    const afterRedo = reopened.project.getState().document;
    expect(afterRedo.plate.materialSlots[0]?.profileVersion).toBe("ver_2_bbbb2222");
    expect(afterRedo.plate.materialSlots[0]?.opticalFingerprint).toBe("bbbb2222");
    expect(afterRedo.plate.materialSlots[0]?.pinnedSnapshot?.profileVersion).toBe("ver_2_bbbb2222");
    expect(afterRedo.plate.materialSlots[1]?.profileVersion).toBe("ver_2_dddd4444");
    expect(afterRedo.plate.materialSlots[1]?.opticalFingerprint).toBe("dddd4444");
    expect(afterRedo.plate.converterSettings?.source?.selected_material_versions).toEqual({
      "Bambu/Matte Crimson": "ver_2_bbbb2222",
      "Polymaker/Sun Yellow": "ver_2_dddd4444",
    });
    expect(reopened.project.getState().derived["obj-emblem"]?.status).toBe("dirty");

    // Cold reopen of the v2-upgraded project preserves v2 pins, fingerprints, and snapshots
    const encodedV2 = await encodeProjectArchive(afterRedo, reopened.assets);
    reopened.disposeRuntime();

    const decodedV2 = await decodeProjectArchive(encodedV2);
    expect(decodedV2.document.plate.materialSlots[0]).toMatchObject({
      profileVersion: "ver_2_bbbb2222",
      opticalFingerprint: "bbbb2222",
      pinnedSnapshot: {
        profileVersion: "ver_2_bbbb2222",
        opticalFingerprint: "bbbb2222",
        displayRgb: [224, 49, 49],
      },
    });
    expect(decodedV2.document.plate.materialSlots[1]).toMatchObject({
      profileVersion: "ver_2_dddd4444",
      opticalFingerprint: "dddd4444",
      pinnedSnapshot: {
        profileVersion: "ver_2_dddd4444",
        opticalFingerprint: "dddd4444",
        displayRgb: [246, 205, 70],
      },
    });
  });

  it("renders adapter selector defaulting to kubelka_munk_secondary_v2 and 1-10 layer preview strip before commit", async () => {
    const redV1 = makeRedV1();
    const redV2 = makeRedV2Km();
    const ver1: MaterialProfileVersion = {
      schema_version: "1.0",
      kind: "stage_a",
      version_id: "ver_1_aaaa1111",
      version_number: 1,
      profile_id: "prof-crimson-01",
      directory_name: "Bambu/Matte Crimson",
      source: "stage_a",
      created_at: "2026-11-20T00:00:00Z",
      parent_version_id: null,
      is_active: true,
      is_virtual: false,
      has_secondary_calibration: false,
      optical_sha256: "aaaa1111",
      optical_params: { E: [0.2, 0.8, 0.8], k: [1.1, 1.2, 1.3], layer_height_mm: 0.08 },
    };
    const ver2: MaterialProfileVersion = {
      ...ver1,
      kind: "secondary_calibration",
      version_id: "ver_2_bbbb2222",
      version_number: 2,
      source: "secondary_calibration",
      parent_version_id: "ver_1_aaaa1111",
      has_secondary_calibration: true,
      optical_sha256: "bbbb2222",
      secondary_calibration: redV2.secondary_calibration_summary,
    };

    vi.mocked(extractorApi.listGradientCardMaterials).mockResolvedValue({
      status: "ok",
      message: "ok",
      materials: [redV1],
    });
    vi.mocked(calibrationApi.listMaterialVersions).mockResolvedValue({
      status: "ok",
      message: "ok",
      profile_id: "prof-crimson-01",
      directory_name: "Bambu/Matte Crimson",
      active_version_id: "ver_1_aaaa1111",
      versions: [ver1],
    });
    vi.mocked(extractorApi.previewMaterialSecondaryCalibration).mockResolvedValue(
      makePreviewResponse("kubelka_munk_secondary_v2"),
    );
    vi.mocked(calibrationApi.createMaterialSecondaryCalibration).mockResolvedValue({
      status: "ok",
      message: "Created v2",
      profile_id: "prof-crimson-01",
      directory_name: "Bambu/Matte Crimson",
      active_version_id: "ver_2_bbbb2222",
      created_version: ver2,
      versions: [{ ...ver1, is_active: false }, ver2],
      material: redV2,
    });

    render(
      React.createElement(I18nProvider, null, React.createElement(MaterialLibraryPanel)),
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("material-library-brand-group-toggle").length).toBeGreaterThan(0);
    });
    for (const toggle of screen.getAllByTestId("material-library-brand-group-toggle")) {
      if (toggle.getAttribute("aria-expanded") === "false") {
        fireEvent.click(toggle);
      }
    }
    await waitFor(() => {
      expect(screen.getAllByTestId("material-library-item").length).toBe(1);
    });
    fireEvent.click(screen.getByTestId("material-library-item"));
    await waitFor(() => {
      expect(screen.getByTestId("material-secondary-calibration-btn")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("material-secondary-calibration-btn"));

    const adapterSelect = screen.getByTestId(
      "secondary-calibration-adapter-select",
    ) as HTMLSelectElement;
    expect(adapterSelect.value).toBe("kubelka_munk_secondary_v2");
    const optionValues = Array.from(adapterSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(["kubelka_munk_secondary_v2", "td_srgb_constrained_v1"]);

    fireEvent.change(screen.getByTestId("secondary-cal-hex-input"), {
      target: { value: "#E03131" },
    });
    fireEvent.change(screen.getByTestId("secondary-cal-td-input"), {
      target: { value: "1.8" },
    });

    // Click 1-10 layer preview button and verify preview strip renders swatches + mean/max ΔE00
    fireEvent.click(screen.getByTestId("secondary-calibration-preview-btn"));
    await waitFor(() => {
      expect(extractorApi.previewMaterialSecondaryCalibration).toHaveBeenCalledWith(
        "Bambu/Matte Crimson",
        expect.objectContaining({
          calibrated_hex: "#E03131",
          calibrated_srgb: [224, 49, 49],
          td_mm: 1.8,
          adapter_id: "kubelka_munk_secondary_v2",
          max_layers: 10,
        }),
      );
    });
    const strip = await screen.findByTestId("secondary-calibration-preview-strip");
    expect(strip).toBeTruthy();
    expect(screen.getByTestId("material-secondary-calibration-dialog").textContent).toContain("1.73");
    expect(screen.getByTestId("material-secondary-calibration-dialog").textContent).toContain("2.70");

    // Submit with default kubelka_munk_secondary_v2 adapter
    fireEvent.click(screen.getByTestId("secondary-cal-save-btn"));
    await waitFor(() => {
      expect(calibrationApi.createMaterialSecondaryCalibration).toHaveBeenCalledWith(
        "Bambu/Matte Crimson",
        expect.objectContaining({
          adapter_id: "kubelka_munk_secondary_v2",
          calibrated_hex: "#E03131",
          td_mm: 1.8,
        }),
      );
    });
  });

  it("calls expected endpoints from previewMaterialSecondaryCalibration and promoteVirtualMaterialToMeasured", async () => {
    const postSpy = vi.spyOn(apiClient, "post");
    postSpy.mockResolvedValueOnce({ data: makePreviewResponse("kubelka_munk_secondary_v2") });
    const actualExtractor = await vi.importActual<typeof import("../api/extractor")>(
      "../api/extractor",
    );

    const previewRes = await actualExtractor.previewMaterialSecondaryCalibration(
      "Bambu/Matte Crimson",
      {
        calibrated_hex: "#E03131",
        calibrated_srgb: [224, 49, 49],
        td_mm: 1.8,
        source_type: "vendor",
        adapter_id: "kubelka_munk_secondary_v2",
        max_layers: 10,
      },
    );
    expect(previewRes.adapter_id).toBe("kubelka_munk_secondary_v2");
    expect(postSpy).toHaveBeenNthCalledWith(
      1,
      "/extractor/gradient-card-materials/Bambu/Matte%20Crimson/secondary-calibration/preview",
      expect.objectContaining({
        adapter_id: "kubelka_munk_secondary_v2",
        max_layers: 10,
      }),
      expect.objectContaining({ timeout: 60_000 }),
    );

    const promotedPayload: PromoteVirtualMaterialResponse = {
      status: "ok",
      message: "Promoted",
      profile_id: "prof-yellow-01",
      directory_name: "Polymaker/Sun Yellow",
      active_version_id: "ver_2_dddd4444",
      promoted_from_version_id: "ver_1_cccc3333",
      created_version: {
        schema_version: "1.0",
        kind: "lumina_material_profile_version",
        version_id: "ver_2_dddd4444",
        version_number: 2,
        profile_id: "prof-yellow-01",
        directory_name: "Polymaker/Sun Yellow",
        source: "measured_promotion",
        created_at: "2026-12-01T15:00:00Z",
        parent_version_id: "ver_1_cccc3333",
        is_active: true,
        is_virtual: false,
        has_secondary_calibration: false,
        optical_sha256: "dddd4444",
        optical_params: { E: [0.9, 0.8, 0.2], k: [1.1, 1.2, 1.3], layer_height_mm: 0.08 },
      },
      versions: [],
      material: makeMeasuredPromotedYellowV2(),
    };
    postSpy.mockResolvedValueOnce({ data: promotedPayload });

    const promoteRes = await actualExtractor.promoteVirtualMaterialToMeasured(
      "Polymaker/Sun Yellow",
      {
        session_id: "sess-123",
        notes: "Measured gradient card promotion",
      },
    );
    expect(promoteRes.promoted_from_version_id).toBe("ver_1_cccc3333");
    expect(postSpy).toHaveBeenNthCalledWith(
      2,
      "/extractor/gradient-card-materials/Polymaker/Sun%20Yellow/promote-measured",
      {
        session_id: "sess-123",
        notes: "Measured gradient card promotion",
      },
      { timeout: 60_000 },
    );
  });
});
