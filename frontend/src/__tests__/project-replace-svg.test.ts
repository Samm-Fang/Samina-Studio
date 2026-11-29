import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { ModelingMode } from "../api/types";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import { createProjectWorkspace } from "../project/workspace";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAHklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makePngFile(name = "portrait.png"): File {
  const bytes = Uint8Array.from(atob(SAMPLE_PNG_BASE64), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type: "image/png" });
}

function makeSvgFile(name = "vectorized.svg"): File {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80" width="100" height="80"><rect width="100" height="80" fill="#e6442c"/></svg>';
  return new File([svg], name, { type: "image/svg+xml" });
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  class FakeImage {
    naturalWidth = 400;
    naturalHeight = 300;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal("Image", FakeImage);
  useConverterStore.setState({ ...DEFAULT_STATE });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("P14 / R20 replaceObjectAssetWithSvg atomic transaction", () => {
  it("replaces bitmap with SVG in place preserving transform/outline, supports Undo/Redo and archive round-trip", async () => {
    const workspace = createProjectWorkspace();

    const png = makePngFile("hero.png");
    await workspace.importFiles([png]);
    const objBefore = workspace.project.getState().document.objects[0];
    expect(objBefore).toBeDefined();

    await workspace.transformObject(objBefore.id, {
      xMm: 92,
      yMm: 118,
      widthMm: 55,
      heightMm: 42,
      rotationDeg: 27,
      lockAspectRatio: false,
    });
    const customized = workspace.project.getState().document.objects[0];
    const oldSourceId = customized.sourceId;
    const oldWorkingId = customized.workingImage.assetId;

    const replaced = await workspace.replaceObjectAssetWithSvg(
      customized.id,
      makeSvgFile("hero_vec.svg"),
    );
    expect(replaced, workspace.ui.getState().error ?? "").not.toBeNull();
    expect(replaced!.objectId).toBe(customized.id);
    expect(replaced!.hadLocalEdits).toBe(false);

    const docAfter = workspace.project.getState().document;
    const objAfter = docAfter.objects[0];
    expect(objAfter.id).toBe(customized.id);
    expect(objAfter.name).toBe("hero.svg");
    expect(objAfter.placement).toBe(customized.placement);
    expect(objAfter.transform).toEqual(customized.transform);
    expect(objAfter.outline).toEqual(customized.outline);
    expect(objAfter.sourceId).not.toBe(oldSourceId);
    expect(objAfter.converterSettings?.base.modeling_mode).toBe(ModelingMode.VECTOR);
    const svgSource = docAfter.sources.find((s) => s.id === objAfter.sourceId);
    expect(svgSource?.kind).toBe("svg");
    expect(svgSource?.mimeType).toBe("image/svg+xml");

    const stateAfter = workspace.project.getState();
    const encoded = await encodeProjectArchive(docAfter, workspace.assets, {
      past: stateAfter.past,
      future: stateAfter.future,
    });
    const decoded = await decodeProjectArchive(encoded);
    expect(decoded.document.objects[0].name).toBe("hero.svg");
    expect(
      decoded.document.sources.find((s) => s.id === decoded.document.objects[0].sourceId)?.kind,
    ).toBe("svg");
    expect(decoded.history.past.length).toBeGreaterThan(0);

    await workspace.undo();
    const docUndo = workspace.project.getState().document;
    expect(docUndo.objects[0].sourceId).toBe(oldSourceId);
    expect(docUndo.objects[0].workingImage.assetId).toBe(oldWorkingId);
    expect(docUndo.objects[0].name).toBe("hero.png");
    expect(docUndo.objects[0].transform).toEqual(customized.transform);

    await workspace.redo();
    const docRedo = workspace.project.getState().document;
    expect(docRedo.objects[0].sourceId).toBe(objAfter.sourceId);
    expect(docRedo.objects[0].workingImage.assetId).toBe(objAfter.workingImage.assetId);
    expect(docRedo.objects[0].name).toBe("hero.svg");
  });

  it("requires explicit confirmation when local edits exist, restores them on Undo, and rejects invalid SVG", async () => {
    const workspace = createProjectWorkspace();

    await workspace.importFiles([makePngFile("edited.png")]);
    const obj = workspace.project.getState().document.objects[0];
    const checkpointAssetId = await workspace.assets.add(
      new File(['{"version":5}'], "checkpoint.json", { type: "application/json" }),
    );
    workspace.project.getState().execute({
      type: "edit-object",
      objectId: obj.id,
      changes: { editorCheckpointAssetId: checkpointAssetId },
    });

    const blocked = await workspace.replaceObjectAssetWithSvg(obj.id, makeSvgFile());
    expect(blocked).toBeNull();
    expect(workspace.ui.getState().error).toBe("svg_replace_requires_confirm");
    expect(workspace.project.getState().document.objects[0].editorCheckpointAssetId).toBe(
      checkpointAssetId,
    );

    const ok = await workspace.replaceObjectAssetWithSvg(obj.id, makeSvgFile(), {
      clearLocalEdits: true,
    });
    expect(ok, workspace.ui.getState().error ?? "").not.toBeNull();
    expect(ok!.hadLocalEdits).toBe(true);
    expect(ok!.clearedLocalEdits).toBe(true);
    expect(workspace.project.getState().document.objects[0].editorCheckpointAssetId).toBeNull();

    await workspace.undo();
    expect(workspace.project.getState().document.objects[0].editorCheckpointAssetId).toBe(
      checkpointAssetId,
    );

    const bad = await workspace.replaceObjectAssetWithSvg(
      obj.id,
      new File(["not an svg"], "bad.svg", { type: "image/svg+xml" }),
      { clearLocalEdits: true },
    );
    expect(bad).toBeNull();
  });
});
