const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  RECOVERY_DIR_NAME,
  writeProjectRecoveryCheckpoint,
  readProjectRecoveryCheckpoints,
  clearProjectRecoveryCheckpoints,
} = require('../project-recovery.cjs');

const TRUSTED_URL = 'http://127.0.0.1:4174/';

function makeTrustedContext() {
  const mainFrame = { url: TRUSTED_URL };
  const webContents = { mainFrame };
  return {
    event: { sender: webContents, senderFrame: mainFrame },
    window: { webContents },
    trustedUrl: TRUSTED_URL,
  };
}

test('writes, checksum-verifies, rotates latest/previous, and clears recovery checkpoints', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-rec-'));
  try {
    const ctx = makeTrustedContext();
    const bytes1 = new TextEncoder().encode(JSON.stringify({ format: 'samina-project-archive', v: 1, step: 1 }));
    const bytes2 = new TextEncoder().encode(JSON.stringify({ format: 'samina-project-archive', v: 1, step: 2 }));

    const w1 = await writeProjectRecoveryCheckpoint({
      ...ctx,
      baseUserDataDir: tmpDir,
      payload: { projectId: 'p1', name: 'First', savedAt: '2026-11-27T01:00:00Z', bytes: bytes1 },
    });
    assert.equal(w1.status, 'saved');

    const w2 = await writeProjectRecoveryCheckpoint({
      ...ctx,
      baseUserDataDir: tmpDir,
      payload: { projectId: 'p1', name: 'Second', savedAt: '2026-11-27T01:05:00Z', bytes: bytes2 },
    });
    assert.equal(w2.status, 'saved');

    const read = await readProjectRecoveryCheckpoints({ ...ctx, baseUserDataDir: tmpDir });
    assert.equal(read.status, 'ok');
    assert.equal(read.corruptSlots.length, 0);
    assert.equal(read.checkpoints.length, 2);
    assert.equal(read.checkpoints[0].slot, 'latest');
    assert.equal(read.checkpoints[0].name, 'Second');
    assert.equal(read.checkpoints[1].slot, 'previous');
    assert.equal(read.checkpoints[1].name, 'First');

    const cleared = await clearProjectRecoveryCheckpoints({ ...ctx, baseUserDataDir: tmpDir });
    assert.equal(cleared.status, 'ok');
    const afterClear = await readProjectRecoveryCheckpoints({ ...ctx, baseUserDataDir: tmpDir });
    assert.equal(afterClear.checkpoints.length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('falls back to valid previous slot when latest slot is corrupted on disk (A13)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-rec-corrupt-'));
  try {
    const ctx = makeTrustedContext();
    const bytes1 = new TextEncoder().encode(JSON.stringify({ ok: 1 }));
    const bytes2 = new TextEncoder().encode(JSON.stringify({ ok: 2 }));
    await writeProjectRecoveryCheckpoint({
      ...ctx,
      baseUserDataDir: tmpDir,
      payload: { projectId: 'p1', name: 'GoodPrevious', savedAt: '2026-11-27T01:00:00Z', bytes: bytes1 },
    });
    await writeProjectRecoveryCheckpoint({
      ...ctx,
      baseUserDataDir: tmpDir,
      payload: { projectId: 'p1', name: 'CorruptedLatest', savedAt: '2026-11-27T01:05:00Z', bytes: bytes2 },
    });

    // Corrupt latest data on disk (simulating torn write / disk bit-rot)
    await fs.writeFile(
      path.join(tmpDir, RECOVERY_DIR_NAME, 'latest.samina.json'),
      Buffer.from('{"broken": ', 'utf-8'),
    );

    const read = await readProjectRecoveryCheckpoints({ ...ctx, baseUserDataDir: tmpDir });
    assert.equal(read.status, 'ok');
    assert.equal(read.corruptSlots.length, 1);
    assert.equal(read.corruptSlots[0].slot, 'latest');
    assert.equal(read.checkpoints.length, 1);
    assert.equal(read.checkpoints[0].slot, 'previous');
    assert.equal(read.checkpoints[0].name, 'GoodPrevious');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('disk write failure preserves existing latest checkpoint intact (A13)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-rec-fail-'));
  try {
    const ctx = makeTrustedContext();
    const bytes1 = new TextEncoder().encode(JSON.stringify({ intact: true }));
    await writeProjectRecoveryCheckpoint({
      ...ctx,
      baseUserDataDir: tmpDir,
      payload: { projectId: 'p1', name: 'IntactLatest', savedAt: '2026-11-27T01:00:00Z', bytes: bytes1 },
    });

    const failingFs = {
      ...fs,
      open: async () => {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      },
    };
    const failed = await writeProjectRecoveryCheckpoint({
      ...ctx,
      baseUserDataDir: tmpDir,
      payload: {
        projectId: 'p1',
        name: 'FailingWrite',
        savedAt: '2026-11-27T01:05:00Z',
        bytes: new TextEncoder().encode(JSON.stringify({ fail: true })),
      },
      fileSystem: failingFs,
    });
    assert.equal(failed.status, 'error');
    assert.equal(failed.code, 'write-failed');

    const read = await readProjectRecoveryCheckpoints({ ...ctx, baseUserDataDir: tmpDir });
    assert.equal(read.checkpoints.length, 1);
    assert.equal(read.checkpoints[0].name, 'IntactLatest');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('rejects untrusted sender frames', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samina-rec-deny-'));
  try {
    const res = await readProjectRecoveryCheckpoints({
      event: { sender: {}, senderFrame: { url: 'https://evil.example/' } },
      window: { webContents: { mainFrame: { url: TRUSTED_URL } } },
      trustedUrl: TRUSTED_URL,
      baseUserDataDir: tmpDir,
    });
    assert.equal(res.status, 'error');
    assert.equal(res.code, 'denied');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
