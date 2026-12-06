import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "../i18n/context";
import {
  registerReleasedPlateGlbListener,
  registerReleasedPlateSessionListener,
  usePlatePreviewStore,
  type PlateObjectPreviewEntry,
} from "../project/platePreview";
import { createProject } from "../project/document";
import type { ObjectDocument } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import ProjectLayoutCanvas from "../studio/ProjectLayoutCanvas";

function makePreviewEntry(
  projectId: string,
  projectEpoch: number,
  objectId: string,
  cycle: number,
): PlateObjectPreviewEntry {
  return {
    projectId,
    projectEpoch,
    objectId,
    signature: `sig-${projectId}-${objectId}-${cycle}`,
    status: "ready",
    glbStatus: "ready",
    sessionId: `sess-${projectId}-${objectId}-${cycle}`,
    previewImageUrl: `/files/preview-${projectId}-${objectId}-${cycle}.png`,
    previewBaseImageUrl: null,
    originalPreviewUrl: null,
    previewGlbUrl: `/files/model-${projectId}-${objectId}-${cycle}.glb`,
    palette: [],
    colorContours: {},
    previewWidthMm: 40,
    previewHeightMm: 40,
    previewPixelWidth: 256,
    previewPixelHeight: 256,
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
    lutMatchMode: "accurate",
    lutMatchInfo: null,
    error: null,
    updatedAt: Date.now(),
  };
}

