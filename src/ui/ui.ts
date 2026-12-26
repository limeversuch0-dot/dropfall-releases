/**
 * Dropfall PC UI: main menu, mode cards, settings (display, controls,
 * keybinds, gameplay), how-to-play, offline help, HUD, pause and results.
 * The UI talks to the game only through the GameApi contract.
 */
import type { BuildPieceType, GameApi, GameMode, GameSettings, HudSnapshot, KeybindAction, QualityPreset, SprintMode } from '../contracts';
import { KEYBIND_ACTIONS, formatTime, isBindableCode, keyLabel } from '../game/logic';
import { InputManager } from './input';
import { Minimap } from './minimap';

export interface UiDeps {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  api: GameApi;
  input: InputManager;
  onGesture?: () => void;
}

const MODE_NAMES: Record<GameMode, string> = {
  solo: 'SOLO SHOWDOWN',
  duo: 'DUO DROP',
  arena2v2: 'ARENA 2V2',
};

const RARITY_COLOR_NAME: Record<string, string> = {
  common: 'COMMON',
  uncommon: 'UNCOMMON',
  rare: 'RARE',
  epic: 'EPIC',
  legendary: 'LEGENDARY',
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

const TEMPLATE = `
<div id="menu-screen" class="screen">
  <div class="menu-inner">
    <div class="brand">
      <div class="brand-mark">DF</div>
      <div class="brand-text">
        <div class="brand-kicker">PC ISLAND BATTLE GAME</div>
        <h1 class="brand-title">DROPFALL</h1>
        <div class="brand-tag">DROP &nbsp;•&nbsp; LOOT &nbsp;•&nbsp; BUILD &nbsp;•&nbsp; SURVIVE</div>
      </div>
    </div>
    <p class="menu-lead">Ride the cargo airship over a storm-locked island. Harvest materials, throw up walls, ramps and roofs, loot better gear and outlast everyone. Built for PC with keyboard and mouse — plays offline against bots.</p>
    <div class="modes">
      <button class="mode-card" data-mode="solo">
        <div class="mode-icon">1</div>
        <div class="mode-copy">
          <span class="mode-name">Solo Showdown</span>
          <span class="mode-desc">32 combatants drop on one island. One survivor. Scavenge, build and fight your way to the last stand.</span>
        </div>
        <span class="mode-go">DROP IN ▸</span>
      </button>
      <button class="mode-card" data-mode="duo">
        <div class="mode-icon">2</div>
        <div class="mode-copy">
          <span class="mode-name">Duo Drop</span>
          <span class="mode-desc">16 teams. You and ally Echo against 15 rival duos. Watch each other's backs and share the last circle.</span>
        </div>
        <span class="mode-go">DROP IN ▸</span>
      </button>
      <button class="mode-card" data-mode="arena2v2">
        <div class="mode-icon">⚔</div>
        <div class="mode-copy">
          <span class="mode-name">Arena 2v2</span>
          <span class="mode-desc">You and Echo versus a rival duo on the centre plate. Wipe them out — best of three rounds, quick builds allowed.</span>
        </div>
        <span class="mode-go">ENTER ▸</span>
      </button>
    </div>
    <div class="menu-row">
      <button class="btn small ghost" id="btn-how">HOW TO PLAY</button>
      <button class="btn small ghost" id="btn-settings">SETTINGS</button>
      <button class="btn small ghost" id="btn-offline">PLAY OFFLINE</button>
      <div class="menu-stats">
        <div class="stat"><b id="m-matches">0</b><span>Matches</span></div>
        <div class="stat"><b id="m-wins">0</b><span>Wins</span></div>
        <div class="stat"><b id="m-kills">0</b><span>Eliminations</span></div>
        <div class="stat"><b id="m-best">—</b><span>Best Place</span></div>
      </div>
    </div>
    <div class="menu-foot"><span>Original game • Offline-ready PC web app</span><span>v1.0.0 • No purchases</span></div>
  </div>
</div>

<div id="match-screen" class="screen hidden">
  <div id="hud-top-left">
    <div id="hud-mode" class="hud-chip">SOLO SHOWDOWN</div>
    <div id="hud-alive" class="hud-chip"><span>ALIVE <b id="hud-alive-n">32</b></span><span>ELIMS <b id="hud-kills">0</b></span></div>
  </div>
  <div id="hud-top-center">
    <div id="arena-score" class="hud-chip hidden">
      <span class="team you">YOU</span>
      <span class="pts"><b id="arena-you">0</b> : <b id="arena-them">0</b></span>
      <span class="team them">THEM</span>
      <span class="round" id="arena-round">ROUND 1</span>
    </div>
    <div id="storm-bar" class="hud-chip"><span class="storm-ico"></span><span class="storm-label" id="storm-label">STORM 1/6</span><span class="storm-timer" id="storm-timer">--:--</span></div>
  </div>
  <div id="hud-top-right">
    <div id="hud-corner">
      <div id="fps-chip" class="hud-chip hidden">60 FPS</div>
      <button id="btn-pause" class="btn" title="Pause (Esc)">II</button>
    </div>
    <div id="minimap-wrap"><canvas id="minimap"></canvas></div>
  </div>
  <div id="kill-feed"></div>
  <div id="drop-panel" class="hidden">
    <div class="drop-card">
      <div class="drop-kicker" id="drop-kicker">CARGO AIRSHIP INBOUND</div>
      <div class="drop-title" id="drop-title">GET READY TO DROP</div>
      <div class="drop-bar" id="drop-bar-wrap"><div id="drop-fill"></div></div>
      <div class="drop-hint" id="drop-hint"></div>
      <button id="btn-jump" class="btn primary">JUMP [SPACE]</button>
    </div>
  </div>
  <div id="arena-banner" class="hidden"></div>
  <div id="spectate-banner" class="hidden">SPECTATING — ECHO IS STILL FIGHTING</div>
  <div id="mouse-hint" class="hidden">CLICK THE GAME VIEW TO CAPTURE THE MOUSE</div>
  <div id="crosshair">
    <span class="tick t-up"></span><span class="tick t-down"></span><span class="tick t-left"></span><span class="tick t-right"></span><span class="dot"></span>
  </div>
  <div id="reload-chip" class="hidden"><span class="lbl">RELOADING</span><div class="track"><div class="fill" id="reload-fill"></div></div></div>
  <div id="build-chip" class="hidden">BUILD MODE</div>
  <div id="prompt" class="hidden"></div>
  <div id="toast"></div>
  <div id="hud-bottom-left">
    <div class="hud-chip vitals">
      <div class="vital-row"><span class="vital-ico">SH</span><div class="vital-track"><div class="vital-fill sh" id="shield-fill"></div></div><span class="vital-num sh" id="shield-num">0</span></div>
      <div class="vital-row"><span class="vital-ico">HP</span><div class="vital-track"><div class="vital-fill hp" id="health-fill"></div></div><span class="vital-num" id="health-num">100</span></div>
    </div>
    <div class="mats">
      <div class="mat-chip wood" id="mat-wood"><i></i><span class="mv">0</span></div>
      <div class="mat-chip brick" id="mat-brick"><i></i><span class="mv">0</span></div>
      <div class="mat-chip metal" id="mat-metal"><i></i><span class="mv">0</span></div>
    </div>
  </div>
  <div id="hud-bottom-center">
    <div id="build-bar" class="hidden">
      <span class="b-label">BUILD</span>
      <button class="bpiece" data-piece="wall">Wall<kbd></kbd></button>
      <button class="bpiece" data-piece="floor">Floor<kbd></kbd></button>
      <button class="bpiece" data-piece="ramp">Ramp<kbd></kbd></button>
      <button class="bpiece" data-piece="roof">Roof<kbd></kbd></button>
      <button id="btn-mat" class="wood">Wood</button>
      <button id="btn-rotate" title="Rotate piece">⟳</button>
    </div>
    <div id="hotbar"></div>
  </div>
  <div id="hud-bottom-right">
    <div class="weapon-card hud-chip" id="weapon-card">
      <div class="weapon-name" id="weapon-name">RIPPER PICK</div>
      <div class="weapon-line"><span id="weapon-ammo">—</span><span id="weapon-meta">PICKAXE</span></div>
    </div>
    <button id="build-toggle-chip" class="hud-chip interactive" title="Toggle build mode">BUILD [B]</button>
    <span id="btn-reload-hint">LMB FIRE • RMB AIM • R RELOAD</span>
  </div>
</div>

<div id="pause-screen" class="hidden">
  <div class="pause-card">
    <div class="pause-kicker">MATCH PAUSED</div>
    <div class="pause-title">PAUSED</div>
    <p class="pause-sub">Take a breath. The storm waits for you.</p>
    <div class="pause-btns">
      <button class="btn primary wide" id="btn-resume">RESUME</button>
      <button class="btn ghost wide" id="btn-pause-settings">SETTINGS</button>
      <button class="btn ghost wide" id="btn-restart">RESTART MATCH</button>
      <button class="btn danger wide" id="btn-leave">LEAVE TO MENU</button>
    </div>
    <div class="pause-keys">
      <span><b>WASD</b> Move</span><span><b>Mouse</b> Look</span><span><b>LMB / RMB</b> Fire / Aim</span><span><b>Space</b> Jump</span>
      <span><b>E</b> Loot</span><span><b>R</b> Reload</span><span><b>B</b> Build</span><span><b>Q F C V</b> Pieces</span>
      <span><b>T</b> Rotate</span><span><b>G</b> Edit</span><span><b>Z</b> Material</span><span><b>1-5 / 6</b> Hotbar</span><span><b>N</b> Drop</span>
    </div>
  </div>
</div>

<div id="results-screen" class="hidden">
  <div class="results-card" id="results-card">
    <div class="res-kicker" id="res-kicker">SOLO SHOWDOWN</div>
    <h2 class="res-headline" id="res-headline">ELIMINATED</h2>
    <p class="res-sub" id="res-sub"></p>
    <div class="res-stats">
      <div class="res-stat"><b id="res-placement">#1</b><span id="res-placement-label">Placement</span></div>
      <div class="res-stat"><b id="res-kills">0</b><span>Eliminations</span></div>
      <div class="res-stat"><b id="res-damage">0</b><span>Damage</span></div>
      <div class="res-stat"><b id="res-time">0:00</b><span>Survived</span></div>
    </div>
    <div class="res-btns">
      <button class="btn primary" id="btn-again">DROP AGAIN</button>
      <button class="btn ghost" id="btn-menu">MAIN MENU</button>
    </div>
  </div>
</div>

<div class="modal hidden" id="modal-settings">
  <div class="modal-card settings-card">
    <div class="modal-head"><h3 class="modal-title">Settings</h3><button class="modal-x" data-close aria-label="Close">×</button></div>
    <div class="tabs" id="settings-tabs">
      <button data-tab="display" class="on">Display</button>
      <button data-tab="controls">Controls</button>
      <button data-tab="keybinds">Keybinds</button>
      <button data-tab="gameplay">Gameplay</button>
    </div>

    <div class="tab-panel" data-panel="display">
      <div class="set-row">
        <div class="set-label"><b>Graphics quality</b><span>Low = highest FPS. High = sharper shadows and textures.</span></div>
        <div class="seg" id="seg-quality"><button data-q="low">Low</button><button data-q="medium">Medium</button><button data-q="high">High</button></div>
      </div>
      <div class="set-row">
        <div class="set-label"><b>Render scale</b><span>Internal resolution. Lower = more FPS.</span></div>
        <div class="sens-wrap"><input type="range" id="set-renderscale" min="0.6" max="1" step="0.05" value="1"><span class="sens-val" id="set-renderscale-val">100%</span></div>
      </div>
      <div class="set-row">
        <div class="set-label"><b>Field of view</b><span>Camera width. 90 is the default look.</span></div>
        <div class="sens-wrap"><input type="range" id="set-fov" min="70" max="110" step="1" value="90"><span class="sens-val" id="set-fov-val">90</span></div>
      </div>
      <div class="set-row"><div class="set-label"><b>Show FPS</b><span>Frame counter and draw calls on the HUD.</span></div><button class="toggle" id="set-fps">OFF</button></div>
      <div class="set-row"><div class="set-label"><b>Fullscreen</b><span>Play with no browser bars (F11 also works).</span></div><button class="toggle" id="set-fullscreen">ENTER</button></div>
    </div>

    <div class="tab-panel hidden" data-panel="controls">
      <div class="set-row">
        <div class="set-label"><b>Mouse sensitivity</b><span>Look speed for a normal mouse.</span></div>
        <div class="sens-wrap"><input type="range" id="set-sens" min="0.2" max="3" step="0.05" value="1"><span class="sens-val" id="set-sens-val">1.00</span></div>
      </div>
      <div class="set-row">
        <div class="set-label"><b>Aim-down-sights sensitivity</b><span>Extra look multiplier while aiming.</span></div>
        <div class="sens-wrap"><input type="range" id="set-ads" min="0.3" max="1.5" step="0.05" value="0.8"><span class="sens-val" id="set-ads-val">0.80</span></div>
      </div>
      <div class="set-row"><div class="set-label"><b>Invert Y axis</b><span>Push mouse forward to look down.</span></div><button class="toggle" id="set-inverty">OFF</button></div>
      <div class="set-row"><div class="set-label"><b>Toggle aim</b><span>Off = hold right mouse to aim. On = tap to toggle.</span></div><button class="toggle" id="set-toggleaim">OFF</button></div>
      <div class="set-row"><div class="set-label"><b>Edit on release</b><span>On = releasing the edit key confirms a build edit. Off = confirm with left click.</span></div><button class="toggle" id="set-editrelease">ON</button></div>
      <div class="set-row"><div class="set-label"><b>Sound effects</b><span>Synthesized weapons, hits and storm wind.</span></div><button class="toggle" id="set-sound">ON</button></div>
      <div class="set-row">
        <div class="set-label"><b>Volume</b><span>Master audio level.</span></div>
        <div class="sens-wrap"><input type="range" id="set-volume" min="0" max="1" step="0.05" value="0.8"><span class="sens-val" id="set-volume-val">80%</span></div>
      </div>
      <div class="set-row"><div class="set-label"><b>Reset saved data</b><span>Clears stats, settings and keybinds on this PC.</span></div><button class="toggle danger" id="set-reset">RESET</button></div>
    </div>

    <div class="tab-panel hidden" data-panel="keybinds">
      <p class="kb-hint" id="kb-hint">Click a key, then press the new key. Esc cancels the capture. If a key is already in use, the two actions swap keys. Left mouse = fire, right mouse = aim (fixed).</p>
      <div class="kb-list" id="kb-list"></div>
      <div class="kb-foot"><button class="btn small ghost" id="btn-reset-binds">RESET TO DEFAULTS</button><span class="kb-note">Keybinds save automatically.</span></div>
    </div>

    <div class="tab-panel hidden" data-panel="gameplay">
      <div class="set-row">
        <div class="set-label"><b>Sprint</b><span>Hold = keep the sprint key down. Toggle = tap to switch. Always = sprint when moving forward.</span></div>
        <div class="seg" id="seg-sprint"><button data-sprint="hold">Hold</button><button data-sprint="toggle">Toggle</button><button data-sprint="always">Always</button></div>
      </div>
      <div class="set-row"><div class="set-label"><b>Auto open glider</b><span>On = opens by itself near the ground. Off = press jump in the air to open it.</span></div><button class="toggle" id="set-autoglide">ON</button></div>
      <div class="set-row"><div class="set-label"><b>Offline play</b><span>Install this site once and play without internet.</span></div><button class="toggle" id="btn-offline-info">HOW TO PLAY OFFLINE</button></div>
    </div>

    <div style="margin-top:14px"><button class="btn primary wide" data-close>Done</button></div>
  </div>
</div>

<div class="modal hidden" id="modal-how">
  <div class="modal-card">
    <div class="modal-head"><h3 class="modal-title">How to Play</h3><button class="modal-x" data-close aria-label="Close">×</button></div>
    <div class="how-grid">
      <div class="how-box">
        <h4>Default controls</h4>
        <ul>
          <li><b>Move</b> W A S D</li>
          <li><b>Look</b> Mouse (click the view to capture it)</li>
          <li><b>Fire / Aim</b> Left / Right mouse button</li>
          <li><b>Jump / Glider</b> Space</li>
          <li><b>Sprint</b> Shift</li>
          <li><b>Loot / Interact</b> E</li>
          <li><b>Reload</b> R</li>
          <li><b>Build mode</b> B</li>
          <li><b>Pieces</b> Q wall · F floor · C ramp · V roof</li>
          <li><b>Rotate / Edit</b> T · <b>Edit build</b> G · <b>Material</b> Z</li>
          <li><b>Hotbar</b> 1–5 · <b>Pickaxe</b> 6 · mouse wheel cycles</li>
          <li><b>Drop item / Pause</b> N / Esc</li>
        </ul>
        <p style="margin-top:7px">All keys can be changed in Settings → Keybinds.</p>
      </div>
      <div class="how-box">
        <h4>Building &amp; editing</h4>
        <p>Press <b>B</b> to enter build mode. Aim where you want the piece and click to place it. <b>T</b> turns the placement, <b>Z</b> changes wood, brick and metal.</p>
        <p>Wood goes up fast, brick is balanced, metal is toughest. Each piece costs materials — harvest more with your pickaxe.</p>
        <p><b>Edit a build:</b> aim at your own wall, ramp, floor or roof and press <b>G</b>. Press <b>T</b> to rotate it. Release <b>G</b> to confirm (Edit on Release). With Edit on Release off, left click confirms. <b>Esc</b> cancels.</p>
        <p>Enemy builds can be broken with your pickaxe, bullets or rockets.</p>
      </div>
      <div class="how-box">
        <h4>The loop</h4>
        <p><b>1.</b> Jump from the cargo airship over the island. Steer toward a named place, then press Space in the air to open your glider.</p>
        <p><b>2.</b> Land, harvest trees, rocks and metal piles with your pickaxe. Open glowing chests and grab floor loot.</p>
        <p><b>3.</b> Stay inside the white circle on the minimap. The purple storm outside eats your health.</p>
        <p><b>4.</b> Outlast every rival in Solo Showdown or Duo Drop. In Arena 2v2, wipe the rival duo twice to win the series.</p>
      </div>
      <div class="how-box">
        <h4>Win fights</h4>
        <p>Loot color shows rarity — grey, green, blue, purple, gold. Rarer weapons hit harder.</p>
        <p>Shields soak damage before health. Bandages heal up to 75; medkits heal all the way to 100.</p>
        <p>In Duo Drop and Arena, if you fall, Echo fights on and you spectate until the round or match ends.</p>
        <p>Headshots deal extra damage. Aim for the upper body and use cover between shots.</p>
      </div>
    </div>
    <div style="margin-top:14px"><button class="btn primary wide" data-close>Got it</button></div>
  </div>
</div>

<div class="modal hidden" id="modal-offline">
  <div class="modal-card">
    <div class="modal-head"><h3 class="modal-title">Play Offline</h3><button class="modal-x" data-close aria-label="Close">×</button></div>
    <div class="how-grid" style="grid-template-columns:1fr">
      <div class="how-box">
        <h4>Install once, play anytime</h4>
        <p><b>1.</b> Let the loading screen finish one time. Every model, texture and sound is then cached on this PC.</p>
        <p><b>2.</b> In Chrome or Edge, click the <b>Install</b> icon in the address bar, or open the browser menu and choose <b>Install Dropfall</b> / <b>Create shortcut</b>.</p>
        <p><b>3.</b> Open Dropfall from your desktop or Start menu. It starts without internet and opens in its own window.</p>
      </div>
      <div class="how-box">
        <h4>Already loaded once?</h4>
        <p>You can also switch off the internet, type this same site address, and the browser starts the game from its local copy. The full game is stored on your PC.</p>
        <p>Your settings, keybinds and stats stay on this PC. No account, no purchases, no online servers.</p>
      </div>
    </div>
    <div style="margin-top:14px"><button class="btn primary wide" data-close>Got it</button></div>
  </div>
</div>
`;

// == UI METHODS ==

export class GameUI {
  private readonly deps: UiDeps;
  private readonly api: GameApi;
  private readonly input: InputManager;
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly minimap: Minimap;
  private hud!: HudSnapshot;
  private modal: 'settings' | 'how' | 'offline' | null = null;
  private settingsTab = 'display';
  private captureAction: KeybindAction | null = null;
  private lastScreen: HudSnapshot['screen'] | null = null;
  private lastToast = '';
  private lastFeedSig = '';
  private lastSlotSig = '';
  private lastDropSig = '';
  private lastResultSig = '';
  private lastKeySig = '';
  private minimapTimer = 0;
  private readonly lastText = new WeakMap<Element, string>();
  private readonly lastWidth = new WeakMap<Element, string>();
  private readonly $ = <T extends HTMLElement>(id: string): T => this.root.querySelector(`#${id}`) as T;

  constructor(deps: UiDeps) {
    this.deps = deps;
    this.api = deps.api;
    this.input = deps.input;
    this.root = deps.root;
    this.canvas = deps.canvas;
    this.root.innerHTML = TEMPLATE;
    document.body.classList.remove('touch', 'lefty');
    this.minimap = new Minimap(this.$<HTMLCanvasElement>('minimap'));
    this.buildHotbar();
    this.buildKeybindList();
    this.bind();
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onCaptureKey, true);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
  }

  private onResize = (): void => {
    this.minimap.resize();
  };

  private onFullscreenChange = (): void => {
    if (this.hud) this.syncSettings();
  };

  private gesture(): void {
    this.deps.onGesture?.();
  }

  // ------------------------------------------------------------------ binding
  private bind(): void {
    const $ = this.$;
    this.root.querySelectorAll<HTMLButtonElement>('.mode-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.gesture();
        const mode = btn.dataset.mode as GameMode | undefined;
        if (mode) this.api.startMatch(mode);
      });
    });
    $('btn-how').addEventListener('click', () => this.openModal('how'));
    $('btn-settings').addEventListener('click', () => this.openModal('settings'));
    $('btn-offline').addEventListener('click', () => this.openModal('offline'));
    $('btn-offline-info').addEventListener('click', () => this.openModal('offline'));

    // Modal close buttons + backdrop clicks.
    this.root.querySelectorAll<HTMLElement>('.modal').forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m || (e.target as HTMLElement).closest('[data-close]')) this.closeModal();
      });
    });

    // Settings tabs.
    $('settings-tabs')
      .querySelectorAll<HTMLButtonElement>('button')
      .forEach((b) => {
        b.addEventListener('click', () => this.showTab(b.dataset.tab ?? 'display'));
      });

    // Display settings.
    this.root.querySelectorAll<HTMLButtonElement>('#seg-quality button').forEach((b) => {
      b.addEventListener('click', () => {
        this.gesture();
        this.api.setSetting('quality', b.dataset.q as QualityPreset);
      });
    });
    const bindSlider = (id: string, key: keyof GameSettings): void => {
      const el = this.$<HTMLInputElement>(id);
      el.addEventListener('input', () => {
        this.api.setSetting(key, parseFloat(el.value) as never);
      });
      el.addEventListener('change', () => {
        el.blur();
      });
    };
    bindSlider('set-renderscale', 'renderScale');
    bindSlider('set-fov', 'fov');
    bindSlider('set-sens', 'sensitivity');
    bindSlider('set-ads', 'adsSensitivity');
    bindSlider('set-volume', 'volume');
    $('set-fps').addEventListener('click', () => this.api.setSetting('showFps', !this.hud?.settings.showFps));
    $('set-fullscreen').addEventListener('click', () => {
      this.gesture();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      else void document.documentElement.requestFullscreen?.().catch(() => undefined);
    });

    // Controls settings.
    $('set-inverty').addEventListener('click', () => this.api.setSetting('invertY', !this.hud?.settings.invertY));
    $('set-toggleaim').addEventListener('click', () => this.api.setSetting('toggleAim', !this.hud?.settings.toggleAim));
    $('set-editrelease').addEventListener('click', () => this.api.setSetting('editOnRelease', !this.hud?.settings.editOnRelease));
    $('set-sound').addEventListener('click', () => {
      this.gesture();
      this.api.setSetting('sound', !this.hud?.settings.sound);
    });
    $('set-reset').addEventListener('click', () => {
      if (window.confirm('Reset all stats, settings and keybinds on this PC?')) {
        this.api.exec('resetdata');
        this.hint('Saved data cleared. Default settings restored.');
        this.syncSettings();
      }
    });

    // Gameplay settings.
    this.root.querySelectorAll<HTMLButtonElement>('#seg-sprint button').forEach((b) => {
      b.addEventListener('click', () => this.api.setSetting('sprintMode', b.dataset.sprint as SprintMode));
    });
    $('set-autoglide').addEventListener('click', () => this.api.setSetting('autoOpenGlider', !this.hud?.settings.autoOpenGlider));

    // Keybinds.
    $('btn-reset-binds').addEventListener('click', () => {
      this.api.resetKeybinds();
      this.captureAction = null;
      this.hint('Keybinds reset to defaults.');
      this.syncSettings();
    });

    // Pause + results buttons.
    $('btn-pause').addEventListener('click', () => {
      if (this.hud?.paused) this.api.resumeMatch();
      else this.api.pauseMatch();
    });
    $('btn-resume').addEventListener('click', () => this.api.resumeMatch());
    $('btn-pause-settings').addEventListener('click', () => this.openModal('settings'));
    $('btn-restart').addEventListener('click', () => this.api.restartMatch());
    $('btn-leave').addEventListener('click', () => this.api.toMenu());
    $('btn-again').addEventListener('click', () => {
      this.gesture();
      this.api.restartMatch();
    });
    $('btn-menu').addEventListener('click', () => this.api.toMenu());

    // HUD actions.
    $('btn-jump').addEventListener('click', () => {
      this.gesture();
      if (this.hud?.match.state === 'ship') this.api.exec('drop');
      else this.api.exec('jump');
    });
    $('build-toggle-chip').addEventListener('click', () => this.api.toggleBuild());
    $('btn-mat').addEventListener('click', () => this.api.cycleBuildMaterial());
    $('btn-rotate').addEventListener('click', () => this.api.exec('noop'));
    $('build-bar').querySelectorAll<HTMLButtonElement>('.bpiece').forEach((b) => {
      b.addEventListener('click', () => {
        const p = b.dataset.piece as BuildPieceType;
        this.gesture();
        this.api.setBuildPiece(p);
      });
    });
    $('hotbar').querySelectorAll<HTMLButtonElement>('.slot').forEach((b) => {
      b.addEventListener('click', () => {
        this.gesture();
        this.api.selectSlot(parseInt(b.dataset.slot ?? '0', 10));
      });
    });
    $('mouse-hint').addEventListener('click', () => this.input.requestLock());
  }

  private hint(text: string): void {
    const el = this.$('kb-hint');
    if (el) el.textContent = text;
  }

  private openModal(which: 'settings' | 'how' | 'offline'): void {
    this.modal = which;
    this.captureAction = null;
    this.$('modal-settings').classList.toggle('hidden', which !== 'settings');
    this.$('modal-how').classList.toggle('hidden', which !== 'how');
    this.$('modal-offline').classList.toggle('hidden', which !== 'offline');
    if (which === 'settings' && this.hud) {
      this.showTab(this.settingsTab);
      this.syncSettings();
    }
    if (this.captureAction === null && which === 'settings') {
      this.hint('Click a key, then press the new key. Esc cancels the capture. If a key is already in use, the two actions swap keys. Left mouse = fire, right mouse = aim (fixed).');
    }
  }

  private closeModal(): void {
    this.captureAction = null;
    this.modal = null;
    this.$('modal-settings').classList.add('hidden');
    this.$('modal-how').classList.add('hidden');
    this.$('modal-offline').classList.add('hidden');
    this.refreshKeybindLabels();
  }

  private showTab(tab: string): void {
    this.settingsTab = tab;
    this.$('settings-tabs')
      .querySelectorAll<HTMLButtonElement>('button')
      .forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    this.root.querySelectorAll<HTMLElement>('.tab-panel').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.panel !== tab);
    });
  }

  // ---------------------------------------------------------------- keybinds
  private buildKeybindList(): void {
    const list = this.$('kb-list');
    const groups = ['Movement', 'Combat', 'Building', 'Items'] as const;
    let html = '';
    for (const g of groups) {
      html += `<div class="kb-group"><div class="kb-group-title">${g}</div><div class="kb-grid">`;
      for (const def of KEYBIND_ACTIONS.filter((k) => k.group === g)) {
        html += `<div class="kb-row"><span class="kb-label">${esc(def.label)}</span><button class="kb-btn" data-action="${def.id}">—</button></div>`;
      }
      html += '</div></div>';
    }
    list.innerHTML = html;
    list.querySelectorAll<HTMLButtonElement>('.kb-btn').forEach((b) => {
      b.addEventListener('click', () => {
        this.gesture();
        const action = b.dataset.action as KeybindAction;
        if (this.captureAction === action) {
          this.captureAction = null;
          this.refreshKeybindLabels(true);
          return;
        }
        this.captureAction = action;
        this.refreshKeybindLabels(true);
        this.hint(`Press a new key for “${KEYBIND_ACTIONS.find((k) => k.id === action)?.label ?? action}”. Esc cancels.`);
      });
    });
  }

  private refreshKeybindLabels(force = false): void {
    if (!this.hud) return;
    const kb = this.hud.settings.keybinds;
    const sig = `${JSON.stringify(kb)}|${this.captureAction ?? ''}`;
    if (!force && sig === this.lastKeySig) return;
    this.lastKeySig = sig;
    this.root.querySelectorAll<HTMLButtonElement>('.kb-btn').forEach((b) => {
      const action = b.dataset.action as KeybindAction;
      const capturing = this.captureAction === action;
      b.classList.toggle('capturing', capturing);
      this.setText(b, capturing ? 'PRESS A KEY…' : keyLabel(kb[action] ?? ''));
    });
    // Dynamic key hints on HUD buttons.
    this.root.querySelectorAll<HTMLButtonElement>('.bpiece').forEach((b) => {
      const piece = b.dataset.piece as KeybindAction;
      const kbd = b.querySelector('kbd');
      if (kbd) kbd.textContent = keyLabel(kb[piece] ?? '');
    });
    this.root.querySelectorAll<HTMLButtonElement>('#hotbar .slot').forEach((el) => {
      const idx = parseInt(el.dataset.slot ?? '0', 10);
      const keyEl = el.querySelector('.key');
      if (!keyEl) return;
      keyEl.textContent = idx === 5 ? keyLabel(kb.pickaxe) : keyLabel(kb[`slot${idx + 1}` as KeybindAction] ?? '');
    });
    this.setText(this.$('btn-reload-hint'), `LMB FIRE • RMB AIM • ${keyLabel(kb.reload)} RELOAD • ${keyLabel(kb.edit)} EDIT`);
  }

  private onCaptureKey = (e: KeyboardEvent): void => {
    if (!this.captureAction) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const action = this.captureAction;
    if (e.code === 'Escape') {
      this.captureAction = null;
      this.hint('Capture cancelled.');
      this.refreshKeybindLabels(true);
      return;
    }
    if (e.repeat) return;
    if (!isBindableCode(e.code)) {
      this.hint(`${keyLabel(e.code)} cannot be used. Pick another key (F5, F11 and F12 are reserved).`);
      return;
    }
    const res = this.api.setKeybind(action, e.code);
    if (!res.ok) {
      this.hint(`${keyLabel(e.code)} cannot be used. Pick another key.`);
      return;
    }
    this.captureAction = null;
    const label = KEYBIND_ACTIONS.find((k) => k.id === action)?.label ?? action;
    if (res.swapped) {
      const other = KEYBIND_ACTIONS.find((k) => k.id === res.swapped)?.label ?? res.swapped;
      this.hint(`“${label}” is now ${keyLabel(e.code)}. “${other}” took its old key.`);
    } else {
      this.hint(`“${label}” is now ${keyLabel(e.code)}.`);
    }
    this.refreshKeybindLabels(true);
  };

  private syncSettings(): void {
    if (!this.hud) return;
    const s = this.hud.settings;
    this.root.querySelectorAll<HTMLButtonElement>('#seg-quality button').forEach((b) => {
      b.classList.toggle('on', b.dataset.q === s.quality);
    });
    this.root.querySelectorAll<HTMLButtonElement>('#seg-sprint button').forEach((b) => {
      b.classList.toggle('on', b.dataset.sprint === s.sprintMode);
    });
    const setRange = (id: string, value: number, display: string): void => {
      const el = this.$<HTMLInputElement>(id);
      if (document.activeElement !== el) el.value = String(value);
      this.setText(this.$(id.replace('set-', 'set-') + '-val'), display);
    };
    setRange('set-renderscale', s.renderScale, `${Math.round(s.renderScale * 100)}%`);
    setRange('set-fov', s.fov, String(Math.round(s.fov)));
    setRange('set-sens', s.sensitivity, s.sensitivity.toFixed(2));
    setRange('set-ads', s.adsSensitivity, s.adsSensitivity.toFixed(2));
    setRange('set-volume', s.volume, `${Math.round(s.volume * 100)}%`);
    const tgl = (id: string, on: boolean, onLabel = 'ON', offLabel = 'OFF'): void => {
      const el = this.$(id);
      el.classList.toggle('on', on);
      this.setText(el, on ? onLabel : offLabel);
    };
    tgl('set-fps', s.showFps);
    tgl('set-inverty', s.invertY);
    tgl('set-toggleaim', s.toggleAim);
    tgl('set-editrelease', s.editOnRelease);
    tgl('set-sound', s.sound);
    tgl('set-autoglide', s.autoOpenGlider);
    const fs = this.$('set-fullscreen');
    const fsOn = Boolean(document.fullscreenElement);
    fs.classList.toggle('on', fsOn);
    this.setText(fs, fsOn ? 'EXIT' : 'ENTER');
    this.refreshKeybindLabels();
  }

  private buildHotbar(): void {
    const bar = this.$('hotbar');
    let html = '';
    for (let i = 0; i < 5; i += 1) {
      html += `<button class="slot empty" data-slot="${i}"><span class="key">${i + 1}</span><span class="cnt"></span><span class="lbl">EMPTY</span><span class="sub"></span></button>`;
    }
    html += `<button class="slot pick" data-slot="5"><span class="key">6</span><span class="cnt"></span><span class="lbl">PICKAXE</span><span class="sub">HARVEST</span></button>`;
    bar.innerHTML = html;
  }

  // ------------------------------------------------------------------ update
  private setText(el: Element, text: string): void {
    if (this.lastText.get(el) !== text) {
      this.lastText.set(el, text);
      el.textContent = text;
    }
  }

  private setWidth(el: HTMLElement, pct: number): void {
    const v = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    if (this.lastWidth.get(el) !== v) {
      this.lastWidth.set(el, v);
      el.style.width = v;
    }
  }

  private show(el: HTMLElement, on: boolean): void {
    el.classList.toggle('hidden', !on);
  }

  update(hud: HudSnapshot): void {
    this.hud = hud;
    const $ = this.$;
    if (this.lastScreen !== hud.screen) {
      this.lastScreen = hud.screen;
      if (this.modal) this.closeModal();
      if (hud.screen === 'match') {
        this.lastResultSig = '';
        this.lastFeedSig = '';
        this.lastSlotSig = '';
        this.lastDropSig = '';
        this.lastToast = '';
        requestAnimationFrame(() => this.minimap.resize());
      }
    }
    this.show($('menu-screen'), hud.screen === 'menu');
    this.show($('match-screen'), hud.screen === 'match');
    this.show($('results-screen'), hud.screen === 'results');
    this.show($('pause-screen'), hud.screen === 'match' && hud.paused);

    if (hud.screen === 'menu') {
      this.updateMenu();
      if (this.modal === 'settings') this.syncSettings();
      return;
    }
    if (hud.screen === 'results') {
      this.updateResults(hud);
      return;
    }
    this.updateHud(hud);
    if (this.modal === 'settings') this.syncSettings();
  }

  private updateMenu(): void {
    const stats = this.api.getStats();
    this.setText(this.$('m-matches'), String(stats.matches));
    this.setText(this.$('m-wins'), String(stats.wins));
    this.setText(this.$('m-kills'), String(stats.kills));
    this.setText(this.$('m-best'), stats.bestPlacement > 0 ? `#${stats.bestPlacement}` : '—');
  }

  private updateResults(hud: HudSnapshot): void {
    const res = hud.match.result;
    if (!res) return;
    const sig = `${res.mode}|${res.won}|${res.placement}|${res.kills}|${res.damage}|${Math.round(res.timeSurvived)}|${res.headline}|${res.subline}`;
    if (sig === this.lastResultSig) return;
    this.lastResultSig = sig;
    const card = this.$('results-card');
    card.classList.toggle('win', res.won);
    card.classList.toggle('lose', !res.won);
    this.setText(this.$('res-kicker'), MODE_NAMES[res.mode]);
    this.setText(this.$('res-headline'), res.headline);
    this.setText(this.$('res-sub'), res.subline);
    if (res.mode === 'arena2v2') {
      this.setText(this.$('res-placement'), res.won ? '1st' : '2nd');
      this.setText(this.$('res-placement-label'), 'SERIES FINISH');
    } else {
      this.setText(this.$('res-placement'), `#${res.placement}`);
      this.setText(this.$('res-placement-label'), `OF ${res.totalTeams} ${res.mode === 'solo' ? 'PLAYERS' : 'TEAMS'}`);
    }
    this.setText(this.$('res-kills'), String(res.kills));
    this.setText(this.$('res-damage'), String(res.damage));
    this.setText(this.$('res-time'), formatTime(res.timeSurvived));
  }

  private updateKillFeed(hud: HudSnapshot): void {
    const feed = this.$('kill-feed');
    const entries = hud.match.killFeed;
    const sig = entries.map((e) => `${e.id}:${e.killer}>${e.victim}:${e.weapon}:${e.playerInvolved ? 1 : 0}`).join('|');
    if (sig === this.lastFeedSig) return;
    this.lastFeedSig = sig;
    feed.textContent = '';
    const max = 6;
    for (let i = Math.max(0, entries.length - max); i < entries.length; i += 1) {
      const e = entries[i]!;
      const row = document.createElement('div');
      row.className = `feed-item${e.playerInvolved ? ' mine' : ''}${e.killer === 'Echo' ? ' ally' : ''}`;
      const k = document.createElement('b');
      k.className = 'k';
      k.textContent = e.killer;
      const w = document.createElement('span');
      w.className = 'wpn';
      w.textContent = e.weapon;
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '✕';
      const v = document.createElement('b');
      v.className = 'v';
      v.textContent = e.victim;
      row.append(k, w, x, v);
      feed.appendChild(row);
    }
  }

  private updateHud(hud: HudSnapshot): void {
    const $ = this.$;
    const input = this.input;
    const m = hud.match;
    const arena = m.arena;
    const playing = m.state === 'playing';
    const ground = hud.movement === 'ground' && playing;
    const kb = hud.settings.keybinds;
    this.refreshKeybindLabels();

    // Top left.
    this.setText($('hud-mode'), MODE_NAMES[m.mode]);
    this.setText($('hud-alive-n'), String(m.playersAlive));
    this.setText($('hud-kills'), String(m.kills));

    // Minimap (about 10 fps).
    const now = performance.now();
    if (now - this.minimapTimer > 100) {
      this.minimapTimer = now;
      this.minimap.draw(hud, this.api.getMapAllies());
    }

    // Top center: arena score or storm bar.
    const stormBar = $('storm-bar');
    if (arena) {
      this.show($('arena-score'), true);
      this.show(stormBar, false);
      this.setText($('arena-you'), String(arena.scoreYou));
      this.setText($('arena-them'), String(arena.scoreThem));
      this.setText(
        $('arena-round'),
        arena.roundState === 'between' ? arena.banner.toUpperCase() : `ROUND ${arena.round} • FIRST TO ${arena.roundsToWin}`,
      );
      const banner = $('arena-banner');
      const showBanner = Boolean(arena.roundState === 'between' && arena.banner && playing);
      this.show(banner, showBanner);
      if (showBanner) this.setText(banner, arena.banner.toUpperCase());
    } else {
      this.show($('arena-score'), false);
      this.show($('arena-banner'), false);
      this.show(stormBar, true);
      const st = m.storm;
      this.setText($('storm-label'), `STORM ${st.phase}/${st.totalPhases}`);
      let timer: string;
      if (st.shrinking) timer = `CLOSING • ${Math.round(st.damagePerSecond)}/s`;
      else if (st.timeToShrink > 0.05) timer = `CLOSES ${formatTime(Math.ceil(st.timeToShrink))}`;
      else timer = `DAMAGE ${Math.round(st.damagePerSecond)}/s`;
      this.setText($('storm-timer'), timer);
      stormBar.classList.toggle('shrinking', st.shrinking);
      stormBar.classList.toggle('danger', hud.inStorm);
    }

    // FPS chip.
    const fpsChip = $('fps-chip');
    if (hud.settings.showFps) {
      this.show(fpsChip, true);
      this.setText(fpsChip, `${hud.perf.fps} FPS • ${hud.perf.ms} ms • ${hud.perf.draws} DC`);
    } else {
      this.show(fpsChip, false);
    }

    // Drop / skydive / glide panel.
    const showDrop = m.state === 'ship' || hud.movement === 'skydive' || hud.movement === 'glide';
    this.show($('drop-panel'), showDrop);
    if (showDrop) {
      const key = `${hud.movement}|${Math.round(m.drop.progress * 100)}|${m.drop.canJump}|${kb.jump}`;
      if (key !== this.lastDropSig) {
        this.lastDropSig = key;
        const d = m.drop;
        const jumpBtn = $('btn-jump');
        const barWrap = $('drop-bar-wrap');
        const jk = keyLabel(kb.jump);
        const moveKeys = `${keyLabel(kb.forward)}${keyLabel(kb.left)}${keyLabel(kb.back)}${keyLabel(kb.right)}`;
        if (hud.movement === 'ship') {
          this.setText($('drop-kicker'), 'CARGO AIRSHIP INBOUND');
          this.setText($('drop-title'), 'GET READY TO DROP');
          this.show(barWrap, true);
          this.setWidth($('drop-fill'), d.progress * 100);
          this.show(jumpBtn, d.canJump);
          this.setText(jumpBtn, `JUMP [${jk}]`);
          this.setText($('drop-hint'), d.canJump ? `Press ${jk} to leave the airship.` : 'Hold tight — approaching the drop zone.');
        } else if (hud.movement === 'skydive') {
          this.setText($('drop-kicker'), 'FREE FALL');
          this.setText($('drop-title'), 'SKYDIVE');
          this.show(barWrap, false);
          this.show(jumpBtn, true);
          this.setText(jumpBtn, `OPEN GLIDER [${jk}]`);
          const auto = hud.settings.autoOpenGlider ? ' Your glider also opens by itself near the ground.' : '';
          this.setText($('drop-hint'), `Steer with ${moveKeys}. Press ${jk} to open your glider.${auto}`);
        } else {
          this.setText($('drop-kicker'), 'GLIDER OPEN');
          this.setText($('drop-title'), 'STEER TO LAND');
          this.show(barWrap, false);
          this.show(jumpBtn, false);
          this.setText($('drop-hint'), 'Pick a landing spot with loot or a named place.');
        }
      }
    }

    // Spectate banner.
    this.show($('spectate-banner'), Boolean(m.spectating) && playing);

    // Crosshair.
    const cross = $('crosshair');
    const showCross = ground && hud.alive;
    this.show(cross, showCross);
    if (showCross) {
      cross.classList.toggle('aiming', hud.aiming);
      const sp = Math.round(4 + Math.min(1.6, Math.max(0, hud.crosshairSpread)) * 12);
      if (this.lastText.get(cross) !== String(sp)) {
        this.lastText.set(cross, String(sp));
        cross.style.setProperty('--sp', `${sp}px`);
      }
    }

    // Reload progress.
    const rl = $('reload-chip');
    const reloading = hud.weapon.reloading > 0;
    this.show(rl, reloading && ground);
    if (reloading) this.setWidth($('reload-fill'), hud.weapon.reloading * 100);

    // Build mode chip.
    const buildChip = $('build-chip');
    const showBuildChip = hud.buildMode && ground && hud.alive;
    this.show(buildChip, showBuildChip);
    if (showBuildChip) {
      buildChip.classList.toggle('invalid', !hud.isBuilding);
      this.setText(
        buildChip,
        `${hud.buildPiece.toUpperCase()} • ${hud.buildMaterial.toUpperCase()} — ${hud.isBuilding ? 'CLICK TO PLACE' : 'BLOCKED'}`,
      );
    }

    // Interaction / edit prompt.
    const promptEl = $('prompt');
    const showPrompt = Boolean(hud.prompt) && ground && hud.alive;
    this.show(promptEl, showPrompt);
    if (showPrompt) this.setText(promptEl, hud.prompt);

    // Toast notification.
    const toast = $('toast');
    const n = hud.notification;
    if (n) {
      const key = `${n.kind}:${n.text}`;
      if (key !== this.lastToast) {
        this.lastToast = key;
        toast.textContent = n.text;
        toast.className = `show ${n.kind}`;
      }
    } else if (this.lastToast !== '') {
      this.lastToast = '';
      toast.className = '';
    }

    // Vitals + materials.
    const hp = Math.max(0, Math.round(hud.health));
    const sh = Math.max(0, Math.round(hud.shield));
    this.setText($('health-num'), String(hp));
    this.setText($('shield-num'), String(sh));
    this.setWidth($('health-fill'), (hud.health / hud.maxHealth) * 100);
    this.setWidth($('shield-fill'), (hud.shield / hud.maxShield) * 100);
    $('health-fill').classList.toggle('low', hp <= 30);
    const mats = hud.materials;
    (['wood', 'brick', 'metal'] as const).forEach((mat) => {
      const chip = $(`mat-${mat}`);
      this.setText(chip.querySelector('.mv') ?? chip, String(Math.floor(mats[mat] ?? 0)));
      chip.classList.toggle('zero', (mats[mat] ?? 0) < 1);
    });

    // Hotbar.
    const slotSig = hud.slots.map((s) => `${s.kind}|${s.label}|${s.count}|${s.color}|${s.rarity ?? ''}`).join(';') + `|${hud.activeSlot}`;
    if (slotSig !== this.lastSlotSig) {
      this.lastSlotSig = slotSig;
      this.$('hotbar')
        .querySelectorAll<HTMLButtonElement>('.slot')
        .forEach((el) => {
          const idx = parseInt(el.dataset.slot ?? '0', 10);
          const lbl = el.querySelector('.lbl') as HTMLElement;
          const sub = el.querySelector('.sub') as HTMLElement;
          const cnt = el.querySelector('.cnt') as HTMLElement;
          if (idx === 5) {
            const active = hud.activeSlot === 5;
            el.classList.toggle('active', active);
            el.classList.remove('empty');
            el.style.setProperty('--slot-color', '#94a3b8');
            lbl.textContent = 'PICKAXE';
            sub.textContent = active ? 'IN HAND' : 'HARVEST';
            cnt.textContent = '';
            return;
          }
          const s = hud.slots[idx];
          el.classList.toggle('active', hud.activeSlot === idx);
          if (!s || s.kind === 'empty') {
            el.classList.add('empty');
            el.style.setProperty('--slot-color', '#64748b');
            lbl.textContent = 'EMPTY';
            sub.textContent = '';
            cnt.textContent = '';
            return;
          }
          el.classList.remove('empty');
          const col = s.kind === 'consumable' ? '#5eead4' : s.color || '#7dd3fc';
          el.style.setProperty('--slot-color', col);
          lbl.textContent = s.label;
          sub.textContent = s.kind === 'weapon' ? (s.rarity ? (RARITY_COLOR_NAME[s.rarity] ?? '') : 'WEAPON') : 'USE';
          cnt.textContent = s.count > 1 ? String(s.count) : '';
        });
    }

    // Weapon card.
    const w = hud.weapon;
    const card = $('weapon-card');
    const wcol = w.color || '#ffb347';
    card.style.borderLeftColor = wcol;
    card.style.setProperty('--wcolor', wcol);
    ($('weapon-name') as HTMLElement).style.color = wcol;
    this.setText($('weapon-name'), w.name);
    const ammoEl = $('weapon-ammo');
    if (w.isPickaxe || w.magazine <= 0) {
      if (this.lastText.get(ammoEl) !== 'inf') {
        this.lastText.set(ammoEl, 'inf');
        ammoEl.innerHTML = '∞';
      }
    } else {
      const ammoKey = `${w.ammo}/${w.reserve}`;
      if (this.lastText.get(ammoEl) !== ammoKey) {
        this.lastText.set(ammoEl, ammoKey);
        ammoEl.innerHTML = `${w.ammo}<small>/ ${w.reserve}</small>`;
      }
    }
    const meta = w.isPickaxe
      ? 'HARVEST TOOL'
      : `${w.rarity ? (RARITY_COLOR_NAME[w.rarity] ?? '') : ''} ${w.category.toUpperCase()}`.trim();
    this.setText($('weapon-meta'), meta);

    // Build bar + toggle.
    const buildBar = $('build-bar');
    const showBuildBar = ground && hud.alive;
    this.show(buildBar, showBuildBar);
    if (showBuildBar) {
      buildBar.querySelectorAll<HTMLButtonElement>('.bpiece').forEach((b) => {
        b.classList.toggle('on', b.dataset.piece === hud.buildPiece);
      });
      const matBtn = $('btn-mat');
      matBtn.className = hud.buildMaterial;
      this.setText(matBtn, hud.buildMaterial);
    }
    const toggle = $('build-toggle-chip');
    const showToggle = ground && hud.alive;
    this.show(toggle, showToggle);
    if (showToggle) {
      toggle.classList.toggle('on', hud.buildMode);
      this.setText(toggle, hud.buildMode ? `BUILD ON [${keyLabel(kb.build)}]` : `BUILD [${keyLabel(kb.build)}]`);
    }

    // Kill feed + mouse capture hint.
    this.updateKillFeed(hud);
    const hint = $('mouse-hint');
    const showHint = !hud.paused && !this.modal && m.state !== 'ended' && !input.isLocked && ground;
    this.show(hint, showHint);
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onCaptureKey, true);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
  }
}
