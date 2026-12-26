/**
 * Dropfall engine: owns the world, systems, match flow, input, audio and UI.
 * Implements GameApi for the DOM UI and exposes a small debug command bus.
 */
import type {
  BuildPieceType,
  CombatTarget,
  GameApi,
  GameMode,
  GameSettings,
  HitInfo,
  HudNotification,
  HudSnapshot,
  InputFrame,
  ItemStack,
  KeybindAction,
  MatchHud,
  MaterialType,
  NotifyKind,
  QualityPreset,
  SaveData,
  SoundName,
  StormHud,
} from './contracts';
import { WorldAssets } from './world/assets';
import { World, FocusState, StormVisual, DropShipVisual } from './world/world';
import { PlayerSystem } from './game/player';
import { BuildSystem, GhostPreview } from './game/building';
import { LootSystem } from './game/loot';
import { BotSystem, Bot } from './game/bots';
import { MatchSystem } from './game/match';
import { SoundSystem } from './game/audio';
import { InputManager } from './ui/input';
import { GameUI } from './ui/ui';
import {
  ARENA,
  ARENA_SPAWNS,
  BUILD_PIECES,
  KEYBIND_ACTIONS,
  MODES,
  WEAPON_MAP,
  RARITY_ORDER,
  clamp,
  createDefaultSave,
  defaultKeybinds,
  describeItem,
  isBindableCode,
  keyLabel,
  loadSave,
  normalizeSave,
  persistSave,
} from './game/logic';

type Screen = 'menu' | 'match' | 'results';
type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';

const VALID_MODES: GameMode[] = ['solo', 'duo', 'arena2v2'];
const MATERIAL_ORDER: MaterialType[] = ['wood', 'brick', 'metal'];
const PIECES: BuildPieceType[] = ['wall', 'floor', 'ramp', 'roof'];

export class DropfallEngine implements GameApi {
  readonly world: World;
  readonly sound: SoundSystem;
  readonly input: InputManager;
  readonly player: PlayerSystem;
  readonly building: BuildSystem;
  readonly loot: LootSystem;
  readonly bots: BotSystem;
  ui!: GameUI;

  private readonly canvas: HTMLCanvasElement;
  private save: SaveData;
  private mode: GameMode = 'solo';
  private seed = 1;
  private match: MatchSystem | null = null;
  private screen: Screen = 'menu';
  private paused = false;
  private timeScale = 1;

  private buildMode = false;
  private buildPiece: BuildPieceType = 'wall';
  private buildMaterial: MaterialType = 'wood';
  private buildRot = 0;
  private preview: GhostPreview | null = null;
  private placeCooldown = 0;
  private pendingUse = 0;
  private arenaRoundSeen = 1;
  private editActive: { id: string; startRot: number; rot: number } | null = null;
  private firePrev = false;
  private aimPrev = false;
  private aimToggled = false;
  private sprintPrev = false;
  private sprintToggle = false;

  private notification: HudNotification | null = null;
  private clock = 0;
  private time = 0; // match animation/loot clock
  private raf = 0;
  private lastNow = 0;
  private fps = 60;
  private frameAcc = 0;
  private frameCount = 0;
  private msAvg = 16;
  private lastFocus: FocusState | null = null;
  private listenerX = 0;
  private listenerY = 0;
  private listenerZ = 0;
  private disposed = false;
  private hudCacheKey = '';
  private hudCache: HudSnapshot | null = null;
  private hudCacheAt = -1;

  constructor(canvas: HTMLCanvasElement, assets: WorldAssets, uiRoot: HTMLElement) {
    this.canvas = canvas;
    this.save = normalizeSave(loadSave());
    this.mode = VALID_MODES.includes(this.save.lastMode) ? this.save.lastMode : 'solo';
    this.sound = new SoundSystem(this.save.settings.sound, this.save.settings.volume);
    this.world = new World(canvas, assets);
    this.world.setQuality(this.save.settings.quality);
    this.world.setRenderScale(this.save.settings.renderScale);
    this.world.setFov(this.save.settings.fov);
    this.world.setMenuMode(true);

    this.player = new PlayerSystem(this.world.scene, assets, {
      sound: (name, x, y, z) => this.sfx(name, x, y, z),
      notify: (text, kind) => this.notify(text, kind),
      onShot: () => undefined,
      onDamaged: () => undefined,
      onDeath: (info) => this.onPlayerDeath(info),
    });
    this.building = new BuildSystem(this.world.scene, this.world, {
      sound: (name, x, y, z) => this.sfx(name, x, y, z),
      onBreak: (piece, fromPlayer) => {
        if (fromPlayer && piece.teamId !== 0) this.notify('Enemy build broken', 'good', 1.2);
      },
    });
    this.loot = new LootSystem(this.world.scene, this.world, assets, {
      sound: (name, x, y, z) => this.sfx(name, x, y, z),
      notify: (text, kind) => this.notify(text, kind),
    });
    this.bots = new BotSystem(this.world.scene, this.world, assets, {
      sound: (name, x, y, z) => this.sfx(name, x, y, z),
      notify: (text, kind) => this.notify(text, kind),
      onBotDeath: (bot, info, killerName, killerIsPlayer) => this.onBotDeath(bot, info, killerName, killerIsPlayer),
      onShot: () => undefined,
      onPlayerHit: (amount) => {
        if (this.match) this.match.addDamage(amount);
      },
    });

    this.input = new InputManager(canvas, {
      onAnyGesture: () => this.sound.unlock(),
      onLockLost: () => {
        if (this.screen === 'match' && !this.paused && this.match && this.match.state !== 'ended' && !this.input.touchMode) {
          this.pauseMatch();
        }
      },
    });
    this.input.setKeybinds(this.save.settings.keybinds);
    this.ui = new GameUI({
      root: uiRoot,
      canvas,
      api: this,
      input: this.input,
      onGesture: () => this.sound.unlock(),
    });

    this.player.resetForMatch();
    this.player.mesh.visible = false;
    this.world.setStorm(null);
    this.world.setDropShip(false, 0, 0, 0, 0);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.lastNow = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private onVisibility = (): void => {
    if (document.hidden && this.screen === 'match' && !this.paused && this.match && this.match.state !== 'ended') {
      this.pauseMatch();
    }
  };

  // ------------------------------------------------------------------ loop
  private readonly frame = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const t0 = performance.now();
    const raw = Math.max(0.001, (now - this.lastNow) / 1000);
    this.lastNow = now;
    const dt = Math.min(0.05, raw);
    this.frameAcc += raw;
    this.frameCount += 1;
    if (this.frameAcc >= 0.5) {
      const measured = this.frameCount / this.frameAcc;
      this.fps = Math.round(this.fps * 0.35 + measured * 0.65);
      this.frameAcc = 0;
      this.frameCount = 0;
    }
    this.clock += dt;

    if (this.screen === 'menu' || !this.match) {
      this.world.update(dt, null, { menu: true });
    } else if (this.screen === 'results') {
      this.world.update(dt, this.lastFocus, this.envForWorld());
    } else if (this.paused) {
      const f = this.input.poll();
      if (f.pause) this.resumeMatch();
      this.world.update(0, this.lastFocus, this.envForWorld());
    } else {
      this.step(dt * this.timeScale, dt);
    }

    const hud = this.getHud();
    this.ui.update(hud);
    this.msAvg = this.msAvg * 0.9 + (performance.now() - t0) * 0.1;
  };

