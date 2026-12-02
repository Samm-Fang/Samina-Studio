import { describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { createProject } from "../project/document";
import { createProjectStore, collectDocumentAssetIds } from "../project/store";
import { ProjectAssets } from "../project/importFiles";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import { hydrateImageEditorDrafts, imageEditorDraftCommands } from "../project/imageEditorDrafts";
import { createDefaultImageEditAdjustments, imageEditorDraftStore, makeImageEditorDraftKey,
  normalizeImageEditAdjustments } from "../studio/imageEditorProcessor";
import type { ImageEditSelectionRef } from "../studio/imageEditorProcessor";
import type { JsonValue } from "../project/types";
import { IDBFactory } from "fake-indexeddb";
import { createRecoveryStorage } from "../project/recovery";
import type { RecoveryCheckpoint } from "../project/recovery";

function checkpoint(name: string): RecoveryCheckpoint {
  return { projectId: "project", name, savedAt: "2026-11-08T00:00:00Z", archive: new Blob([name]) };
}

function persisted(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value));
}

async function selectionProject() {
  vi.stubGlobal("crypto", webcrypto);
  const assets = new ProjectAssets();
  const sourceId = await assets.add(new File(["pixels"], "source.png"));
  const maskId = await assets.add(new File([new Uint8Array([0x80])], "selection.bin"));
  const document = createProject("scoped", "Scoped", {
    widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null,
    zBoundariesUm: [0, 200], stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null },
  });
  document.sources.push({ id: "source", sha256: sourceId, filename: "source.png", mimeType: "image/png",
    byteLength: 6, kind: "raster", width: 2, height: 2 });
  document.objects.push({ id: "object", sourceId: "source", name: "Source", placement: "plate",
    transform: { xMm: 50, yMm: 50, widthMm: 20, heightMm: 20, rotationDeg: 0, lockAspectRatio: true },
    outline: { enabled: false, widthMm: 1 }, workingImage: { assetId: sourceId, revision: 3 },
    colorEdits: [], toolDrafts: {}, editorCheckpointAssetId: null });
  const selection: ImageEditSelectionRef = { assetId: maskId, width: 2, height: 2, sourceAssetId: sourceId, sourceRevision: 3 };
  return { assets, document, selection, key: makeImageEditorDraftKey(document.id, "object") };
}

