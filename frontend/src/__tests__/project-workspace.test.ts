import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore, type SettingsState } from "../stores/settingsStore";
import * as systemApi from "../api/system";
import type { PrinterInfo } from "../api/types";
import { createProjectWorkspace, sanitizeProjectFilenameBase } from "../project/workspace";
import { hasUnsavedChanges } from "../project/store";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import { IDBFactory } from "fake-indexeddb";
import { createRecoveryStorage } from "../project/recovery";
import { createModelTextureDocument } from "../modelTexture/document";

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  useConverterStore.setState({ ...DEFAULT_STATE });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function svg(name = "same.svg") {
  return new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><path fill="red" d="M0 0H100V50H0Z"/></svg>'], name, { type: "image/svg+xml" });
}

const savedDeviceSettings = {
  printerModel: "bambu-a1", slicerSoftware: "OrcaSlicer", nozzleSize: "0.2",
  deviceProfileId: "OrcaSlicer:bbl:bambu-lab-a1:0.2", buildPlateId: "textured-plate",
  custom3mfTemplateId: "saved-template", svgPixelsPerMm: 18,
  materialDeltaE00Tolerance: 1.7, enableBaseLayerHeightModifier: false,
  enableWipeTowerAutoPlacement: false,
} satisfies Partial<SettingsState>;

const currentDeviceSettings = {
  printerModel: "bambu-h2d", slicerSoftware: "BambuStudio", nozzleSize: "0.4",
  deviceProfileId: "BambuStudio:bbl:bambu-lab-h2d:0.4", buildPlateId: "smooth-plate",
  custom3mfTemplateId: "current-template", svgPixelsPerMm: 8,
  materialDeltaE00Tolerance: 0.3, enableBaseLayerHeightModifier: true,
  enableWipeTowerAutoPlacement: true,
  buildPlateSelections: { "machine:bambu-h2d": "smooth-plate" },
} satisfies Partial<SettingsState>;

function mockDeviceRegistry() {
  const printers: PrinterInfo[] = [savedDeviceSettings, currentDeviceSettings].map(settings => ({
    id: settings.printerModel, display_name: settings.printerModel, brand: "Bambu Lab",
    bed_width: 256, bed_depth: 256, bed_height: 256,
    supported_nozzle_sizes: [settings.nozzleSize], supported_slicers: [settings.slicerSoftware],
    device_profiles: [{
      device_profile_id: settings.deviceProfileId, machine_profile_id: `machine:${settings.printerModel}`,
      slicer_id: settings.slicerSoftware, nozzle_size: settings.nozzleSize,
      source_profile_name: settings.printerModel, revision: "1", supported: true,
      build_plates: [{ id: settings.buildPlateId, display_name: settings.buildPlateId, image_url: "" }],
    }],
  }));
  vi.spyOn(systemApi, "saveSettings").mockResolvedValue({ status: "success", message: "saved" });
  return vi.spyOn(systemApi, "getPrinters").mockResolvedValue(printers);
}

