const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { resolveDefaultSavePath } = require('./generated-file-directory.cjs');
const MAX_GENERATED_FILE_BYTES = 128 * 1024 * 1024;
const MAX_PROJECT_FILE_BYTES = 512 * 1024 * 1024;
const allowedExtensions = {
  project: ['.sami', '.samina', '.samina.json', '.lumina.json', '.json'],
  'share-card': ['.png'],
  screenshot: ['.png'],
  'compat-zip': ['.zip'],
  'compat-report': ['.json'],
};
const maxBytesByPurpose = {
  project: MAX_PROJECT_FILE_BYTES,
  'share-card': MAX_GENERATED_FILE_BYTES,
  screenshot: MAX_GENERATED_FILE_BYTES,
  'compat-zip': MAX_PROJECT_FILE_BYTES,
  'compat-report': MAX_GENERATED_FILE_BYTES,
};

function computeSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function detectExternalModification(fileSystem, filePath, expectedMtimeMs, expectedSha256) {
  if (expectedMtimeMs === undefined && !expectedSha256) return null;
  let stat;
  try {
    stat = await fileSystem.stat(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  const existingBytes = await fileSystem.readFile(filePath);
  const actualSha256 = computeSha256(existingBytes);
  const shaMismatch = typeof expectedSha256 === 'string' && expectedSha256.length > 0 && actualSha256 !== expectedSha256;
  const mtimeMismatch =
    typeof expectedMtimeMs === 'number' &&
    Number.isFinite(expectedMtimeMs) &&
    typeof stat?.mtimeMs === 'number' &&
    Math.abs(stat.mtimeMs - expectedMtimeMs) > 1;
  if (shaMismatch || mtimeMismatch) {
    return {
      status: 'conflict',
      filePath,
      diskMtimeMs: typeof stat?.mtimeMs === 'number' ? stat.mtimeMs : null,
      diskSha256: actualSha256,
    };
  }
  return null;
}

function resolveDialogFilter(purpose, filename = '') {
  if (purpose === 'project') {
    if (typeof filename === 'string' && filename.toLowerCase().endsWith('.lumina.json')) {
      return {
        filters: [{ name: 'Lumina JSON', extensions: ['json'] }],
        acceptedSuffixes: ['.json'],
        defaultAppendSuffix: '.lumina.json',
      };
    }
    return {
      filters: [
        { name: 'Samina Studio Project', extensions: ['sami'] },
        { name: 'Samina / JSON Project', extensions: ['samina', 'json'] },
      ],
      acceptedSuffixes: ['.sami', '.samina', '.json'],
      defaultAppendSuffix: '.sami',
    };
  }
  if (purpose === 'compat-report') {
    return {
      filters: [{ name: 'JSON', extensions: ['json'] }],
      acceptedSuffixes: ['.json'],
      defaultAppendSuffix: '.json',
    };
  }
  if (purpose === 'compat-zip') {
    return {
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
      acceptedSuffixes: ['.zip'],
      defaultAppendSuffix: '.zip',
    };
  }
  return {
    filters: [{ name: 'PNG', extensions: ['png'] }],
    acceptedSuffixes: ['.png'],
    defaultAppendSuffix: '.png',
  };
}

function hasAcceptedSuffix(filePath, suffixes) {
  const lower = filePath.toLowerCase();
  return suffixes.some((suffix) => lower.endsWith(suffix));
}

async function saveGeneratedFile({
  event,
  window,
  trustedUrl,
  payload,
  showSaveDialog,
  defaultDirectory = '',
  onDirectoryUsed = null,
  fileSystem = fs,
}) {
  const frame = event?.senderFrame;
  if (!window?.webContents || event.sender !== window.webContents || !frame ||
      frame !== window.webContents.mainFrame || typeof trustedUrl !== 'string' || frame.url !== trustedUrl) {
    return { status: 'error', code: 'denied' };
  }
  const {
    purpose,
    filename,
    bytes,
    expectedFilePath,
    expectedMtimeMs,
    expectedSha256,
    forceOverwrite = false,
    saveInPlace = false,
    returnMetadata = false,
  } = payload ?? {};
  const extensions = typeof purpose === 'string' && Object.hasOwn(allowedExtensions, purpose) ? allowedExtensions[purpose] : null;
  if (!extensions || typeof filename !== 'string' || filename.length > 180 ||
      /[\\/<>:"|?*\x00-\x1f]/.test(filename) || filename.startsWith('.') ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(filename) ||
      !extensions.some((ext) => filename.endsWith(ext)) || !(bytes instanceof Uint8Array) || !bytes.byteLength) {
    return { status: 'error', code: 'invalid' };
  }
  if (bytes.byteLength > maxBytesByPurpose[purpose]) return { status: 'error', code: 'too-large' };
  try {
    if (purpose === 'project' || purpose === 'compat-report') {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } else if (purpose === 'compat-zip') {
      if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        return { status: 'error', code: 'invalid' };
      }
    } else if (![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
      return { status: 'error', code: 'invalid' };
    }
  } catch (_) { return { status: 'error', code: 'invalid' }; }
  let temporaryPath;
  try {
    const filter = resolveDialogFilter(purpose, filename);
    const hasValidExpectedPath =
      typeof expectedFilePath === 'string' &&
      path.isAbsolute(expectedFilePath) &&
      hasAcceptedSuffix(expectedFilePath, filter.acceptedSuffixes);
    let targetPath = null;
    if (saveInPlace && hasValidExpectedPath) {
      targetPath = expectedFilePath;
    } else {
      const defaultPath =
        hasValidExpectedPath && (forceOverwrite || purpose === 'project')
          ? expectedFilePath
          : resolveDefaultSavePath(defaultDirectory, filename);
      const choice = await showSaveDialog(window, {
        defaultPath,
        filters: filter.filters,
      });
      if (choice.canceled || !choice.filePath) return { status: 'canceled' };
      targetPath = hasAcceptedSuffix(choice.filePath, filter.acceptedSuffixes)
        ? choice.filePath
        : `${choice.filePath}${filter.defaultAppendSuffix}`;
    }
    const candidatePath = path.join(path.dirname(targetPath), `.lumina-save-${randomUUID()}.tmp`);
    const handle = await fileSystem.open(candidatePath, 'wx', 0o600);
    temporaryPath = candidatePath;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    // Staging and syncing a project can take seconds. Compare against
    // the destination just before replacement, not before the slow write.
    const normalizeComparePath = (p) =>
      process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
    if (
      !forceOverwrite &&
      typeof fileSystem.stat === 'function' &&
      typeof fileSystem.readFile === 'function' &&
      (!expectedFilePath || normalizeComparePath(targetPath) === normalizeComparePath(expectedFilePath))
    ) {
      const conflict = await detectExternalModification(
        fileSystem,
        targetPath,
        expectedMtimeMs,
        expectedSha256,
      );
      if (conflict) return conflict;
    }
    await fileSystem.rename(temporaryPath, targetPath);
    temporaryPath = undefined;
    if (typeof onDirectoryUsed === 'function') {
      try { onDirectoryUsed(path.dirname(targetPath)); } catch (_) {}
    }
    if (returnMetadata || expectedFilePath || expectedMtimeMs !== undefined || expectedSha256) {
      let savedMtimeMs = null;
      if (typeof fileSystem.stat === 'function') {
        try {
          const st = await fileSystem.stat(targetPath);
          if (typeof st?.mtimeMs === 'number') savedMtimeMs = st.mtimeMs;
        } catch (_) {}
      }
      return {
        status: 'saved',
        filePath: targetPath,
        mtimeMs: savedMtimeMs,
        sha256: computeSha256(bytes),
      };
    }
    return { status: 'saved' };
  } catch (_) {
    return { status: 'error', code: 'write-failed' };
  } finally {
    if (temporaryPath) await fileSystem.unlink(temporaryPath).catch(() => {});
  }
}
module.exports = { MAX_GENERATED_FILE_BYTES, MAX_PROJECT_FILE_BYTES, saveGeneratedFile };