describe("P18 / A24 performance and zero-leak regressions", () => {
  beforeEach(() => {
    usePlatePreviewStore.getState().resetAll();
    useConverterStore.setState({
      sessionId: null,
      previewGlbUrl: null,
      modelUrl: null,
    });
  });

  afterEach(() => {
    cleanup();
    usePlatePreviewStore.getState().resetAll();
    vi.restoreAllMocks();
  });

  it("evicts every superseded GLB URL and session across 10 consecutive project switches with 5+ objects (0 leaks)", () => {
    const releasedSessions: string[] = [];
    const releasedGlbUrls: string[] = [];
    const unsubSession = registerReleasedPlateSessionListener((sid) => {
      releasedSessions.push(sid);
    });
    const unsubGlb = registerReleasedPlateGlbListener((url) => {
      releasedGlbUrls.push(url);
    });

    try {
      const CYCLES = 10;
      const OBJECTS_PER_PLATE = 6;
      const allCreatedSessions = new Set<string>();
      const allCreatedGlbs = new Set<string>();

      for (let cycle = 1; cycle <= CYCLES; cycle++) {
        const projectId = `proj-cycle-${cycle}`;
        usePlatePreviewStore.getState().setProjectScope(projectId, cycle);

        // Populate 6 objects per plate
        for (let i = 1; i <= OBJECTS_PER_PLATE; i++) {
          const entry = makePreviewEntry(projectId, cycle, `obj-${i}`, cycle);
          allCreatedSessions.add(entry.sessionId!);
          allCreatedGlbs.add(entry.previewGlbUrl!);
          usePlatePreviewStore.getState().upsertEntry(entry);
        }

        // Simulate in-place preview refresh for object 1 (superseding old session & GLB)
        const refreshed = makePreviewEntry(projectId, cycle, "obj-1", cycle * 100 + 1);
        allCreatedSessions.add(refreshed.sessionId!);
        allCreatedGlbs.add(refreshed.previewGlbUrl!);
        usePlatePreviewStore.getState().upsertEntry(refreshed);
      }

      // Final reset simulates closing the last project
      usePlatePreviewStore.getState().resetAll();

      expect(Object.keys(usePlatePreviewStore.getState().entries)).toHaveLength(0);
      expect(new Set(releasedSessions).size).toBe(allCreatedSessions.size);
      expect(new Set(releasedGlbUrls).size).toBe(allCreatedGlbs.size);
      expect(releasedSessions.length).toBe(CYCLES * (OBJECTS_PER_PLATE + 1));
      expect(releasedGlbUrls.length).toBe(CYCLES * (OBJECTS_PER_PLATE + 1));
    } finally {
      unsubSession();
      unsubGlb();
    }
  });

  it("keeps live converterStore GLB protected during plate eviction and releases when no longer referenced", () => {
    const releasedGlbs: string[] = [];
    const unsubGlb = registerReleasedPlateGlbListener((url) => releasedGlbs.push(url));

    try {
      const entry = makePreviewEntry("proj-live", 1, "obj-1", 1);
      usePlatePreviewStore.getState().setProjectScope("proj-live", 1);
      usePlatePreviewStore.getState().upsertEntry(entry);

      // Protect active GLB in converterStore
      useConverterStore.setState({ previewGlbUrl: entry.previewGlbUrl });
      usePlatePreviewStore.getState().removeEntry("obj-1");
      expect(releasedGlbs).toHaveLength(0);

      // Once converterStore no longer references it, pruning/evicting another entry releases cleanly
      const entry2 = makePreviewEntry("proj-live", 1, "obj-2", 2);
      usePlatePreviewStore.getState().upsertEntry(entry2);
      useConverterStore.setState({ previewGlbUrl: null });
      usePlatePreviewStore.getState().pruneToObjects("proj-live", 1, new Set());
      expect(releasedGlbs).toEqual([entry2.previewGlbUrl]);
    } finally {
      unsubGlb();
    }
  });

  it("maintains exact ObjectURL create/revoke balance across 10 consecutive 6-object 2D layout project switches", async () => {
    const activeUrls = new Set<string>();
    let urlSeq = 0;
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:test-perf-${++urlSeq}`;
      activeUrls.add(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      activeUrls.delete(url);
    });

    const workspace = getProjectWorkspace();
    const basePlate = workspace.project.getState().document.plate;

    const { unmount } = render(
      <I18nProvider>
        <ProjectLayoutCanvas />
      </I18nProvider>,
    );

    try {
      for (let cycle = 1; cycle <= 10; cycle++) {
        const doc = createProject(`project-cycle-${cycle}`, `Cycle ${cycle}`, basePlate);
        const nextObjects: ObjectDocument[] = [];
        for (let i = 0; i < 6; i++) {
          const file = new File([`<svg data-cycle="${cycle}" data-idx="${i}"/>`], `obj-${i}.svg`, { type: "image/svg+xml" });
          const assetId = await workspace.assets.add(file);
          nextObjects.push({
            id: `obj-c${cycle}-${i}`,
            sourceId: `src-c${cycle}-${i}`,
            name: `Object ${i}`,
            placement: "plate",
            workingImage: { assetId, revision: 1 },
            transform: {
              xMm: 30 + (i % 3) * 70,
              yMm: 50 + Math.floor(i / 3) * 80,
              widthMm: 45,
              heightMm: 45,
              rotationDeg: 0,
              lockAspectRatio: true,
            },
            outline: { enabled: false, widthMm: 2 },
            colorEdits: [],
            toolDrafts: {},
            editorCheckpointAssetId: null,
          });
        }
        act(() => {
          workspace.project.setState((prev) => ({
            ...prev,
            projectEpoch: prev.projectEpoch + 1,
            selectedObjectId: nextObjects[0].id,
            document: {
              ...doc,
              objects: nextObjects,
            },
          }));
        });
        // Only the 6 objects of the current cycle should hold live Blob URLs
        expect(activeUrls.size).toBe(6);
      }

      unmount();

      // Zero Blob URL leaks after unmount
      expect(createSpy).toHaveBeenCalledTimes(60);
      expect(revokeSpy).toHaveBeenCalledTimes(60);
      expect(activeUrls.size).toBe(0);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it("coalesces rapid 2D layout zoom/wheel interactions without recreating object Blob URLs", async () => {
    let createCount = 0;
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      createCount += 1;
      return `blob:stable-${createCount}`;
    });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const workspace = getProjectWorkspace();
    const basePlate = workspace.project.getState().document.plate;
    const doc = createProject("zoom-perf-project", "Zoom Perf", basePlate);
    const nextObjects: ObjectDocument[] = [];
    for (let i = 0; i < 6; i++) {
      const file = new File([`stable-img-payload-${i}`], `img-${i}.png`, { type: "image/png" });
      const assetId = await workspace.assets.add(file);
      nextObjects.push({
        id: `stable-obj-${i}`,
        sourceId: `stable-src-${i}`,
        name: `Stable ${i}`,
        placement: "plate",
        workingImage: { assetId, revision: 1 },
        transform: {
          xMm: 40 + (i % 3) * 65,
          yMm: 60 + Math.floor(i / 3) * 75,
          widthMm: 40,
          heightMm: 40,
          rotationDeg: 0,
          lockAspectRatio: true,
        },
        outline: { enabled: false, widthMm: 2 },
        colorEdits: [],
        toolDrafts: {},
        editorCheckpointAssetId: null,
      });
    }
    workspace.project.setState((prev) => ({
      ...prev,
      projectEpoch: prev.projectEpoch + 1,
      selectedObjectId: nextObjects[0].id,
      document: { ...doc, objects: nextObjects },
    }));

    const { container, unmount } = render(
      <I18nProvider>
        <ProjectLayoutCanvas />
      </I18nProvider>,
    );

    try {
      expect(createCount).toBe(6);
      const svg = container.querySelector("svg.studio-layout-svg")!;
      vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        width: 600,
        height: 600,
        top: 0,
        left: 0,
        right: 600,
        bottom: 600,
        toJSON: () => {},
      });

      // Fire 20 rapid wheel zoom events
      for (let i = 0; i < 20; i++) {
        fireEvent.wheel(svg, { deltaY: i % 2 === 0 ? -120 : 120, clientX: 300, clientY: 300 });
      }

      // Memoized Artwork never recreates Blob URLs during viewport zoom
      expect(createCount).toBe(6);
      unmount();
      expect(revokeSpy).toHaveBeenCalledTimes(6);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});
