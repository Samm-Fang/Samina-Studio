const { execFile: defaultExecFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SAMI_EXTENSION = '.sami';
const SAMI_CONTENT_TYPE = 'application/json';
const SAMI_PERCEIVED_TYPE = 'document';

function resolveSamiProgId(productName = 'Samina Studio') {
  const sanitized = String(productName || '').replace(/[^A-Za-z0-9]/g, '') || 'SaminaStudio';
  return `${sanitized}.SamiProject`;
}

function buildWindowsSamiRegistryPlan({ exePath, iconPath, productName = 'Samina Studio' }) {
  const progId = resolveSamiProgId(productName);
  const exeName = path.basename(exePath);
  const openCommand = `"${exePath}" "%1"`;
  const defaultIcon = `"${iconPath}",0`;
  const friendlyType = `${productName} Project`;

  return {
    progId,
    openCommand,
    defaultIcon,
    entries: [
      { key: `HKCU\\Software\\Classes\\${SAMI_EXTENSION}`, valueName: null, type: 'REG_SZ', data: progId },
      { key: `HKCU\\Software\\Classes\\${SAMI_EXTENSION}`, valueName: 'Content Type', type: 'REG_SZ', data: SAMI_CONTENT_TYPE },
      { key: `HKCU\\Software\\Classes\\${SAMI_EXTENSION}`, valueName: 'PerceivedType', type: 'REG_SZ', data: SAMI_PERCEIVED_TYPE },
      { key: `HKCU\\Software\\Classes\\${SAMI_EXTENSION}\\OpenWithProgids`, valueName: progId, type: 'REG_SZ', data: '' },
      { key: `HKCU\\Software\\Classes\\${progId}`, valueName: null, type: 'REG_SZ', data: friendlyType },
      { key: `HKCU\\Software\\Classes\\${progId}`, valueName: 'FriendlyTypeName', type: 'REG_SZ', data: friendlyType },
      { key: `HKCU\\Software\\Classes\\${progId}\\DefaultIcon`, valueName: null, type: 'REG_SZ', data: defaultIcon },
      { key: `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`, valueName: null, type: 'REG_SZ', data: openCommand },
      { key: `HKCU\\Software\\Classes\\Applications\\${exeName}\\SupportedTypes`, valueName: SAMI_EXTENSION, type: 'REG_SZ', data: '' },
      { key: `HKCU\\Software\\Classes\\Applications\\${exeName}\\shell\\open\\command`, valueName: null, type: 'REG_SZ', data: openCommand },
    ],
  };
}

function runExecFile(execFileFn, file, args) {
  return new Promise((resolve, reject) => {
    execFileFn(file, args, { windowsHide: true, timeout: 5000 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function queryDefaultRegValue(execFileFn, key) {
  try {
    const { stdout } = await runExecFile(execFileFn, 'reg.exe', ['query', key, '/ve']);
    const match = stdout.match(/REG_SZ\s+(.*)$/m);
    return match ? match[1].trim() : null;
  } catch (_) {
    return null;
  }
}

async function registerWindowsSamiFileAssociation({
  exePath,
  iconPath,
  productName = 'Samina Studio',
  platform = process.platform,
  packaged = false,
  execFile = defaultExecFile,
  fileSystem = fs,
  notifyShell = true,
} = {}) {
  if (platform !== 'win32' || !packaged) {
    return { registered: false, skipped: true, reason: 'not-windows-packaged' };
  }
  if (!exePath || !iconPath || !fileSystem.existsSync(exePath) || !fileSystem.existsSync(iconPath)) {
    return { registered: false, skipped: true, reason: 'missing-paths' };
  }
  const plan = buildWindowsSamiRegistryPlan({ exePath, iconPath, productName });
  try {
    const [curProgId, curIcon, curCmd] = await Promise.all([
      queryDefaultRegValue(execFile, `HKCU\\Software\\Classes\\${SAMI_EXTENSION}`),
      queryDefaultRegValue(execFile, `HKCU\\Software\\Classes\\${plan.progId}\\DefaultIcon`),
      queryDefaultRegValue(execFile, `HKCU\\Software\\Classes\\${plan.progId}\\shell\\open\\command`),
    ]);
    if (curProgId === plan.progId && curIcon === plan.defaultIcon && curCmd === plan.openCommand) {
      return { registered: true, changed: false, progId: plan.progId };
    }
    for (const entry of plan.entries) {
      const args = ['add', entry.key];
      if (entry.valueName === null) {
        args.push('/ve');
      } else {
        args.push('/v', entry.valueName);
      }
      args.push('/t', entry.type, '/d', entry.data, '/f');
      await runExecFile(execFile, 'reg.exe', args);
    }
    if (notifyShell) {
      // Notify Windows Explorer so .sami file icons refresh immediately.
      await runExecFile(execFile, 'powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-Command',
        'Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public static class S { [DllImport(\\"shell32.dll\\")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b); }"; [S]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)',
      ]).catch(() => {});
    }
    return { registered: true, changed: true, progId: plan.progId };
  } catch (err) {
    return { registered: false, skipped: false, reason: err?.message || 'reg-failed' };
  }
}

module.exports = {
  SAMI_EXTENSION,
  SAMI_CONTENT_TYPE,
  SAMI_PERCEIVED_TYPE,
  resolveSamiProgId,
  buildWindowsSamiRegistryPlan,
  registerWindowsSamiFileAssociation,
};
