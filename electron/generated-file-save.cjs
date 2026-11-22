const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { resolveDefaultSavePath } = require('./generated-file-directory.cjs');
const MAX_GENERATED_FILE_BYTES = 128 * 1024 * 1024;
const MAX_PROJECT_FILE_BYTES = 512 * 1024 * 1024;
const allowedExtensions = {
  project: ['.samina.json', '.lumina.json'],
  'share-card': ['.png'],
  screenshot: ['.png'],
};
const maxBytesByPurpose = {
  project: MAX_PROJECT_FILE_BYTES,
  'share-card': MAX_GENERATED_FILE_BYTES,
  screenshot: MAX_GENERATED_FILE_BYTES,
};

async function saveGeneratedFile({ event, window, trustedUrl, payload, showSaveDialog, defaultDirectory = '', fileSystem = fs }) {
  const frame = event?.senderFrame;
  if (!window?.webContents || event.sender !== window.webContents || !frame ||
      frame !== window.webContents.mainFrame || typeof trustedUrl !== 'string' || frame.url !== trustedUrl) {
    return { status: 'error', code: 'denied' };
  }
  const { purpose, filename, bytes } = payload ?? {};
  const extensions = typeof purpose === 'string' && Object.hasOwn(allowedExtensions, purpose) ? allowedExtensions[purpose] : null;
  if (!extensions || typeof filename !== 'string' || filename.length > 180 ||
      /[\\/<>:"|?*\x00-\x1f]/.test(filename) || filename.startsWith('.') ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(filename) ||
      !extensions.some((ext) => filename.endsWith(ext)) || !(bytes instanceof Uint8Array) || !bytes.byteLength) {
    return { status: 'error', code: 'invalid' };
  }
  if (bytes.byteLength > maxBytesByPurpose[purpose]) return { status: 'error', code: 'too-large' };
  try {
    if (purpose === 'project') {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } else if (![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
      return { status: 'error', code: 'invalid' };
    }
  } catch (_) { return { status: 'error', code: 'invalid' }; }
  let temporaryPath;
  try {
    const choice = await showSaveDialog(window, { defaultPath: resolveDefaultSavePath(defaultDirectory, filename),
      filters: [{ name: purpose === 'project' ? 'Samina / Lumina JSON' : 'PNG', extensions: [purpose === 'project' ? 'json' : 'png'] }] });
    if (choice.canceled || !choice.filePath) return { status: 'canceled' };
    if (!choice.filePath.toLowerCase().endsWith(purpose === 'project' ? '.json' : '.png')) return { status: 'error', code: 'invalid' };
    const candidatePath = path.join(path.dirname(choice.filePath), `.lumina-save-${randomUUID()}.tmp`);
    const handle = await fileSystem.open(candidatePath, 'wx', 0o600);
    temporaryPath = candidatePath;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    await fileSystem.rename(temporaryPath, choice.filePath);
    temporaryPath = undefined;
    return { status: 'saved' };
  } catch (_) {
    return { status: 'error', code: 'write-failed' };
  } finally {
    if (temporaryPath) await fileSystem.unlink(temporaryPath).catch(() => {});
  }
}
module.exports = { MAX_GENERATED_FILE_BYTES, MAX_PROJECT_FILE_BYTES, saveGeneratedFile };
