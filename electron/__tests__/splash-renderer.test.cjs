const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function playback({ readyAt = 400, targetAt = () => 3, randomValue = 0.2 } = {}) {
  let now = 0, ready = false, frame, poll, finished = 0;
  let progressValue = 0;
  const statusClasses = new Set();
  const fillClasses = new Set();
  const makeClassList = set => ({
    toggle(name, force) {
      if (force) set.add(name);
      else set.delete(name);
    },
    has: name => set.has(name),
  });
  const quipText = {
    textContent: '',
    children: [],
    appendChild(node) {
      this.children.push(node);
      this.textContent += node.textContent;
    },
  };
  const elements = {
    '#status': { textContent: '' },
    '#statusDot': { classList: makeClassList(statusClasses) },
    '#version': { textContent: '' },
    '#progressBar': {
      setAttribute(name, value) {
        if (name === 'aria-valuenow') progressValue = Number(value);
      },
    },
    '#progressFill': { style: { width: '0%' }, classList: makeClassList(fillClasses) },
    '#progressPercent': { textContent: '0%' },
    '#quipKicker': { textContent: '' },
    '#quipCategory': { textContent: '' },
    '#quipText': quipText,
  };
  const source = fs.readFileSync(path.join(__dirname, '../splash-renderer.mjs'), 'utf8')
    .replace(/^import .*;\n/gm, '');
  await vm.runInNewContext(`(async () => { ${source}\n })()`, {
    LAYERS: 10,
    createPacer: () => ({ reach() {}, fastForward() {}, step: () => ready ? 10 : targetAt(now) }),
    Math: Object.assign(Object.create(Math), { random: () => randomValue }),
    document: {
      querySelector: key => elements[key],
      createElement: tag => ({ tag, textContent: '' }),
      createTextNode: text => ({ textContent: text }),
    },
    performance: { now: () => now },
    requestAnimationFrame: callback => { frame = callback; },
    setTimeout: callback => { poll = callback; },
    window: {
      studioSplash: {
        read: async () => ({
          ready,
          checkpoint: ready ? 8 : now >= 200 ? 5 : 2,
          elapsedMs: now,
          history: null,
          version: '2.0.1-samina.3',
          text: {
            desktop_startup_starting: '正在启动',
            desktop_startup_backend: '正在准备运行环境',
            desktop_startup_window: '正在准备工作区',
            desktop_startup_ready: '准备就绪',
          },
        }),
        finished: () => { finished++; },
      },
    },
  });

  const initialQuip = {
    kicker: elements['#quipKicker'].textContent,
    category: elements['#quipCategory'].textContent,
    text: elements['#quipText'].textContent,
  };
  let previous = 0;
  let fullAt;
  for (now = 0; now <= readyAt + 3000 && !finished; now += 16) {
    ready = now >= readyAt;
    await poll();
    frame();
    assert.ok(progressValue >= previous, 'progress never rewinds');
    assert.equal(elements['#quipText'].textContent, initialQuip.text, 'quip stays fixed during a launch');
    previous = progressValue;
    if (progressValue === 100 && fullAt === undefined) fullAt = now;
    if (fullAt !== undefined && now < fullAt + 600) assert.equal(finished, 0, 'holds briefly at 100% before closing');
  }
  assert.equal(finished, 1);
  return {
    initialQuip,
    version: elements['#version'].textContent,
    status: elements['#status'].textContent,
    readyClassApplied: statusClasses.has('is-ready') && fillClasses.has('is-ready'),
    fullAt,
    finishAt: now - 16,
  };
}

test('splash picks one random quip per launch, progresses monotonically, and holds briefly at ready', async () => {
  const first = await playback({ readyAt: 400, randomValue: 0.0 });
  const second = await playback({ readyAt: 400, randomValue: 0.25 });
  assert.equal(first.version, '2.0.1-samina.3');
  assert.equal(first.status, '准备就绪');
  assert.equal(first.readyClassApplied, true);
  assert.ok(first.initialQuip.text.length > 0);
  assert.notEqual(first.initialQuip.text, second.initialQuip.text, 'different random draws select different quips');
  assert.ok(first.fullAt >= 400 + 250, 'smoothly glides to 100% after ready');
  assert.ok(first.finishAt >= 400 + 380 + 640, 'holds briefly after glide before signaling finished');
});

test('an immediately ready startup still glides cleanly to 100% and finishes', async () => {
  const result = await playback({ readyAt: 0, randomValue: 0.99 });
  assert.equal(result.status, '准备就绪');
  assert.ok(result.initialQuip.text.includes('Ciallo'));
  assert.ok(result.finishAt >= result.fullAt + 640);
});

test('actual checkpoints move pacing forward even when a cold-launch estimate is too slow', async () => {
  const { createPacer } = await import('../splash-launchProgress.mjs');
  const pacer = createPacer(null);
  pacer.reach(2);
  assert.equal(pacer.step(0), 2);
  pacer.reach(5);
  assert.ok(pacer.step(100) >= 7);
  pacer.reach(7);
  assert.equal(pacer.step(200), 9);
  pacer.reach(8);
  assert.equal(pacer.step(300), 10);
});
