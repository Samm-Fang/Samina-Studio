import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import {
  ColorMode,
  type ExportMaterialSelection,
  type SelectionDocumentResponse,
} from "../api/types";
import { I18nProvider } from "../i18n/context";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { hasUnsavedChanges } from "../project/store";
import { createRecoveryStorage } from "../project/recovery";
import * as workspaceModule from "../project/workspace";
import { createProjectWorkspace } from "../project/workspace";
import { createDefaultImageEditAdjustments } from "../studio/imageEditorProcessor";
import ProjectToolbar from "../studio/ProjectToolbar";
import StudioWorkspacePage from "../studio/StudioWorkspacePage";

const mockedApi = vi.hoisted(() => ({
  regionReplace: vi.fn(),
  applyRecipeOverride: vi.fn(),
  clearRecipeOverride: vi.fn(),
  exportEditorProject: vi.fn(),
  getEditorCommitStatus: vi.fn(),
  getEditorSelection: vi.fn(),
  fetchExportMaterialSelection: vi.fn(),
  convertGeneratePlate: vi.fn(),
}));

vi.mock("../api/converter", async () => {
  const actual = await vi.importActual<typeof import("../api/converter")>("../api/converter");
  return {
    ...actual,
    regionReplace: mockedApi.regionReplace,
    applyRecipeOverride: mockedApi.applyRecipeOverride,
    clearRecipeOverride: mockedApi.clearRecipeOverride,
    exportEditorProject: mockedApi.exportEditorProject,
    getEditorCommitStatus: mockedApi.getEditorCommitStatus,
    getEditorSelection: mockedApi.getEditorSelection,
    fetchExportMaterialSelection: mockedApi.fetchExportMaterialSelection,
    convertGeneratePlate: mockedApi.convertGeneratePlate,
  };
});

vi.mock("../components/sections/BasicSettings", () => ({
  default: () => null,
}));
vi.mock("../studio/ProjectObjectList", () => ({
  default: () => createElement("div", { "data-testid": "mock-object-list" }),
}));
vi.mock("../studio/ObjectInspector", () => ({
  default: () => createElement("div", { "data-testid": "mock-inspector" }),
}));
vi.mock("../studio/ProjectLayoutCanvas", () => ({
  default: () => createElement("div", { "data-testid": "mock-layout-canvas" }),
}));
vi.mock("../hooks/useConverterDataInit", () => ({
  useConverterDataInit: () => {},
}));
vi.mock("../hooks/useConverterDropRouting", () => ({
  ConverterDropIntentBanner: () => null,
  useConverterDropRouting: () => ({ dropImportIntent: null }),
}));

function makeSelectionDoc(
  selectionRevision: number,
  contentRevision: number,
  selectedPixelCount = 120,
): SelectionDocumentResponse {
  return {
    selection_revision: selectionRevision,
    content_revision: contentRevision,
    selected_pixel_count: selectedPixelCount,
    selected_component_count: selectedPixelCount > 0 ? 1 : 0,
    selected_color_hexes: selectedPixelCount > 0 ? ["#ff0000"] : [],
    region_ids: selectedPixelCount > 0 ? ["region-1"] : [],
    components: [],
    contours: [],
    can_undo: true,
    can_redo: false,
    editor_content_revision: contentRevision,
  };
}