  private step(dt: number, realDt: number): void {
    const match = this.match;
    if (!match) return;
    if (match.state === 'ended') {
      this.onMatchEnded();
      return;
    }
    const arena = match.mode === 'arena2v2';
    const p = this.player;
    const inputFrame = this.input.poll();
    const s = this.save.settings;
    if (inputFrame.pause && this.editActive) {
      this.cancelEdit();
      inputFrame.pause = false;
    }
    if (inputFrame.pause) {
      this.pauseMatch();
      return;
    }
    this.time += dt;

    // ------------------------------------------------ camera look
    const adsMult = p.isAiming() ? s.adsSensitivity : 1;
    const sens = s.sensitivity * adsMult * 0.85;
    const lookY = inputFrame.lookY * (s.invertY ? -1 : 1);
    if (match.state !== 'ship' && (inputFrame.lookX !== 0 || lookY !== 0)) {
      this.world.applyLook(inputFrame.lookX * sens, lookY * sens);
    }
    if (match.state === 'ship') {
      // Ride the airship; the camera looks along the flight path.
      this.world.setCameraYaw(match.drop.yaw);
      this.player.setShipTransform(match.drop.x, match.drop.y, match.drop.z, match.drop.yaw);
      if (inputFrame.jump && match.drop.canJump) this.dropPlayer();
    }

    // ------------------------------------------------ shared edges
    const canAct = match.state === 'playing' && p.alive && p.state === 'ground';
    const wheel = this.input.consumeWheel();
    if (wheel !== 0 && p.alive && match.state === 'playing' && !this.buildMode && !this.editActive) {
      p.cycleSlot(wheel > 0 ? 1 : -1);
      this.sound.play('ui');
    }
    if (inputFrame.edit && canAct && !this.editActive) this.tryStartEdit();
    if (this.editActive) {
      // Edit tool: rotate with the rotate key; confirm on release or LMB.
      if (inputFrame.buildRotate) this.rotateEdit();
      if (s.editOnRelease && !inputFrame.editHeld) this.confirmEdit();
      else if (!s.editOnRelease && inputFrame.fire && !this.firePrev) this.confirmEdit();
    } else if (canAct) {
      if (inputFrame.toggleBuild) this.toggleBuild();
      if (inputFrame.pieceRequest) this.setBuildPiece(inputFrame.pieceRequest);
      if (inputFrame.materialNext) this.cycleBuildMaterial();
      if (inputFrame.buildRotate && this.buildMode) {
        this.buildRot = (this.buildRot + 1) % 4;
        this.sound.play('ui', { volume: 0.6 });
      }
      if (inputFrame.dropItem) this.requestDrop();
      if (inputFrame.interact && !this.buildMode) this.tryInteract();
    }
    this.firePrev = inputFrame.fire;

    // Arena: start the next round when the match system asks for it.
    if (arena && match.arena && match.state === 'playing' && match.roundSerial !== this.arenaRoundSeen) {
      this.onArenaRoundStart();
    }

    // ------------------------------------------------ player update
    const canControl = match.state === 'playing' && p.alive;
    const usingBuild = this.buildMode && canControl && p.state === 'ground';
    const editing = Boolean(this.editActive);
    const blocked = usingBuild || editing;

    // Sprint mode: hold / toggle / always.
    let sprint = inputFrame.sprint;
    if (s.sprintMode === 'always') sprint = true;
    else if (s.sprintMode === 'toggle') {
      if (inputFrame.sprint && !this.sprintPrev) this.sprintToggle = !this.sprintToggle;
      sprint = this.sprintToggle;
    }
    this.sprintPrev = inputFrame.sprint;
    // Aim mode: hold (default) or toggle.
    let aim = inputFrame.aim;
    if (s.toggleAim) {
      if (inputFrame.aim && !this.aimPrev) this.aimToggled = !this.aimToggled;
      aim = this.aimToggled;
    }
    this.aimPrev = inputFrame.aim;

    let pFrame: InputFrame = { ...inputFrame, sprint, aim: blocked ? false : aim };
    if (blocked) {
      pFrame = { ...pFrame, fire: false, reload: false, interact: false };
    }
    if (!blocked && this.pendingUse > 0) {
      pFrame = { ...pFrame, fire: true };
      this.pendingUse -= 1;
    }
    if (!usingBuild && !editing && this.preview !== null) {
      this.preview = null;
      this.building.setGhostVisible(false);
    }
    p.update(dt, pFrame, {
      world: this.world,
      building: this.building,
      camera: this.world.camera,
      targets: this.bots.getTargets(),
      boundsHalf: arena ? ARENA.half : null,
      allowControl: canControl,
      autoGlide: s.autoOpenGlider,
    });

    // Storm hurts the player outside the safe circle (health only).
    if (match.state === 'playing' && !arena && p.alive && p.state === 'ground' && match.storm.dps > 0 && match.isInStorm(p.x, p.z)) {
      p.applyStormDamage(match.storm.dps * dt);
    }

    // ------------------------------------------------ building
    this.placeCooldown = Math.max(0, this.placeCooldown - dt);
    if (usingBuild && !editing) {
      this.building.setGhostVisible(true);
      const camDir = this.world.getCameraDir();
      const rot = ((this.buildRot % 4) + 4) % 4;
      let dx = camDir.x;
      let dz = camDir.z;
      if (rot !== 0) {
        const a = rot * (Math.PI / 2);
        const c = Math.cos(a);
        const s = Math.sin(a);
        const rx = dx * c + dz * s;
        const rz = -dx * s + dz * c;
        dx = rx;
        dz = rz;
      }
      const preview = this.building.updateGhost(this.buildPiece, this.buildMaterial, p.x, p.y, p.z, p.yaw, { x: dx, z: dz });
      this.preview = preview;
      const cost = BUILD_PIECES[this.buildPiece].cost;
      const have = p.getMaterials()[this.buildMaterial] ?? 0;
      const canAfford = have >= cost;
      if (inputFrame.fire && this.placeCooldown <= 0) {
        if (preview && preview.valid && canAfford) {
          this.placePreview(preview, cost);
        } else if (preview && preview.valid && !canAfford) {
          this.notify(`Not enough ${this.buildMaterial} — harvest more`, 'warn', 1.4);
          this.placeCooldown = 0.7;
          this.sound.play('empty');
        } else if (preview && !preview.valid && preview.reason) {
          this.placeCooldown = 0.35;
        }
      }
    } else if (this.preview) {
      this.preview = null;
    }

    // ------------------------------------------------ bots + loot + buildings
    const focus = this.computeFocus();
    this.lastFocus = focus;
    this.listenerX = focus.x;
    this.listenerY = focus.y + 1.4;
    this.listenerZ = focus.z;
    const playerTarget = p as unknown as CombatTarget & { state?: string };
    this.bots.update(dt, match.elapsed, this.playerTargetable() ? playerTarget : { ...playerTarget, alive: false }, match.storm, focus.x, focus.z, this.world.camera.quaternion);
    this.loot.update(dt, this.time, focus.x, focus.z);
    this.building.update(dt);

    // ------------------------------------------------ match rules
    const allyAlive = this.bots.allBots().some((b) => b.isAlly && b.inMatch);
    const teamAlive = p.alive || (match.mode !== 'solo' && allyAlive);
    const aliveTeams = this.bots.getAliveTeams();
    if (teamAlive && !aliveTeams.includes(0)) aliveTeams.push(0);
    match.update(dt, { aliveTeams, playerTeamAlive: teamAlive, playerAlive: p.alive });
    if ((match.state as string) === 'ended') {
      this.onMatchEnded();
      return;
    }
    if (match.state === 'ship' && match.drop.progress >= 0.96) this.dropPlayer();

    // ------------------------------------------------ world render update
    const st = match.storm;
    const inStormNow = match.state === 'playing' && match.isInStorm(focus.x, focus.z);
    this.sound.setStorm(match.state === 'playing' && st.dps > 0 ? (inStormNow ? 1 : 0.18) : 0);
    this.world.update(dt, focus, this.envForWorld());
  }

