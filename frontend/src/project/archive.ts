import { base64ToFile, buildAssetEntry } from "../recipe/utils";
import type { AssetEntry } from "../recipe/types";
import { validateDocument } from "./document";
import { ProjectAssets } from "./importFiles";
import type { ProjectDocument, ProjectHistory } from "./types";
import { validateProjectHistory } from "./store";

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;

interface ProjectArchive {
  format: "samina-project-archive";
  schemaVersion: 1;
  document: ProjectDocument;
  assets: Record<string, AssetEntry>;
  history?: ProjectHistory;
}

function collectToolDraftAssetIds(toolDrafts: Record<string, unknown> | undefined): string[] {
  if (!toolDrafts || typeof toolDrafts !== "object") return [];
  const ids: string[] = [];
  const creative = toolDrafts.creativeDrafts as Record<string, unknown> | undefined;
  if (creative && typeof creative === "object") {
    const relief = creative.relief as Record<string, unknown> | undefined;
    if (relief && typeof relief === "object") {
      for (const branch of ["draft", "confirmed"] as const) {
        const snap = relief[branch] as Record<string, unknown> | undefined;
        if (snap && typeof snap.heightmapAssetId === "string" && snap.heightmapAssetId) {
          ids.push(snap.heightmapAssetId);
        }
      }
    }
  }
  return ids;
}

function referencedAssets(document: ProjectDocument): Set<string> {
  return new Set([
    ...document.sources.map(source => source.sha256),
    ...[document.modelTexture?.model, document.modelTexture?.artwork].flatMap(asset => asset ? [asset.assetId] : []),
    ...document.objects.flatMap(object => [
      object.workingImage.assetId,
      ...(object.converterSettings?.heightmapAssetId ? [object.converterSettings.heightmapAssetId] : []),
      ...object.colorEdits.map(edit => edit.maskAssetId),
      ...(object.editorCheckpointAssetId ? [object.editorCheckpointAssetId] : []),
      ...collectToolDraftAssetIds(object.toolDrafts),
    ]),
  ]);
}

/** A portable snapshot of original, working and editor assets, never cache paths. */
export async function encodeProjectArchive(document: ProjectDocument, assets: ProjectAssets, history: ProjectHistory = { past: [], future: [] }): Promise<Blob> {
  const captured = structuredClone(document);
  const capturedHistory = structuredClone(history);
  validateDocument(captured);
  validateProjectHistory(capturedHistory, captured.id);
  const entries: Record<string, AssetEntry> = {};
  let rawBytes = 0;
  const references = new Set([captured, ...capturedHistory.past, ...capturedHistory.future].flatMap(doc => [...referencedAssets(doc)]));
  for (const id of references) {
    const file = assets.get(id);
    rawBytes += file.size;
    if (rawBytes > MAX_ARCHIVE_BYTES * 0.7) throw new Error("Project exceeds archive size limit");
    entries[id] = await buildAssetEntry(file);
  }
  const archive: ProjectArchive = { format: "samina-project-archive", schemaVersion: 1, document: captured, history: capturedHistory, assets: entries };
  const blob = new Blob([JSON.stringify(archive)], { type: "application/json" });
  if (blob.size > MAX_ARCHIVE_BYTES) throw new Error("Project exceeds archive size limit");
  return blob;
}

/** Fully verify a separate candidate before the caller replaces its live project. */
export async function decodeProjectArchive(file: Blob): Promise<{ document: ProjectDocument; assets: ProjectAssets; history: ProjectHistory }> {
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error("Project exceeds archive size limit");
  const archive = JSON.parse(await file.text()) as ProjectArchive;
  if (!archive || archive.format !== "samina-project-archive" || archive.schemaVersion !== 1) {
    throw new Error("Unsupported Samina project archive version");
  }
  validateDocument(archive.document);
  const history = archive.history ?? { past: [], future: [] };
  validateProjectHistory(history, archive.document.id);
  if (!archive.assets || typeof archive.assets !== "object" || Array.isArray(archive.assets)) {
    throw new Error("Missing project assets");
  }
  const documents = [archive.document, ...history.past, ...history.future];
  const required = new Set(documents.flatMap(doc => [...referencedAssets(doc)]));
  const assets = new ProjectAssets();
  // Preserve extra retained assets too: later schema-aware compaction may drop them.
  for (const [id, entry] of Object.entries(archive.assets)) {
    if (!/^[a-f0-9]{64}$/.test(id) || !entry || entry.encoding !== "base64" ||
        typeof entry.filename !== "string" || typeof entry.mime_type !== "string" ||
        typeof entry.payload_b64 !== "string" || !Number.isSafeInteger(entry.byte_size) || entry.byte_size < 0) {
      throw new Error("Invalid project asset entry");
    }
    const restored = base64ToFile(entry.payload_b64, entry.filename, entry.mime_type);
    if (restored.size !== entry.byte_size || await assets.add(restored) !== id) {
      throw new Error(`Project asset content mismatch: ${entry.filename}`);
    }
    required.delete(id);
  }
  if (required.size > 0) throw new Error("Project archive is missing referenced assets");
  for (const source of documents.flatMap(doc => doc.sources)) {
    if (assets.get(source.sha256).size !== source.byteLength) throw new Error("Source size does not match its asset");
  }
  for (const asset of documents.flatMap(doc => [doc.modelTexture?.model, doc.modelTexture?.artwork])) {
    if (asset && assets.get(asset.assetId).size !== asset.byteLength) throw new Error("Model texture asset size mismatch");
  }
  return { document: archive.document, assets, history };
}
