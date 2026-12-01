import {
  hasImageEditAdjustments,
  imageEditorDraftStore,
  LOCAL_HISTORY_MAX_STEPS,
  makeImageEditorDraftKey,
  makeStandaloneImageEditorDraftKey,
  normalizeImageEditAdjustments,
  type ImageEditAdjustments,
  type ImageEditorDraftEntry,
} from "../studio/imageEditorProcessor";
import type { JsonValue, ObjectDocument, ProjectCommand, ProjectDocument } from "./types";

const DRAFT_KEY = "imageEditorV1";
type Drafts = Record<string, ImageEditorDraftEntry>;

export function adoptStandaloneImageEditorDraft(projectId: string, object: ObjectDocument, file: File): boolean {
  const key = makeStandaloneImageEditorDraftKey(projectId);
  const existing = imageEditorDraftStore.getState().drafts;
  const draft = existing[key];
  if (draft?.standaloneFile !== file) return false;
  const { standaloneFile: _file, ...adopted } = draft;
  const drafts = { ...existing };
  delete drafts[key];
  drafts[makeImageEditorDraftKey(projectId, object.id)] = { ...adopted, baseAssetId: object.workingImage.assetId };
  imageEditorDraftStore.setState({ drafts });
  return true;
}

function isRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeAdjustment(adjustment: ImageEditAdjustments): JsonValue {
  const { crop, levels, curves, ...scalar } = adjustment;
  const curveValues: Record<string, JsonValue> = {};
  for (const [channel, points] of Object.entries(curves ?? {})) {
    curveValues[channel] = points.map(({ x, y }) => ({ x, y }));
  }
  return {
    ...scalar,
    crop: crop && { ...crop },
    ...(levels && { levels: { ...levels } }),
    ...(curves && { curves: curveValues }),
  };
}

function readDraft(object: ObjectDocument): ImageEditorDraftEntry | undefined {
  const stored = object.toolDrafts[DRAFT_KEY];
  if (!isRecord(stored) || stored.baseAssetId !== object.workingImage.assetId ||
      !isRecord(stored.current) || !Array.isArray(stored.past) || !Array.isArray(stored.future) ||
      stored.past.length + stored.future.length > LOCAL_HISTORY_MAX_STEPS ||
      !stored.past.every(isRecord) || !stored.future.every(isRecord)) {
    return undefined;
  }
  const normalize = (value: Record<string, JsonValue>) =>
    normalizeImageEditAdjustments(value as Partial<ImageEditAdjustments>);
  const current = normalize(stored.current);
  return {
    baseAssetId: object.workingImage.assetId,
    current,
    past: stored.past.map(normalize),
    future: stored.future.map(normalize),
    dirty: hasImageEditAdjustments(current),
  };
}

export function imageEditorDraftCommands(
  document: ProjectDocument,
  drafts: Drafts,
  previous?: Drafts,
): ProjectCommand[] {
  const commands: ProjectCommand[] = [];
  for (const object of document.objects) {
    const key = makeImageEditorDraftKey(document.id, object.id);
    const draft = drafts[key];
    // Drag frames update only current; commit, reset, undo and redo replace history.
    if (previous && previous[key]?.past === draft?.past && previous[key]?.future === draft?.future) continue;
    const current = draft?.previewBaseline ?? draft?.current;
    const value: JsonValue | undefined = draft?.baseAssetId === object.workingImage.assetId && current &&
      (hasImageEditAdjustments(current) || draft.past.length || draft.future.length)
      ? {
        baseAssetId: draft.baseAssetId,
        current: writeAdjustment(current),
        past: draft.past.map(writeAdjustment),
        future: draft.future.map(writeAdjustment),
      }
      : undefined;
    if (JSON.stringify(object.toolDrafts[DRAFT_KEY]) === JSON.stringify(value)) continue;
    const toolDrafts = { ...object.toolDrafts };
    if (value === undefined) delete toolDrafts[DRAFT_KEY];
    else toolDrafts[DRAFT_KEY] = value;
    commands.push({ type: "edit-object", objectId: object.id, changes: { toolDrafts } });
  }
  return commands;
}

/** Cold reopen restores every object. In-project commands preserve drafts on the same working revision. */
export function hydrateImageEditorDrafts(document: ProjectDocument, previous?: ProjectDocument): void {
  const existing = imageEditorDraftStore.getState().drafts;
  const drafts = { ...existing };
  const oldImages = new Map(previous?.objects.map(object => [object.id, object.workingImage]));
  const nextKeys = new Set<string>();
  for (const object of document.objects) {
    const key = makeImageEditorDraftKey(document.id, object.id);
    nextKeys.add(key);
    const oldImage = oldImages.get(object.id);
    if (oldImage?.assetId === object.workingImage.assetId && oldImage.revision === object.workingImage.revision) {
      continue;
    }
    const restored = readDraft(object);
    if (restored) drafts[key] = restored;
    else delete drafts[key];
  }
  for (const key of Object.keys(existing)) {
    if (key.startsWith(`${document.id}:`) && !nextKeys.has(key)) delete drafts[key];
  }
  if (Object.keys(drafts).length !== Object.keys(existing).length ||
      Object.keys(drafts).some(key => drafts[key] !== existing[key])) {
    imageEditorDraftStore.setState({ drafts });
  }
}