  private envForWorld(): { storm: StormVisual | null; dropShip: DropShipVisual } {
    const match = this.match;
    if (!match) return { storm: null, dropShip: { active: false, x: 0, y: 0, z: 0, yaw: 0 } };
    const st = match.storm;
    const stormOn = match.mode !== 'arena2v2' && match.state !== 'ended' && st.active && st.radius < 9000;
    const storm: StormVisual | null = stormOn
      ? {
          active: true,
          x: st.centerX,
          z: st.centerZ,
          radius: st.radius,
          nextX: st.nextCenterX,
          nextZ: st.nextCenterZ,
          nextRadius: st.nextRadius,
          shrinking: st.shrinking,
        }
      : null;
    const d = match.drop;
    let shipOn = false;
    if (match.mode !== 'arena2v2') {
      if (match.state === 'ship') shipOn = true;
      else if (match.state === 'playing') {
        shipOn = match.elapsed < d.duration && this.bots.allBots().some((b) => b.state === 'ship');
      }
    }
    const prog = clamp(match.state === 'ship' ? d.progress : match.elapsed / d.duration, 0, 1);
    const ship: DropShipVisual = {
      active: shipOn,
      x: d.startX + (d.endX - d.startX) * prog,
      y: d.altitude,
      z: d.startZ + (d.endZ - d.startZ) * prog,
      yaw: d.yaw,
    };
    return { storm, dropShip: ship };
  }

  private playerTargetable(): boolean {
    const p = this.player;
    return p.alive && p.state === 'ground';
  }

  private computeFocus(): FocusState {
    const p = this.player;
    if (p.state !== 'dead' || !this.match) {
      return {
        x: p.position.x,
        y: p.position.y,
        z: p.position.z,
        yaw: p.yaw,
        speed: p.getSpeed(),
        state: p.state,
        aiming: p.isAiming(),
        airborne: !p.isGrounded(),
      };
    }
    const ally = this.bots.allBots().find((b) => b.isAlly && b.inMatch);
    if (ally && this.match.mode !== 'solo' && ally.state === 'ground') {
      return { x: ally.x, y: ally.y, z: ally.z, yaw: ally.yaw, speed: 0, state: 'ground', aiming: false, airborne: false };
    }
    return { x: p.position.x, y: p.position.y, z: p.position.z, yaw: p.yaw, speed: 0, state: 'dead', aiming: false, airborne: false };
  }

  // ------------------------------------------------------------------ helpers
  private sfx(name: SoundName, x?: number, y?: number, z?: number): void {
    if (!this.sound.isEnabled) return;
    let vol = 1;
    if (x !== undefined && y !== undefined && z !== undefined) {
      const d = Math.hypot(x - this.listenerX, y - this.listenerY, z - this.listenerZ);
      const maxD = name === 'explosion' || name === 'rocket' || name === 'sniper' ? 120 : 68;
      if (d > maxD) return;
      vol = Math.pow(1 - d / maxD, 1.3);
      if (name === 'pickup' || name === 'chest' || name === 'build' || name === 'jump' || name === 'land') vol = Math.max(vol, 0.22);
    }
    this.sound.play(name, { volume: vol });
  }

  notify(text: string, kind: NotifyKind = 'info', duration = 2.4): void {
    if (!text) return;
    this.notification = { text, kind, until: this.clock + duration };
  }

  private dropPlayer(): void {
    const m = this.match;
    if (!m || m.state !== 'ship') return;
    const d = m.drop;
    m.onPlayerJumped();
    this.player.jumpFromShip(d.x, d.y, d.z, d.yaw);
    this.sound.play('drop');
    this.notify('Skydive! Steer to a landing spot, then open your glider.', 'info', 2.8);
    this.lastFocus = this.computeFocus();
    this.world.snapCamera(this.lastFocus);
  }

  private tryInteract(): void {
    const m = this.match;
    const p = this.player;
    if (!m || m.state !== 'playing' || !p.alive || p.state !== 'ground') return;
    const res = this.loot.interact(p.x, p.y, p.z, 0);
    if (!res) return;
    const left: ItemStack[] = [];
    for (const stack of res.items) {
      const rem = p.giveItem(stack);
      if (rem) left.push(rem);
    }
    if (left.length > 0) {
      this.loot.spawnPickups(p.x, p.y + 0.25, p.z, left, { spread: 1.5, pop: true });
      this.notify('Inventory full — some loot stays on the ground', 'warn', 1.8);
    }
  }

  private placePreview(preview: GhostPreview, cost: number): void {
    const res = this.building.placeFromPreview(preview, 0);
    if (res.ok) {
      this.player.spendMaterial(this.buildMaterial, cost);
      this.placeCooldown = 0.2;
    } else if (res.reason) {
      this.placeCooldown = 0.25;
    }
  }

  // ------------------------------------------------------------------ GameApi
  startMatch(mode: GameMode): void {
    if (!VALID_MODES.includes(mode)) mode = 'solo';
    this.sound.unlock();
    this.sound.play('ui');
    this.mode = mode;
    this.seed = ((Date.now() & 0x0fffffff) ^ Math.floor(Math.random() * 1e9)) >>> 0;
    this.save.lastMode = mode;
    persistSave(this.save);
    const match = new MatchSystem(mode, this.seed);
    this.match = match;
    this.screen = 'match';
    this.paused = false;
    this.inMatchReset();
    this.timeScale = 1;
    this.time = 0;
    this.buildMode = false;
    this.buildPiece = 'wall';
    this.buildMaterial = 'wood';
    this.buildRot = 0;
    this.preview = null;
    this.placeCooldown = 0;
    this.pendingUse = 0;
    this.editActive = null;
    this.firePrev = false;
    this.aimPrev = false;
    this.aimToggled = false;
    this.sprintPrev = false;
    this.sprintToggle = false;
    this.notification = null;
    this.arenaRoundSeen = match.roundSerial;
    this.input.enabled = true;
    this.input.releaseAll();
    this.world.setMenuMode(false);
    this.world.setQuality(this.save.settings.quality);
    this.building.clear();
    this.building.setGhostVisible(false);
    this.player.resetForMatch();

    if (mode === 'arena2v2') {
      this.building.setContext({ enabled: true, boundsHalf: ARENA.half, minY: ARENA.y - 1, maxY: ARENA.y + 30 });
      this.bots.setupArena(this.seed);
      this.loot.startMatch('arena2v2', this.seed);
      this.player.resetForArenaRound({ x: ARENA_SPAWNS.you.x, z: ARENA_SPAWNS.you.z, yaw: Math.PI / 2 });
      this.world.setStorm(null);
      this.world.setDropShip(false, 0, 0, 0, 0);
      this.world.setCameraYaw(Math.PI / 2);
      this.world.setCameraPitch(0.22);
      this.notify('Round 1 — Fight!', 'info', 2.2);
    } else {
      this.building.setContext({ enabled: true, boundsHalf: null, minY: -2, maxY: 62 });
      const drop = match.drop;
      this.bots.setupBattleRoyale(mode, this.seed, {
        startX: drop.startX,
        startZ: drop.startZ,
        endX: drop.endX,
        endZ: drop.endZ,
        duration: drop.duration,
      });
      this.loot.startMatch(mode, this.seed);
      this.player.startShip();
      this.player.setShipTransform(drop.x, drop.y, drop.z, drop.yaw);
      this.world.setCameraYaw(drop.yaw);
      this.world.setCameraPitch(0.3);
      this.notify('Jump from the airship when the drop zone opens.', 'info', 2.8);
    }
    this.lastFocus = this.computeFocus();
    this.world.snapCamera(this.lastFocus);
  }

