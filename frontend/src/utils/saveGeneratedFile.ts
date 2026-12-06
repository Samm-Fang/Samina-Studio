export type SavePurpose = 'project' | 'share-card' | 'screenshot' | 'compat-zip' | 'compat-report';
export type SaveOutcome = 'saved' | 'canceled' | 'download-started';
export const MAX_GENERATED_IMAGE_BYTES = 128 * 1024 * 1024;
export const MAX_PROJECT_SAVE_BYTES = 512 * 1024 * 1024;

export interface SaveGeneratedFileOptions {
  expectedFilePath?: string;
  expectedMtimeMs?: number | null;
  expectedSha256?: string | null;
  forceOverwrite?: boolean;
  saveInPlace?: boolean;
  returnMetadata?: boolean;
}

export type SaveGeneratedFileResult =
  | { status: 'saved'; filePath?: string; mtimeMs?: number | null; sha256?: string }
  | { status: 'canceled' }
  | { status: 'download-started' }
  | { status: 'conflict'; filePath: string; diskMtimeMs: number | null; diskSha256: string };

export async function saveGeneratedFileWithMeta(
  blob: Blob,
  filename: string,
  purpose: SavePurpose,
  options: SaveGeneratedFileOptions = {},
): Promise<SaveGeneratedFileResult> {
  const maxBytes =
    purpose === 'project' || purpose === 'compat-zip'
      ? MAX_PROJECT_SAVE_BYTES
      : MAX_GENERATED_IMAGE_BYTES;
  if (blob.size > maxBytes) throw new Error('file_save_too_large');
  const bridge = (window as unknown as {
    electronAPI?: {
      saveGeneratedFile?: (payload: {
        filename: string;
        purpose: SavePurpose;
        bytes: Uint8Array;
        expectedFilePath?: string;
        expectedMtimeMs?: number;
        expectedSha256?: string;
        forceOverwrite?: boolean;
        saveInPlace?: boolean;
        returnMetadata?: boolean;
      }) => Promise<{
        status: string;
        code?: string;
        filePath?: string;
        mtimeMs?: number | null;
        sha256?: string;
        diskMtimeMs?: number | null;
        diskSha256?: string;
      }>;
    };
  }).electronAPI;

  if (bridge) {
    if (!bridge.saveGeneratedFile) throw new Error('file_save_failed');
    try {
      const result = await bridge.saveGeneratedFile({
        filename,
        purpose,
        bytes: new Uint8Array(await blob.arrayBuffer()),
        ...(options.expectedFilePath ? { expectedFilePath: options.expectedFilePath } : {}),
        ...(typeof options.expectedMtimeMs === 'number' ? { expectedMtimeMs: options.expectedMtimeMs } : {}),
        ...(options.expectedSha256 ? { expectedSha256: options.expectedSha256 } : {}),
        ...(options.forceOverwrite ? { forceOverwrite: true } : {}),
        ...(options.saveInPlace ? { saveInPlace: true } : {}),
        ...(options.returnMetadata ? { returnMetadata: true } : {}),
      });
      if (result.status === 'saved') {
        return {
          status: 'saved',
          filePath: result.filePath,
          mtimeMs: result.mtimeMs ?? null,
          sha256: result.sha256,
        };
      }
      if (result.status === 'canceled') return { status: 'canceled' };
      if (result.status === 'conflict' && result.filePath) {
        return {
          status: 'conflict',
          filePath: result.filePath,
          diskMtimeMs: result.diskMtimeMs ?? null,
          diskSha256: result.diskSha256 ?? '',
        };
      }
      throw new Error(result.code === 'too-large' ? 'file_save_too_large' : 'file_save_failed');
    } catch (error) {
      throw new Error(error instanceof Error && error.message === 'file_save_too_large' ? error.message : 'file_save_failed');
    }
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  try { anchor.click(); } finally { anchor.remove(); URL.revokeObjectURL(url); }
  return { status: 'download-started' };
}

export async function saveGeneratedFile(blob: Blob, filename: string, purpose: SavePurpose): Promise<SaveOutcome> {
  const result = await saveGeneratedFileWithMeta(blob, filename, purpose);
  if (result.status === 'conflict') {
    throw new Error('file_save_conflict');
  }
  return result.status;
}
