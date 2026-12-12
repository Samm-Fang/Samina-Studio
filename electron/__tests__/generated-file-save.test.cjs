const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { saveGeneratedFile, MAX_GENERATED_FILE_BYTES, MAX_PROJECT_FILE_BYTES } = require('../generated-file-save.cjs');

function setup(overrides = {}) {
  const mainFrame = { url: 'file:///app/index.html' };
  const webContents = { mainFrame };
  return { event: { sender: webContents, senderFrame: mainFrame }, window: { webContents }, trustedUrl: mainFrame.url,
    payload: { purpose: 'project', filename: 'art.lumina.json', bytes: new TextEncoder().encode('{}') },
    showSaveDialog: async () => ({ canceled: true }), ...overrides };
}
test('cancel does not write', async () => {
  assert.deepEqual(await saveGeneratedFile(setup()), { status: 'canceled' });
});
test('requires actual JSON or a PNG signature for the selected purpose', async () => {
  for (const payload of [
    { purpose: 'project', filename: 'x.lumina.json', bytes: new TextEncoder().encode('not json') },
    { purpose: 'screenshot', filename: 'x.png', bytes: new TextEncoder().encode('not png') },
  ]) assert.equal((await saveGeneratedFile(setup({ payload }))).status, 'error');
  for (const purpose of ['screenshot', 'share-card']) {
    const payload = { purpose, filename: 'x.png', bytes: new Uint8Array([137,80,78,71,13,10,26,10]) };
    assert.equal((await saveGeneratedFile(setup({ payload }))).status, 'canceled');
  }
});
test('only the trusted main window main frame can save', async () => {
  for (const mutate of [s => s.event.sender = {}, s => s.event.senderFrame = { url: s.trustedUrl }, s => s.trustedUrl = 'https://evil.test']) {
    const s = setup({ showSaveDialog: () => assert.fail('must not open') }); mutate(s);
    assert.equal((await saveGeneratedFile(s)).status, 'error');
  }
});
test('invalid names, types, and oversized payloads are rejected before dialog', async () => {
  const oversizedProjectBytes = new Uint8Array(2);
  Object.defineProperty(oversizedProjectBytes, 'byteLength', { value: MAX_PROJECT_FILE_BYTES + 1 });
  const oversizedPngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  Object.defineProperty(oversizedPngBytes, 'byteLength', { value: MAX_GENERATED_FILE_BYTES + 1 });
  for (const update of [
    { filename: '../evil.lumina.json' },
    { filename: '../evil.samina.json' },
    { filename: 'x.exe' },
    { filename: 'CON.lumina.json' },
    { filename: 'CON.samina.json' },
    { purpose: 'other' },
    { purpose: { toString: null } },
    { purpose: ['screenshot'], filename: 'x.png', bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) },
    { purpose: 'project', filename: 'huge.samina.json', bytes: oversizedProjectBytes },
    { purpose: 'screenshot', filename: 'huge.png', bytes: oversizedPngBytes },
    { purpose: 'share-card', filename: 'huge.png', bytes: oversizedPngBytes },
  ]) {
    assert.equal((await saveGeneratedFile(setup({ payload: { ...setup().payload, ...update }, showSaveDialog: () => assert.fail('must not open') }))).status, 'error');
  }
  assert.equal((await saveGeneratedFile(setup({ payload: { purpose: 'project', filename: 'huge.samina.json', bytes: oversizedProjectBytes }, showSaveDialog: () => assert.fail('must not open') }))).code, 'too-large');
  assert.equal((await saveGeneratedFile(setup({ payload: { purpose: 'screenshot', filename: 'huge.png', bytes: oversizedPngBytes }, showSaveDialog: () => assert.fail('must not open') }))).code, 'too-large');
});
test('accepts .sami, .samina, .samina.json, .lumina.json, and .json and aligns project limit to 512 MiB', async () => {
  assert.equal(MAX_GENERATED_FILE_BYTES, 128 * 1024 * 1024);
  assert.equal(MAX_PROJECT_FILE_BYTES, 512 * 1024 * 1024);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-save-test-'));
  try {
    for (const filename of ['project.sami', 'alt.samina', 'project.samina.json', 'legacy.lumina.json', 'plain.json']) {
      const target = path.join(dir, filename);
      const result = await saveGeneratedFile(setup({
        payload: { purpose: 'project', filename, bytes: new TextEncoder().encode('{"format":"samina-project-archive"}') },
        showSaveDialog: async () => ({ canceled: false, filePath: target }),
      }));
      assert.deepEqual(result, { status: 'saved' });
      assert.equal(await fs.readFile(target, 'utf8'), '{"format":"samina-project-archive"}');
    }
    const largeProjectBytes = new Uint8Array(MAX_GENERATED_FILE_BYTES + 2);
    largeProjectBytes.fill(0x20);
    largeProjectBytes[0] = 0x7b;
    largeProjectBytes[largeProjectBytes.length - 1] = 0x7d;
    const largeOutcome = await saveGeneratedFile(setup({
      payload: { purpose: 'project', filename: 'large.sami', bytes: largeProjectBytes },
      showSaveDialog: async () => ({ canceled: true }),
    }));
    assert.deepEqual(largeOutcome, { status: 'canceled' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('project dialog defaults to .sami and keeps .json for Lumina compatibility exports', async () => {
  let saminaFilters;
  await saveGeneratedFile(setup({
    payload: { purpose: 'project', filename: 'art.sami', bytes: new TextEncoder().encode('{}') },
    showSaveDialog: async (_owner, options) => {
      saminaFilters = options.filters;
      return { canceled: true };
    },
  }));
  assert.deepEqual(saminaFilters[0].extensions, ['sami']);
  assert.deepEqual(saminaFilters[1].extensions, ['samina', 'json']);

  let luminaFilters;
  await saveGeneratedFile(setup({
    payload: { purpose: 'project', filename: 'art.lumina.json', bytes: new TextEncoder().encode('{}') },
    showSaveDialog: async (_owner, options) => {
      luminaFilters = options.filters;
      return { canceled: true };
    },
  }));
  assert.deepEqual(luminaFilters[0].extensions, ['json']);
});
test('failed exclusive create never deletes a file it does not own', async () => {
  let deletes = 0;
  const result = await saveGeneratedFile(setup({
    showSaveDialog: async () => ({ canceled: false, filePath: '/tmp/art.lumina.json' }),
    fileSystem: { open: async () => { throw new Error('EEXIST'); }, unlink: async () => { deletes++; } },
  }));
  assert.equal(result.status, 'error');
  assert.equal(deletes, 0);
});
test('writes exact bytes atomically and keeps old target when rename fails', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumina-save-test-'));
  const target = path.join(dir, 'renamed.json');
  try {
    await fs.writeFile(target, 'old');
    const s = setup({ showSaveDialog: async () => ({ filePath: target, canceled: false }) });
    assert.equal((await saveGeneratedFile({ ...s, fileSystem: { ...fs, rename: async () => { throw new Error('write failed'); } } })).status, 'error');
    assert.equal(await fs.readFile(target, 'utf8'), 'old');
    assert.deepEqual(await fs.readdir(dir), ['renamed.json']);
    assert.equal((await saveGeneratedFile(s)).status, 'saved');
    assert.equal(await fs.readFile(target, 'utf8'), '{}');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('detects external file modification conflict via mtime/sha256 unless forceOverwrite is set (A13)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-conflict-test-'));
  const target = path.join(dir, 'doc.samina.json');
  try {
    const first = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project',
        filename: 'doc.samina.json',
        bytes: new TextEncoder().encode('{"v":1}'),
        returnMetadata: true,
      },
      showSaveDialog: async () => ({ canceled: false, filePath: target }),
    }));
    assert.equal(first.status, 'saved');
    assert.equal(first.filePath, target);
    assert.ok(typeof first.sha256 === 'string' && first.sha256.length === 64);

    // Simulate external editor modifying the file on disk
    await fs.writeFile(target, '{"v":999,"external":true}', 'utf8');

    const conflict = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project',
        filename: 'doc.samina.json',
        bytes: new TextEncoder().encode('{"v":2}'),
        expectedFilePath: target,
        expectedMtimeMs: first.mtimeMs,
        expectedSha256: first.sha256,
        returnMetadata: true,
      },
      showSaveDialog: async () => ({ canceled: false, filePath: target }),
    }));
    assert.equal(conflict.status, 'conflict');
    assert.equal(await fs.readFile(target, 'utf8'), '{"v":999,"external":true}');

    // Explicit overwrite succeeds
    const forced = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project',
        filename: 'doc.samina.json',
        bytes: new TextEncoder().encode('{"v":2}'),
        expectedFilePath: target,
        expectedMtimeMs: first.mtimeMs,
        expectedSha256: first.sha256,
        forceOverwrite: true,
        returnMetadata: true,
      },
      showSaveDialog: async () => ({ canceled: false, filePath: target }),
    }));
    assert.equal(forced.status, 'saved');
    assert.equal(await fs.readFile(target, 'utf8'), '{"v":2}');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('saveInPlace writes directly without reopening dialog and auto-appends missing .sami suffix in Save As', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-inplace-test-'));
  const rememberedDirs = [];
  try {
    // Missing suffix in Save As auto-appends .sami
    const initial = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project',
        filename: 'artwork.sami',
        bytes: new TextEncoder().encode('{"v":1}'),
        returnMetadata: true,
      },
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(dir, 'artwork') }),
      onDirectoryUsed: (d) => rememberedDirs.push(d),
    }));
    assert.equal(initial.status, 'saved');
    assert.equal(initial.filePath, path.join(dir, 'artwork.sami'));
    assert.equal(await fs.readFile(initial.filePath, 'utf8'), '{"v":1}');
    assert.equal(rememberedDirs.at(-1), dir);

    // Subsequent saveInPlace writes directly without invoking showSaveDialog
    const inPlace = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project',
        filename: 'artwork.sami',
        bytes: new TextEncoder().encode('{"v":2}'),
        expectedFilePath: initial.filePath,
        expectedMtimeMs: initial.mtimeMs,
        expectedSha256: initial.sha256,
        saveInPlace: true,
        returnMetadata: true,
      },
      showSaveDialog: async () => { throw new Error('saveInPlace must not open save dialog'); },
      onDirectoryUsed: (d) => rememberedDirs.push(d),
    }));
    assert.equal(inPlace.status, 'saved');
    assert.equal(inPlace.filePath, initial.filePath);
    assert.equal(await fs.readFile(initial.filePath, 'utf8'), '{"v":2}');

    // Legacy .samina.json paths also support saveInPlace seamlessly
    const legacyTarget = path.join(dir, 'legacy.samina.json');
    await fs.writeFile(legacyTarget, '{"v":1}', 'utf8');
    const legacyInPlace = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project',
        filename: 'legacy.sami',
        bytes: new TextEncoder().encode('{"v":3}'),
        expectedFilePath: legacyTarget,
        forceOverwrite: true,
        saveInPlace: true,
        returnMetadata: true,
      },
      showSaveDialog: async () => { throw new Error('legacy saveInPlace must not open save dialog'); },
    }));
    assert.equal(legacyInPlace.status, 'saved');
    assert.equal(legacyInPlace.filePath, legacyTarget);
    assert.equal(await fs.readFile(legacyTarget, 'utf8'), '{"v":3}');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('in-place save catches an external edit made during the temporary write and releases the temp file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-save-race-'));
  try {
    const target = path.join(dir, 'project.sami');
    const original = await saveGeneratedFile(setup({
      payload: { purpose: 'project', filename: 'project.sami', bytes: Buffer.from('{"v":1}'), returnMetadata: true },
      showSaveDialog: async () => ({ canceled: false, filePath: target }),
    }));
    assert.equal(original.status, 'saved');
    const outcome = await saveGeneratedFile(setup({
      payload: {
        purpose: 'project', filename: 'project.sami', bytes: Buffer.from('{"v":2}'),
        saveInPlace: true, expectedFilePath: target, expectedSha256: original.sha256,
      },
      fileSystem: {
        ...fs,
        async open(...args) {
          const handle = await fs.open(...args);
          return {
            writeFile: bytes => handle.writeFile(bytes),
            async sync() {
              await handle.sync();
              await fs.writeFile(target, '{"v":3,"external":true}');
            },
            close: () => handle.close(),
          };
        },
      },
    }));
    assert.equal(outcome.status, 'conflict');
    assert.equal(await fs.readFile(target, 'utf8'), '{"v":3,"external":true}');
    assert.deepEqual(await fs.readdir(dir), ['project.sami']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
