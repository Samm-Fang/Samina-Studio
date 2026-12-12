const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  isSupportedProjectFilePath,
  extractProjectFilePathFromArgv,
  loadProjectFileForOpen,
  createProjectFileOpenQueue,
} = require('../project-file-open.cjs');
const {
  buildWindowsSamiRegistryPlan,
  registerWindowsSamiFileAssociation,
  resolveSamiProgId,
} = require('../file-association.cjs');

test('extractProjectFilePathFromArgv accepts .sami, .samina, and .json while ignoring flags and unsupported files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-argv-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const samiPath = path.join(dir, 'demo.sami');
  const saminaPath = path.join(dir, 'legacy.samina');
  const jsonPath = path.join(dir, 'archive.samina.json');
  const pngPath = path.join(dir, 'preview.png');
  for (const p of [samiPath, saminaPath, jsonPath, pngPath]) {
    await fs.writeFile(p, '{}', 'utf8');
  }

  assert.equal(isSupportedProjectFilePath('a.sami'), true);
  assert.equal(isSupportedProjectFilePath('a.SAMI'), true);
  assert.equal(isSupportedProjectFilePath('a.samina'), true);
  assert.equal(isSupportedProjectFilePath('a.json'), true);
  assert.equal(isSupportedProjectFilePath('--user-data-dir=foo.sami'), false);
  assert.equal(isSupportedProjectFilePath('a.png'), false);

  assert.equal(
    extractProjectFilePathFromArgv(['Samina Studio.exe', '--flag', pngPath, samiPath], { isPackaged: true }),
    samiPath,
  );
  assert.equal(
    extractProjectFilePathFromArgv(['electron.exe', 'main.cjs', saminaPath], { isPackaged: false }),
    saminaPath,
  );
  assert.equal(
    extractProjectFilePathFromArgv(['Samina Studio.exe', jsonPath], { isPackaged: true }),
    jsonPath,
  );
  assert.equal(
    extractProjectFilePathFromArgv(['Samina Studio.exe', path.join(dir, 'missing.sami')], { isPackaged: true }),
    null,
  );
});

test('loadProjectFileForOpen validates JSON content and returns bytes with mtime/sha256 metadata', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-open-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const validPath = path.join(dir, 'plate.sami');
  const invalidJsonPath = path.join(dir, 'broken.sami');
  const wrongExtPath = path.join(dir, 'notes.txt');
  await fs.writeFile(validPath, '{"format":"samina-project-archive","schemaVersion":1}', 'utf8');
  await fs.writeFile(invalidJsonPath, 'not valid json', 'utf8');
  await fs.writeFile(wrongExtPath, '{}', 'utf8');

  const loaded = await loadProjectFileForOpen(validPath);
  assert.ok(loaded);
  assert.equal(loaded.filePath, validPath);
  assert.equal(loaded.filename, 'plate.sami');
  assert.equal(new TextDecoder().decode(loaded.bytes), '{"format":"samina-project-archive","schemaVersion":1}');
  assert.equal(typeof loaded.mtimeMs, 'number');
  assert.equal(loaded.sha256.length, 64);

  assert.equal(await loadProjectFileForOpen(invalidJsonPath), null);
  assert.equal(await loadProjectFileForOpen(wrongExtPath), null);
  assert.equal(await loadProjectFileForOpen('relative.sami'), null);
});

test('createProjectFileOpenQueue enforces trusted main frame on IPC consume and second-instance delivery', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-queue-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const fileA = path.join(dir, 'a.sami');
  const fileB = path.join(dir, 'b.samina');
  await fs.writeFile(fileA, '{"id":"a"}', 'utf8');
  await fs.writeFile(fileB, '{"id":"b"}', 'utf8');

  const trustedUrl = 'http://127.0.0.1:8000/';
  const mainFrame = { url: trustedUrl };
  const sent = [];
  const webContents = {
    mainFrame,
    send: (channel, payload) => sent.push({ channel, payload }),
  };
  const win = { webContents, isDestroyed: () => false };

  const queue = createProjectFileOpenQueue();
  assert.equal(queue.enqueue(fileA), true);

  // Untrusted frame cannot consume
  const denied = await queue.consumeFromIpc(
    { sender: webContents, senderFrame: { url: 'https://evil.test/' } },
    win,
    trustedUrl,
  );
  assert.equal(denied, null);
  assert.equal(queue.peek(), fileA);

  // Trusted main frame consumes once
  const consumed = await queue.consumeFromIpc(
    { sender: webContents, senderFrame: mainFrame },
    win,
    trustedUrl,
  );
  assert.equal(consumed?.filename, 'a.sami');
  assert.equal(queue.peek(), null);

  // Running instance delivers directly to trusted main frame
  assert.equal(queue.enqueue(fileB), true);
  assert.equal(await queue.deliverToWindow(win, trustedUrl), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, 'open-project-file');
  assert.equal(sent[0].payload.filename, 'b.samina');
});

