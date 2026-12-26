/**
 * Dropfall boot: show the load screen, load every model, build the world,
 * warm up shaders/models behind the loader, reveal the menu, then register
 * the offline service worker (production build only).
 */
import './ui/styles.css';
import { loadWorldAssets } from './world/assets';
import { DropfallEngine } from './engine';
import type { GameApi, HudSnapshot } from './contracts';

declare global {
  interface Window {
    __dropfall?: {
      api: GameApi;
      engine: DropfallEngine;
      exec(command: string): string;
      getHud(): HudSnapshot;
    };
  }
}

const TIPS = [
  'Harvest wood first — it builds fastest.',
  'Aim at your own build and press G to edit it. T rotates the piece.',
  'Shields soak damage before health. Carry mini shields.',
  'Stay inside the white circle. The purple storm eats your health.',
  'Press Space in the air to open your glider early.',
  'Ramps give you the high ground. Rotate them with T.',
  'Gold and purple weapons hit harder. Open every chest you find.',
  'Every key can be changed in Settings → Keybinds.',
];

const bootEl = document.getElementById('boot-screen');
const statusEl = document.getElementById('boot-status');
const fillEl = document.getElementById('boot-bar-fill');
const percentEl = document.getElementById('boot-percent');
const tipEl = document.getElementById('boot-tip');
const tipCountEl = document.getElementById('boot-tip-count');

const pad = (n: number): string => String(n).padStart(2, '0');
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

let target = 0;
let shown = 0;
let animating = true;
let tipIndex = 0;
let tipTimer = 0;

function setProgress(p: number, label?: string): void {
  target = Math.max(target, clamp01(p));
  if (statusEl && label) statusEl.textContent = label;
}

function animateProgress(): void {
  if (!animating) return;
  shown += (target - shown) * 0.16;
  if (Math.abs(target - shown) < 0.002) shown = target;
  if (fillEl) fillEl.style.width = `${(shown * 100).toFixed(1)}%`;
  if (percentEl) percentEl.textContent = `${Math.round(shown * 100)}%`;
  requestAnimationFrame(animateProgress);
}

function startTips(): void {
  if (!tipEl || !tipCountEl) return;
  tipEl.textContent = TIPS[0]!;
  tipCountEl.textContent = `${pad(1)}/${pad(TIPS.length)}`;
  tipTimer = window.setInterval(() => {
    if (!tipEl) return;
    tipEl.classList.add('fade');
    window.setTimeout(() => {
      tipIndex = (tipIndex + 1) % TIPS.length;
      tipEl.textContent = TIPS[tipIndex]!;
      if (tipCountEl) tipCountEl.textContent = `${pad(tipIndex + 1)}/${pad(TIPS.length)}`;
      tipEl.classList.remove('fade');
    }, 260);
  }, 3000);
}

function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    const swUrl = new URL('sw.js', document.baseURI);
    navigator.serviceWorker.register(swUrl.href).catch((err) => {
      console.warn('[Dropfall] Offline cache could not start:', err);
    });
  } catch (err) {
    console.warn('[Dropfall] Offline cache could not start:', err);
  }
}

async function boot(): Promise<void> {
  const started = performance.now();
  animateProgress();
  startTips();
  setProgress(0.03, 'Booting engine…');
  await nextFrame();

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root');
  if (!canvas || !uiRoot) throw new Error('Missing game container elements');

  setProgress(0.06, 'Loading models…');
  const assets = await loadWorldAssets((p, label) => {
    setProgress(0.06 + clamp01(p) * 0.54, label ? `Loading models — ${label}` : 'Loading models…');
  });

  setProgress(0.62, 'Building the island…');
  await nextFrame();

  const engine = new DropfallEngine(canvas, assets, uiRoot);
  setProgress(0.68, 'Warming up the island…');
  await nextFrame();

  await engine.warmup((p, label) => {
    setProgress(0.68 + clamp01(p) * 0.31, label ? `${label}…` : 'Warming up…');
  });

  const api: GameApi = engine;
  window.__dropfall = {
    api,
    engine,
    exec: (command: string) => engine.exec(command),
    getHud: () => engine.getHud(),
  };

  setProgress(1, 'Ready — welcome to the island');
  // Let the bar visibly fill and keep the load screen up long enough to enjoy.
  const minShow = 2600;
  const waitStart = performance.now();
  while (performance.now() - waitStart < 1600) {
    if (shown >= 0.995 && performance.now() - started >= minShow) break;
    await delay(40);
  }
  await delay(220);
  registerServiceWorker();
  animating = false;
  if (tipTimer) window.clearInterval(tipTimer);
  if (fillEl) fillEl.style.width = '100%';
  if (percentEl) percentEl.textContent = '100%';
  if (bootEl) {
    bootEl.classList.add('done');
    window.setTimeout(() => bootEl.remove(), 700);
  }
}

boot().catch((err) => {
  console.error('[Dropfall] boot failed', err);
  animating = false;
  if (tipTimer) window.clearInterval(tipTimer);
  if (statusEl) {
    statusEl.classList.add('error');
    statusEl.textContent = `Could not start Dropfall: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (percentEl) percentEl.textContent = '!';
});
