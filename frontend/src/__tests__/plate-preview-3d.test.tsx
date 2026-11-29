import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeObjectPreviewSignature,
  computePlateObjectWorldPose,
  isSessionProtectedByPlatePreview,
  restoreCachedPreviewToConverter,
  runWholePlatePreview,
  syncActiveObjectPreviewFromConverter,
  usePlatePreviewStore,
} from "../project/platePreview";
import { createProject, applyProjectCommand } from "../project/document";
import { splitConverterSettings } from "../project/converterSettings";
import { ProjectAssets, importProjectFiles } from "../project/importFiles";
import { createProjectStore } from "../project/store";
import type { ObjectDocument, PlatePlan, ProjectDocument } from "../project/types";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS } from "../stores/settingsStore";
import { ColorMode } from "../api/types";

const mockConvertPreview = vi.fn();
const mockGetGlbStatus = vi.fn();
const mockCloseSession = vi.fn().mockResolvedValue(undefined);
const mockRestoreEditorProject = vi.fn();

vi.mock("../api/converter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/converter")>();
  return {
    ...actual,
    convertPreview: (...args: unknown[]) => mockConvertPreview(...args),
    getGlbStatus: (...args: unknown[]) => mockGetGlbStatus(...args),
    restoreEditorProject: (...args: unknown[]) => mockRestoreEditorProject(...args),
  };
});

vi.mock("../api/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/session")>();
  return {
    ...actual,
    closeSession: (...args: unknown[]) => mockCloseSession(...args),
  };
});

function makePngFile(name: string, bytes: number[]): File {
  return new File([new Uint8Array(bytes)], name, { type: "image/png" });
}

function makeBaseSplit() {
  const recipe = exportConverterRecipe(
    {
      ...DEFAULT_STATE,
      source_version: "legacy",
      lut_name: "TestLUT",
      color_mode: ColorMode.FOUR_COLOR_RYBW,
    },
    DEFAULT_SETTINGS,
  );
  return splitConverterSettings(recipe);
}

function makePlate(): PlatePlan {
  const parts = makeBaseSplit();
  return {
    widthMm: 256,
    heightMm: 256,
    materialSlots: [],
    recipeLibraryVersion: null,
    zBoundariesUm: [],
    stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null },
    converterSettings: parts.plate,
  };
}

function makeObject(id: string, name: string, assetId: string, overrides?: Partial<ObjectDocument>): ObjectDocument {
  const parts = makeBaseSplit();
  return {
    id,
    sourceId: `src-${id}`,
    name,
    placement: "plate",
    transform: {
      xMm: 64,
      yMm: 80,
      widthMm: 60,
      heightMm: 60,
      rotationDeg: 0,
      lockAspectRatio: true,
    },
    outline: { enabled: false, widthMm: 2 },
    workingImage: { assetId, revision: 1 },
    colorEdits: [],
    toolDrafts: {},
    editorCheckpointAssetId: null,
    converterSettings: {
      ...parts.object,
      heightmapAssetId: null,
      workshopSource: null,
    },
    ...overrides,
  };
}

