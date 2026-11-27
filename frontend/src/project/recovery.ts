/**
 * Dual-slot atomic project recovery storage (P02 / P12 / A13).
 *
 * - In Electron desktop host: uses controlled IPC (`electron/project-recovery.cjs`)
 *   with temp-file -> SHA-256 verification -> atomic replace of `latest`/`previous`.
 * - In browser fallback: uses isolated IndexedDB (`samina-project-recovery`) with
 *   transactional `latest`/`previous` rotation.
 */
const DATABASE = "samina-project-recovery";
const STORE = "checkpoints";

export interface RecoveryCheckpoint {
  projectId: string;
  name: string;
  savedAt: string;
  archive: Blob;
  source?: "electron-disk" | "indexeddb";
}

interface StoredCheckpoint extends Omit<RecoveryCheckpoint, "archive" | "source"> {
  bytes: ArrayBuffer;
}

interface ElectronRecoveryBridge {
  writeProjectRecovery?: (payload: {
    projectId: string;
    name: string;
    savedAt: string;
    bytes: Uint8Array;
  }) => Promise<{ status: string; code?: string }>;
  readProjectRecovery?: () => Promise<{
    status: string;
    code?: string;
    checkpoints?: Array<{
      slot: string;
      projectId: string;
      name: string;
      savedAt: string;
      bytes: Uint8Array;
    }>;
    corruptSlots?: Array<{ slot: string; error: string }>;
  }>;
  clearProjectRecovery?: () => Promise<{ status: string }>;
}

function getElectronRecoveryBridge(): ElectronRecoveryBridge | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { electronAPI?: ElectronRecoveryBridge }).electronAPI;
  if (api?.writeProjectRecovery && api?.readProjectRecovery && api?.clearProjectRecovery) {
    return api;
  }
  return null;
}

function restoreCheckpoint(value: StoredCheckpoint | RecoveryCheckpoint): RecoveryCheckpoint {
  if ("bytes" in value) {
    const { bytes, ...metadata } = value;
    return {
      ...metadata,
      source: "indexeddb",
      archive: new Blob([bytes], { type: "application/json" }),
    };
  }
  return value;
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Cannot open project recovery storage"));
    request.onblocked = () => reject(new Error("Project recovery storage is blocked by another window"));
  });
}

export interface RecoveryReadResult {
  checkpoints: RecoveryCheckpoint[];
  corruptSlots: Array<{ slot: string; error: string }>;
}

export function createRecoveryStorage(factory: IDBFactory = globalThis.indexedDB) {
  async function transaction<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore, result: (value: T) => void) => void,
  ): Promise<T> {
    if (!factory) throw new Error("Local project recovery is unavailable");
    const database = await openDatabase(factory);
    return new Promise<T>((resolve, reject) => {
      const tx = database.transaction(STORE, mode);
      let result: T;
      tx.oncomplete = () => { database.close(); resolve(result); };
      tx.onabort = tx.onerror = () => { database.close(); reject(tx.error ?? new Error("Cannot write project recovery")); };
      try { action(tx.objectStore(STORE), (value) => { result = value; }); }
      catch (error) { tx.abort(); database.close(); reject(error); }
    });
  }

  async function readWithDiagnostics(): Promise<RecoveryReadResult> {
    const electronBridge = getElectronRecoveryBridge();
    if (electronBridge?.readProjectRecovery) {
      const res = await electronBridge.readProjectRecovery();
      if (res.status === "ok" && Array.isArray(res.checkpoints)) {
        return {
          checkpoints: res.checkpoints.map((item) => ({
            projectId: item.projectId,
            name: item.name,
            savedAt: item.savedAt,
            source: "electron-disk",
            archive: new Blob([item.bytes as BlobPart], { type: "application/json" }),
          })),
          corruptSlots: Array.isArray(res.corruptSlots) ? res.corruptSlots : [],
        };
      }
      if (res.status === "error") {
        throw new Error(`Atomic disk recovery read failed (${res.code ?? "unknown"})`);
      }
    }
    const checkpoints = await transaction<RecoveryCheckpoint[]>("readonly", (store, finish) => {
      const latest = store.get("latest");
      const previous = store.get("previous");
      previous.onsuccess = () => finish([latest.result, previous.result].filter(Boolean).map(restoreCheckpoint));
    });
    return { checkpoints, corruptSlots: [] };
  }

  return {
    readWithDiagnostics,
    async read(): Promise<RecoveryCheckpoint[]> {
      const { checkpoints } = await readWithDiagnostics();
      return checkpoints;
    },
    async write(checkpoint: RecoveryCheckpoint): Promise<void> {
      const bytes = new Uint8Array(await checkpoint.archive.arrayBuffer());
      const electronBridge = getElectronRecoveryBridge();
      if (electronBridge?.writeProjectRecovery) {
        const res = await electronBridge.writeProjectRecovery({
          projectId: checkpoint.projectId,
          name: checkpoint.name,
          savedAt: checkpoint.savedAt,
          bytes,
        });
        if (res.status !== "saved") {
          throw new Error(`Atomic disk recovery write failed (${res.code ?? "unknown"})`);
        }
        return;
      }
      const { archive: _archive, source: _source, ...metadata } = checkpoint;
      const stored: StoredCheckpoint = {
        ...metadata,
        bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
      return transaction("readwrite", (store, finish) => {
        const request = store.get("latest");
        request.onsuccess = () => {
          if (request.result) store.put(request.result, "previous");
          store.put(stored, "latest");
          finish(undefined);
        };
      });
    },
    async clear(): Promise<void> {
      const electronBridge = getElectronRecoveryBridge();
      if (electronBridge?.clearProjectRecovery) {
        await electronBridge.clearProjectRecovery();
        return;
      }
      return transaction("readwrite", (store, finish) => { store.clear(); finish(undefined); });
    },
  };
}