test('Windows .sami registry plan and runtime registration bind ProgId, icon, and open command', async () => {
  assert.equal(resolveSamiProgId('Samina Studio'), 'SaminaStudio.SamiProject');
  assert.equal(resolveSamiProgId('Samina Studio Test'), 'SaminaStudioTest.SamiProject');

  const exePath = 'C:\\Users\\Samm\\AppData\\Local\\Programs\\Samina Studio\\Samina Studio.exe';
  const iconPath = 'C:\\Users\\Samm\\AppData\\Local\\Programs\\Samina Studio\\resources\\backend\\sami-file.ico';
  const plan = buildWindowsSamiRegistryPlan({ exePath, iconPath, productName: 'Samina Studio' });

  assert.equal(plan.progId, 'SaminaStudio.SamiProject');
  assert.equal(plan.defaultIcon, `"${iconPath}",0`);
  assert.equal(plan.openCommand, `"${exePath}" "%1"`);
  assert.ok(plan.entries.some((e) => e.key === 'HKCU\\Software\\Classes\\.sami' && e.valueName === null && e.data === 'SaminaStudio.SamiProject'));
  assert.ok(plan.entries.some((e) => e.key === 'HKCU\\Software\\Classes\\SaminaStudio.SamiProject\\DefaultIcon' && e.data === `"${iconPath}",0`));
  assert.ok(plan.entries.some((e) => e.key === 'HKCU\\Software\\Classes\\SaminaStudio.SamiProject\\shell\\open\\command' && e.data === `"${exePath}" "%1"`));

  // Unpackaged or non-Windows skips safely
  const skippedDev = await registerWindowsSamiFileAssociation({
    exePath,
    iconPath,
    platform: 'win32',
    packaged: false,
  });
  assert.equal(skippedDev.skipped, true);

  // Packaged Windows registers all keys when absent and skips writes when already registered
  const regCalls = [];
  const mockExecFile = (file, args, _opts, cb) => {
    regCalls.push({ file, args });
    if (file === 'reg.exe' && args[0] === 'query') {
      cb(new Error('not found'), '', '');
      return;
    }
    cb(null, '', '');
  };
  const registered = await registerWindowsSamiFileAssociation({
    exePath,
    iconPath,
    productName: 'Samina Studio',
    platform: 'win32',
    packaged: true,
    execFile: mockExecFile,
    fileSystem: { existsSync: () => true },
    notifyShell: false,
  });
  assert.deepEqual(registered, { registered: true, changed: true, progId: 'SaminaStudio.SamiProject' });
  assert.equal(regCalls.filter((c) => c.file === 'reg.exe' && c.args[0] === 'add').length, plan.entries.length);

  // When registry already matches, no add calls are issued
  const noopCalls = [];
  const noopExecFile = (file, args, _opts, cb) => {
    noopCalls.push({ file, args });
    if (file === 'reg.exe' && args[0] === 'query') {
      const key = args[1];
      if (key.endsWith('\\.sami')) return cb(null, `    (Default)    REG_SZ    ${plan.progId}\r\n`, '');
      if (key.endsWith('\\DefaultIcon')) return cb(null, `    (Default)    REG_SZ    ${plan.defaultIcon}\r\n`, '');
      if (key.endsWith('\\command')) return cb(null, `    (Default)    REG_SZ    ${plan.openCommand}\r\n`, '');
    }
    cb(null, '', '');
  };
  const alreadySet = await registerWindowsSamiFileAssociation({
    exePath,
    iconPath,
    productName: 'Samina Studio',
    platform: 'win32',
    packaged: true,
    execFile: noopExecFile,
    fileSystem: { existsSync: () => true },
    notifyShell: false,
  });
  assert.deepEqual(alreadySet, { registered: true, changed: false, progId: 'SaminaStudio.SamiProject' });
  assert.equal(noopCalls.filter((c) => c.args[0] === 'add').length, 0);
});

test('NSIS installer builder bundles sami-file.ico and registers/cleans up HKCU .sami association', async () => {
  const builderPath = path.join(__dirname, '../../scripts/build_windows_test_installer.py');
  const builder = await fs.readFile(builderPath, 'utf8');
  const [installPart, uninstallPart] = builder.split("'Section \"Uninstall\"'");

  assert.match(builder, /electron\/assets\/sami-file\.ico/);
  assert.match(installPart, /Software\\\\Classes\\\\\.sami/);
  assert.match(installPart, /sami-file\.ico",0/);
  assert.match(installPart, /shell\\\\open\\\\command/);
  assert.match(installPart, /SHChangeNotify/);
  assert.match(uninstallPart, /DeleteRegKey HKCU "Software\\\\Classes\\\\\{prog_id\}"/);
  assert.match(uninstallPart, /SHChangeNotify/);

  // Verify the generated multi-resolution ICO file is present and valid
  const icoPath = path.join(__dirname, '../assets/sami-file.ico');
  const icoBytes = await fs.readFile(icoPath);
  assert.equal(icoBytes.readUInt16LE(0), 0); // Reserved
  assert.equal(icoBytes.readUInt16LE(2), 1); // Type 1 = ICO
  assert.ok(icoBytes.readUInt16LE(4) >= 6, 'ICO should include multiple resolutions (16..256px)');
});
