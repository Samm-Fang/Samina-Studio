import { createPacer, LAYERS } from './splash-launchProgress.mjs';

const QUIPS = [
  {
    kicker: 'NOTE',
    category: '致谢',
    parts: [
      { strong: 'Samina Studio' },
      ' 是 ',
      { strong: 'Lumina Studio 2' },
      ' 的 Fork。感谢',
      { strong: '大胖肥猫' },
      '和制作 Lumina Studio 的小伙伴们！',
    ],
  },
  {
    kicker: 'MASCOT',
    category: 'Garnet',
    parts: [
      '右图是我的 OC，他叫 ',
      { strong: 'Garnet' },
      '，嘴里叼的是',
      { strong: '苇管笔' },
      '。苇管笔也是 Samina 的 Logo。',
    ],
  },
  {
    kicker: 'DEV LOG',
    category: '碎碎念',
    parts: [
      'Samina 致力于',
      { strong: '前端方面的优化' },
      '，在后端方面，比起 Lumina Studio 并没有过多的考量。',
    ],
  },
  {
    kicker: 'ORIGIN',
    category: '名字由来',
    parts: [
      { strong: 'Samm Fang' },
      ' 是 Samina Studio 的主要开发者，Samina 的名字由来是 ',
      { strong: '“Samm’s Lumina”' },
      '。',
    ],
  },
  {
    kicker: 'CREATOR',
    category: 'MakerWorld',
    parts: [
      { strong: 'Samm Fang' },
      ' 也是模型作者，可以在 ',
      { strong: 'MakerWorld' },
      ' 找到他。',
    ],
  },
  {
    kicker: 'SECRET',
    category: '彩蛋',
    parts: [
      { strong: 'Ciallo～(∠・ω< )⌒☆' },
    ],
  },
];

if (!window.studioSplash && typeof location !== 'undefined' && new URLSearchParams(location.search).has('preview')) {
  window.studioSplash = await (await import('./splash-preview.mjs')).createPreview();
}

const status = document.querySelector('#status');
const statusDot = document.querySelector('#statusDot');
const versionEl = document.querySelector('#version');
const progressBar = document.querySelector('#progressBar');
const progressFill = document.querySelector('#progressFill');
const progressPercent = document.querySelector('#progressPercent');
const quipKicker = document.querySelector('#quipKicker');
const quipCategory = document.querySelector('#quipCategory');
const quipText = document.querySelector('#quipText');

// Pick one random quip once per launch and keep it fixed for the entire startup session.
const chosenQuip = QUIPS[Math.floor(Math.random() * QUIPS.length)] ?? QUIPS[0];
if (quipKicker) quipKicker.textContent = chosenQuip.kicker;
if (quipCategory) quipCategory.textContent = chosenQuip.category;
if (quipText) {
  if (typeof document.createElement === 'function' && typeof document.createTextNode === 'function' && typeof quipText.appendChild === 'function') {
    quipText.textContent = '';
    for (const part of chosenQuip.parts) {
      if (typeof part === 'string') {
        quipText.appendChild(document.createTextNode(part));
      } else {
        const strong = document.createElement('strong');
        strong.textContent = part.strong;
        quipText.appendChild(strong);
      }
    }
  } else {
    quipText.textContent = chosenQuip.parts.map(p => (typeof p === 'string' ? p : p.strong)).join('');
  }
}

const READY_GLIDE_MS = 380;
const HOLD_MS = 650;
let state = null;
let pacer = null;
let origin = 0;
let lastTick = null;
let visualPct = 0;
let readyGlideStartPct = null;
let readyGlideStartAt = null;
let finishStarted = null;

function applyProgress(pct, isReady) {
  const clamped = Math.max(0, Math.min(100, pct));
  const rounded = Math.round(clamped);
  if (progressFill?.style) progressFill.style.width = `${clamped.toFixed(2)}%`;
  if (progressPercent) progressPercent.textContent = `${rounded}%`;
  if (progressBar?.setAttribute) progressBar.setAttribute('aria-valuenow', String(rounded));
  if (statusDot?.classList) statusDot.classList.toggle('is-ready', isReady);
  if (progressFill?.classList) progressFill.classList.toggle('is-ready', isReady);
}

function tick() {
  if (!state) {
    requestAnimationFrame(tick);
    return;
  }
  const now = performance.now() - origin;
  const elapsed = lastTick === null ? 0 : Math.max(0, now - lastTick);
  lastTick = now;

  if (state.ready) {
    if (readyGlideStartAt === null) {
      readyGlideStartAt = now;
      readyGlideStartPct = visualPct;
    }
    const t = Math.min(1, (now - readyGlideStartAt) / READY_GLIDE_MS);
    const eased = 1 - Math.pow(1 - t, 3);
    visualPct = Math.max(visualPct, readyGlideStartPct + (100 - readyGlideStartPct) * eased);
    if (t >= 1) {
      visualPct = 100;
      if (finishStarted === null) finishStarted = now;
    }
  } else if (pacer) {
    const targetPct = Math.min(94, (pacer.step(now) / LAYERS) * 100);
    const stepAlpha = Math.min(1, elapsed / 180);
    const nextPct = visualPct + (targetPct - visualPct) * stepAlpha;
    visualPct = Math.max(visualPct, Math.min(targetPct, nextPct));
  }

  const readyShown = Boolean(state.ready && visualPct >= 99.5);
  applyProgress(visualPct, readyShown);

  if (finishStarted !== null && now >= finishStarted + HOLD_MS) {
    window.studioSplash.finished();
    return;
  }
  requestAnimationFrame(tick);
}

async function poll() {
  try {
    state = await window.studioSplash.read();
    if (state) {
      if (!pacer) {
        pacer = createPacer(state.history);
        pacer.reach(state.checkpoint);
        pacer.fastForward(state.elapsedMs);
        origin = performance.now() - state.elapsedMs;
        if (versionEl && state.version) versionEl.textContent = state.version;
      }
      pacer.reach(state.checkpoint);
      const key = state.ready ? 'ready' : state.checkpoint >= 5 ? 'window' : state.checkpoint >= 2 ? 'backend' : 'starting';
      if (status && state.text) status.textContent = state.text[`desktop_startup_${key}`] || '';
    }
  } finally {
    setTimeout(poll, 80);
  }
}

applyProgress(0, false);
void poll();
requestAnimationFrame(tick);