  private inMatchReset(): void {
    /* reserved for per-match bookkeeping */
  }

  restartMatch(): void {
    this.sound.unlock();
    this.sound.play('ui');
    this.startMatch(this.mode);
  }

  toMenu(): void {
    this.input.enabled = false;
    this.input.releaseAll();
    this.input.exitLock();
    this.sound.setStorm(0);
    this.paused = false;
    this.screen = 'menu';
    this.match = null;
    this.buildMode = false;
    this.editActive = null;
    this.preview = null;
    this.notification = null;
    this.timeScale = 1;
    this.bots.clear();
    this.building.clear();
    this.building.setGhostVisible(false);
    this.loot.clear();
    this.player.resetForMatch();
    this.player.startShip();
    this.player.mesh.visible = false;
    this.world.setMenuMode(true);
    this.world.setStorm(null);
    this.world.setDropShip(false, 0, 0, 0, 0);
    this.lastFocus = null;
    this.world.snapCamera(null);
  }

  pauseMatch(): void {
    if (this.screen !== 'match' || this.paused || !this.match || this.match.state === 'ended') return;
    if (this.editActive) this.cancelEdit();
    this.paused = true;
    this.input.enabled = false;
    this.input.releaseAll();
    this.input.exitLock();
    this.sound.setStorm(0);
    this.world.update(0, this.lastFocus, this.envForWorld());
  }

  resumeMatch(): void {
    if (this.screen !== 'match' || !this.paused) return;
    this.paused = false;
    this.input.enabled = true;
    this.input.releaseAll();
    this.sound.unlock();
    this.lastNow = performance.now();
  }

  setSetting<K extends keyof GameSettings>(key: K, value: GameSettings[K]): void {
    const s = this.save.settings;
    const v = value as unknown;
    switch (key) {
      case 'quality': {
        const q = v as QualityPreset;
        if (q === 'low' || q === 'medium' || q === 'high') {
          s.quality = q;
          this.world.setQuality(q);
        }
        break;
      }
      case 'sensitivity': {
        const n = Number(v);
        if (Number.isFinite(n)) s.sensitivity = clamp(n, 0.2, 3);
        break;
      }
      case 'fov': {
        const n = Number(v);
        if (Number.isFinite(n)) {
          s.fov = clamp(Math.round(n), 70, 110);
          this.world.setFov(s.fov);
        }
        break;
      }
      case 'renderScale': {
        const n = Number(v);
        if (Number.isFinite(n)) {
          s.renderScale = Math.round(clamp(n, 0.6, 1) * 100) / 100;
          this.world.setRenderScale(s.renderScale);
        }
        break;
      }
      case 'adsSensitivity': {
        const n = Number(v);
        if (Number.isFinite(n)) s.adsSensitivity = clamp(n, 0.3, 1.5);
        break;
      }
      case 'invertY':
        s.invertY = Boolean(v);
        break;
      case 'toggleAim':
        s.toggleAim = Boolean(v);
        this.aimToggled = false;
        break;
      case 'sprintMode': {
        const m = v as GameSettings['sprintMode'];
        if (m === 'hold' || m === 'toggle' || m === 'always') {
          s.sprintMode = m;
          this.sprintToggle = false;
        }
        break;
      }
      case 'autoOpenGlider':
        s.autoOpenGlider = Boolean(v);
        break;
      case 'editOnRelease':
        s.editOnRelease = Boolean(v);
        break;
      case 'volume': {
        const n = Number(v);
        if (Number.isFinite(n)) {
          s.volume = clamp(n, 0, 1);
          this.sound.setVolume(s.volume);
        }
        break;
      }
      case 'leftHanded':
        s.leftHanded = false;
        break;
      case 'sound':
        s.sound = Boolean(v);
        this.sound.setEnabled(s.sound);
        if (s.sound) this.sound.unlock();
        break;
      case 'showFps':
        s.showFps = Boolean(v);
        break;
      default:
        break;
    }
    persistSave(this.save);
  }

  /** Remap one keybind. If the key is already used, the two actions swap keys. */
  setKeybind(action: KeybindAction, code: string): { ok: boolean; swapped?: KeybindAction } {
    if (!KEYBIND_ACTIONS.some((k) => k.id === action)) return { ok: false };
    if (!isBindableCode(code)) return { ok: false };
    const binds = this.save.settings.keybinds;
    const other = (Object.keys(binds) as KeybindAction[]).find((k) => k !== action && binds[k] === code);
    const old = binds[action];
    binds[action] = code;
    if (other) binds[other] = old;
    persistSave(this.save);
    this.input.setKeybinds(binds);
    return { ok: true, swapped: other };
  }

  resetKeybinds(): void {
    this.save.settings.keybinds = defaultKeybinds();
    this.input.setKeybinds(this.save.settings.keybinds);
    persistSave(this.save);
  }

  selectSlot(index: number): void {
    if (this.screen !== 'match' || !this.player.alive || this.paused) return;
    if (this.player.selectSlot(index)) this.sound.play('ui', { volume: 0.7 });
  }

  toggleBuild(): void {
    if (this.screen !== 'match' || this.paused || !this.match || this.match.state !== 'playing') return;
    if (!this.player.alive || this.player.state !== 'ground') return;
    this.buildMode = !this.buildMode;
    if (this.buildMode) {
      this.player.cancelReload();
      this.player.cancelUse();
    } else {
      this.preview = null;
      this.building.setGhostVisible(false);
    }
    this.sound.play('ui', { volume: 0.7 });
  }

  setBuildPiece(piece: BuildPieceType): void {
    if (!PIECES.includes(piece)) return;
    this.buildPiece = piece;
    if (!this.buildMode) {
      if (this.screen !== 'match' || this.paused || !this.match || this.match.state !== 'playing') return;
      if (!this.player.alive || this.player.state !== 'ground') return;
      this.buildMode = true;
      this.player.cancelReload();
      this.player.cancelUse();
    }
    this.buildRot = 0;
    this.sound.play('ui', { volume: 0.7 });
  }

  cycleBuildMaterial(): void {
    const i = MATERIAL_ORDER.indexOf(this.buildMaterial);
    this.buildMaterial = MATERIAL_ORDER[(i + 1) % MATERIAL_ORDER.length]!;
    this.sound.play('ui', { volume: 0.7 });
  }

  requestDrop(): void {
    const p = this.player;
    if (this.screen !== 'match' || this.paused || !this.match || this.match.state !== 'playing' || !p.alive) return;
    const st = p.dropActive();
    if (!st) return;
    this.loot.spawnPickups(p.x, p.y + 0.35, p.z, [st], { spread: 0.9, pop: true });
    this.notify(`Dropped ${describeItem(st).name}`, 'info', 1.4);
  }

  useSelected(): void {
    if (this.screen !== 'match' || this.paused) return;
    this.pendingUse = 1;
  }

  // ------------------------------------------------------------------ build editing
  /** Start editing the friendly build under the crosshair (within reach). */
  private tryStartEdit(): void {
    const m = this.match;
    const p = this.player;
    if (!m || m.state !== 'playing' || !p.alive || p.state !== 'ground') return;
    const cam = this.world.camera.position;
    const dir = this.world.getCameraDir();
    // Third-person camera sits ~5.6 m behind the player, so reach from the camera
    // must cover that gap plus a normal build ahead (~4 m) with some slack.
    const hit = this.building.raycastPiece(cam.x, cam.y, cam.z, dir.x, dir.y, dir.z, 14);
    if (!hit) {
      this.notify('Aim at one of your builds to edit it', 'info', 1.5);
      return;
    }
    if (hit.piece.teamId !== 0) {
      this.notify('You can only edit your own builds', 'warn', 1.5);
      return;
    }
    this.buildMode = false;
    this.preview = null;
    this.building.setGhostVisible(false);
    p.cancelReload();
    p.cancelUse();
    this.editActive = { id: hit.piece.id, startRot: hit.piece.rot, rot: hit.piece.rot };
    this.sound.play('ui');
    const b = this.save.settings.keybinds;
    this.notify(
      this.save.settings.editOnRelease
        ? `Editing — ${keyLabel(b.rotate)} rotates • release ${keyLabel(b.edit)} confirms • ${keyLabel(b.pause)} cancels`
        : `Editing — ${keyLabel(b.rotate)} rotates • LMB confirms • ${keyLabel(b.pause)} cancels`,
      'info',
      2.6,
    );
  }