function installCanvasAndImageShims() {
  let urlCounter = 0;
  const blobUrlToBlob = new Map<string, Blob>();
  const blobDimensions = new WeakMap<Blob, { width: number; height: number }>();
  const sizeKeyDimensions = new Map<string, { width: number; height: number }>();
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:tx-test-${++urlCounter}`;
    if (blob instanceof Blob) blobUrlToBlob.set(url, blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
    blobUrlToBlob.delete(url);
  });

  vi.stubGlobal(
    "Image",
    class MockImage {
      private _src = "";
      naturalWidth = 8;
      naturalHeight = 4;
      width = 8;
      height = 4;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        this._src = value;
        const blob = blobUrlToBlob.get(value);
        const dims = blob
          ? (blobDimensions.get(blob) ?? sizeKeyDimensions.get(`${blob.size}:${blob.type}`))
          : undefined;
        this.naturalWidth = dims?.width ?? 8;
        this.naturalHeight = dims?.height ?? 4;
        this.width = this.naturalWidth;
        this.height = this.naturalHeight;
        if (value) queueMicrotask(() => this.onload?.());
      }
      get src() {
        return this._src;
      }
    },
  );

  const canvasBuffers = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((function (
    this: HTMLCanvasElement,
  ) {
    return {
      clearRect: () => {
        canvasBuffers.set(this, new Uint8ClampedArray(this.width * this.height * 4));
      },
      drawImage: (img: { naturalWidth?: number; naturalHeight?: number }) => {
        const w = this.width || img.naturalWidth || 8;
        const h = this.height || img.naturalHeight || 4;
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          data[i * 4] = 200;
          data[i * 4 + 1] = 80;
          data[i * 4 + 2] = 60;
          data[i * 4 + 3] = 255;
        }
        canvasBuffers.set(this, data);
      },
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: canvasBuffers.get(this) ?? new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (imageData: { data: Uint8ClampedArray }) => {
        canvasBuffers.set(this, new Uint8ClampedArray(imageData.data));
      },
    };
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext);

  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type = "image/png",
  ) {
    const buf = canvasBuffers.get(this) ?? new Uint8ClampedArray([1, 2, 3, 255]);
    const outBlob = new Blob([buf], { type });
    const dims = { width: this.width || 8, height: this.height || 4 };
    blobDimensions.set(outBlob, dims);
    sizeKeyDimensions.set(`${outBlob.size}:${outBlob.type}`, dims);
    callback(outBlob);
  });
}

describe("Step 1 project transaction lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("indexedDB", new IDBFactory());
    installCanvasAndImageShims();
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
    mockedApi.fetchExportMaterialSelection.mockResolvedValue({
      ready: true,
      slicer_id: "BambuStudio",
      machine_uid: "bbl:bambu-lab-h2d",
      nozzle_uid: "nozzle:0.4mm",
      device_profile_id: "BambuStudio:bbl:bambu-lab-h2d:0.4",
      machine_profile_id: "bbl:bambu-lab-h2d",
      build_plate_uid: "plate:textured-pei",
      materials: [],
      build_plates: [],
      issues: [],
    } satisfies ExportMaterialSelection);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.assign(window, { electronAPI: undefined });
  });

  it("completes local color edit + recipe override + clear override -> crop -> 90deg rotate -> undo -> save -> reopen -> continue editing", async () => {
    const workspace = createProjectWorkspace();
    const raster = new File(["raster-source-bytes"], "artwork.png", { type: "image/png" });
    expect(await workspace.importFiles([raster])).toBe(true);
    const objectId = workspace.project.getState().document.objects[0].id;
    await workspace.activate(objectId);

    // Seed an active preview session with a selected region and loaded LUT catalog entry
    useConverterStore.setState({
      sessionId: "sess-lifecycle-1",
      source_version: "legacy",
      lut_name: "test-lut",
      lut_names: ["test-lut"],
      lutListFull: [
        {
          name: "test-lut",
          path: "lut-preset/test-lut.npy",
          color_mode: ColorMode.FOUR_COLOR_RYBW,
        },
      ],
      previewImageUrl: "/api/files/preview-0.png",
      previewBaseImageUrl: "/api/files/preview-0.png",
      regionData: {
        regionId: "region-1",
        colorHex: "#ff0000",
        pixelCount: 120,
        previewUrl: "/api/files/preview-0.png",
      },
      selectionDocument: makeSelectionDoc(1, 1, 120),
    });

    // 1. Local color edit
    mockedApi.regionReplace.mockResolvedValueOnce({
      status: "ok",
      message: "replaced",
      preview_url: "/api/files/preview-color.png",
      can_undo: true,
      can_redo: false,
      selection: makeSelectionDoc(1, 2, 120),
    });
    await useConverterStore.getState().applyRegionReplace("00ff00");
    expect(useConverterStore.getState().regionReplacementCount).toBe(1);

    // 2. Recipe override on the same region
    mockedApi.applyRecipeOverride.mockResolvedValueOnce({
      status: "ok",
      message: "overridden",
      preview_url: "/api/files/preview-override.png",
      recipe_overrides: [{ region_id: "region-1", recipe: [1, 2, 1], layer_order: "Top2Bottom" }],
      can_undo: true,
      can_redo: false,
      selection: makeSelectionDoc(1, 3, 120),
    });
    await useConverterStore.getState().applyCustomRecipeOverride(["region-1"], [1, 2, 1]);
    expect(useConverterStore.getState().recipe_overrides).toHaveLength(1);

    // 3. Clear recipe override (preserves local color replacement)
    mockedApi.clearRecipeOverride.mockResolvedValueOnce({
      status: "ok",
      message: "cleared",
      preview_url: "/api/files/preview-cleared.png",
      recipe_overrides: [],
      can_undo: true,
      can_redo: false,
      selection: makeSelectionDoc(1, 4, 120),
    });
    await useConverterStore.getState().clearRecipeOverrides(["region-1"]);
    expect(useConverterStore.getState().recipe_overrides).toEqual([]);
    expect(useConverterStore.getState().regionReplacementCount).toBe(1);

    // 4. Crop (without explicit prior bridge.flush -> applyImageEdit syncs live edits in-place before pushing past!)
    const preCropCheckpoint = new File(["pre-crop-local-color-checkpoint"], "editor-pre-crop.bin");
    const postCropCheckpoint = new File(["post-crop-local-color-checkpoint"], "editor-post-crop.bin");
    const postRotateCheckpoint = new File(["post-rotate-local-color-checkpoint"], "editor-post-rotate.bin");
    mockedApi.getEditorSelection.mockResolvedValue(makeSelectionDoc(1, 4, 120));
    mockedApi.exportEditorProject.mockResolvedValueOnce(preCropCheckpoint);

    const historyBeforeCrop = workspace.project.getState().past.length;
    const cropResult = await workspace.applyImageEdit(objectId, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        crop: { x: 0, y: 0, width: 0.5, height: 1 },
      },
      transformCheckpoint: vi.fn().mockResolvedValue({
        checkpointFile: postCropCheckpoint,
        hasSurvivingEdits: true,
        retainedRecipeOverrides: 0,
        clippedRecipeOverrides: 0,
        prunedRecipeOverrides: 0,
        selectionRetained: true,
      }),
    });
    expect(cropResult).not.toBeNull();
    expect(workspace.project.getState().past).toHaveLength(historyBeforeCrop + 1);
    const croppedObj = workspace.project.getState().document.objects[0];
    expect(croppedObj.workingImage.revision).toBe(1);
    expect(croppedObj.editorCheckpointAssetId).not.toBeNull();

    // 5. 90deg rotate
    const rotateResult = await workspace.applyImageEdit(objectId, {
      adjustments: {
        ...createDefaultImageEditAdjustments(),
        rotationDeg: 90,
      },
      transformCheckpoint: vi.fn().mockResolvedValue({
        checkpointFile: postRotateCheckpoint,
        hasSurvivingEdits: true,
        retainedRecipeOverrides: 0,
        clippedRecipeOverrides: 0,
        prunedRecipeOverrides: 0,
        selectionRetained: true,
      }),
    });
    expect(rotateResult).not.toBeNull();
    expect(workspace.project.getState().past).toHaveLength(historyBeforeCrop + 2);
    expect(workspace.project.getState().document.objects[0].workingImage.revision).toBe(2);

    // 6. Undo once -> restores cropped state (rev 1); undo twice -> restores exact pre-crop color-edited state (rev 0 + pre-crop checkpoint!)
    expect(await workspace.undo()).toBe(true);
    expect(workspace.project.getState().document.objects[0].workingImage.revision).toBe(1);
    expect(
      await workspace.assets.get(workspace.project.getState().document.objects[0].editorCheckpointAssetId!).text(),
    ).toBe("post-crop-local-color-checkpoint");

    expect(await workspace.undo()).toBe(true);
    const restoredPreCropObj = workspace.project.getState().document.objects[0];
    expect(restoredPreCropObj.workingImage.revision).toBe(0);
    expect(restoredPreCropObj.editorCheckpointAssetId).not.toBeNull();
    expect(await workspace.assets.get(restoredPreCropObj.editorCheckpointAssetId!).text()).toBe(
      "pre-crop-local-color-checkpoint",
    );

    // Redo back to rotated state before saving
    expect(await workspace.redo()).toBe(true);
    expect(await workspace.redo()).toBe(true);
    expect(workspace.project.getState().document.objects[0].workingImage.revision).toBe(2);

    // 7. Save via Electron bridge
    let savedArchiveBytes: Uint8Array | null = null;
    const nativeSave = vi.fn().mockImplementation(async (payload: { filename: string; bytes: Uint8Array }) => {
      savedArchiveBytes = new Uint8Array(payload.bytes);
      return { status: "saved" };
    });
    Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });
    expect(await workspace.save()).toBe(true);
    expect(workspace.ui.getState().saved).toBe(true);
    expect(hasUnsavedChanges(workspace.project.getState())).toBe(false);
    expect(savedArchiveBytes).not.toBeNull();

    // 8. Reopen in a fresh workspace and verify checkpoint & history survived, then continue editing!
    useConverterStore.setState({ ...DEFAULT_STATE });
    const reopened = createProjectWorkspace();
    const archiveCopy = new Uint8Array(savedArchiveBytes!.byteLength);
    archiveCopy.set(savedArchiveBytes!);
    const archiveFile = new File([archiveCopy], "reopened.samina.json", { type: "application/json" });
    expect(await reopened.open(archiveFile, () => true)).toBe(true);
    expect(reopened.ui.getState().error).toBeNull();
    const reopenedObj = reopened.project.getState().document.objects[0];
    expect(reopenedObj.workingImage.revision).toBe(2);
    expect(reopenedObj.editorCheckpointAssetId).not.toBeNull();
    expect(await reopened.assets.get(reopenedObj.editorCheckpointAssetId!).text()).toBe(
      "post-rotate-local-color-checkpoint",
    );

    // Continue editing after reopen
    expect(await reopened.transformObject(reopenedObj.id, { xMm: 95, yMm: 110 })).toBe(true);
    expect(reopened.project.getState().document.objects[0].transform).toMatchObject({
      xMm: 95,
      yMm: 110,
    });
    expect(hasUnsavedChanges(reopened.project.getState())).toBe(true);
  });

  it("prevents deadlock on lost commit receipt (pending & query error), surfaces global sync banner, and resumes after reconciliation", async () => {
    const workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
    const raster = new File(["raster-bytes"], "deadlock.png", { type: "image/png" });
    expect(await workspace.importFiles([raster])).toBe(true);
    const objectId = workspace.project.getState().document.objects[0].id;
    await workspace.activate(objectId);

    const stopRecovery = workspace.startRecovery();
    try {
      await vi.waitFor(() => expect(workspace.ui.getState().recoveryCorrupt).toBe(false));

      useConverterStore.setState({
        sessionId: "sess-lost-receipt",
        source_version: "legacy",
        lut_name: "test-lut",
        previewImageUrl: "/api/files/preview.png",
        previewBaseImageUrl: "/api/files/preview.png",
        selectionDocument: makeSelectionDoc(1, 1, 100),
      });

      // Lost HTTP response + receipt returns "pending" -> contentCommitStatus = "unknown" with active barrier handle
      mockedApi.applyRecipeOverride.mockRejectedValueOnce(new Error("socket closed"));
      mockedApi.getEditorCommitStatus.mockResolvedValueOnce({
        status: "pending",
        operation_id: "lost-op-1",
        editor_content_revision: 1,
        visible_content_revision: 1,
      });
      await useConverterStore.getState().applyCustomRecipeOverride(["region-1"], [1, 1, 1]);
      expect(useConverterStore.getState().contentCommitStatus).toBe("unknown");

      // Render StudioWorkspacePage: global banner + sync button must be visible regardless of right-panel tab
      render(
        createElement(
          I18nProvider,
          null,
          createElement(StudioWorkspacePage, null, createElement("div", null, "preview-child")),
        ),
      );
      expect(screen.getByTestId("studio-commit-unknown-banner")).toBeInTheDocument();
      const syncBtn = screen.getByTestId("studio-sync-editor-commit-btn");
      expect(syncBtn).toBeEnabled();

      // save(), undo(), applyImageEdit(), exportPlate() MUST all fail fast without deadlocking!
      expect(await workspace.save()).toBe(false);
      expect(workspace.ui.getState().busy).toBe(false);
      expect(workspace.ui.getState().error).toBeTruthy();

      expect(await workspace.undo()).toBe(false);
      expect(workspace.ui.getState().busy).toBe(false);

      expect(
        await workspace.applyImageEdit(objectId, {
          adjustments: { ...createDefaultImageEditAdjustments(), rotationDeg: 90 },
        }),
      ).toBeNull();
      expect(workspace.ui.getState().busy).toBe(false);

      expect(await workspace.exportPlate()).toBeNull();
      expect(workspace.ui.getState().busy).toBe(false);

      // Reconcile query error keeps status "unknown" cleanly without hanging
      mockedApi.getEditorCommitStatus.mockRejectedValueOnce(new Error("network offline"));
      await act(async () => {
        fireEvent.click(syncBtn);
      });
      await waitFor(() => expect(mockedApi.getEditorCommitStatus).toHaveBeenCalledTimes(2));
      expect(useConverterStore.getState().contentCommitStatus).toBe("unknown");
      expect(screen.getByTestId("studio-commit-unknown-banner")).toBeInTheDocument();

      // Now reconcile succeeds -> barrier releases -> global banner disappears -> save() resumes!
      mockedApi.getEditorCommitStatus.mockResolvedValueOnce({
        status: "committed",
        operation_id: "lost-op-1",
        operation: "apply_recipe_override",
        editor_content_revision: 2,
        visible_content_revision: 2,
        selection_revision: 1,
        result: {
          preview_url: "/api/files/synced.png",
          recipe_overrides: [{ region_id: "region-1", recipe: [1, 1, 1], layer_order: "Top2Bottom" }],
          recipe_override_count: 1,
          region_replacement_count: 0,
          can_undo: true,
          can_redo: false,
        },
      });
      mockedApi.getEditorSelection.mockResolvedValue(makeSelectionDoc(1, 2, 100));
      await act(async () => {
        fireEvent.click(syncBtn);
      });
      await waitFor(() =>
        expect(useConverterStore.getState().contentCommitStatus).toBe("committed"),
      );
      expect(screen.queryByTestId("studio-commit-unknown-banner")).not.toBeInTheDocument();

      mockedApi.exportEditorProject.mockResolvedValueOnce(new File(["synced-cp"], "cp.bin"));
      const nativeSave = vi.fn().mockResolvedValue({ status: "saved" });
      Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });
      expect(await workspace.save()).toBe(true);
      expect(workspace.ui.getState().saved).toBe(true);
    } finally {
      stopRecovery();
    }
  });

  it("shows unsaved badge in ProjectToolbar, distinct recovery warning on post-save IDB failure, and Clear corrupt recovery button when all checkpoints are corrupt", async () => {
    // 1. Corrupt all IndexedDB recovery checkpoints before starting workspace
    const storage = createRecoveryStorage();
    await storage.write({
      projectId: "corrupt-1",
      name: "broken-a",
      savedAt: "2026-11-22T00:00:00Z",
      archive: new Blob(["not-json-1"]),
    });
    await storage.write({
      projectId: "corrupt-2",
      name: "broken-b",
      savedAt: "2026-11-22T00:01:00Z",
      archive: new Blob(["not-json-2"]),
    });

    const workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
    const stopRecovery = workspace.startRecovery();

    try {
      render(
        createElement(
          I18nProvider,
          null,
          createElement(StudioWorkspacePage, null, createElement("div", null, "preview-child")),
        ),
      );

      // Corrupt recovery banner + explicit Clear button must appear
      const corruptBanner = await screen.findByTestId("studio-corrupt-recovery");
      expect(corruptBanner).toBeInTheDocument();
      const clearBtn = screen.getByTestId("studio-clear-corrupt-recovery-btn");

      await act(async () => {
        fireEvent.click(clearBtn);
      });
      await waitFor(() => {
        expect(screen.queryByTestId("studio-corrupt-recovery")).not.toBeInTheDocument();
      });
      expect(workspace.ui.getState().recoveryCorrupt).toBe(false);
      expect(await storage.read()).toEqual([]);

      // Import object -> unsaved badge appears AND auto-recovery has resumed (writing valid checkpoint!)
      expect(await workspace.importFiles([new File(["img"], "clean.png", { type: "image/png" })])).toBe(true);
      await waitFor(() => {
        expect(screen.getByTestId("project-unsaved-badge")).toBeInTheDocument();
      });
      expect((await storage.read()).length).toBeGreaterThan(0);

      // Save succeeds via Electron while IndexedDB write fails -> badge disappears, saved status AND distinct recovery warning both visible!
      const nativeSave = vi.fn().mockResolvedValue({ status: "saved" });
      Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });
      const openSpy = vi.spyOn(globalThis.indexedDB, "open").mockImplementation(() => {
        throw new Error("IDBBlocked");
      });
      await act(async () => {
        expect(await workspace.save()).toBe(true);
      });
      openSpy.mockRestore();

      expect(screen.queryByTestId("project-unsaved-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("studio-saved-status")).toBeInTheDocument();
      expect(screen.getByTestId("studio-recovery-warning")).toHaveTextContent("IDBBlocked");
    } finally {
      stopRecovery();
    }
  });

  it("keeps ProjectToolbar unsaved badge visible when Electron save fails or is canceled", async () => {
    const workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
    expect(await workspace.importFiles([new File(["img"], "dirty.png", { type: "image/png" })])).toBe(true);

    render(
      createElement(
        I18nProvider,
        null,
        createElement(ProjectToolbar, { onImport: () => {} }),
      ),
    );
    expect(screen.getByTestId("project-unsaved-badge")).toBeInTheDocument();

    const nativeSave = vi.fn().mockResolvedValueOnce({ status: "error", code: "write-failed" });
    Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });
    await act(async () => {
      expect(await workspace.save()).toBe(false);
    });
    expect(screen.getByTestId("project-unsaved-badge")).toBeInTheDocument();

    nativeSave.mockResolvedValueOnce({ status: "canceled" });
    await act(async () => {
      expect(await workspace.save()).toBe(false);
    });
    expect(screen.getByTestId("project-unsaved-badge")).toBeInTheDocument();
  });
});
