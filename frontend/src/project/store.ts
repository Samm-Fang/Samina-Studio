import { createStore } from "zustand/vanilla";
import { applyProjectCommand, validateDocument } from "./document";
import type { DerivedResult, ProjectCommand, ProjectDocument, ProjectHistory, TaskIdentity } from "./types";

export const HISTORY_MAX_STEPS = 100;
/** 256 MiB deduplicated asset + document history budget (plan.md §15.3). */
export const HISTORY_MAX_ASSET_BYTES = 256 * 1024 * 1024;
/** Retain backward-compatible export alias pointing to the 256 MiB budget. */
export const HISTORY_MAX_BYTES = HISTORY_MAX_ASSET_BYTES;

function collectReferencedAssetSizes(
  documents: readonly ProjectDocument[],
  assetSizesById?: ReadonlyMap<string, number>,
): number {
  let docBytes = 2; // JSON array brackets
  const seenAssets = new Set<string>();
  let assetBytes = 0;
  for (let i = 0; i < documents.length; i += 1) {
    const doc = documents[i];
    docBytes += new TextEncoder().encode(JSON.stringify(doc)).byteLength + (i > 0 ? 1 : 0);
    if (assetSizesById) {
      for (const source of doc.sources) {
        if (!seenAssets.has(source.sha256)) {
          seenAssets.add(source.sha256);
          assetBytes += assetSizesById.get(source.sha256) ?? source.byteLength ?? 0;
        }
      }
      for (const obj of doc.objects) {
        const ids = [
          obj.workingImage.assetId,
          obj.editorCheckpointAssetId,
          obj.converterSettings?.heightmapAssetId,
          ...obj.colorEdits.map((edit) => edit.maskAssetId),
        ];
        for (const id of ids) {
          if (id && !seenAssets.has(id)) {
            seenAssets.add(id);
            assetBytes += assetSizesById.get(id) ?? 0;
          }
        }
      }
    }
  }
  return docBytes + assetBytes;
}

export function validateProjectHistory(history: ProjectHistory, projectId: string): void {
  for (const entries of [history.past, history.future]) {
    if (!Array.isArray(entries) || entries.length > HISTORY_MAX_STEPS ||
        new TextEncoder().encode(JSON.stringify(entries)).byteLength > HISTORY_MAX_BYTES) {
      throw new Error("Project history exceeds the supported budget");
    }
    for (const document of entries) {
      validateDocument(document);
      if (document.id !== projectId) throw new Error("History belongs to another project");
    }
  }
}

export function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}

function snapshot(document: ProjectDocument): ProjectDocument {
  validateDocument(document);
  return freezeTree(structuredClone(document));
}

interface BoundedHistoryResult {
  entries: ProjectDocument[];
  truncatedCount: number;
  estimatedBytes: number;
}

function boundedHistoryWithStats(
  documents: ProjectDocument[],
  assetSizesById?: ReadonlyMap<string, number>,
): BoundedHistoryResult {
  const stepTrimmed = documents.length > HISTORY_MAX_STEPS ? documents.length - HISTORY_MAX_STEPS : 0;
  const kept = documents.slice(-HISTORY_MAX_STEPS);
  let docBytes = 2; // JSON array brackets count toward the archive validation budget.
  const seenAssets = new Set<string>();
  let assetBytes = 0;

  const addDocumentAssets = (doc: ProjectDocument) => {
    for (const source of doc.sources) {
      if (!seenAssets.has(source.sha256)) {
        seenAssets.add(source.sha256);
        assetBytes += assetSizesById?.get(source.sha256) ?? source.byteLength ?? 0;
      }
    }
    if (assetSizesById) {
      for (const obj of doc.objects) {
        const ids = [
          obj.workingImage.assetId,
          obj.editorCheckpointAssetId,
          obj.converterSettings?.heightmapAssetId,
          ...obj.colorEdits.map((edit) => edit.maskAssetId),
        ];
        for (const id of ids) {
          if (id && !seenAssets.has(id)) {
            seenAssets.add(id);
            assetBytes += assetSizesById.get(id) ?? 0;
          }
        }
      }
    }
  };

  for (let index = kept.length - 1; index >= 0; index--) {
    docBytes += new TextEncoder().encode(JSON.stringify(kept[index])).byteLength + (index < kept.length - 1 ? 1 : 0);
    addDocumentAssets(kept[index]);
    if (docBytes + assetBytes > HISTORY_MAX_BYTES) {
      const sliced = kept.slice(index + 1);
      return {
        entries: sliced,
        truncatedCount: stepTrimmed + (index + 1),
        estimatedBytes: collectReferencedAssetSizes(sliced, assetSizesById),
      };
    }
  }
  return {
    entries: kept,
    truncatedCount: stepTrimmed,
    estimatedBytes: docBytes + assetBytes,
  };
}