  private rotateEdit(): void {
    if (!this.editActive) return;
    const res = this.building.rotatePiece(this.editActive.id, 0);
    if (res.ok && res.piece) {
      this.editActive.rot = res.piece.rot;
      this.sound.play('ui', { volume: 0.7 });
    } else {
      this.notify(res.reason === 'Occupied' ? 'Blocked — no room to rotate' : res.reason ?? 'Cannot rotate', 'warn', 1.2);
    }
  }

  private confirmEdit(): void {
    if (!this.editActive) return;
    const ed = this.editActive;
    this.editActive = null;
    if (ed.rot !== ed.startRot) this.notify('Build edited', 'good', 1.1);
    this.sound.play('ui', { volume: 0.7 });
  }

  private cancelEdit(): void {
    if (!this.editActive) return;
    const ed = this.editActive;
    this.editActive = null;
    if (ed.rot !== ed.startRot) {
      this.building.setPieceRotation(ed.id, 0, ed.startRot);
    }
    this.notify('Edit cancelled', 'info', 1.0);
    this.sound.play('ui', { volume: 0.6 });
  }

  // ------------------------------------------------------------------ hooks
  private onBotDeath(bot: Bot, info: HitInfo | null, killerName: string, killerIsPlayer: boolean): void {
    const m = this.match;
    if (!m) return;
    this.loot.spawnDeathDrop(bot.x, bot.y + 0.4, bot.z, bot.teamId, 2);
    const weaponName = !info || info.kind === 'storm' ? 'Storm' : WEAPON_MAP[info.weaponId]?.name ?? 'Rifle';
    m.registerKill(killerName, bot.name, weaponName, killerIsPlayer || info?.fromTeam === 0 || bot.isAlly);
    if (killerIsPlayer) {
      m.addPlayerKill();
      this.notify(`Eliminated ${bot.name}`, 'good', 1.6);
      this.sound.play('elim');
    } else if (bot.isAlly) {
      this.notify(`Echo was eliminated by ${killerName}`, 'bad', 2.2);
    }
  }

  private onPlayerDeath(info: HitInfo | null): void {
    const m = this.match;
    if (!m) return;
    if (this.editActive) this.cancelEdit();
    this.buildMode = false;
    this.preview = null;
    this.building.setGhostVisible(false);
    let killer = 'Rival';
    let weaponName = 'Rifle';
    if (info) {
      if (info.kind === 'storm' || info.fromTeam < 0) {
        killer = 'Storm';
        weaponName = 'Storm';
      } else if (info.fromTeam === 0) {
        killer = 'Ally';
      } else {
        const b = this.bots.findByTeam(info.fromTeam);
        killer = b ? b.name : 'Rival';
        weaponName = WEAPON_MAP[info.weaponId]?.name ?? 'Rifle';
      }
    }
    m.registerKill(killer, 'You', weaponName, true);
    const allyAlive = this.bots.allBots().some((b) => b.isAlly && b.inMatch);
    if (m.mode !== 'solo' && allyAlive && m.state === 'playing') {
      this.notify(`You were eliminated by ${killer} — spectating Echo`, 'bad', 2.8);
    } else {
      this.notify(`You were eliminated by ${killer}`, 'bad', 1.8);
    }
  }

  private onMatchEnded(): void {
    const m = this.match;
    if (!m || m.state !== 'ended' || this.screen !== 'match') return;
    const res = m.result;
    if (!res) return;
    this.screen = 'results';
    this.paused = false;
    this.buildMode = false;
    this.editActive = null;
    this.preview = null;
    this.building.setGhostVisible(false);
    this.input.enabled = false;
    this.input.releaseAll();
    this.input.exitLock();
    this.sound.setStorm(0);
    this.sound.play(res.won ? 'win' : 'lose');
    this.notification = null;
    this.timeScale = 1;
    this.save.stats.matches += 1;
    if (res.won) this.save.stats.wins += 1;
    this.save.stats.kills += res.kills;
    this.save.stats.damage += res.damage;
    if (res.mode !== 'arena2v2') {
      const best = this.save.stats.bestPlacement;
      this.save.stats.bestPlacement = best > 0 ? Math.min(best, res.placement) : res.placement;
    }
    persistSave(this.save);
    this.lastFocus = this.computeFocus();
  }

  private onArenaRoundStart(): void {
    const m = this.match;
    const a = m?.arena;
    if (!m || !a) return;
    this.arenaRoundSeen = m.roundSerial;
    this.building.clear();
    this.loot.clear();
    this.buildMode = false;
    this.preview = null;
    this.building.setGhostVisible(false);
    this.player.cancelReload();
    this.player.cancelUse();
    this.player.resetForArenaRound({ x: ARENA_SPAWNS.you.x, z: ARENA_SPAWNS.you.z, yaw: Math.PI / 2 });
    this.bots.resetArenaRound(m.seed, a.round);
    this.world.setCameraYaw(Math.PI / 2);
    this.world.setCameraPitch(0.22);
    this.lastFocus = this.computeFocus();
    this.world.snapCamera(this.lastFocus);
    this.notify(`Round ${a.round} — Fight!`, 'info', 2.2);
    this.sound.play('ui');
  }

  // ------------------------------------------------------------------ HUD
  private buildMatchHud(mode: GameMode, screen: Screen, inStorm: boolean): MatchHud {
    const m = this.match;
    const p = this.player;
    const arena = m?.arena ?? null;
    let state: MatchHud['state'] = 'deploy';
    if (screen === 'results') state = 'ended';
    else if (m) state = m.state === 'ship' ? 'ship' : m.state === 'playing' ? 'playing' : 'ended';

    let playersAlive = 0;
    let teamsAlive = 0;
    let allyAlive = false;
    if (m && screen !== 'menu') {
      allyAlive = this.bots.allBots().some((b) => b.isAlly && b.inMatch);
      const teamAlive = p.alive || (m.mode !== 'solo' && allyAlive);
      const teams = this.bots.getAliveTeams();
      if (teamAlive && !teams.includes(0)) teams.push(0);
      teamsAlive = teams.length;
      playersAlive = (p.alive ? 1 : 0) + this.bots.getAlivePlayers();
    }
    const d = m?.drop;
    const st = m?.storm;
    const storm: StormHud = {
      phase: st?.phase ?? 0,
      totalPhases: st?.totalPhases ?? 0,
      label: st?.label ?? 'Storm',
      centerX: st?.centerX ?? 0,
      centerZ: st?.centerZ ?? 0,
      radius: st?.radius ?? 340,
      nextCenterX: st?.nextCenterX ?? 0,
      nextCenterZ: st?.nextCenterZ ?? 0,
      nextRadius: st?.nextRadius ?? 340,
      timeToShrink: st?.timeToShrink ?? 0,
      shrinking: st?.shrinking ?? false,
      damagePerSecond: st?.dps ?? 0,
      inStorm,
    };
    return {
      state,
      mode,
      elapsed: m?.elapsed ?? 0,
      teamsAlive,
      playersAlive,
      totalPlayers: MODES[mode].totalPlayers,
      kills: m?.kills ?? 0,
      teamKills: m?.teamKills ?? 0,
      placement: m?.result?.placement ?? 0,
      drop: {
        active: m?.state === 'ship',
        progress: d?.progress ?? 0,
        canJump: d?.canJump ?? false,
        elapsed: d?.elapsed ?? 0,
        duration: d?.duration ?? 24,
        hint: '',
      },
      storm,
      arena: arena
        ? {
            round: arena.round,
            scoreYou: arena.scoreYou,
            scoreThem: arena.scoreThem,
            roundsToWin: arena.roundsToWin,
            roundState: arena.roundState,
            respawnIn: arena.roundState === 'between' ? Math.max(0, arena.timer) : 0,
            banner: arena.banner,
          }
        : null,
      killFeed: m ? m.killFeed : [],
      result: m?.result ?? null,
      spectating: screen === 'match' && !p.alive && !!m && m.state === 'playing' && m.mode !== 'solo' && allyAlive,
    };
  }