describe("project workspace with the real converter adapter", () => {
  it("retains a recovery checkpoint for model-only projects without undo history", async () => {
    const workspace = createProjectWorkspace();
    const stop = workspace.startRecovery();
    try {
      await vi.waitFor(() => expect(workspace.ui.getState().recoveryReady).toBe(true));
      const file = new File(["solid example\nendsolid example"], "example.stl");
      const assetId = await workspace.assets.add(file);
      const document = {
        ...workspace.project.getState().document,
        id: "model-document",
        modelTexture: {
          ...createModelTextureDocument(), model: { assetId, filename: file.name, byteLength: file.size },
        },
      };
      const archive = await encodeProjectArchive(document, workspace.assets);
      expect(await workspace.open(new File([archive], "model.sami"), () => true)).toBe(true);
      expect(workspace.project.getState().past).toHaveLength(0);
      const { checkpoints } = await createRecoveryStorage().readWithDiagnostics();
      expect(checkpoints[0]?.projectId).toBe(document.id);
      const recovered = await decodeProjectArchive(checkpoints[0].archive);
      expect(recovered.document.modelTexture).toEqual(document.modelTexture);
      expect(await recovered.assets.get(assetId).text()).toBe(await file.text());
    } finally {
      stop();
      workspace.disposeRuntime();
    }
  });

  it("does not discard an unsaved model-only project when replacing the project is cancelled", async () => {
    const workspace = createProjectWorkspace();
    const file = new File(["solid example\nendsolid example"], "example.stl");
    const assetId = await workspace.assets.add(file);
    workspace.project.getState().execute({ type: "set-model-texture", document: {
      ...createModelTextureDocument(), model: { assetId, filename: file.name, byteLength: file.size },
    } });
    const original = workspace.project.getState().document;
    const archive = await encodeProjectArchive({ ...original, id: "replacement", modelTexture: undefined }, workspace.assets);
    const confirm = vi.fn(() => false);
    expect(await workspace.open(new File([archive], "replacement.samina.json"), confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(workspace.project.getState().document).toBe(original);
    expect(workspace.assets.get(assetId)).toBe(file);
  });

  it("synchronizes precise layout dimensions to the converter and preserves them on flush and object switching", async () => {
    const workspace = createProjectWorkspace();
    const preciseSvg = new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 137 53"/>'], "ratio.svg", { type: "image/svg+xml" });
    expect(await workspace.importFiles([preciseSvg, svg("other.svg")])).toBe(true);
    await workspace.bridge.flush();
    const [first, other] = workspace.project.getState().document.objects;
    const ratio = first.transform.widthMm / first.transform.heightMm;
    const width = 73.987654321;
    const height = width / ratio;
    const historyLength = workspace.project.getState().past.length;
    expect(await workspace.transformObject(first.id, { widthMm: width })).toBe(true);
    expect(workspace.project.getState().past).toHaveLength(historyLength + 1);
    expect(useConverterStore.getState().target_width_mm).toBe(width);
    expect(useConverterStore.getState().target_height_mm).toBeCloseTo(height, 13);
    const resized = workspace.project.getState().document;
    await workspace.bridge.flush();
    expect(workspace.project.getState().document).toBe(resized);
    expect(workspace.project.getState().past).toHaveLength(historyLength + 1);
    expect(await workspace.activate(other.id)).toBe(true);
    expect(await workspace.activate(first.id)).toBe(true);
    expect(useConverterStore.getState().target_height_mm).toBeCloseTo(height, 13);
    expect(workspace.project.getState().document.objects[1]).toEqual(other);
    expect(await workspace.transformObject(first.id, { lockAspectRatio: false, widthMm: 58.1234, heightMm: 27.9876 })).toBe(true);
    expect(useConverterStore.getState()).toMatchObject({ target_width_mm: 58.1234, target_height_mm: 27.9876 });
    const unlocked = workspace.project.getState().document;
    await workspace.bridge.flush();
    expect(workspace.project.getState().document).toBe(unlocked);
  });

  it("moves and rotates in one history step and restores the real editor through undo and redo", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg()])).toBe(true);
    await workspace.bridge.flush();
    const before = workspace.project.getState();
    const object = before.document.objects[0];
    const editor = useConverterStore.getState();
    expect(await workspace.transformObject(object.id, { xMm: 81.25, yMm: 97.5, rotationDeg: 37.25 }, object.transform)).toBe(true);
    const moved = workspace.project.getState().document;
    expect(moved.objects[0].transform).toMatchObject({ xMm: 81.25, yMm: 97.5, rotationDeg: 37.25 });
    expect(workspace.project.getState().past).toHaveLength(before.past.length + 1);
    expect(useConverterStore.getState()).toBe(editor);
    expect(await workspace.undo()).toBe(true);
    expect(workspace.project.getState().document).toEqual(before.document);
    expect(useConverterStore.getState().target_width_mm).toBe(object.transform.widthMm);
    expect(await workspace.redo()).toBe(true);
    expect(workspace.project.getState().document).toEqual(moved);
    await workspace.bridge.flush();
    expect(workspace.project.getState().document).toEqual(moved);
  });

  it("rejects a stale drag after newer layout edits without adding history", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg()])).toBe(true);
    await workspace.bridge.flush();
    const initial = workspace.project.getState().document.objects[0];
    expect(await workspace.transformObject(initial.id, { xMm: 80, rotationDeg: 25 })).toBe(true);
    const newer = workspace.project.getState();
    expect(await workspace.transformObject(initial.id, { xMm: 10, yMm: 10 }, initial.transform)).toBe(false);
    expect(workspace.ui.getState().error).toMatch(/changed while editing/i);
    expect(workspace.project.getState().document).toBe(newer.document);
    expect(workspace.project.getState().past).toBe(newer.past);
  });

  it("checks a drag's expected transform after flushing pending converter dimensions", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg()])).toBe(true);
    await workspace.bridge.flush();
    const initial = workspace.project.getState().document.objects[0];
    useConverterStore.getState().setTargetWidthMm(82);
    expect(await workspace.transformObject(initial.id, { xMm: 5 }, initial.transform)).toBe(false);
    expect(workspace.ui.getState().error).toMatch(/changed while editing/i);
    const current = workspace.project.getState().document.objects[0];
    expect(current.transform.widthMm).toBe(82);
    expect(current.transform.xMm).toBe(initial.transform.xMm);
    expect(useConverterStore.getState().target_width_mm).toBe(82);
  });

  it("reports invalid layout edits while preserving document, editor and history", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg()])).toBe(true);
    await workspace.bridge.flush();
    const before = workspace.project.getState();
    const editor = useConverterStore.getState();
    const id = before.document.objects[0].id;
    expect(await workspace.transformObject(id, { widthMm: 25, heightMm: 25 })).toBe(false);
    expect(workspace.ui.getState().error).toMatch(/aspect ratio/i);
    expect(workspace.project.getState().document).toBe(before.document);
    expect(workspace.project.getState().past).toBe(before.past);
    expect(useConverterStore.getState()).toBe(editor);
  });

  it("arranges the real project as one reversible step and keeps pending objects unchanged", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg("first.svg"), svg("second.svg"), svg("pending.svg")])).toBe(true);
    const [first, second, pending] = workspace.project.getState().document.objects;
    expect(await workspace.transformObject(first.id, { widthMm: 40, rotationDeg: 90 })).toBe(true);
    expect(await workspace.transformObject(second.id, { widthMm: 50 })).toBe(true);
    expect(await workspace.togglePlacement(pending.id)).toBe(true);
    await workspace.bridge.flush();
    const before = workspace.project.getState();
    expect(await workspace.arrange({ gapMm: 4.125 })).toBe(true);
    const arranged = workspace.project.getState().document;
    expect(workspace.project.getState().past).toHaveLength(before.past.length + 1);
    expect(arranged.objects[2]).toEqual(before.document.objects[2]);
    expect(arranged.objects[1].transform.xMm - arranged.objects[1].transform.widthMm / 2 -
      (arranged.objects[0].transform.xMm + arranged.objects[0].transform.heightMm / 2)).toBeCloseTo(4.125, 12);
    expect(await workspace.undo()).toBe(true);
    expect(workspace.project.getState().document).toEqual(before.document);
    expect(await workspace.redo()).toBe(true);
    expect(workspace.project.getState().document).toEqual(arranged);
    await workspace.bridge.flush();
    expect(workspace.project.getState().document).toEqual(arranged);
  });

  it("leaves the whole real layout and history unchanged when an object cannot fit", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg("fits.svg"), svg("too-large.svg")])).toBe(true);
    const second = workspace.project.getState().document.objects[1];
    expect(await workspace.transformObject(second.id, { widthMm: 1000 })).toBe(true);
    await workspace.bridge.flush();
    const before = workspace.project.getState();
    expect(await workspace.arrange({ gapMm: 3 })).toBe(false);
    expect(workspace.ui.getState().error).toMatch(/too-large.svg/);
    expect(workspace.project.getState().document).toBe(before.document);
    expect(workspace.project.getState().past).toBe(before.past);
  });

  it("deselects without deleting or adding history and reactivates the original SVG and dimensions", async () => {
    const workspace = createProjectWorkspace();
    const original = svg();
    expect(await workspace.importFiles([original])).toBe(true);
    const id = workspace.project.getState().document.objects[0].id;
    expect(await workspace.transformObject(id, { widthMm: 77.123456 })).toBe(true);
    await workspace.bridge.flush();
    const before = workspace.project.getState();
    expect(await workspace.deselect()).toBe(true);
    expect(workspace.project.getState().selectedObjectId).toBeNull();
    expect(workspace.bridge.activeObjectId).toBeNull();
    expect(useConverterStore.getState().imageFile).toBeNull();
    expect(workspace.project.getState().document).toBe(before.document);
    expect(workspace.project.getState().past).toBe(before.past);
    expect(await workspace.activate(id)).toBe(true);
    expect(useConverterStore.getState().target_width_mm).toBe(77.123456);
    expect(await useConverterStore.getState().imageFile!.text()).toBe(await original.text());
    expect(workspace.project.getState().past).toBe(before.past);
  });

  it("restores an empty project's plate before the first import without manufacturing an image", async () => {
    mockDeviceRegistry();
    useSettingsStore.setState(savedDeviceSettings);
    useConverterStore.setState({ source_version: "material", selectedMaterialDirNames: ["saved-material"],
      materialLayerCount: 7, spacer_thick: 0.8, base_spacer_thick: 0.8 });
    const savedWorkspace = createProjectWorkspace();
    const saved = savedWorkspace.project.getState().document;
    const archive = await encodeProjectArchive(saved, savedWorkspace.assets);
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState(currentDeviceSettings);
    const reopened = createProjectWorkspace();
    expect(await reopened.open(new File([archive], "empty.samina.json"), () => true)).toBe(true);
    expect(reopened.project.getState().document).toEqual(saved);
    expect(useConverterStore.getState()).toMatchObject({ imageFile: null, source_version: "material",
      selectedMaterialDirNames: ["saved-material"], materialLayerCount: 7, spacer_thick: 0.8 });
    const { svgPixelsPerMm: _objectSetting, ...plateSettings } = savedDeviceSettings;
    expect(useSettingsStore.getState()).toMatchObject(plateSettings);
    expect(await reopened.importFiles([svg()])).toBe(true);
    expect(reopened.project.getState().document.objects).toHaveLength(1);
    expect(reopened.project.getState().document.plate.converterSettings).toEqual(saved.plate.converterSettings);
    expect(useConverterStore.getState().selectedMaterialDirNames).toEqual(["saved-material"]);
  });

  it("restores saved device and matching settings on reopen and retains them on the next flush", async () => {
    mockDeviceRegistry();
    useSettingsStore.setState(savedDeviceSettings);
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg()]);
    expect(workspace.ui.getState().error).toBeNull();
    useConverterStore.getState().setTargetWidthMm(72);
    await workspace.bridge.flush();
    const saved = workspace.project.getState().document;
    const archive = await encodeProjectArchive(saved, workspace.assets);

    useSettingsStore.setState(currentDeviceSettings);
    useConverterStore.getState().setTargetWidthMm(99);
    expect(await workspace.open(new File([archive], "device-settings.samina.json"), () => true)).toBe(true);
    expect(workspace.ui.getState().error).toBeNull();
    expect(useSettingsStore.getState()).toMatchObject(savedDeviceSettings);
    expect(useSettingsStore.getState().buildPlateSelections["machine:bambu-a1"]).toBe(savedDeviceSettings.buildPlateId);
    expect(useConverterStore.getState().target_width_mm).toBe(72);
    expect(systemApi.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      printer_model: savedDeviceSettings.printerModel,
      slicer_software: savedDeviceSettings.slicerSoftware,
      nozzle_size: savedDeviceSettings.nozzleSize,
      device_profile_id: savedDeviceSettings.deviceProfileId,
      build_plate_id: savedDeviceSettings.buildPlateId,
      custom_3mf_template_id: savedDeviceSettings.custom3mfTemplateId,
      svg_pixels_per_mm: savedDeviceSettings.svgPixelsPerMm,
      material_delta_e00_tolerance: savedDeviceSettings.materialDeltaE00Tolerance,
      enable_base_layer_height_modifier: savedDeviceSettings.enableBaseLayerHeightModifier,
      enable_wipe_tower_auto_placement: savedDeviceSettings.enableWipeTowerAutoPlacement,
    }));

    await workspace.bridge.flush();
    const reopened = workspace.project.getState().document;
    expect(reopened.plate.converterSettings).toEqual(saved.plate.converterSettings);
    expect(reopened.objects[0].converterSettings?.base.svg_pixels_per_mm).toBe(savedDeviceSettings.svgPixelsPerMm);
    expect(reopened.plate.converterSettings?.source?.material_delta_e00_tolerance).toBe(savedDeviceSettings.materialDeltaE00Tolerance);
  });

  it.each(["offline", "missing-build-plate", "missing-machine-profile"] as const)(
    "keeps the current editor and settings when the saved device registry is %s",
    async failure => {
      const registry = mockDeviceRegistry();
      useSettingsStore.setState(savedDeviceSettings);
      const workspace = createProjectWorkspace();
      await workspace.importFiles([svg()]);
      expect(workspace.ui.getState().error).toBeNull();
      await workspace.bridge.flush();
      const archive = await encodeProjectArchive(workspace.project.getState().document, workspace.assets);
      useSettingsStore.setState(currentDeviceSettings);
      useConverterStore.getState().setTargetWidthMm(99);
      await workspace.bridge.flush();
      const document = workspace.project.getState().document;
      const editor = useConverterStore.getState();
      const settings = useSettingsStore.getState();
      const active = workspace.bridge.activeObjectId;
      if (failure === "offline") registry.mockRejectedValue(new Error("registry offline"));
      else {
        const printers = await registry();
        registry.mockResolvedValue(printers.map(printer => ({
          ...printer,
          device_profiles: printer.device_profiles?.map(profile => ({
            ...profile,
            ...(failure === "missing-build-plate" ? { build_plates: [] } : { machine_profile_id: undefined }),
          })),
        })));
      }

      expect(await workspace.open(new File([archive], "unavailable-device.samina.json"), () => true)).toBe(false);
      expect(workspace.ui.getState().error).toMatch(failure === "offline" ? /registry offline/ : /build plate.*unavailable/);
      expect(workspace.project.getState().document).toBe(document);
      expect(workspace.bridge.activeObjectId).toBe(active);
      expect(useConverterStore.getState()).toBe(editor);
      expect(useSettingsStore.getState()).toBe(settings);
    },
  );

  it.each(["unbound", "saved"] as const)(
    "a failed desktop open never redirects Ctrl+S to the rejected file (original: %s)",
    async binding => {
      const registry = mockDeviceRegistry();
      useSettingsStore.setState(savedDeviceSettings);
      const workspace = createProjectWorkspace();
      expect(await workspace.importFiles([svg()])).toBe(true);
      await workspace.bridge.flush();
      const archive = await encodeProjectArchive(workspace.project.getState().document, workspace.assets);
      const original = { filePath: "D:/A.sami", mtimeMs: 123, sha256: "a".repeat(64) };
      const rejected = { filePath: "D:/B.sami", mtimeMs: 456, sha256: "b".repeat(64) };
      const nativeSave = vi.fn().mockResolvedValue({ status: "canceled" });
      vi.stubGlobal("electronAPI", { saveGeneratedFile: nativeSave });
      try {
        if (binding === "saved") {
          nativeSave.mockResolvedValueOnce({ status: "saved", ...original });
          expect(await workspace.save()).toBe(true);
        }
        useSettingsStore.setState(currentDeviceSettings);
        useConverterStore.getState().setTargetWidthMm(99);
        await workspace.bridge.flush();
        const document = workspace.project.getState().document;
        registry.mockRejectedValueOnce(new Error("registry offline"));
        expect(await workspace.open(new File([archive], "B.sami"), () => true, rejected)).toBe(false);
        expect(workspace.ui.getState().error).toMatch(/registry offline/);
        expect(workspace.project.getState().document).toBe(document);
        nativeSave.mockClear();
        expect(await workspace.save()).toBe(false);
        expect(nativeSave).toHaveBeenCalledOnce();
        const [payload] = nativeSave.mock.calls[0];
        if (binding === "saved") {
          expect(payload).toMatchObject({
            saveInPlace: true,
            expectedFilePath: original.filePath,
            expectedMtimeMs: original.mtimeMs,
            expectedSha256: original.sha256,
          });
        } else {
          expect(payload).not.toHaveProperty("expectedFilePath");
          expect(payload).not.toHaveProperty("saveInPlace");
        }
      } finally {
        workspace.disposeRuntime();
      }
    },
  );

  it("forgets the old in-place path if Save As succeeds without new file metadata", async () => {
    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg()])).toBe(true);
    const nativeSave = vi.fn()
      .mockResolvedValueOnce({ status: "saved", filePath: "D:/A.sami", mtimeMs: 123, sha256: "a".repeat(64) })
      .mockResolvedValueOnce({ status: "saved" })
      .mockResolvedValueOnce({ status: "canceled" });
    vi.stubGlobal("electronAPI", { saveGeneratedFile: nativeSave });
    try {
      expect(await workspace.save()).toBe(true);
      expect(await workspace.saveAs()).toBe(true);
      expect(await workspace.save()).toBe(false);
      expect(nativeSave.mock.calls[2][0]).not.toHaveProperty("expectedFilePath");
      expect(nativeSave.mock.calls[2][0]).not.toHaveProperty("saveInPlace");
    } finally {
      workspace.disposeRuntime();
    }
  });

  it("offers the previous valid recovery when the latest checkpoint is corrupt", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg()]);
    await workspace.bridge.flush();
    const { document, past, future } = workspace.project.getState();
    const archive = await encodeProjectArchive(document, workspace.assets, { past, future });
    const storage = createRecoveryStorage();
    const good = { projectId: document.id, name: "recoverable", savedAt: "2026-11-08T00:00:00Z", archive };
    await storage.write(good);
    await storage.write({ ...good, name: "corrupt", archive: new Blob(["broken"]) });
    useConverterStore.setState({ ...DEFAULT_STATE });
    const reopened = createProjectWorkspace();
    const stop = reopened.startRecovery();
    try {
      await vi.waitFor(() => expect(reopened.ui.getState().recovery?.name).toBe("recoverable"));
      expect(reopened.project.getState().document.objects).toEqual([]);
      await reopened.restoreRecovery(() => true);
      expect(reopened.ui.getState().error).toBeNull();
      expect(reopened.project.getState().document).toEqual(document);
      expect(reopened.project.getState().savedDocument).toBeNull();
      expect(useConverterStore.getState().imageFile).not.toBeNull();
    } finally { stop(); }
  });
  it("deletes and restores objects through project undo/redo including the last object", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg()]);
    const id = workspace.project.getState().document.objects[0].id;
    useConverterStore.getState().setTargetWidthMm(63);
    await workspace.remove(id);
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.project.getState().document.objects).toEqual([]);
    expect(useConverterStore.getState().imageFile).toBeNull();
    await workspace.undo();
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.project.getState().document.objects[0].id).toBe(id);
    expect(useConverterStore.getState().target_width_mm).toBe(63);
    await workspace.redo();
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.project.getState().document.objects).toEqual([]);
    expect(useConverterStore.getState().imageFile).toBeNull();
  });

  it("preserves deleted object bytes in a saved history and can undo after reopening", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg(), svg("second.svg")]);
    const first = workspace.project.getState().document.objects[0].id;
    await workspace.remove(first);
    expect(workspace.ui.getState().error).toBeNull();
    const { document, past, future } = workspace.project.getState();
    const blob = await encodeProjectArchive(document, workspace.assets, { past, future });
    await workspace.open(new File([blob], "with-history.samina.json"), () => true);
    expect(workspace.ui.getState().error).toBeNull();
    await workspace.undo();
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.project.getState().document.objects.map(object => object.id)).toContain(first);
  });
  it("opens a saved multi-object project with independent settings and original SVG bytes", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg(), svg("second.svg")]);
    const ids = workspace.project.getState().document.objects.map(object => object.id);
    useConverterStore.getState().setTargetWidthMm(72);
    await workspace.activate(ids[1]);
    useConverterStore.getState().setTargetWidthMm(48);
    await workspace.bridge.flush();
    const captured = workspace.project.getState().document;
    const blob = await encodeProjectArchive(captured, workspace.assets);
    useConverterStore.getState().setTargetWidthMm(99);
    const confirm = vi.fn(() => true);
    await workspace.open(new File([blob], "art.samina.json"), confirm);
    expect(workspace.ui.getState().error).toBeNull();
    expect(confirm).toHaveBeenCalledOnce();
    expect(workspace.project.getState().document).toEqual(captured);
    await workspace.activate(ids[0]);
    expect(useConverterStore.getState().target_width_mm).toBe(72);
    expect(await useConverterStore.getState().imageFile!.text()).toBe(await svg().text());
    await workspace.activate(ids[1]);
    expect(workspace.ui.getState().error).toBeNull();
    expect(useConverterStore.getState().target_width_mm).toBe(48);
  });

  it("cancellation and corrupt archives preserve the current editor", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg()]);
    const blob = await encodeProjectArchive(workspace.project.getState().document, workspace.assets);
    useConverterStore.getState().setTargetWidthMm(66);
    const active = workspace.bridge.activeObjectId;
    await workspace.open(new File([blob], "art.samina.json"), () => false);
    expect(workspace.ui.getState().error).toBeNull();
    expect(useConverterStore.getState().target_width_mm).toBe(66);
    expect(workspace.bridge.activeObjectId).toBe(active);
    const document = workspace.project.getState().document;
    const confirm = vi.fn(() => true);
    await workspace.open(new File(["{}"], "broken.samina.json"), confirm);
    expect(confirm).not.toHaveBeenCalled();
    expect(workspace.ui.getState().error).toMatch(/Unsupported/);
    expect(workspace.project.getState().document).toBe(document);
    expect(useConverterStore.getState().target_width_mm).toBe(66);
  });
  it("imports multiple SVGs as editable objects and restores each object's dimensions and outline", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg(), svg()]);
    expect(workspace.ui.getState().error).toBeNull();
    const [first, second] = workspace.project.getState().document.objects;
    expect(first.id).not.toBe(second.id);
    expect(useConverterStore.getState().batchMode).toBe(false);
    expect(useConverterStore.getState().imageFile).not.toBeNull();
    useConverterStore.getState().setTargetWidthMm(80);
    useConverterStore.getState().setEnableOutline(true);
    useConverterStore.getState().setOutlineWidth(1.5);
    await workspace.activate(second.id);
    expect(workspace.ui.getState().error).toBeNull();
    expect(useConverterStore.getState().target_width_mm).toBe(second.transform.widthMm);
    expect(useConverterStore.getState().enable_outline).toBe(false);
    await workspace.activate(first.id);
    expect(workspace.ui.getState().error).toBeNull();
    expect(useConverterStore.getState().target_width_mm).toBe(80);
    expect(useConverterStore.getState().outline_width).toBe(1.5);
    expect(useConverterStore.getState().enable_outline).toBe(true);
  });

  it("keeps existing objects when another file is imported and duplicates with independent settings", async () => {
    const workspace = createProjectWorkspace();
    await workspace.importFiles([svg()]);
    const firstId = workspace.project.getState().document.objects[0].id;
    useConverterStore.getState().setTargetWidthMm(75);
    await workspace.importFiles([svg("second.svg")]);
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.project.getState().document.objects).toHaveLength(2);
    expect(workspace.project.getState().document.objects[0].transform.widthMm).toBe(75);
    await workspace.duplicate(firstId);
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.project.getState().document.objects).toHaveLength(3);
    useConverterStore.getState().setTargetWidthMm(60);
    await workspace.activate(firstId);
    expect(workspace.ui.getState().error).toBeNull();
    expect(useConverterStore.getState().target_width_mm).toBe(75);
    expect(workspace.project.getState().document.objects[2].transform.widthMm).toBe(60);
  });

  it("sanitizes unsafe Windows/Electron project names, translates save errors, keeps dirty on failure/cancel/download, and preserves saved status if recovery write fails", async () => {
    expect(sanitizeProjectFilenameBase("My:Art/Project*2026?")).toBe("My Art Project 2026");
    expect(sanitizeProjectFilenameBase("...hidden.. ")).toBe("hidden");
    expect(sanitizeProjectFilenameBase("poster.sami")).toBe("poster");
    expect(sanitizeProjectFilenameBase("poster.samina")).toBe("poster");
    expect(sanitizeProjectFilenameBase("poster.samina.json")).toBe("poster");
    expect(sanitizeProjectFilenameBase("poster.json")).toBe("poster");
    expect(sanitizeProjectFilenameBase("CON")).toBe("untitled");
    expect(sanitizeProjectFilenameBase("lpt1.backup")).toBe("untitled");
    expect(sanitizeProjectFilenameBase(":::")).toBe("untitled");
    expect(sanitizeProjectFilenameBase("a".repeat(200)).length).toBe(140);

    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([svg()])).toBe(true);
    workspace.project.setState((prev) => ({
      document: { ...prev.document, name: "CON:bad/name?.samina.json" },
    }));

    const nativeSave = vi.fn();
    Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });

    // 1. write-failed -> translated error (not raw i18n key), dirty stays true, saved stays false
    nativeSave.mockResolvedValueOnce({ status: "error", code: "write-failed" });
    expect(await workspace.save()).toBe(false);
    expect(nativeSave).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "CON bad name.sami",
        purpose: "project",
      }),
    );
    expect(workspace.ui.getState().error).not.toBe("file_save_failed");
    expect(workspace.ui.getState().error).toBeTruthy();
    expect(workspace.ui.getState().saved).toBe(false);
    expect(hasUnsavedChanges(workspace.project.getState())).toBe(true);

    // 2. Reserved exact name "CON" sanitizes to "untitled.sami" and too-large translates cleanly
    workspace.project.setState((prev) => ({
      document: { ...prev.document, name: "CON" },
    }));
    nativeSave.mockResolvedValueOnce({ status: "error", code: "too-large" });
    expect(await workspace.save()).toBe(false);
    expect(nativeSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ filename: "untitled.sami", purpose: "project" }),
    );
    expect(workspace.ui.getState().error).not.toBe("file_save_too_large");
    expect(workspace.ui.getState().error).toBeTruthy();
    expect(workspace.ui.getState().saved).toBe(false);
    expect(hasUnsavedChanges(workspace.project.getState())).toBe(true);

    // 3. canceled -> no error, dirty stays true, saved stays false
    nativeSave.mockResolvedValueOnce({ status: "canceled" });
    expect(await workspace.save()).toBe(false);
    expect(workspace.ui.getState().error).toBeNull();
    expect(workspace.ui.getState().saved).toBe(false);
    expect(hasUnsavedChanges(workspace.project.getState())).toBe(true);

    // 4. browser download-started -> dirty stays true, saved stays false
    Object.assign(window, { electronAPI: undefined });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    expect(await workspace.save()).toBe(true);
    expect(clickSpy).toHaveBeenCalledOnce();
    expect(workspace.ui.getState().saved).toBe(false);
    expect(hasUnsavedChanges(workspace.project.getState())).toBe(true);

    // 5. Electron save succeeds, subsequent IndexedDB persistRecovery fails -> saved stays true + distinct recoveryWarning!
    Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });
    const stopRecovery = workspace.startRecovery();
    try {
      await vi.waitFor(() => expect(workspace.ui.getState().recoveryReady).toBe(true));
      const openSpy = vi.spyOn(globalThis.indexedDB, "open").mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
      nativeSave.mockResolvedValueOnce({ status: "saved" });
      expect(await workspace.save()).toBe(true);
      expect(workspace.ui.getState().saved).toBe(true);
      expect(workspace.ui.getState().error).toBeNull();
      expect(workspace.ui.getState().recoveryWarning).toMatch(/QuotaExceededError/);
      expect(hasUnsavedChanges(workspace.project.getState())).toBe(false);
      openSpy.mockRestore();
    } finally {
      stopRecovery();
    }
  });

  it("opens .sami, .samina, and .json archives and retains desktop file metadata for saveInPlace", async () => {
    const source = createProjectWorkspace();
    expect(await source.importFiles([svg()])).toBe(true);
    const savedBlob = await encodeProjectArchive(
      source.project.getState().document,
      source.assets,
    );

    const reopened = createProjectWorkspace();
    for (const name of ["opened.sami", "opened.samina", "opened.json"]) {
      const ok = await reopened.open(
        new File([savedBlob], name, { type: "application/json" }),
        () => true,
        name === "opened.sami"
          ? { filePath: "D:/Projects/opened.sami", mtimeMs: 1700000000000, sha256: "a".repeat(64) }
          : null,
      );
      expect(ok).toBe(true);
      expect(reopened.project.getState().document.objects).toHaveLength(1);
    }

    // Re-open with desktop metadata and verify subsequent Ctrl+S saves in place
    expect(
      await reopened.open(
        new File([savedBlob], "opened.sami", { type: "application/json" }),
        () => true,
        { filePath: "D:/Projects/opened.sami", mtimeMs: 1700000000000, sha256: "b".repeat(64) },
      ),
    ).toBe(true);
    const nativeSave = vi.fn().mockResolvedValue({
      status: "saved",
      filePath: "D:/Projects/opened.sami",
      mtimeMs: 1700000000100,
      sha256: "c".repeat(64),
    });
    Object.assign(window, { electronAPI: { saveGeneratedFile: nativeSave } });
    expect(await reopened.save()).toBe(true);
    expect(nativeSave).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: expect.stringMatching(/\.sami$/),
        purpose: "project",
        saveInPlace: true,
        expectedFilePath: "D:/Projects/opened.sami",
        expectedSha256: "b".repeat(64),
      }),
    );
  });
});
