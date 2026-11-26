import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import MaterialLibraryPanel from "../components/MaterialLibraryPanel";
import { I18nProvider } from "../i18n/context";
import * as extractorApi from "../api/extractor";
import * as calibrationApi from "../api/calibration";
import * as systemApi from "../api/system";
import type {
  MaterialProfileVersion,
  SavedMaterialLibraryItem,
} from "../api/types";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import type { ConverterState } from "../stores/converter/store";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { useSingleStageStore } from "../stores/singleStageStore";
import { useWidgetStore } from "../stores/widgetStore";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { encodeProjectArchive } from "../project/archive";
import { hasUnsavedChanges } from "../project/store";
import {
  createProjectWorkspace,
  getProjectWorkspace,
  inspectPlateMaterialUpgrades,
} from "../project/workspace";
import { splitConverterSettings } from "../project/converterSettings";
import type { ObjectDocument, SourceAsset } from "../project/types";
import { useCreativeDraftStore } from "../studio/creativeDraftStore";
import ObjectStackTab from "../studio/ObjectStackTab";
import StudioWorkspacePage from "../studio/StudioWorkspacePage";

vi.mock("../hooks/useConverterDataInit", () => ({
  useConverterDataInit: () => {},
}));
vi.mock("../components/sections/BasicSettings", () => ({
  default: () => null,
}));
vi.mock("../studio/ProjectObjectList", () => ({
  default: () => React.createElement("div", { "data-testid": "mock-object-list" }),
}));
vi.mock("../studio/ObjectInspector", () => ({
  default: () => React.createElement("div", { "data-testid": "mock-inspector" }),
}));
vi.mock("../studio/ProjectLayoutCanvas", () => ({
  default: () => React.createElement("div", { "data-testid": "mock-layout-canvas" }),
}));
vi.mock("../studio/ProjectToolbar", () => ({
  default: () => React.createElement("div", { "data-testid": "mock-toolbar" }),
}));

