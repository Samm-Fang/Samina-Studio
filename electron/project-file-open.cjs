const fsSync = require('node:fs');
const fsPromises = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { MAX_PROJECT_FILE_BYTES } = require('./generated-file-save.cjs');
const { isTrustedMainFrameSender } = require('./generated-file-directory.cjs');

const SUPPORTED_PROJECT_OPEN_EXTENSIONS = ['.sami', '.samina', '.json'];

function isSupportedProjectFilePath(candidate) {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith('-')) return false;
  const lower = trimmed.toLowerCase();
  return SUPPORTED_PROJECT_OPEN_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function extractProjectFilePathFromArgv(
  argv,
  { isPackaged = true, fileSystem = fsSync } = {},
) {
  if (!Array.isArray(argv)) return null;
  const startIndex = isPackaged ? 1 : 2;
  for (let i = startIndex; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!isSupportedProjectFilePath(raw)) continue;
    const resolved = path.resolve(raw.trim());
    try {
      const stat = fileSystem.statSync(resolved);
      if (stat && typeof stat.isFile === 'function' && stat.isFile()) {
        return resolved;
      }
    } catch (_) {
      // Ignore missing or inaccessible CLI arguments.
    }
  }
  return null;
}

async function loadProjectFileForOpen(
  filePath,
  { fileSystem = fsPromises, maxBytes = MAX_PROJECT_FILE_BYTES } = {},
) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !isSupportedProjectFilePath(filePath)) {
    return null;
  }
  let handle;
  try {
    handle = await fileSystem.open(filePath, 'r');
    const stat = await handle.stat();
    if (!stat || typeof stat.isFile !== 'function' || !stat.isFile()) return null;
    if (typeof stat.size !== 'number' || stat.size <= 0 || stat.size > maxBytes) return null;
    const buffer = await handle.readFile();
    const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (!bytes.byteLength || bytes.byteLength > maxBytes) return null;
    // Validate UTF-8 JSON before sending bytes across IPC.
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return {
      filePath,
      filename: path.basename(filePath),
      bytes,
      mtimeMs: typeof stat.mtimeMs === 'number' ? stat.mtimeMs : null,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (_) {
    return null;
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

function createProjectFileOpenQueue({
  loadFile = loadProjectFileForOpen,
  logErr = () => {},
} = {}) {
  let pendingPath = null;

  return {
    enqueue(filePath) {
      if (typeof filePath !== 'string' || !isSupportedProjectFilePath(filePath)) return false;
      pendingPath = path.resolve(filePath.trim());
      return true;
    },
    peek() {
      return pendingPath;
    },
    async deliverToWindow(win, trustedMainFrameUrl) {
      if (!pendingPath) return false;
      if (
        !win ||
        (typeof win.isDestroyed === 'function' && win.isDestroyed()) ||
        !win.webContents ||
        typeof trustedMainFrameUrl !== 'string' ||
        win.webContents.mainFrame?.url !== trustedMainFrameUrl
      ) {
        return false;
      }
      const nextPath = pendingPath;
      pendingPath = null;
      const payload = await loadFile(nextPath);
      if (!payload) {
        logErr(`Skipped opening unsupported or unreadable project file: ${nextPath}`);
        return false;
      }
      if (
        (typeof win.isDestroyed === 'function' && win.isDestroyed()) ||
        win.webContents.mainFrame?.url !== trustedMainFrameUrl
      ) {
        return false;
      }
      win.webContents.send('open-project-file', payload);
      return true;
    },
    async consumeFromIpc(event, win, trustedMainFrameUrl) {
      if (!isTrustedMainFrameSender(event, win, trustedMainFrameUrl)) return null;
      if (!pendingPath) return null;
      const nextPath = pendingPath;
      pendingPath = null;
      const payload = await loadFile(nextPath);
      if (!payload) {
        logErr(`Skipped opening unsupported or unreadable project file: ${nextPath}`);
        return null;
      }
      return payload;
    },
  };
}

module.exports = {
  SUPPORTED_PROJECT_OPEN_EXTENSIONS,
  isSupportedProjectFilePath,
  extractProjectFilePathFromArgv,
  loadProjectFileForOpen,
  createProjectFileOpenQueue,
};