describe("multi-object plate 3D preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGlbStatus.mockResolvedValue({ status: "pending", glb_url: null });
    usePlatePreviewStore.getState().resetAll();
    useConverterStore.setState({
      ...DEFAULT_STATE,
      source_version: "legacy",
      lut_name: "TestLUT",
      lutListFull: [
        {
          name: "TestLUT",
          display_name: "TestLUT",
          path: "TestLUT.npy",
          color_mode: ColorMode.FOUR_COLOR_RYBW,
          manufacturer: "Test",
          material_type: "PLA",
        } as never,
      ],
    });
  });

  it("maps centre-anchored plate coordinates to Three.js bed-centred pose accurately", () => {
    const plate = { widthMm: 256, heightMm: 256 };
    expect(computePlateObjectWorldPose({ xMm: 128, yMm: 128, rotationDeg: 0 }, plate)).toEqual({
      position: [0, 0, 0],
      rotationZ: 0,
    });

    const corner = computePlateObjectWorldPose({ xMm: 50, yMm: 200, rotationDeg: 90 }, plate);
    expect(corner.position).toEqual([-78, 72, 0]);
    expect(corner.rotationZ).toBeCloseTo(Math.PI / 2, 6);
  });

  it("keeps object preview signature invariant across 2D layout moves and rotations", () => {
    const plate = makePlate();
    const objA = makeObject("obj-1", "cat.png", "hash-1");
    const moved = {
      ...objA,
      transform: { ...objA.transform, xMm: 180, yMm: 150, rotationDeg: 45 },
    };
    expect(computeObjectPreviewSignature(objA, plate)).toBe(
      computeObjectPreviewSignature(moved, plate),
    );

    const editedImage = {
      ...objA,
      workingImage: { assetId: "hash-2", revision: 2 },
    };
    expect(computeObjectPreviewSignature(objA, plate)).not.toBe(
      computeObjectPreviewSignature(editedImage, plate),
    );

    const coatingToggled: PlatePlan = {
      ...plate,
      converterSettings: {
        ...plate.converterSettings!,
        coating: { enable_coating: true, coating_height_mm: 0.16 },
      },
    };
    expect(computeObjectPreviewSignature(objA, plate)).not.toBe(
      computeObjectPreviewSignature(objA, coatingToggled),
    );
  });

  it("protects cached multi-object sessions from premature close and restores cached preview on switch", () => {
    const plate = makePlate();
    const obj1 = makeObject("obj-1", "a.png", "hash-a");
    const obj2 = makeObject("obj-2", "b.png", "hash-b");
    const doc: ProjectDocument = {
      ...createProject("proj-1", "Test", plate),
      objects: [obj1, obj2],
    };

    useConverterStore.setState({
      sessionId: "sess-a",
      previewImageUrl: "/api/files/preview-a.png",
      previewBaseImageUrl: "/api/files/preview-a-raw.png",
      originalPreviewUrl: "/api/files/preview-a.png",
      previewGlbUrl: "/api/files/glb-a.glb",
      preview_width_mm: 60,
      preview_height_mm: 60,
      hasManualPreview: true,
    });

    const saved = syncActiveObjectPreviewFromConverter(doc, 0, "obj-1");
    expect(saved?.sessionId).toBe("sess-a");
    expect(isSessionProtectedByPlatePreview("sess-a")).toBe(true);

    // Simulate switching away to obj-2 (which clears converter store)
    useConverterStore.setState({
      sessionId: null,
      previewImageUrl: null,
      previewBaseImageUrl: null,
      previewGlbUrl: null,
      hasManualPreview: false,
    });
    expect(isSessionProtectedByPlatePreview("sess-a")).toBe(true);

    // Switching back to obj-1 restores cached preview cleanly without losing GLB or sessionId
    const restored = restoreCachedPreviewToConverter(doc, 0, "obj-1");
    expect(restored).toBe(true);
    const live = useConverterStore.getState();
    expect(live.sessionId).toBe("sess-a");
    expect(live.previewImageUrl).toBe("/api/files/preview-a.png");
    expect(live.previewGlbUrl).toBe("/api/files/glb-a.glb");
    expect(live.hasManualPreview).toBe(true);
    expect(live.previewAutoRefreshPending).toBe(false);
  });

  it.each(["no checkpoint", "restored checkpoint", "failed checkpoint"])("previews active and peer objects in isolated sessions (%s)", async (checkpointCase) => {
    const plate = makePlate();
    const assets = new ProjectAssets();
    const fileA = makePngFile("a.png", [137, 80, 78, 71, 1]);
    const fileB = makePngFile("b.png", [137, 80, 78, 71, 2]);
    const hashA = await assets.add(fileA);
    const hashB = await assets.add(fileB);

    const checkpoint = checkpointCase === "no checkpoint"
      ? null
      : await assets.add(new File(
          [JSON.stringify({ binding: { target_width_mm: 38 } })],
          "checkpoint.json",
          { type: "application/json" },
        ));
    const baseProject = createProject("proj-multi", "Multi", plate);
    const objA = makeObject("obj-a", "a.png", hashA, {
      sourceId: "src-a",
      transform: { xMm: 60, yMm: 100, widthMm: 50, heightMm: 50, rotationDeg: 0, lockAspectRatio: true },
    });
    const objB = makeObject("obj-b", "b.png", hashB, {
      sourceId: "src-b",
      editorCheckpointAssetId: checkpoint,
      transform: { xMm: 160, yMm: 100, widthMm: 50, heightMm: 50, rotationDeg: 30, lockAspectRatio: true },
    });
    const doc = applyProjectCommand(baseProject, {
      type: "import",
      sources: [
        { id: "src-a", sha256: hashA, filename: "a.png", mimeType: "image/png", byteLength: 5, kind: "raster", width: 100, height: 100 },
        { id: "src-b", sha256: hashB, filename: "b.png", mimeType: "image/png", byteLength: 5, kind: "raster", width: 100, height: 100 },
      ],
      objects: [objA, objB],
    });
    const projectStore = createProjectStore(doc);
    projectStore.getState().select("obj-a");
    mockRestoreEditorProject.mockResolvedValue({
      status: checkpointCase === "restored checkpoint" ? "committed" : "failed",
      result: { preview_url: "/api/files/edited-b.png", preview_glb_url: null },
    });

    const submitPreviewSpy = vi.fn(async () => {
      useConverterStore.setState({
        sessionId: "sess-active-a",
        previewImageUrl: "/api/files/a-preview.png",
        previewBaseImageUrl: "/api/files/a-preview.png",
        originalPreviewUrl: "/api/files/a-preview.png",
        previewGlbUrl: "/api/files/a-preview.glb",
        preview_width_mm: 50,
        preview_height_mm: 50,
        isLoading: false,
        error: null,
      });
    });
    useConverterStore.setState({
      imageFile: fileA,
      submitPreview: submitPreviewSpy,
    });

    mockConvertPreview.mockResolvedValue({
      session_id: "sess-peer-b",
      preview_url: "/api/files/b-preview.png",
      preview_glb_url: null,
      palette: [{ quantized_hex: "#ff0000", matched_hex: "#cc2211", percentage: 100 }],
      dimensions: { width: 100, height: 100, preview_raw_url: "/api/files/b-raw.png" },
      contours: {},
    });

    await runWholePlatePreview({
      getDocument: () => projectStore.getState().document,
      getProjectEpoch: () => projectStore.getState().projectEpoch,
      getActiveObjectId: () => "obj-a",
      assets,
      forceActive: true,
      forcePeers: false,
      switchTo3D: true,
    });

    expect(usePlatePreviewStore.getState().studioViewportView).toBe("preview");
    expect(submitPreviewSpy).toHaveBeenCalledTimes(1);
    expect(mockConvertPreview).toHaveBeenCalledTimes(1);

    const entries = usePlatePreviewStore.getState().entries;
    expect(entries["obj-a"]?.status).toBe("ready");
    expect(entries["obj-a"]?.sessionId).toBe("sess-active-a");
    expect(entries["obj-a"]?.previewImageUrl).toBe("/api/files/a-preview.png");
    if (checkpointCase === "failed checkpoint") {
      expect(entries["obj-b"]?.status).toBe("error");
      expect(entries["obj-b"]?.previewImageUrl).toBeNull();
      expect(mockCloseSession).toHaveBeenCalledWith("sess-peer-b");
      return;
    }
    expect(entries["obj-b"]?.status).toBe("ready");
    expect(entries["obj-b"]?.sessionId).toBe("sess-peer-b");
    if (checkpoint) {
      expect(mockConvertPreview.mock.calls[0]?.[1]?.target_width_mm).toBe(38);
      expect(entries["obj-b"]?.previewImageUrl).toBe("/api/files/edited-b.png");
      expect(entries["obj-b"]?.previewBaseImageUrl).toBe("/api/files/edited-b.png");
      expect(entries["obj-b"]?.previewHeightMm).toBe(38);
      expect(restoreCachedPreviewToConverter(doc, 0, "obj-b")).toBe(false);
    } else {
      expect(entries["obj-b"]?.previewImageUrl).toBe("/api/files/b-preview.png");
    }

    // Re-running preview after moving obj-b in 2D layout reuses peer cache without calling backend again
    projectStore.getState().execute({
      type: "edit-object",
      objectId: "obj-b",
      changes: {
        transform: { ...objB.transform, xMm: 190, yMm: 180, rotationDeg: 90 },
      },
    });
    await runWholePlatePreview({
      getDocument: () => projectStore.getState().document,
      getProjectEpoch: () => projectStore.getState().projectEpoch,
      getActiveObjectId: () => "obj-a",
      assets,
      forceActive: false,
      forcePeers: false,
      switchTo3D: true,
    });
    expect(mockConvertPreview).toHaveBeenCalledTimes(1);
  });

  it("closes superseded peer sessions when project scope changes", () => {
    const plate = makePlate();
    const obj1 = makeObject("obj-1", "a.png", "hash-a");
    const doc = { ...createProject("proj-1", "P1", plate), objects: [obj1] };

    usePlatePreviewStore.getState().upsertEntry({
      projectId: doc.id,
      projectEpoch: 0,
      objectId: "obj-1",
      signature: computeObjectPreviewSignature(obj1, plate),
      status: "ready",
      glbStatus: "idle",
      sessionId: "sess-old-peer",
      previewImageUrl: "/api/files/old.png",
      previewBaseImageUrl: "/api/files/old.png",
      originalPreviewUrl: "/api/files/old.png",
      previewGlbUrl: null,
      palette: [],
      colorContours: {},
      previewWidthMm: 60,
      previewHeightMm: 60,
      previewPixelWidth: 100,
      previewPixelHeight: 100,
      spacerThick: 1.2,
      colorLayerHeightMm: 0.4,
      layerHeightMm: 0.08,
      structureMode: "Double-sided",
      enableOutline: false,
      outlineWidth: 2,
      enableCoating: false,
      coatingHeightMm: 0.08,
      enableRelief: false,
      enableCloisonne: false,
      wireWidthMm: 0.4,
      wireHeightMm: 0.1,
      addLoop: false,
      loopWidth: 4,
      loopLength: 8,
      loopHole: 2.5,
      loopAngle: 0,
      loopOffsetX: 0,
      loopOffsetY: 0,
      loopPositionPreset: "top-center",
      enableFridgeMagnet: false,
      fridgeMagnets: [],
      colorRemapMap: {},
      colorHeightMap: {},
      resolvedMaterialVersions: null,
      lutMatchMode: "legacy",
      lutMatchInfo: null,
      error: null,
      updatedAt: Date.now(),
    });

    usePlatePreviewStore.getState().setProjectScope("proj-2", 1);
    expect(mockCloseSession).toHaveBeenCalledWith("sess-old-peer");
    expect(Object.keys(usePlatePreviewStore.getState().entries)).toHaveLength(0);
  });

  it("polls peer GLB status in the background and upgrades peer objects to full 3D without selecting them", async () => {
    const plate = makePlate();
    const assets = new ProjectAssets();
    const fileA = makePngFile("a.png", [137, 80, 78, 71, 11]);
    const fileB = makePngFile("b.png", [137, 80, 78, 71, 22]);
    const hashA = await assets.add(fileA);
    const hashB = await assets.add(fileB);

    const baseProject = createProject("proj-glb-poll", "Poll", plate);
    const objA = makeObject("obj-a", "a.png", hashA, { sourceId: "src-a" });
    const objB = makeObject("obj-b", "b.png", hashB, {
      sourceId: "src-b",
      outline: { enabled: true, widthMm: 2.5 },
    });
    const doc = applyProjectCommand(baseProject, {
      type: "import",
      sources: [
        { id: "src-a", sha256: hashA, filename: "a.png", mimeType: "image/png", byteLength: 5, kind: "raster", width: 100, height: 100 },
        { id: "src-b", sha256: hashB, filename: "b.png", mimeType: "image/png", byteLength: 5, kind: "raster", width: 100, height: 100 },
      ],
      objects: [objA, objB],
    });
    const projectStore = createProjectStore(doc);
    projectStore.getState().select("obj-a");

    useConverterStore.setState({
      imageFile: fileA,
      submitPreview: vi.fn(async () => {
        useConverterStore.setState({
          sessionId: "sess-a",
          previewImageUrl: "/api/files/a.png",
          previewBaseImageUrl: "/api/files/a.png",
          originalPreviewUrl: "/api/files/a.png",
          previewGlbUrl: "/api/files/a.glb",
          isLoading: false,
          error: null,
        });
      }),
    });

    mockConvertPreview.mockResolvedValue({
      session_id: "sess-b",
      preview_url: "/api/files/b.png",
      preview_glb_url: null,
      palette: [],
      dimensions: { width: 100, height: 100, preview_raw_url: "/api/files/b-raw.png" },
      contours: {},
    });

    mockGetGlbStatus
      .mockResolvedValueOnce({ status: "pending", glb_url: null })
      .mockResolvedValueOnce({
        status: "ready",
        glb_url: "/api/files/b-full.glb",
        color_contours: { "#cc2211": [[[0, 0], [10, 0], [10, 10]]] },
      });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await runWholePlatePreview({
        getDocument: () => projectStore.getState().document,
        getProjectEpoch: () => projectStore.getState().projectEpoch,
        getActiveObjectId: () => "obj-a",
        assets,
        forceActive: true,
        forcePeers: false,
        switchTo3D: true,
      });

      expect(usePlatePreviewStore.getState().entries["obj-b"]?.glbStatus).toBe("building");
      expect(usePlatePreviewStore.getState().entries["obj-b"]?.previewGlbUrl).toBeNull();

      await vi.advanceTimersByTimeAsync(650);
      expect(usePlatePreviewStore.getState().entries["obj-b"]?.glbStatus).toBe("building");

      await vi.advanceTimersByTimeAsync(650);
      const upgraded = usePlatePreviewStore.getState().entries["obj-b"];
      expect(upgraded?.glbStatus).toBe("ready");
      expect(upgraded?.previewGlbUrl).toBe("/api/files/b-full.glb");
      expect(upgraded?.colorContours).toEqual({ "#cc2211": [[[0, 0], [10, 0], [10, 10]]] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("caches per-object outline, keychain loop, fridge magnet, and cloisonne features for peer rendering", () => {
    const plate = makePlate();
    const obj1 = makeObject("obj-1", "badge.png", "hash-badge");
    const doc: ProjectDocument = {
      ...createProject("proj-features", "Features", plate),
      objects: [obj1],
    };

    useConverterStore.setState({
      sessionId: "sess-badge",
      previewImageUrl: "/api/files/badge.png",
      previewBaseImageUrl: "/api/files/badge.png",
      previewGlbUrl: "/api/files/badge.glb",
      enable_outline: true,
      outline_width: 3.5,
      add_loop: true,
      loop_width: 5,
      loop_length: 9,
      loop_hole: 3,
      loop_angle: 15,
      loop_offset_x: 2,
      loop_offset_y: -1,
      loop_position_preset: "top-right",
      enable_fridge_magnet: true,
      fridge_magnets: [{ id: "m1", shape: "round", preset_key: "round_8x2", diameter_mm: 8, width_mm: 8, height_mm: 8, thickness_mm: 2, center_x_mm: 0, center_y_mm: 0 }],
      enable_cloisonne: true,
      wire_width_mm: 0.6,
      wire_height_mm: 0.2,
    });

    const entry = syncActiveObjectPreviewFromConverter(doc, 0, "obj-1");
    expect(entry).not.toBeNull();
    expect(entry?.glbStatus).toBe("ready");
    expect(entry?.enableOutline).toBe(true);
    expect(entry?.outlineWidth).toBe(3.5);
    expect(entry?.addLoop).toBe(true);
    expect(entry?.loopWidth).toBe(5);
    expect(entry?.loopLength).toBe(9);
    expect(entry?.loopHole).toBe(3);
    expect(entry?.loopAngle).toBe(15);
    expect(entry?.loopOffsetX).toBe(2);
    expect(entry?.loopOffsetY).toBe(-1);
    expect(entry?.loopPositionPreset).toBe("top-right");
    expect(entry?.enableFridgeMagnet).toBe(true);
    expect(entry?.fridgeMagnets).toHaveLength(1);
    expect(entry?.enableCloisonne).toBe(true);
    expect(entry?.wireWidthMm).toBe(0.6);
    expect(entry?.wireHeightMm).toBe(0.2);
  });

  it("stops background GLB polling cleanly after repeated idle responses instead of looping forever", async () => {
    const plate = makePlate();
    const obj1 = makeObject("obj-idle", "idle.png", "hash-idle");
    const doc: ProjectDocument = {
      ...createProject("proj-idle-poll", "IdlePoll", plate),
      objects: [obj1],
    };

    mockGetGlbStatus.mockResolvedValue({ status: "idle", glb_url: null });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      useConverterStore.setState({
        sessionId: "sess-idle",
        previewImageUrl: "/api/files/idle.png",
        previewBaseImageUrl: "/api/files/idle.png",
        previewGlbUrl: null,
        colorRemapMap: {},
        color_height_map: {},
      });

      const first = syncActiveObjectPreviewFromConverter(doc, 0, "obj-idle");
      const second = syncActiveObjectPreviewFromConverter(doc, 0, "obj-idle");
      expect(first?.colorRemapMap).toBe(second?.colorRemapMap);
      expect(first?.colorHeightMap).toBe(second?.colorHeightMap);

      for (let i = 0; i < 12; i += 1) {
        await vi.advanceTimersByTimeAsync(650);
      }

      // Should terminate at MAX_PEER_GLB_IDLE_ATTEMPTS (6), not keep polling indefinitely.
      expect(mockGetGlbStatus).toHaveBeenCalledTimes(6);
      expect(usePlatePreviewStore.getState().entries["obj-idle"]?.glbStatus).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });
});

// Keep importProjectFiles referenced cleanly for type coverage if needed.
void importProjectFiles;