interface ProjectState {
  document: ProjectDocument;
  projectEpoch: number;
  selectedObjectId: string | null;
  past: ProjectDocument[];
  future: ProjectDocument[];
  historyTruncatedTotal: number;
  historyEstimatedBytes: number;
  generations: Record<string, number>;
  derived: Record<string, DerivedResult>;
  savedDocument: ProjectDocument | null;
  execute: (command: ProjectCommand) => void;
  syncDocumentInPlace: (command: ProjectCommand) => void;
  select: (objectId: string | null) => void;
  undo: () => void;
  redo: () => void;
  replace: (document: ProjectDocument, history?: ProjectHistory) => void;
  markSaved: (captured: ProjectDocument) => void;
  beginTask: (objectId: string) => TaskIdentity;
  finishTask: (task: TaskIdentity, artifacts: Record<string, string>) => boolean;
  failTask: (task: TaskIdentity, message: string) => boolean;
}

/** A project owns its document/history; selection and asynchronous output are runtime-only. */
export function createProjectStore(initial: ProjectDocument) {
  let clock = 0;
  let taskSequence = 0;
  const first = snapshot(initial);
  return createStore<ProjectState>((set, get) => {
    function reconcile(document: ProjectDocument, reset = false) {
      const current = get();
      const plateChanged = reset || JSON.stringify(document.plate) !== JSON.stringify(current.document.plate);
      const oldObjects = new Map(current.document.objects.map(object => [object.id, object]));
      const generations: Record<string, number> = Object.create(null);
      const derived: Record<string, DerivedResult> = Object.create(null);
      for (const object of document.objects) {
        const changed = plateChanged || JSON.stringify(object) !== JSON.stringify(oldObjects.get(object.id));
        generations[object.id] = changed ? ++clock : current.generations[object.id];
        derived[object.id] = changed ? {
          status: "dirty", task: null,
          artifacts: reset ? {} : { ...current.derived[object.id]?.artifacts }, error: null,
        } : current.derived[object.id];
      }
      const selectedObjectId = document.objects.some(object => object.id === current.selectedObjectId)
        ? current.selectedObjectId : null;
      return { document, generations, derived, selectedObjectId };
    }

    function ownsTask(task: TaskIdentity): boolean {
      const state = get();
      return state.document.id === task.projectId &&
        state.generations[task.objectId] === task.generation &&
        state.derived[task.objectId]?.task?.taskId === task.taskId &&
        state.derived[task.objectId]?.status === "processing";
    }

    return {
      document: first,
      projectEpoch: 0,
      selectedObjectId: null,
      past: [], future: [], historyTruncatedTotal: 0, historyEstimatedBytes: 0, savedDocument: null,
      generations: Object.fromEntries(first.objects.map(object => [object.id, ++clock])),
      derived: Object.fromEntries(first.objects.map(object => [object.id, {
        status: "dirty", task: null, artifacts: {}, error: null,
      }])),
      execute(command) {
        const current = get();
        const changed = applyProjectCommand(current.document, command);
        if (changed === current.document) return;
        const nextPast = boundedHistoryWithStats([...current.past, current.document]);
        set({
          ...reconcile(snapshot(changed)),
          past: nextPast.entries,
          future: [],
          historyTruncatedTotal: current.historyTruncatedTotal + nextPast.truncatedCount,
          historyEstimatedBytes: nextPast.estimatedBytes,
        });
      },
      syncDocumentInPlace(command) {
        const current = get();
        const changed = applyProjectCommand(current.document, command);
        if (changed === current.document) return;
        set({ ...reconcile(snapshot(changed)) });
      },
      select(objectId) {
        if (objectId !== null && !get().document.objects.some(object => object.id === objectId)) {
          throw new Error("Object no longer exists");
        }
        set({ selectedObjectId: objectId });
      },
      undo() {
        const current = get();
        const previous = current.past.at(-1);
        if (!previous) return;
        const nextFuture = boundedHistoryWithStats([...current.future, current.document]);
        set({
          ...reconcile(previous),
          past: current.past.slice(0, -1),
          future: nextFuture.entries,
          historyTruncatedTotal: current.historyTruncatedTotal + nextFuture.truncatedCount,
          historyEstimatedBytes: collectReferencedAssetSizes([...current.past.slice(0, -1), ...nextFuture.entries]),
        });
      },
      redo() {
        const current = get();
        const next = current.future.at(-1);
        if (!next) return;
        const nextPast = boundedHistoryWithStats([...current.past, current.document]);
        set({
          ...reconcile(next),
          past: nextPast.entries,
          future: current.future.slice(0, -1),
          historyTruncatedTotal: current.historyTruncatedTotal + nextPast.truncatedCount,
          historyEstimatedBytes: collectReferencedAssetSizes([...nextPast.entries, ...current.future.slice(0, -1)]),
        });
      },
      replace(document, history = { past: [], future: [] }) {
        const restored = snapshot(document);
        validateProjectHistory(history, restored.id);
        const restoredPast = history.past.map(snapshot);
        const restoredFuture = history.future.map(snapshot);
        set({
          ...reconcile(restored, true),
          projectEpoch: get().projectEpoch + 1,
          selectedObjectId: null,
          past: restoredPast,
          future: restoredFuture,
          historyTruncatedTotal: 0,
          historyEstimatedBytes: collectReferencedAssetSizes([...restoredPast, ...restoredFuture]),
          savedDocument: restored,
        });
      },
      markSaved(captured) {
        // A save that finishes after switching projects must not update the new project.
        if (captured.id === get().document.id) set({ savedDocument: snapshot(captured) });
      },
      beginTask(objectId) {
        const current = get();
        if (!current.document.objects.some(object => object.id === objectId)) throw new Error("Object no longer exists");
        const task: TaskIdentity = freezeTree({ projectId: current.document.id, objectId,
          generation: current.generations[objectId], taskId: String(++taskSequence) });
        set({ derived: { ...current.derived, [objectId]: {
          status: "processing", task, artifacts: { ...current.derived[objectId]?.artifacts }, error: null,
        } } });
        return task;
      },
      finishTask(task, artifacts) {
        if (!ownsTask(task)) return false;
        if (Object.values(artifacts).some(url => !url.startsWith("/") || url.startsWith("//"))) {
          throw new Error("Artifact URLs must be relative to the application origin");
        }
        set({ derived: { ...get().derived, [task.objectId]: {
          status: "ready", task: null, artifacts: { ...artifacts }, error: null,
        } } });
        return true;
      },
      failTask(task, message) {
        if (!ownsTask(task)) return false;
        set({ derived: { ...get().derived, [task.objectId]: {
          ...get().derived[task.objectId], status: "failed", task: null, error: message,
        } } });
        return true;
      },
    };
  });
}

export function hasUnsavedChanges(state: Pick<ProjectState, "document" | "savedDocument">): boolean {
  return JSON.stringify(state.document) !== JSON.stringify(state.savedDocument);
}