  getHud(): HudSnapshot {
    const p = this.player;
    const m = this.match;
    const screen = this.screen;
    const inMatch = screen === 'match';
    const mode = m ? m.mode : this.mode;
    const weapon = p.getHudWeapon();
    const slots = p.getHudSlots();
    const wdef = WEAPON_MAP[weapon.id];
    const aiming = p.isAiming();
    const playing = inMatch && !!m && m.state === 'playing';
    const inStorm = playing && m ? m.isInStorm(p.x, p.z) : false;
    const spread = weapon.isPickaxe || !wdef ? 0.4 : wdef.spread * (aiming ? wdef.adsSpreadMult : 1) + (p.getSpeed() > 0.6 ? 0.8 : 0);
    const notification = this.notification && this.clock < this.notification.until ? this.notification : null;
    const onGround = p.alive && p.state === 'ground';
    const kb = this.save.settings.keybinds;
    let prompt = '';
    if (playing && !this.paused && onGround) {
      if (this.editActive) {
        prompt = `EDITING — ${keyLabel(kb.rotate)} rotates • ${
          this.save.settings.editOnRelease ? `release ${keyLabel(kb.edit)} confirms` : 'LMB confirms'
        } • ${keyLabel(kb.pause)} cancels`;
      } else if (!this.buildMode) {
        const t = this.loot.getPrompt(p.x, p.y, p.z, 0);
        if (t) prompt = `${keyLabel(kb.interact)} — ${t}`;
      }
    }
    const buildModeNow = Boolean(playing && onGround && this.buildMode && !this.editActive);
    const cost = BUILD_PIECES[this.buildPiece].cost;
    const affordable = (p.getMaterials()[this.buildMaterial] ?? 0) >= cost;
    const isBuilding = Boolean(buildModeNow && this.preview && this.preview.valid && affordable);
    const stats = this.world.getStats();
    const movement: HudSnapshot['movement'] = p.state === 'dead' ? 'ground' : p.state;
    return {
      screen,
      paused: this.paused,
      inMatch,
      health: p.health,
      maxHealth: 100,
      shield: p.shield,
      maxShield: 100,
      alive: p.alive,
      materials: p.getMaterials(),
      weapon,
      slots,
      activeSlot: p.getActiveSlot(),
      buildMode: buildModeNow,
      buildPiece: this.buildPiece,
      buildMaterial: this.buildMaterial,
      isBuilding,
      playerX: p.position.x,
      playerY: p.position.y,
      playerZ: p.position.z,
      playerYaw: p.yaw,
      cameraYaw: this.world.getCameraYaw(),
      prompt,
      notification,
      crosshairSpread: clamp(spread, 0, 3),
      aiming,
      inStorm,
      stormTick: 0,
      match: this.buildMatchHud(mode, screen, inStorm),
      perf: {
        fps: this.fps,
        ms: Math.round(this.msAvg * 10) / 10,
        draws: stats.calls,
        tris: stats.triangles,
        bots: this.bots.getAlivePlayers(),
      },
      quality: this.save.settings.quality,
      settings: { ...this.save.settings },
      leftHanded: this.save.settings.leftHanded,
      hudHidden: false,
      movement,
      touchMode: this.input.touchMode,
    };
  }

  /** Extra (non-contract) helpers for the UI. */
  getStats(): SaveData['stats'] {
    return this.save.stats;
  }

  getMapAllies(): Array<{ x: number; z: number }> {
    if (!this.match || this.screen !== 'match') return [];
    return this.bots
      .allBots()
      .filter((b) => b.isAlly && b.inMatch && b.state === 'ground')
      .map((b) => ({ x: b.x, z: b.z }));
  }

  // ------------------------------------------------------------------ debug bus
  private setBuildMaterialDebug(m: string): void {
    if ((MATERIAL_ORDER as string[]).includes(m)) this.buildMaterial = m as MaterialType;
  }

  private giveDebug(kind: string, rest: string[]): string {
    const p = this.player;
    const low = (s: string | undefined): string => (s ?? '').toLowerCase();
    const count = (s: string | undefined, def = 1): number => {
      const n = Number(s);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : def;
    };
    if (kind === 'all' || kind === 'kit') {
      p.giveItem({ kind: 'weapon', weaponId: 'rifle', rarity: 'rare' });
      p.giveItem({ kind: 'weapon', weaponId: 'shotgun', rarity: 'uncommon' });
      if (kind === 'all') {
        p.giveItem({ kind: 'weapon', weaponId: 'rpg', rarity: 'epic' });
        p.giveItem({ kind: 'weapon', weaponId: 'sniper', rarity: 'rare' });
      }
      for (const ammo of ['light', 'medium', 'heavy', 'shells', 'rockets'] as const) p.giveItem({ kind: 'ammo', ammoType: ammo, count: 120 });
      p.giveItem({ kind: 'consumable', item: 'mini_shield', count: 3 });
      p.giveItem({ kind: 'consumable', item: 'medkit', count: 2 });
      p.addMaterials('wood', 300);
      p.addMaterials('brick', 200);
      p.addMaterials('metal', 120);
      return 'given kit';
    }
    if (kind === 'weapon') {
      const id = low(rest[0]);
      const def = WEAPON_MAP[id];
      if (!def || id === 'pickaxe') return `unknown weapon: ${id}`;
      const rarity = low(rest[1]) as Rarity;
      const r: Rarity = (RARITY_ORDER as string[]).includes(rarity) ? rarity : 'common';
      const rem = p.giveItem({ kind: 'weapon', weaponId: id, rarity: r });
      return rem ? 'inventory full' : `gave ${id} (${r})`;
    }
    if (kind === 'ammo') {
      const type = low(rest[0]) as 'light' | 'medium' | 'heavy' | 'shells' | 'rockets';
      if (!['light', 'medium', 'heavy', 'shells', 'rockets'].includes(type)) return `unknown ammo: ${type}`;
      p.giveItem({ kind: 'ammo', ammoType: type, count: count(rest[1], 60) });
      return `gave ${type} ammo`;
    }
    if (kind === 'consumable' || kind === 'item') {
      const id = low(rest[0]);
      const ids = ['bandage', 'medkit', 'mini_shield', 'shield_potion'] as const;
      if (!(ids as readonly string[]).includes(id)) return `unknown consumable: ${id}`;
      const rem = p.giveItem({ kind: 'consumable', item: id as (typeof ids)[number], count: count(rest[1], 1) });
      return rem ? 'inventory full' : `gave ${id}`;
    }
    if (kind === 'mats' || kind === 'materials') {
      const n = count(rest[0], 100);
      for (const mat of MATERIAL_ORDER) p.addMaterials(mat, n);
      return `gave ${n} of each material`;
    }
    return 'usage: give all|kit|weapon <id> [rarity]|ammo <type> [n]|consumable <id> [n]|mats [n]';
  }