describe("persisted image editor selection scope", () => {
  it.each(["asset", "revision", "source"] as const)("invalidates scoped drafts when changing working %s and restores them on undo", async change => {
    const { document, selection } = await selectionProject();
    document.objects[0].toolDrafts = { anotherTool: { retained: true }, imageEditorV1: persisted({
      baseAssetId: selection.sourceAssetId,
      current: { ...createDefaultImageEditAdjustments(), brightness: 10, selection: { ...selection } }, past: [], future: [],
    }) };
    const store = createProjectStore(document);
    const workingImage = { assetId: change === "revision" ? selection.sourceAssetId : "a".repeat(64),
      revision: change === "asset" ? 3 : 4 };
    if (change === "source") {
      store.getState().execute({ type: "replace-object-source", objectId: "object",
        source: { ...document.sources[0], id: "replacement", sha256: workingImage.assetId }, changes: { workingImage } });
    } else {
      store.getState().execute({ type: "edit-object", objectId: "object", changes: { workingImage } });
    }
    expect(store.getState().document.objects[0].toolDrafts).toEqual({ anotherTool: { retained: true } });
    store.getState().undo();
    expect(store.getState().document.objects[0].toolDrafts.imageEditorV1).toEqual(document.objects[0].toolDrafts.imageEditorV1);
    imageEditorDraftStore.getState()._resetAllForTests();
    hydrateImageEditorDrafts(store.getState().document);
    expect(imageEditorDraftStore.getState().drafts[makeImageEditorDraftKey(document.id, "object")].current.selection).toEqual(selection);
    store.getState().redo();
    expect(store.getState().document.objects[0].toolDrafts.imageEditorV1).toBeUndefined();
  });

  it.each(["current", "past", "future"] as const)("rejects stale bindings in %s before archive restoration", async branch => {
    const { assets, document, selection } = await selectionProject();
    const adjustment = { ...createDefaultImageEditAdjustments(), brightness: 10, selection: { ...selection, sourceRevision: 2 } };
    document.objects[0].toolDrafts.imageEditorV1 = persisted({
      baseAssetId: selection.sourceAssetId,
      current: { ...adjustment, selection: { ...selection } }, past: [], future: [],
    });
    const valid = await encodeProjectArchive(document, assets);
    const raw = JSON.parse(await valid.text());
    raw.document.objects[0].toolDrafts.imageEditorV1 = {
      baseAssetId: selection.sourceAssetId,
      current: branch === "current" ? adjustment : createDefaultImageEditAdjustments(),
      past: branch === "past" ? [adjustment] : [], future: branch === "future" ? [adjustment] : [],
    };
    await expect(decodeProjectArchive(new Blob([JSON.stringify(raw)]))).rejects.toThrow(/selection.*revision/i);
  });

  it("rejects malformed scoped drafts and preserves old unscoped archives without history", async () => {
    const { assets, document, selection } = await selectionProject();
    document.objects[0].toolDrafts.imageEditorV1 = persisted({
      baseAssetId: selection.sourceAssetId,
      current: { ...createDefaultImageEditAdjustments(), brightness: 15 }, past: [], future: [],
    });
    const raw = JSON.parse(await (await encodeProjectArchive(document, assets)).text());
    delete raw.history;
    const restored = await decodeProjectArchive(new Blob([JSON.stringify(raw)]));
    imageEditorDraftStore.getState()._resetAllForTests();
    hydrateImageEditorDrafts(restored.document);
    expect(imageEditorDraftStore.getState().drafts[makeImageEditorDraftKey(document.id, "object")].current.brightness).toBe(15);
    raw.document.objects[0].toolDrafts.imageEditorV1.current.selection = null;
    await expect(decodeProjectArchive(new Blob([JSON.stringify(raw)]))).rejects.toThrow(/selection/i);
  });

  it("round trips confirmed, past and future scopes with one immutable mask asset", async () => {
    const { assets, document, selection, key } = await selectionProject();
    imageEditorDraftStore.getState()._resetAllForTests();
    const state = imageEditorDraftStore.getState();
    const defaults = createDefaultImageEditAdjustments();
    state.ensureDraft(key, selection.sourceAssetId);
    state.commitAdjustment(key, { ...defaults, brightness: 10, selection });
    state.commitAdjustment(key, { ...defaults, brightness: 20, selection });
    state.undo(key);
    state.previewAdjustment(key, { ...defaults, brightness: 99, selection });
    const store = createProjectStore(document, { getAssetSize: id => assets.sizeOf(id) });
    for (const command of imageEditorDraftCommands(document, imageEditorDraftStore.getState().drafts)) store.getState().execute(command);
    const captured = store.getState().document;
    expect(collectDocumentAssetIds(captured)).toContain(selection.assetId);
    const encoded = await encodeProjectArchive(captured, assets);
    const raw = JSON.parse(await encoded.text());
    expect(Object.keys(raw.assets)).toHaveLength(2);
    expect(JSON.stringify(raw.document)).not.toContain("payload_b64");
    const restored = await decodeProjectArchive(encoded);
    state._resetAllForTests();
    hydrateImageEditorDrafts(restored.document);
    const draft = imageEditorDraftStore.getState().drafts[key];
    expect(draft.current.brightness).toBe(10);
    expect(draft.current.selection).toEqual(selection);
    expect(draft.future[0].selection).toEqual(selection);
    expect([...new Uint8Array(await restored.assets.get(selection.assetId).arrayBuffer())]).toEqual([0x80]);
    expect(state.commitAdjustment(key, { ...draft.current, selection: undefined })).toBe(true);
    expect(state.undo(key)).toBe(true);
    expect(imageEditorDraftStore.getState().drafts[key].current.selection).toEqual(selection);
  });

  it.each([
    { assetId: "bad" }, { sourceAssetId: "A".repeat(64) }, { width: 0 }, { height: 1.5 },
    { width: Number.MAX_SAFE_INTEGER, height: 2 }, { sourceRevision: -1 }, { sourceRevision: 1.5 },
  ])("rejects malformed selection refs without broadening their tone adjustment: %o", async invalid => {
    const { selection } = await selectionProject();
    expect(() => normalizeImageEditAdjustments({ brightness: 20, selection: { ...selection, ...invalid } })).toThrow(/selection/i);
  });

  it.each(["past", "future"] as const)("retains assets referenced only by local %s and project history", async branch => {
    const { assets, document, selection } = await selectionProject();
    document.objects[0].toolDrafts.imageEditorV1 = persisted({
      baseAssetId: selection.sourceAssetId, current: { ...createDefaultImageEditAdjustments() },
      past: branch === "past" ? [{ ...createDefaultImageEditAdjustments(), selection: { ...selection } }] : [],
      future: branch === "future" ? [{ ...createDefaultImageEditAdjustments(), selection: { ...selection } }] : [],
    });
    const current = structuredClone(document);
    current.objects[0].toolDrafts = {};
    const archive = await encodeProjectArchive(current, assets,
      branch === "past" ? { past: [document], future: [] } : { past: [], future: [document] });
    const restored = await decodeProjectArchive(archive);
    expect(restored.assets.has(selection.assetId)).toBe(true);
    const raw = JSON.parse(await archive.text());
    delete raw.assets[selection.assetId];
    await expect(decodeProjectArchive(new Blob([JSON.stringify(raw)]))).rejects.toThrow(/missing referenced assets/i);
  });
});

describe("atomic local recovery storage", () => {
  it("keeps the newest and previous checkpoint across storage instances", async () => {
    const factory = new IDBFactory();
    const writer = createRecoveryStorage(factory);
    expect(await writer.read()).toEqual([]);
    await writer.write(checkpoint("first"));
    await writer.write(checkpoint("second"));
    await writer.write(checkpoint("third"));
    const restored = await createRecoveryStorage(factory).read();
    expect(restored.map(item => item.name)).toEqual(["third", "second"]);
    expect(await restored[0].archive.text()).toBe("third");
    expect(await restored[1].archive.text()).toBe("second");
  });

  it("a failed transaction cannot replace either successful checkpoint", async () => {
    const storage = createRecoveryStorage(new IDBFactory());
    await storage.write(checkpoint("first"));
    await storage.write(checkpoint("second"));
    const uncloneable = { ...checkpoint("failed"), name: (() => {}) as unknown as string };
    await expect(storage.write(uncloneable)).rejects.toThrow();
    expect((await storage.read()).map(item => item.name)).toEqual(["second", "first"]);
  });

  it("only discards recovery when explicitly requested", async () => {
    const storage = createRecoveryStorage(new IDBFactory());
    await storage.write(checkpoint("first"));
    await storage.write(checkpoint("second"));
    await storage.clear();
    expect(await storage.read()).toEqual([]);
  });
});
