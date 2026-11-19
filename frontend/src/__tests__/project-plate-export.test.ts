import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import * as converterApi from "../api/converter";
import * as sessionApi from "../api/session";
import * as slicerApi from "../api/slicer";
import { ColorMode } from "../api/types";
import { useSlicerStore } from "../stores/slicerStore";
import { createProjectWorkspace, getProjectWorkspace } from "../project/workspace";
import { I18nProvider } from "../i18n/context";
import ActionBar from "../components/sections/ActionBar";
import { translations } from "../i18n/translations";

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  useConverterStore.setState({
    ...DEFAULT_STATE,
    source_version: "legacy",
    lut_name: "4-Color.npy",
    color_mode: ColorMode.FOUR_COLOR_RYBW,
    lutListFull: [
      {
        name: "4-Color.npy",
        color_mode: ColorMode.FOUR_COLOR_RYBW,
        path: "lut-preset/4-Color.npy",
      },
    ],
  });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
});

afterEach(() => {
  cleanup();
  const singleton = getProjectWorkspace();
  singleton.bridge.clearBinding();
  for (const obj of [...singleton.project.getState().document.objects]) {
    singleton.project.getState().execute({ type: "delete", objectId: obj.id });
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createSvgFile(name = "item.svg", viewBox = "0 0 100 50") {
  return new File(
    [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path fill="#ff0000" d="M0 0H100V50H0Z"/></svg>`],
    name,
    { type: "image/svg+xml" },
  );
}

describe("project whole-plate multi-object export", () => {
  it("exports all placed objects with their independent transforms, outline settings, and explicit plate Z plan while closing temporary preview sessions", async () => {
    const previewSpy = vi
      .spyOn(converterApi, "convertPreview")
      .mockImplementation(async (_file, params) => ({
        session_id: `sess-${params.target_width_mm}-${params.enable_outline ? "outline" : "plain"}`,
        status: "ok",
        message: "ok",
        preview_url: "/api/files/preview.png",
        preview_glb_url: null,
        palette: [
          {
            quantized_hex: "#ff0000",
            matched_hex: "#cc0000",
            pixel_count: 100,
            percentage: 100,
          },
        ],
        dimensions: { width: 100, height: 50 },
        warnings: [],
        editor_content_revision: 3,
      }));
    const generatePlateSpy = vi
      .spyOn(converterApi, "convertGeneratePlate")
      .mockResolvedValue({
        status: "ok",
        message: "Plate 3MF generated",
        download_url: "/api/files/plate-merged.3mf",
        threemf_disk_path: "/api/files/plate-merged.3mf",
        warnings: ["wipe_tower_manual_adjustment_required"],
      });
    const closeSessionSpy = vi
      .spyOn(sessionApi, "closeSession")
      .mockResolvedValue(undefined);

    const workspace = createProjectWorkspace();
    expect(
      await workspace.importFiles([
        createSvgFile("badge.svg"),
        createSvgFile("coaster.svg"),
        createSvgFile("pending.svg"),
      ]),
    ).toBe(true);

    const [first, second, third] = workspace.project.getState().document.objects;
    expect(await workspace.activate(first.id)).toBe(true);
    useConverterStore.getState().setEnableOutline(true);
    useConverterStore.getState().setOutlineWidth(2.4);
    expect(
      await workspace.transformObject(first.id, {
        widthMm: 48,
        xMm: 60,
        yMm: 70,
        rotationDeg: 90,
      }),
    ).toBe(true);

    expect(await workspace.activate(second.id)).toBe(true);
    useConverterStore.getState().setEnableOutline(false);
    expect(
      await workspace.transformObject(second.id, {
        widthMm: 72,
        xMm: 165,
        yMm: 140,
        rotationDeg: 30,
      }),
    ).toBe(true);

    expect(await workspace.togglePlacement(third.id)).toBe(true);
    workspace.project.getState().execute({
      type: "set-plate",
      plate: {
        ...workspace.project.getState().document.plate,
        zBoundariesUm: [0, 80, 160, 360, 560, 760],
      },
    });

    const artifact = await workspace.exportPlate();
    expect(artifact).not.toBeNull();
    expect(artifact?.downloadUrl).toBe("/api/files/plate-merged.3mf");
    expect(workspace.ui.getState().plateExportStale).toBe(false);
    expect(useConverterStore.getState().downloadUrl).toBe("/api/files/plate-merged.3mf");

    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(generatePlateSpy).toHaveBeenCalledOnce();
    const plateRequest = generatePlateSpy.mock.calls[0][0];
    expect(plateRequest.plate_width_mm).toBe(256);
    expect(plateRequest.plate_depth_mm).toBe(256);
    expect(plateRequest.plate_z_boundaries_um).toEqual([0, 80, 160, 360, 560, 760]);
    expect(plateRequest.objects).toHaveLength(2);
    expect(plateRequest.objects[0]).toMatchObject({
      object_id: first.id,
      name: "badge.svg",
      width_mm: 48,
      x_mm: 60,
      y_mm: 70,
      rotation_deg: 90,
    });
    expect(plateRequest.objects[0].params).toMatchObject({
      target_width_mm: 48,
      enable_outline: true,
      outline_width: 2.4,
      plate_z_boundaries_um: [0, 80, 160, 360, 560, 760],
    });
    expect(plateRequest.objects[1]).toMatchObject({
      object_id: second.id,
      name: "coaster.svg",
      width_mm: 72,
      x_mm: 165,
      y_mm: 140,
      rotation_deg: 30,
    });
    expect(plateRequest.objects[1].params).toMatchObject({
      target_width_mm: 72,
      enable_outline: false,
      plate_z_boundaries_um: [0, 80, 160, 360, 560, 760],
    });

    expect(closeSessionSpy).toHaveBeenCalledTimes(2);
    expect(closeSessionSpy).toHaveBeenCalledWith("sess-48-outline");
    expect(closeSessionSpy).toHaveBeenCalledWith("sess-72-plain");

    // Moving an object on the plate invalidates the whole-plate export artifact,
    // and undoing restores its current state.
    expect(await workspace.transformObject(first.id, { xMm: 64 })).toBe(true);
    expect(workspace.ui.getState().plateExportStale).toBe(true);
    expect(useConverterStore.getState().downloadUrl).toBeNull();

    expect(await workspace.undo()).toBe(true);
    expect(workspace.ui.getState().plateExportStale).toBe(false);
  });

  it("restores an object's editor checkpoint at its binding width before projecting to its current plate width", async () => {
    const previewWidths: number[] = [];
    vi.spyOn(converterApi, "convertPreview").mockImplementation(async (_file, params) => {
      previewWidths.push(params.target_width_mm);
      return {
        session_id: "sess-checkpoint",
        status: "ok",
        message: "ok",
        preview_url: "/api/files/preview.png",
        preview_glb_url: null,
        palette: [],
        dimensions: { width: 100, height: 50 },
        warnings: [],
      };
    });
    const restoreSpy = vi
      .spyOn(converterApi, "restoreEditorProject")
      .mockResolvedValue({
        status: "committed",
        operation_id: "op-restore",
        editor_content_revision: 7,
        selection_revision: 4,
        result: {
          preview_url: "/api/files/restored.png",
          region_replacement_count: 2,
          recipe_overrides: [
            {
              region_id: "region-1",
              recipe: [1, 2, 1, 0, 0],
              layer_order: "Top2Bottom",
            },
          ],
        },
      });
    const generatePlateSpy = vi
      .spyOn(converterApi, "convertGeneratePlate")
      .mockResolvedValue({
        status: "ok",
        message: "ok",
        download_url: "/api/files/plate.3mf",
      });
    vi.spyOn(sessionApi, "closeSession").mockResolvedValue(undefined);

    const workspace = createProjectWorkspace();
    expect(await workspace.importFiles([createSvgFile("edited.svg")])).toBe(true);
    const objectId = workspace.project.getState().document.objects[0].id;

    // Deselect active object so bridge.capturePlate reads the stored checkpoint asset directly,
    // simulating an already-edited object that was later resized on the build plate.
    expect(await workspace.deselect()).toBe(true);
    const checkpointFile = new File(
      [JSON.stringify({ format: "lumina-editor-checkpoint", version: 1, binding: { target_width_mm: 50 } })],
      "editor_state.json.gz",
      { type: "application/gzip" },
    );
    const checkpointAssetId = await workspace.assets.add(checkpointFile);
    workspace.project.getState().execute({
      type: "edit-object",
      objectId,
      changes: {
        editorCheckpointAssetId: checkpointAssetId,
        transform: {
          ...workspace.project.getState().document.objects[0].transform,
          widthMm: 84,
          heightMm: 42,
        },
      },
    });

    const artifact = await workspace.exportPlate();
    expect(artifact?.downloadUrl).toBe("/api/files/plate.3mf");
    expect(previewWidths).toEqual([50]);
    expect(restoreSpy).toHaveBeenCalledOnce();
    const placedRequest = generatePlateSpy.mock.calls[0][0].objects[0];
    expect(placedRequest.width_mm).toBe(84);
    expect(placedRequest.params.target_width_mm).toBe(84);
    expect(placedRequest.params.use_cached_matched_rgb).toBe(true);
    expect(placedRequest.params.editor_content_revision).toBe(7);
    expect(placedRequest.params.selection_revision).toBe(4);
    expect(placedRequest.params.recipe_overrides).toEqual([
      {
        region_id: "region-1",
        recipe: [1, 2, 1, 0, 0],
        layer_order: "Top2Bottom",
      },
    ]);
  });

  it("blocks whole-plate export before starting preview or generation when any placed object has confirmed puzzle enabled", async () => {
    const previewSpy = vi.spyOn(converterApi, "convertPreview");
    const generatePlateSpy = vi.spyOn(converterApi, "convertGeneratePlate");
    const closeSessionSpy = vi.spyOn(sessionApi, "closeSession");
    vi.spyOn(slicerApi, "detectSlicers").mockResolvedValue({ slicers: [] });
    useSlicerStore.setState({ slicers: [], isDetecting: false, error: null });

    const workspace = getProjectWorkspace();
    expect(
      await workspace.importFiles([
        createSvgFile("puzzle-badge.svg"),
        createSvgFile("plain-coaster.svg"),
      ]),
    ).toBe(true);
    const [puzzleObj] = workspace.project.getState().document.objects;
    expect(await workspace.activate(puzzleObj.id)).toBe(true);
    act(() => {
      useConverterStore.getState().setPuzzleEnabled(true);
    });
    await workspace.bridge.flush();
    expect(
      workspace.project
        .getState()
        .document.objects.find((o) => o.id === puzzleObj.id)
        ?.converterSettings?.features.puzzle.puzzle_enabled,
    ).toBe(true);

    // Direct workspace.exportPlate rejects pre-generation without touching backend APIs.
    const directResult = await workspace.exportPlate();
    expect(directResult).toBeNull();
    expect(workspace.ui.getState().error).toContain("puzzle-badge.svg");
    expect(previewSpy).not.toHaveBeenCalled();
    expect(generatePlateSpy).not.toHaveBeenCalled();
    expect(closeSessionSpy).not.toHaveBeenCalled();

    // Render workbench ActionBar footer output entry & click Generate button -> rejects pre-generation with actionable UI warning.
    const outputHost = document.createElement("div");
    document.body.appendChild(outputHost);
    render(
      createElement(
        I18nProvider,
        null,
        createElement(
          ActionBar as ComponentType<{ outputContainer?: HTMLElement | null }>,
          { outputContainer: outputHost },
        ),
      ),
    );

    expect(screen.getByTestId("action-bar-plate-puzzle-warning")).toHaveTextContent(
      "puzzle-badge.svg",
    );

    const generateButton = await screen.findByRole("button", {
      name: translations.slicer_generate_download.zh,
    });
    expect(generateButton).toBeEnabled();
    await act(async () => {
      fireEvent.click(generateButton);
    });

    await waitFor(() => {
      expect(workspace.ui.getState().busy).toBe(false);
      expect(workspace.bridge.isBusy).toBe(false);
      expect(useConverterStore.getState().error).toContain("puzzle-badge.svg");
    });
    expect(previewSpy).not.toHaveBeenCalled();
    expect(generatePlateSpy).not.toHaveBeenCalled();
    outputHost.remove();
  });

  it("uses the locked Z plan for a single placed object even with a previous standalone download", async () => {
    vi.spyOn(slicerApi, "detectSlicers").mockResolvedValue({ slicers: [] });
    useSlicerStore.setState({ slicers: [], isDetecting: false, error: null });
    const fetchDownload = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", fetchDownload);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(converterApi, "convertPreview").mockResolvedValue({
      session_id: "single-locked",
      status: "ok",
      message: "ok",
      preview_url: "/api/files/preview.png",
      preview_glb_url: null,
      palette: [],
      dimensions: { width: 100, height: 50 },
      warnings: [],
    });
    const generate = vi.spyOn(converterApi, "convertGeneratePlate").mockResolvedValue({
      status: "ok",
      message: "ok",
      download_url: "/api/files/locked-plate.3mf",
    });
    vi.spyOn(sessionApi, "closeSession").mockResolvedValue(undefined);

    const workspace = getProjectWorkspace();
    expect(await workspace.importFiles([createSvgFile("single.svg")])).toBe(true);
    const plate = workspace.project.getState().document.plate;
    const boundaries = [0, 80, 160, 360, 560, 760];
    act(() => {
      workspace.project.getState().execute({
        type: "set-plate",
        plate: { ...plate, zBoundariesUm: boundaries },
      });
      useConverterStore.setState({ downloadUrl: "/api/files/old-standalone.3mf" });
    });

    const outputHost = document.createElement("div");
    document.body.appendChild(outputHost);
    try {
      render(createElement(I18nProvider, null, createElement(
        ActionBar as ComponentType<{ outputContainer?: HTMLElement | null }>,
        { outputContainer: outputHost },
      )));
      fireEvent.click(await screen.findByRole("button", { name: translations.slicer_generate_download.zh }));
      await waitFor(() => expect(generate).toHaveBeenCalledWith(expect.objectContaining({
        plate_z_boundaries_um: boundaries,
        objects: [expect.objectContaining({
          name: "single.svg",
          params: expect.objectContaining({ plate_z_boundaries_um: boundaries }),
        })],
      })));
      await waitFor(() => expect(workspace.ui.getState().busy).toBe(false));
      expect(fetchDownload.mock.calls.some(([url]) => String(url).includes("old-standalone.3mf"))).toBe(false);
    } finally {
      outputHost.remove();
    }
  });
});