vi.mock("../api/extractor", async () => {
  const actual = await vi.importActual<typeof import("../api/extractor")>("../api/extractor");
  return {
    ...actual,
    listGradientCardMaterials: vi.fn(),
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

function makeMaterialV1(): SavedMaterialLibraryItem {
  return {
    material_name: "Matte Red",
    directory_name: "Bambu/Matte Red",
    brand: "Bambu",
    material_type: "PLA",
    profile_id: "prof-red-01",
    active_version_id: "v1",
    version_count: 1,
    has_secondary_calibration: false,
    material_file_url: "/api/files/red/material.json",
    stage_a_params_url: "/api/files/red/stage_a.json",
    estimated_rgb: [210, 40, 40],
    layer_height_mm: 0.08,
    mean_delta_e: 1.1,
    verification_count: 1,
    verification_history: [],
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };
}

function makeMaterialV2(): SavedMaterialLibraryItem {
  return {
    ...makeMaterialV1(),
    active_version_id: "v2",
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
      adapter_id: "km_td_srgb_v1",
      adapter_version: "1.0.0",
      confidence_level: "approximate_secondary_calibration",
      approximation_disclosure: "Physical accuracy awaits multi-thickness samples.",
    },
    updated_at: "2026-11-24T12:00:00Z",
  };
}

function makeVersionV1(): MaterialProfileVersion {
  return {
    schema_version: "1.0",
    kind: "stage_a",
    version_id: "v1",
    version_number: 1,
    profile_id: "prof-red-01",
    directory_name: "Bambu/Matte Red",
    source: "stage_a",
    created_at: "2026-11-20T00:00:00Z",
    parent_version_id: null,
    is_active: true,
    is_virtual: false,
    has_secondary_calibration: false,
    optical_sha256: "sha-v1",
    optical_params: { E: [0.2, 0.8, 0.8], k: [1.1, 1.2, 1.3], layer_height_mm: 0.08 },
  };
}

function makeVersionV2(): MaterialProfileVersion {
  return {
    schema_version: "1.0",
    kind: "secondary_calibration",
    version_id: "v2",
    version_number: 2,
    profile_id: "prof-red-01",
    directory_name: "Bambu/Matte Red",
    source: "secondary_calibration",
    created_at: "2026-11-24T12:00:00Z",
    parent_version_id: "v1",
    is_active: true,
    is_virtual: false,
    has_secondary_calibration: true,
    optical_sha256: "sha-v2",
    optical_params: { E: [0.18, 0.78, 0.81], k: [1.4, 1.5, 1.6], layer_height_mm: 0.08 },
    secondary_calibration: {
      calibrated_hex: "#E03131",
      calibrated_srgb: [224, 49, 49],
      td_mm: 1.8,
      source_type: "instrument",
      instrument: "X-Rite i1",
      adapter_id: "km_td_srgb_v1",
      adapter_version: "1.0.0",
    },
  };
}

describe("P08 material secondary calibration, version pinning, and single-undo plate upgrade", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:p08-test");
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

  it("validates TD > 0 / valid HEX in secondary calibration modal, creates v2, and rolls back to v1", async () => {
    const matV1 = makeMaterialV1();
    const matV2 = makeMaterialV2();
    const ver1 = makeVersionV1();
    const ver2 = makeVersionV2();

    vi.mocked(extractorApi.listGradientCardMaterials).mockResolvedValue({
      status: "ok",
      message: "ok",
      materials: [matV1],
    });
    vi.mocked(calibrationApi.listMaterialVersions).mockResolvedValue({
      status: "ok",
      message: "ok",
      profile_id: "prof-red-01",
      directory_name: "Bambu/Matte Red",
      active_version_id: "v1",
      versions: [ver1],
    });
    vi.mocked(calibrationApi.createMaterialSecondaryCalibration).mockResolvedValue({
      status: "ok",
      message: "Created v2",
      profile_id: "prof-red-01",
      directory_name: "Bambu/Matte Red",
      active_version_id: "v2",
      created_version: ver2,
      versions: [{ ...ver1, is_active: false }, ver2],
      material: matV2,
    });
    vi.mocked(calibrationApi.activateMaterialVersion).mockResolvedValue({
      status: "ok",
      message: "Activated v1",
      profile_id: "prof-red-01",
      directory_name: "Bambu/Matte Red",
      active_version_id: "v1",
      versions: [ver1, { ...ver2, is_active: false }],
      material: { ...matV1, version_count: 2 },
    });

    render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(MaterialLibraryPanel),
      ),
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
      expect(screen.getByTestId("material-version-row-v1")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("material-secondary-calibration-btn"));
    expect(screen.getByTestId("material-secondary-calibration-dialog")).toBeTruthy();
    expect(screen.getByTestId("secondary-calibration-disclosure")).toBeTruthy();

    // TD <= 0 must be rejected client-side without invoking the API
    const tdInput = screen.getByTestId("secondary-cal-td-input") as HTMLInputElement;
    fireEvent.change(tdInput, { target: { value: "0" } });
    expect(screen.getByTestId("secondary-cal-td-error")).toBeTruthy();
    const saveBtn = screen.getByTestId("secondary-cal-save-btn") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(calibrationApi.createMaterialSecondaryCalibration).not.toHaveBeenCalled();

    // Invalid HEX must also block save
    fireEvent.change(tdInput, { target: { value: "1.8" } });
    const hexInput = screen.getByTestId("secondary-cal-hex-input") as HTMLInputElement;
    fireEvent.change(hexInput, { target: { value: "not-hex" } });
    expect(screen.getByTestId("secondary-cal-hex-error")).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    // Valid inputs call API and populate v2 in version history
    fireEvent.change(hexInput, { target: { value: "#E03131" } });
    fireEvent.change(screen.getByTestId("secondary-cal-source-select"), {
      target: { value: "instrument" },
    });
    fireEvent.change(screen.getByTestId("secondary-cal-instrument-input"), {
      target: { value: "X-Rite i1" },
    });
    fireEvent.change(screen.getByTestId("secondary-cal-notes-input"), {
      target: { value: "Batch 42" },
    });

    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(calibrationApi.createMaterialSecondaryCalibration).toHaveBeenCalledWith(
        "Bambu/Matte Red",
        expect.objectContaining({
          calibrated_hex: "#E03131",
          calibrated_srgb: [224, 49, 49],
          td_mm: 1.8,
          source_type: "instrument",
          instrument: "X-Rite i1",
          notes: "Batch 42",
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId("material-version-row-v2")).toBeTruthy();
      expect(screen.getByTestId("material-version-active-v2")).toBeTruthy();
    });

    // Rollback to v1
    fireEvent.click(screen.getByTestId("material-version-activate-v1"));
    await waitFor(() => {
      expect(calibrationApi.activateMaterialVersion).toHaveBeenCalledWith(
        "Bambu/Matte Red",
        "v1",
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("material-version-active-v1")).toBeTruthy();
    });
  });

  it("keeps project pinned to v1 across .samina.json save/reopen even after library moves to v2, and executes single-undo plate upgrade", async () => {
    const matV2 = makeMaterialV2();
    const workspace = createProjectWorkspace();

    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>'],
      "badge.svg",
      { type: "image/svg+xml" },
    );
    const assetId = await workspace.assets.add(svgFile);
    const maskFile = new File(["mask"], "mask.png", { type: "image/png" });
    const maskAssetId = await workspace.assets.add(maskFile);
    const checkpointFile = new File(["{}"], "checkpoint.lcp", { type: "application/json" });
    const checkpointAssetId = await workspace.assets.add(checkpointFile);
    const source: SourceAsset = {
      id: assetId,
      sha256: assetId,
      filename: "badge.svg",
      mimeType: "image/svg+xml",
      byteLength: svgFile.size,
      kind: "svg",
      width: 100,
      height: 100,
    };

    const converterRecipe = exportConverterRecipe(
      {
        ...DEFAULT_STATE,
        source_version: "material",
        selectedMaterialDirNames: ["Bambu/Matte Red"],
        selectedMaterialVersions: { "Bambu/Matte Red": "v1" },
        replacement_regions: [
          { quantized_hex: "#FF0000", matched_hex: "#D02020", replacement_hex: "#112233" },
        ],
        free_color_set: new Set(["FF0000"]),
        recipe_overrides: [
          { region_id: "r1", recipe: [0, 1], layer_order: "top_to_bottom" },
        ],
      } as ConverterState,
      useSettingsStore.getState(),
      "",
    );
    const split = splitConverterSettings(converterRecipe);

    const objA: ObjectDocument = {
      id: "obj-a",
      sourceId: assetId,
      name: "Badge A",
      placement: "plate",
      transform: {
        xMm: 25,
        yMm: 30,
        widthMm: 80,
        heightMm: 80,
        rotationDeg: 15,
        lockAspectRatio: true,
      },
      outline: { enabled: false, widthMm: 0.4 },
      workingImage: { assetId, revision: 1 },
      colorEdits: [
        {
          id: "edit-1",
          enabled: true,
          sourceRevision: 1,
          maskAssetId,
          coordinateSpace: "svg-source",
          constraint: { kind: "target", hex: "#E03131" },
        },
      ],
      toolDrafts: { brush: { note: "keep-draft" } },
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
            id: "Bambu/Matte Red",
            directoryName: "Bambu/Matte Red",
            profileId: "prof-red-01",
            profileVersion: "v1",
            opticalFingerprint: "fp-v1",
            pinnedSnapshot: {
              directoryName: "Bambu/Matte Red",
              profileId: "prof-red-01",
              profileVersion: "v1",
              displayRgb: [210, 40, 40],
            },
          },
        ],
      },
    });
    const task = workspace.project.getState().beginTask("obj-a");
    workspace.project.getState().finishTask(task, { previewUrl: "/preview-v1.png" });
    workspace.ui.setState({
      plateExport: {
        downloadUrl: "/api/files/plate-v1.3mf",
        preview3dUrl: null,
        threemfDiskPath: null,
        warnings: [],
        projectId: workspace.project.getState().document.id,
        projectEpoch: workspace.project.getState().projectEpoch,
        plateSignature: "sig-v1",
        objectGenerations: { "obj-a": workspace.project.getState().generations["obj-a"] ?? 1 },
      },
      plateExportStale: false,
    });
    useCreativeDraftStore.setState({
      entries: {
        [`${workspace.project.getState().document.id}::obj-a`]: {
          layers: [{ id: "d1", name: "Draft Note" }],
        } as unknown as never,
      },
    });

    // Save .samina.json while pinned at v1 and reopen in fresh workspace when library is now at v2
    const encoded = await encodeProjectArchive(
      workspace.project.getState().document,
      workspace.assets,
    );
    workspace.disposeRuntime();
    const archiveFile = new File([encoded], "pinned-v1.samina.json", {
      type: "application/json",
    });
    const reopened = createProjectWorkspace();
    const opened = await reopened.open(archiveFile, () => true);
    expect(opened).toBe(true);
    expect(reopened.ui.getState().error).toBeNull();
    const readyTask = reopened.project.getState().beginTask("obj-a");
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
        objectGenerations: { "obj-a": reopened.project.getState().generations["obj-a"] ?? 1 },
      },
      plateExportStale: false,
    });

    // Syncing library metadata must preserve existing v1 pin!
    reopened.syncMaterialLibraryBindings([matV2]);
    expect(reopened.project.getState().document.plate.materialSlots[0]?.profileVersion).toBe("v1");
    expect(
      reopened.project.getState().document.plate.materialSlots[0]?.pinnedSnapshot?.profileVersion,
    ).toBe("v1");

    // Inspect available upgrades detects v1 -> v2
    const upgrades = inspectPlateMaterialUpgrades(reopened.project.getState().document, [matV2]);
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]).toMatchObject({
      directoryName: "Bambu/Matte Red",
      currentVersionId: "v1",
      latestVersionId: "v2",
      affectedObjectIds: ["obj-a"],
    });

    // Execute SINGLE undoable upgrade transaction
    expect(reopened.project.getState().past.map((d) => d.plate.materialSlots[0]?.profileVersion)).toEqual([]);
    const upgraded = await reopened.upgradePlateMaterials(upgrades, [matV2]);
    expect(upgraded).toBe(true);
    expect(reopened.project.getState().past.map((d) => d.plate.materialSlots[0]?.profileVersion)).toEqual(["v1"]);
    const afterUpgrade = reopened.project.getState().document;
    expect(afterUpgrade.plate.materialSlots[0]?.profileVersion).toBe("v2");
    expect(afterUpgrade.plate.materialSlots[0]?.pinnedSnapshot?.profileVersion).toBe("v2");
    expect(reopened.ui.getState().plateExportStale).toBe(true);
    expect(reopened.project.getState().derived["obj-a"]?.status).toBe("dirty");

    // Preserve transform, local target edits, recipe overrides, and tool/creative drafts
    expect(afterUpgrade.objects[0]?.transform).toEqual(objA.transform);
    expect(afterUpgrade.objects[0]?.colorEdits).toEqual(objA.colorEdits);
    expect(afterUpgrade.objects[0]?.toolDrafts).toEqual(objA.toolDrafts);
    expect(afterUpgrade.objects[0]?.converterSettings?.features.color_ops.replacement_regions).toEqual(
      objA.converterSettings?.features.color_ops.replacement_regions,
    );
    expect(afterUpgrade.objects[0]?.converterSettings?.features.color_ops.recipe_overrides).toEqual(
      objA.converterSettings?.features.color_ops.recipe_overrides,
    );
    expect(
      useCreativeDraftStore.getState().entries[`${workspace.project.getState().document.id}::obj-a`],
    ).toBeDefined();

    // Single undo restores v1 bindings and invalidates derived state
    const undone = await reopened.undo();
    expect(undone).toBe(true);
    expect(reopened.ui.getState().error).toBeNull();
    const afterUndo = reopened.project.getState().document;
    expect(afterUndo.plate.materialSlots[0]?.profileVersion).toBe("v1");
    expect(afterUndo.plate.materialSlots[0]?.pinnedSnapshot?.profileVersion).toBe("v1");
    expect(reopened.project.getState().derived["obj-a"]?.status).toBe("dirty");
    expect(afterUndo.objects[0]?.transform).toEqual(objA.transform);
    reopened.disposeRuntime();
  });

  it("renders bound material version badges in ObjectStackTab and upgrades via StudioWorkspacePage impact preview modal", async () => {
    const matV2 = makeMaterialV2();
    vi.mocked(extractorApi.listGradientCardMaterials).mockResolvedValue({
      status: "ok",
      message: "ok",
      materials: [matV2],
    });

    const singleton = getProjectWorkspace();
    const baseDoc = singleton.project.getState().document;
    singleton.project.getState().replace({
      ...baseDoc,
      sources: [],
      objects: [],
      plate: {
        ...baseDoc.plate,
        materialSlots: [
          {
            id: "Bambu/Matte Red",
            directoryName: "Bambu/Matte Red",
            profileId: "prof-red-01",
            profileVersion: "v1",
            opticalFingerprint: "fp-v1",
          },
        ],
      },
    });

    render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ObjectStackTab),
          React.createElement(
            StudioWorkspacePage,
            null,
            React.createElement("div", null, "preview-child"),
          ),
        ),
      ),
    );

    const stackBadges = screen.getByTestId("stack-material-version-badges");
    expect(stackBadges.textContent).toContain("Bambu/Matte Red");
    expect(stackBadges.textContent).toContain("v1");

    const plateBadges = screen.getByTestId("plate-material-version-badges");
    expect(plateBadges.textContent).toContain("v1");

    await waitFor(() => {
      expect(screen.getByTestId("material-upgrade-available-banner")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("open-material-upgrade-modal-btn"));
    const modal = screen.getByTestId("material-upgrade-impact-modal");
    expect(modal.textContent).toContain("v1 → v2");

    fireEvent.click(screen.getByTestId("confirm-material-upgrade-btn"));
    await waitFor(() => {
      expect(
        getProjectWorkspace().project.getState().document.plate.materialSlots[0]?.profileVersion,
      ).toBe("v2");
    });

    await waitFor(() => {
      expect(screen.queryByTestId("material-upgrade-available-banner")).toBeNull();
    });
  });

  it("flushes unflushed live converter edits before upgradePlateMaterials so a single undo reverts to v1", async () => {
    const matV2 = makeMaterialV2();
    const workspace = createProjectWorkspace();

    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>'],
      "badge.svg",
      { type: "image/svg+xml" },
    );
    const assetId = await workspace.assets.add(svgFile);
    const source: SourceAsset = {
      id: assetId,
      sha256: assetId,
      filename: "badge.svg",
      mimeType: "image/svg+xml",
      byteLength: svgFile.size,
      kind: "svg",
      width: 100,
      height: 100,
    };
    const converterRecipe = exportConverterRecipe(
      {
        ...DEFAULT_STATE,
        source_version: "material",
        selectedMaterialDirNames: ["Bambu/Matte Red"],
        selectedMaterialVersions: { "Bambu/Matte Red": "v1" },
        quantize_colors: 16,
      } as ConverterState,
      useSettingsStore.getState(),
      "",
    );
    const split = splitConverterSettings(converterRecipe);
    const objA: ObjectDocument = {
      id: "obj-a",
      sourceId: assetId,
      name: "Badge A",
      placement: "plate",
      transform: {
        xMm: 20,
        yMm: 20,
        widthMm: 80,
        heightMm: 80,
        rotationDeg: 0,
        lockAspectRatio: true,
      },
      outline: { enabled: false, widthMm: 2.0 },
      workingImage: { assetId, revision: 1 },
      colorEdits: [],
      toolDrafts: {},
      editorCheckpointAssetId: null,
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
            id: "Bambu/Matte Red",
            directoryName: "Bambu/Matte Red",
            profileId: "prof-red-01",
            profileVersion: "v1",
            opticalFingerprint: "fp-v1",
            pinnedSnapshot: {
              directoryName: "Bambu/Matte Red",
              profileId: "prof-red-01",
              profileVersion: "v1",
              displayRgb: [210, 40, 40],
            },
          },
        ],
      },
    });

    const encoded = await encodeProjectArchive(
      workspace.project.getState().document,
      workspace.assets,
    );
    workspace.disposeRuntime();

    const reopened = createProjectWorkspace();
    const opened = await reopened.open(
      new File([encoded], "active-live-edits.samina.json", { type: "application/json" }),
      () => true,
    );
    expect(opened).toBe(true);
    expect(reopened.bridge.activeObjectId).toBe("obj-a");
    expect(reopened.project.getState().past).toHaveLength(0);

    // Make unflushed live converter edits on the active object before upgrading plate materials.
    useConverterStore.getState().setQuantizeColors(10);
    useConverterStore.getState().setEnableOutline(true);
    useConverterStore.getState().setOutlineWidth(1.2);
    expect(reopened.project.getState().document.objects[0]?.outline.enabled).toBe(false);
    expect(reopened.project.getState().past).toHaveLength(0);

    const upgrades = inspectPlateMaterialUpgrades(reopened.project.getState().document, [matV2]);
    expect(upgrades).toHaveLength(1);
    const upgraded = await reopened.upgradePlateMaterials(upgrades, [matV2]);
    expect(upgraded).toBe(true);

    // Live edits were flushed before the v2 set-plate transaction.
    const afterUpgrade = reopened.project.getState().document;
    expect(afterUpgrade.plate.materialSlots[0]?.profileVersion).toBe("v2");
    expect(afterUpgrade.objects[0]?.outline).toEqual({ enabled: true, widthMm: 1.2 });
    expect(afterUpgrade.objects[0]?.converterSettings?.base.quantize_colors).toBe(10);
    expect(reopened.project.getState().past.map((d) => d.plate.materialSlots[0]?.profileVersion)).toEqual([
      "v1",
      "v1",
    ]);

    // A single undo reverts the plate back to v1 while preserving the flushed live edits.
    const undone = await reopened.undo();
    expect(undone).toBe(true);
    expect(reopened.ui.getState().error).toBeNull();
    const afterUndo = reopened.project.getState().document;
    expect(afterUndo.plate.materialSlots[0]?.profileVersion).toBe("v1");
    expect(afterUndo.plate.materialSlots[0]?.pinnedSnapshot?.profileVersion).toBe("v1");
    expect(afterUndo.objects[0]?.outline).toEqual({ enabled: true, widthMm: 1.2 });
    expect(afterUndo.objects[0]?.converterSettings?.base.quantize_colors).toBe(10);
    expect(useConverterStore.getState().selectedMaterialVersions).toEqual({
      "Bambu/Matte Red": "v1",
    });
    expect(useConverterStore.getState().enable_outline).toBe(true);
    expect(useConverterStore.getState().outline_width).toBe(1.2);
    expect(useConverterStore.getState().quantize_colors).toBe(10);
    reopened.disposeRuntime();
  });

  it("keeps hasUnsavedChanges false when hydrating unpinned slots on a freshly opened legacy archive and batches material picker updates", async () => {
    const matV1 = makeMaterialV1();
    const workspace = createProjectWorkspace();

    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>'],
      "legacy.svg",
      { type: "image/svg+xml" },
    );
    const assetId = await workspace.assets.add(svgFile);
    const source: SourceAsset = {
      id: assetId,
      sha256: assetId,
      filename: "legacy.svg",
      mimeType: "image/svg+xml",
      byteLength: svgFile.size,
      kind: "svg",
      width: 100,
      height: 100,
    };
    const converterRecipe = exportConverterRecipe(
      {
        ...DEFAULT_STATE,
        source_version: "material",
        selectedMaterialDirNames: ["Bambu/Matte Red"],
      } as ConverterState,
      useSettingsStore.getState(),
      "",
    );
    const split = splitConverterSettings(converterRecipe);
    const objA: ObjectDocument = {
      id: "obj-legacy",
      sourceId: assetId,
      name: "Legacy Badge",
      placement: "plate",
      transform: {
        xMm: 20,
        yMm: 20,
        widthMm: 80,
        heightMm: 80,
        rotationDeg: 0,
        lockAspectRatio: true,
      },
      outline: { enabled: false, widthMm: 2.0 },
      workingImage: { assetId, revision: 1 },
      colorEdits: [],
      toolDrafts: {},
      editorCheckpointAssetId: null,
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
            id: "Bambu/Matte Red",
            directoryName: "Bambu/Matte Red",
            profileId: "prof-red-01",
            profileVersion: "unversioned",
          },
        ],
      },
    });
    const encoded = await encodeProjectArchive(
      workspace.project.getState().document,
      workspace.assets,
    );
    workspace.disposeRuntime();

    const reopened = createProjectWorkspace();
    const opened = await reopened.open(
      new File([encoded], "legacy-unpinned.samina.json", { type: "application/json" }),
      () => true,
    );
    expect(opened).toBe(true);
    expect(hasUnsavedChanges(reopened.project.getState())).toBe(false);

    reopened.syncMaterialLibraryBindings([matV1]);
    expect(reopened.project.getState().document.plate.materialSlots[0]?.profileVersion).toBe("v1");
    expect(hasUnsavedChanges(reopened.project.getState())).toBe(false);

    const pastBeforeBatch = reopened.project.getState().past.length;
    reopened.runPlatePresetBatch(() => {
      useConverterStore.getState().setSelectedMaterialVersions({
        "Bambu/Matte Red": "v1",
        "Bambu/Matte White": "v1",
      });
      useConverterStore.getState().setSelectedMaterialDirNames([
        "Bambu/Matte Red",
        "Bambu/Matte White",
      ]);
    });
    expect(reopened.project.getState().past.length).toBe(pastBeforeBatch + 1);
    reopened.disposeRuntime();
  });
});
