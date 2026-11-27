const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { MAX_PROJECT_FILE_BYTES } = require('./generated-file-save.cjs');

const RECOVERY_DIR_NAME = 'samina-recovery';
const SLOTS = ['latest', 'previous'];
const recoveryLocks = new Map();

function withRecoveryLock(recoveryDir, fn) {
  const key = path.resolve(recoveryDir);
  const prior = recoveryLocks.get(key) ?? Promise.resolve();
  const next = prior.then(fn, fn);
  const tail = next.then(
    () => {
      if (recoveryLocks.get(key) === tail) recoveryLocks.delete(key);
    },
    () => {
      if (recoveryLocks.get(key) === tail) recoveryLocks.delete(key);
    },
  );
  recoveryLocks.set(key, tail);
  return next;
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isAuthorizedSender({ event, window, trustedUrl }) {
  const frame = event?.senderFrame;
  return Boolean(
    window?.webContents &&
      event?.sender === window.webContents &&
      frame &&
      frame === window.webContents.mainFrame &&
      typeof trustedUrl === 'string' &&
      frame.url === trustedUrl,
  );
}

function resolveRecoveryDir(baseUserDataDir) {
  if (typeof baseUserDataDir !== 'string' || !baseUserDataDir.trim()) {
    throw new Error('Missing recovery base directory');
  }
  return path.join(baseUserDataDir, RECOVERY_DIR_NAME);
}

function slotPaths(recoveryDir, slot) {
  return {
    dataPath: path.join(recoveryDir, `${slot}.samina.json`),
    metaPath: path.join(recoveryDir, `${slot}.meta.json`),
  };
}

async function atomicWriteAndVerify(fileSystem, targetPath, bytes, expectedSha256) {
  const tempPath = path.join(path.dirname(targetPath), `.samina-rec-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fileSystem.open(tempPath, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
  try {
    const written = await fileSystem.readFile(tempPath);
    if (written.byteLength !== bytes.byteLength || sha256Hex(written) !== expectedSha256) {
      throw new Error('Recovery checksum verification failed after write');
    }
    await fileSystem.rename(tempPath, targetPath);
  } catch (err) {
    await fileSystem.unlink(tempPath).catch(() => {});
    throw err;
  }
}

async function readSingleSlot(fileSystem, recoveryDir, slot) {
  const { dataPath, metaPath } = slotPaths(recoveryDir, slot);
  let rawMeta;
  let rawBytes;
  try {
    rawMeta = await fileSystem.readFile(metaPath, 'utf-8');
    rawBytes = await fileSystem.readFile(dataPath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return null;
    }
    return { slot, corrupt: true, error: 'read-failed' };
  }
  try {
    const meta = JSON.parse(rawMeta);
    if (
      !meta ||
      typeof meta.projectId !== 'string' ||
      typeof meta.name !== 'string' ||
      typeof meta.savedAt !== 'string' ||
      typeof meta.sha256 !== 'string' ||
      typeof meta.byteLength !== 'number'
    ) {
      return { slot, corrupt: true, error: 'invalid-meta' };
    }
    const actualSha = sha256Hex(rawBytes);
    if (rawBytes.byteLength !== meta.byteLength || actualSha !== meta.sha256) {
      return { slot, corrupt: true, error: 'checksum-mismatch' };
    }
    // Validate JSON payload integrity before presenting to renderer.
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBytes));
    return {
      slot,
      corrupt: false,
      projectId: meta.projectId,
      name: meta.name,
      savedAt: meta.savedAt,
      sha256: actualSha,
      byteLength: rawBytes.byteLength,
      bytes: new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength),
    };
  } catch (_) {
    return { slot, corrupt: true, error: 'corrupt-payload' };
  }
}

async function writeProjectRecoveryCheckpoint({
  event,
  window,
  trustedUrl,
  baseUserDataDir,
  payload,
  fileSystem = fs,
}) {
  if (!isAuthorizedSender({ event, window, trustedUrl })) {
    return { status: 'error', code: 'denied' };
  }
  const { projectId, name, savedAt, bytes } = payload ?? {};
  if (
    typeof projectId !== 'string' ||
    !projectId.trim() ||
    typeof name !== 'string' ||
    typeof savedAt !== 'string' ||
    !(bytes instanceof Uint8Array) ||
    !bytes.byteLength
  ) {
    return { status: 'error', code: 'invalid' };
  }
  if (bytes.byteLength > MAX_PROJECT_FILE_BYTES) {
    return { status: 'error', code: 'too-large' };
  }
  try {
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (_) {
    return { status: 'error', code: 'invalid' };
  }

  let recoveryDir;
  try {
    recoveryDir = resolveRecoveryDir(baseUserDataDir);
  } catch (_) {
    return { status: 'error', code: 'write-failed' };
  }

  return withRecoveryLock(recoveryDir, async () => {
    try {
      await fileSystem.mkdir(recoveryDir, { recursive: true, mode: 0o700 });
    } catch (_) {
      return { status: 'error', code: 'write-failed' };
    }

    const dataSha = sha256Hex(bytes);
    const metaObj = {
      projectId: projectId.trim(),
      name,
      savedAt,
      sha256: dataSha,
      byteLength: bytes.byteLength,
    };
    const metaBytes = new TextEncoder().encode(JSON.stringify(metaObj));
    const metaSha = sha256Hex(metaBytes);

    const latest = slotPaths(recoveryDir, 'latest');
    const previous = slotPaths(recoveryDir, 'previous');
    const stageDataPath = path.join(recoveryDir, `.stage-${randomUUID()}.samina.json`);
    const stageMetaPath = path.join(recoveryDir, `.stage-${randomUUID()}.meta.json`);

    try {
      // 1. Write & checksum-verify staged files before touching existing slots.
      await atomicWriteAndVerify(fileSystem, stageDataPath, bytes, dataSha);
      await atomicWriteAndVerify(fileSystem, stageMetaPath, metaBytes, metaSha);

      // 2. Atomically rotate existing valid latest -> previous using temp + sync + rename.
      const existingLatest = await readSingleSlot(fileSystem, recoveryDir, 'latest');
      if (existingLatest && !existingLatest.corrupt) {
        const prevMetaRaw = await fileSystem.readFile(latest.metaPath);
        await atomicWriteAndVerify(
          fileSystem,
          previous.dataPath,
          existingLatest.bytes,
          existingLatest.sha256,
        );
        await atomicWriteAndVerify(
          fileSystem,
          previous.metaPath,
          prevMetaRaw,
          sha256Hex(prevMetaRaw),
        );
      }

      // 3. Atomically promote staged files into latest.
      await fileSystem.rename(stageDataPath, latest.dataPath);
      await fileSystem.rename(stageMetaPath, latest.metaPath);
      return { status: 'saved', sha256: dataSha, byteLength: bytes.byteLength };
    } catch (_) {
      await fileSystem.unlink(stageDataPath).catch(() => {});
      await fileSystem.unlink(stageMetaPath).catch(() => {});
      return { status: 'error', code: 'write-failed' };
    }
  });
}

async function readProjectRecoveryCheckpoints({
  event,
  window,
  trustedUrl,
  baseUserDataDir,
  fileSystem = fs,
}) {
  if (!isAuthorizedSender({ event, window, trustedUrl })) {
    return { status: 'error', code: 'denied', checkpoints: [], corruptSlots: [] };
  }
  let recoveryDir;
  try {
    recoveryDir = resolveRecoveryDir(baseUserDataDir);
  } catch (_) {
    return { status: 'error', code: 'invalid', checkpoints: [], corruptSlots: [] };
  }

  return withRecoveryLock(recoveryDir, async () => {
    const checkpoints = [];
    const corruptSlots = [];
    for (const slot of SLOTS) {
      const result = await readSingleSlot(fileSystem, recoveryDir, slot);
      if (!result) continue;
      if (result.corrupt) {
        corruptSlots.push({ slot, error: result.error });
      } else {
        checkpoints.push(result);
      }
    }
    return { status: 'ok', checkpoints, corruptSlots };
  });
}

async function clearProjectRecoveryCheckpoints({
  event,
  window,
  trustedUrl,
  baseUserDataDir,
  fileSystem = fs,
}) {
  if (!isAuthorizedSender({ event, window, trustedUrl })) {
    return { status: 'error', code: 'denied' };
  }
  let recoveryDir;
  try {
    recoveryDir = resolveRecoveryDir(baseUserDataDir);
  } catch (_) {
    return { status: 'error', code: 'clear-failed' };
  }
  return withRecoveryLock(recoveryDir, async () => {
    try {
      for (const slot of SLOTS) {
        const { dataPath, metaPath } = slotPaths(recoveryDir, slot);
        await fileSystem.unlink(dataPath).catch(() => {});
        await fileSystem.unlink(metaPath).catch(() => {});
      }
      return { status: 'ok' };
    } catch (_) {
      return { status: 'error', code: 'clear-failed' };
    }
  });
}

module.exports = {
  RECOVERY_DIR_NAME,
  sha256Hex,
  writeProjectRecoveryCheckpoint,
  readProjectRecoveryCheckpoints,
  clearProjectRecoveryCheckpoints,
};