  private killDebug(which: string): string {
    const p = this.player;
    const info = (): { damage: number; fromPlayer: boolean; fromTeam: number; weaponId: string; kind: 'bullet' } => ({
      damage: 99999,
      fromPlayer: true,
      fromTeam: 0,
      weaponId: 'debug',
      kind: 'bullet',
    });
    const targets = this.bots.allBots().filter((b) => !b.isAlly && b.alive);
    if (targets.length === 0) return 'no grounded enemy bots';
    if (which === 'all' || which === 'enemies') {
      let n = 0;
      for (const b of targets) {
        if (b.alive) {
          b.takeHit(99999, info());
          n += 1;
        }
      }
      return `killed ${n}`;
    }
    targets.sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z));
    const t = targets[0]!;
    t.takeHit(99999, info());
    return `killed ${t.name}`;
  }

  private debugState(): string {
    const m = this.match;
    const p = this.player;
    const st = m?.storm;
    const out = {
      screen: this.screen,
      paused: this.paused,
      mode: this.mode,
      match: m
        ? {
            state: m.state,
            elapsed: +m.elapsed.toFixed(2),
            jumped: m.playerJumped,
            kills: m.kills,
            teamKills: m.teamKills,
            drop: { progress: +m.drop.progress.toFixed(3), canJump: m.drop.canJump, active: m.drop.active },
            storm: st
              ? {
                  active: st.active,
                  phase: st.phase,
                  radius: +st.radius.toFixed(1),
                  center: [+st.centerX.toFixed(1), +st.centerZ.toFixed(1)],
                  timeToShrink: +st.timeToShrink.toFixed(1),
                  shrinking: st.shrinking,
                  dps: st.dps,
                }
              : null,
            arena: m.arena,
            result: m.result,
          }
        : null,
      player: {
        x: +p.x.toFixed(2),
        y: +p.y.toFixed(2),
        z: +p.z.toFixed(2),
        state: p.state,
        alive: p.alive,
        hp: +p.health.toFixed(1),
        shield: +p.shield.toFixed(1),
        yaw: +p.yaw.toFixed(2),
        camYaw: +this.world.getCameraYaw().toFixed(2),
        slot: p.getActiveSlot(),
        mats: p.getMaterials(),
        prompt: this.loot.getPrompt(p.x, p.y, p.z, 0),
        inStorm: m ? m.isInStorm(p.x, p.z) : false,
      },
      bots: {
        alive: this.bots.getAlivePlayers(),
        teams: this.bots.getAliveTeams().length,
        ally: this.bots.allBots().some((b) => b.isAlly && b.inMatch),
        grounded: this.bots.allBots().filter((b) => b.alive).length,
      },
      build: {
        mode: this.buildMode,
        piece: this.buildPiece,
        material: this.buildMaterial,
        rot: this.buildRot,
        previewValid: this.preview?.valid ?? false,
        previewReason: this.preview?.reason ?? '',
        pieces: this.building.count(),
      },
      edit: this.editActive,
      settings: {
        quality: this.save.settings.quality,
        fov: this.save.settings.fov,
        renderScale: this.save.settings.renderScale,
        adsSensitivity: this.save.settings.adsSensitivity,
        invertY: this.save.settings.invertY,
        toggleAim: this.save.settings.toggleAim,
        sprintMode: this.save.settings.sprintMode,
        autoOpenGlider: this.save.settings.autoOpenGlider,
        editOnRelease: this.save.settings.editOnRelease,
        keybinds: this.save.settings.keybinds,
      },
      locked: this.input.isLocked,
      fps: this.fps,
    };
    return JSON.stringify(out);
  }

  exec(command: string): string {
    const parts = String(command ?? '').trim().split(/\s+/);
    const cmd = (parts[0] ?? '').toLowerCase();
    const arg = (i: number, def = ''): string => (parts[i] ?? def).toLowerCase();
    const num = (i: number, def = 0): number => {
      const n = Number(parts[i]);
      return Number.isFinite(n) ? n : def;
    };
    switch (cmd) {
      case 'start': {
        let mode = arg(1, 'solo');
        if (mode === 'arena') mode = 'arena2v2';
        if (!VALID_MODES.includes(mode as GameMode)) return `unknown mode: ${mode}`;
        this.startMatch(mode as GameMode);
        return `started ${mode}`;
      }
      case 'menu':
        this.toMenu();
        return 'menu';
      case 'pause':
        this.pauseMatch();
        return 'paused';
      case 'resume':
        this.resumeMatch();
        return 'resumed';
      case 'restart':
        this.restartMatch();
        return 'restarted';
      case 'drop':
        if (this.match?.state === 'ship') {
          this.dropPlayer();
          return 'dropped';
        }
        return 'not on ship';
      case 'jump':
        this.input.queueJump();
        return 'jump queued';
      case 'pos': {
        const x = num(1, 0);
        const z = num(2, 0);
        if (this.match && this.match.state === 'ship') this.match.onPlayerJumped();
        if (this.match && this.match.state === 'playing' && this.player.state === 'ship') this.player.jumpFromShip(x, 95, z, 0);
        this.player.spawnGround(x, this.world.heightAt(x, z), z, this.player.yaw, true);
        this.lastFocus = this.computeFocus();
        this.world.snapCamera(this.lastFocus);
        return `pos ${x.toFixed(1)} ${z.toFixed(1)} y=${this.world.heightAt(x, z).toFixed(2)}`;
      }
      case 'give':
        return this.giveDebug(arg(1), parts.slice(2));
      case 'hurt': {
        const n = num(1, 20);
        this.player.takeHit(n, { damage: n, fromPlayer: false, fromTeam: -1, weaponId: 'storm', kind: 'storm' });
        return `health ${this.player.health}`;
      }
      case 'heal':
        this.player.health = 100;
        this.player.shield = 100;
        return 'healed';
      case 'kill':
        return this.killDebug(arg(1, 'nearest'));
      case 'win': {
        if (!this.match) return 'no match';
        const r = this.match.forceEnd(true);
        if (this.screen === 'match') this.onMatchEnded();
        return `result ${r.headline}: ${r.subline}`;
      }
      case 'lose': {
        if (!this.match) return 'no match';
        const r = this.match.forceEnd(false);
        if (this.screen === 'match') this.onMatchEnded();
        return `result ${r.headline}: ${r.subline}`;
      }
      case 'storm':
        if (!this.match) return 'no match';
        this.match.skipPhase();
        return `storm phase ${this.match.storm.phase} radius ${this.match.storm.radius.toFixed(0)} shrinking=${this.match.storm.shrinking}`;
      case 'build': {
        const piece = arg(1, 'wall');
        if (!(PIECES as string[]).includes(piece)) return 'usage: build wall|floor|ramp|roof [wood|brick|metal]';
        if (parts[2]) this.setBuildMaterialDebug(arg(2));
        this.setBuildPiece(piece as BuildPieceType);
        return `build ${piece} ${this.buildMaterial} mode=${this.buildMode}`;
      }
      case 'place': {
        const piece = arg(1, this.buildPiece);
        if (parts[2]) this.setBuildMaterialDebug(arg(2));
        if (!(PIECES as string[]).includes(piece)) return 'usage: place wall|floor|ramp|roof [wood|brick|metal]';
        if (!this.match || this.match.state !== 'playing' || !this.player.alive) return 'not in a live match';
        const type = piece as BuildPieceType;
        const mat = this.buildMaterial;
        const cost = BUILD_PIECES[type].cost;
        if ((this.player.getMaterials()[mat] ?? 0) < cost) return `not enough ${mat}`;
        const camDir = this.world.getCameraDir();
        const res = this.building.place(type, mat, this.player.x, this.player.y, this.player.z, this.player.yaw, 0, { x: camDir.x, z: camDir.z });
        if (!res.ok) return `place failed: ${res.reason ?? 'unknown'}`;
        this.player.spendMaterial(mat, cost);
        return `placed ${type} ${mat} id=${res.piece?.id ?? '?'} rot=${res.piece?.rot ?? '?'}`;
      }
      case 'material':
        this.setBuildMaterialDebug(arg(1, 'wood'));
        return `material ${this.buildMaterial}`;
      case 'timescale':
        this.timeScale = clamp(num(1, 1), 0.1, 20);
        return `timescale ${this.timeScale}`;
      case 'quality':
        this.setSetting('quality', arg(1, 'medium') as QualityPreset);
        return `quality ${this.save.settings.quality}`;
      case 'set': {
        const key = parts[1] ?? '';
        const val = parts[2] ?? '';
        const n = Number(val);
        const b = val === 'true' || val === '1' || val === 'on';
        if (key === 'sensitivity' || key === 'fov' || key === 'renderScale' || key === 'adsSensitivity' || key === 'volume') {
          this.setSetting(key, n as never);
        } else if (key === 'quality' || key === 'sprintMode') {
          this.setSetting(key, val as never);
        } else if (key === 'invertY' || key === 'toggleAim' || key === 'autoOpenGlider' || key === 'editOnRelease' || key === 'showFps' || key === 'sound') {
          this.setSetting(key, b as never);
        } else {
          return `unknown setting: ${key}`;
        }
        return `set ${key}`;
      }
      case 'bind': {
        const action = arg(1) as KeybindAction;
        const code = parts[2] ?? '';
        const res = this.setKeybind(action, code);
        return res.ok ? `bound ${action} -> ${code}${res.swapped ? ` (swapped ${res.swapped})` : ''}` : `bind failed for ${action} ${code}`;
      }
      case 'resetbinds':
        this.resetKeybinds();
        return 'keybinds reset';
      case 'resetdata': {
        this.save = createDefaultSave();
        persistSave(this.save);
        this.mode = 'solo';
        const ns = this.save.settings;
        this.world.setQuality(ns.quality);
        this.world.setRenderScale(ns.renderScale);
        this.world.setFov(ns.fov);
        this.sound.setEnabled(ns.sound);
        this.sound.setVolume(ns.volume);
        this.input.setKeybinds(ns.keybinds);
        return 'saved data reset';
      }
      case 'aim': {
        this.world.setCameraYaw(num(1, this.world.getCameraYaw()));
        this.world.setCameraPitch(num(2, this.world.getCameraPitch()));
        this.world.snapCamera(this.lastFocus);
        return `aim yaw=${this.world.getCameraYaw().toFixed(2)} pitch=${this.world.getCameraPitch().toFixed(2)}`;
      }
      case 'tick': {
        // Deterministic stepping for tests on throttled browsers.
        const n = clamp(Math.round(num(1, 1)), 1, 1200);
        const dt = clamp(num(2, 0.016), 0.001, 0.05);
        let ran = 0;
        for (let i = 0; i < n; i += 1) {
          if (this.paused) {
            const f = this.input.poll();
            if (f.pause) this.resumeMatch();
            break;
          }
          if (this.screen !== 'match' || !this.match) break;
          if (this.match.state === 'ended') {
            this.onMatchEnded();
            break;
          }
          this.step(dt * this.timeScale, dt);
          this.clock += dt;
          ran += 1;
          if (this.screen !== 'match' || this.paused) break;
        }
        this.ui.update(this.getHud());
        return `ticked ${ran}`;
      }
      case 'confirm': {
        const had = Boolean(this.editActive);
        this.confirmEdit();
        return had && !this.editActive ? 'edit confirmed' : 'not editing';
      }
      case 'noop':
        return 'ok';
      case 'state':
        return this.debugState();
      default:
        return `unknown command: ${cmd}`;
    }
  }

  /**
   * Pre-builds every model, piece, loot item and bot, then compiles shaders.
   * Called behind the loading screen so the first match starts without hitches.
   */
  async warmup(onProgress?: (progress: number, label: string) => void): Promise<void> {
    const yieldUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    const report = (p: number, label: string): void => onProgress?.(p, label);

    report(0.04, 'Preparing building pieces');
    await yieldUi();
    const pieces: BuildPieceType[] = ['wall', 'floor', 'ramp', 'roof'];
    const mats: MaterialType[] = ['wood', 'brick', 'metal'];
    let slot = 0;
    for (const mat of mats) {
      for (const piece of pieces) {
        this.building.place(piece, mat, -30 + slot * 5, 12, 26, 0, 99, { x: 0, z: 1 });
        slot += 1;
      }
    }

    report(0.18, 'Preparing weapons');
    await yieldUi();
    const p = this.player;
    const weaponIds = ['pistol', 'smg', 'rifle', 'scoped', 'shotgun', 'sniper', 'rpg'];
    p.resetForMatch();
    for (const id of weaponIds) p.giveItem({ kind: 'weapon', weaponId: id, rarity: 'rare' });
    for (let i = 0; i < 4; i += 1) p.selectSlot(i);
    p.resetForMatch();
    for (let i = 3; i < weaponIds.length; i += 1) p.giveItem({ kind: 'weapon', weaponId: weaponIds[i]!, rarity: 'rare' });
    for (let i = 0; i < 4; i += 1) p.selectSlot(i);
    p.resetForMatch();

    report(0.36, 'Preparing characters & bots');
    await yieldUi();
    this.bots.setupBattleRoyale('duo', 20261226, { startX: -240, startZ: -60, endX: 240, endZ: 60, duration: 24 });
    for (const b of this.bots.allBots()) b.mesh.visible = true;

    report(0.55, 'Preparing loot & chests');
    await yieldUi();
    this.loot.startMatch('solo', 20261226);
    this.loot.spawnDeathDrop(0, 12, 26, 77, 2);

    report(0.72, 'Compiling shaders');
    await yieldUi();
    const gy = this.world.heightAt(0, 0);
    const focus: FocusState = { x: 0, y: gy, z: 0, yaw: 0.6, speed: 0, state: 'ground', aiming: false, airborne: false };
    const storm: StormVisual = { active: true, x: 0, z: 0, radius: 110, nextX: 0, nextZ: 20, nextRadius: 60, shrinking: false };
    const ship: DropShipVisual = { active: true, x: 18, y: 58, z: -40, yaw: 1.2 };
    this.world.setMenuMode(false);
    this.world.update(0.016, focus, { storm, dropShip: ship });
    try {
      this.world.renderer.compile(this.world.scene, this.world.camera);
    } catch {
      /* shader pre-compile is best-effort */
    }

    report(0.9, 'Finalizing the island');
    await yieldUi();
    this.world.update(0.016, focus, { storm, dropShip: ship });
    this.bots.clear();
    this.loot.clear();
    this.building.clear();
    this.building.setGhostVisible(false);
    this.world.setStorm(null);
    this.world.setDropShip(false, 0, 0, 0, 0);
    this.player.resetForMatch();
    this.player.mesh.visible = false;
    this.toMenu();
    report(1, 'Ready');
    await yieldUi();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ui.dispose();
    this.input.dispose();
    this.bots.dispose();
    this.loot.dispose();
    this.building.dispose();
    this.player.dispose();
    this.sound.dispose();
    this.world.dispose();
  }
}
