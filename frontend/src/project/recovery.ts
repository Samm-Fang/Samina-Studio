/** Two atomic local checkpoints, isolated from Lumina settings and workshop storage. */
const DATABASE = "samina-project-recovery";
const STORE = "checkpoints";

export interface RecoveryCheckpoint {
  projectId: string;
  name: string;
  savedAt: string;
  archive: Blob;
}

interface StoredCheckpoint extends Omit<RecoveryCheckpoint, "archive"> {
  bytes: ArrayBuffer;
}

function restoreCheckpoint(value: StoredCheckpoint | RecoveryCheckpoint): RecoveryCheckpoint {
  if ("bytes" in value) {
    const { bytes, ...metadata } = value;
    return { ...metadata, archive: new Blob([bytes], { type: "application/json" }) };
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

export function createRecoveryStorage(factory: IDBFactory = globalThis.indexedDB) {
  async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, result: (value: T) => void) => void): Promise<T> {
    if (!factory) throw new Error("Local project recovery is unavailable");
    const database = await openDatabase(factory);
    return new Promise<T>((resolve, reject) => {
      const tx = database.transaction(STORE, mode);
      let result: T;
      tx.oncomplete = () => { database.close(); resolve(result); };
      tx.onabort = tx.onerror = () => { database.close(); reject(tx.error ?? new Error("Cannot write project recovery")); };
      try { action(tx.objectStore(STORE), value => { result = value; }); }
      catch (error) { tx.abort(); database.close(); reject(error); }
    });
  }
  return {
    read(): Promise<RecoveryCheckpoint[]> {
      return transaction("readonly", (store, finish) => {
        const latest = store.get("latest");
        const previous = store.get("previous");
        previous.onsuccess = () => finish([latest.result, previous.result].filter(Boolean).map(restoreCheckpoint));
      });
    },
    async write(checkpoint: RecoveryCheckpoint): Promise<void> {
      // Store bytes explicitly rather than relying on Blob prototype cloning across hosts.
      const { archive, ...metadata } = checkpoint;
      const stored: StoredCheckpoint = { ...metadata, bytes: await archive.arrayBuffer() };
      return transaction("readwrite", (store, finish) => {
        const request = store.get("latest");
        request.onsuccess = () => {
          if (request.result) store.put(request.result, "previous");
          store.put(stored, "latest");
          finish(undefined);
        };
      });
    },
    clear(): Promise<void> {
      return transaction("readwrite", (store, finish) => { store.clear(); finish(undefined); });
    },
  };
}
