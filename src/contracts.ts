/**
 * Dropfall - shared contracts between the engine, game systems and UI.
 * Everything here is original work for Dropfall. No third-party game IP.
 */

export type GameMode = 'solo' | 'duo' | 'arena2v2';
export type QualityPreset = 'low' | 'medium' | 'high';
export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
export type AmmoType = 'light' | 'medium' | 'heavy' | 'shells' | 'rockets';
export type MaterialType = 'wood' | 'brick' | 'metal';
export type BuildPieceType = 'wall' | 'floor' | 'ramp' | 'roof';
export type ConsumableId = 'bandage' | 'medkit' | 'mini_shield' | 'shield_potion';
export type NotifyKind = 'info' | 'good' | 'bad' | 'warn';
export type WeaponCategory = 'harvest' | 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper' | 'explosive';
export type WeaponSound = 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper' | 'rocket' | 'swing';

export type SoundName =
  | 'ui' | 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper' | 'rocket' | 'explosion'
  | 'swing' | 'reload' | 'hit' | 'hitmarker' | 'elim' | 'hurt' | 'harvest' | 'build'
  | 'build_break' | 'chest' | 'pickup' | 'jump' | 'land' | 'drop' | 'glide' | 'storm'
  | 'win' | 'lose' | 'heal' | 'shield' | 'empty';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Vec2 {
  x: number;
  z: number;
}

// ----------------------------------------------------------------- weapons

export interface WeaponDef {
  id: string;
  name: string;
  category: WeaponCategory;
  /** Fixed rarity for pickaxe / unranked items; weapons in loot lists carry a rarity. */
  rarity: Rarity;
  color: string;
  ammoType: AmmoType | null;
  damage: number;
  headshotMult: number;
  /** Shots per second. */
  fireRate: number;
  magazine: number;
  reloadTime: number;
  /** Base spread in degrees. */
  spread: number;
  /** Spread multiplier while aiming. */
  adsSpreadMult: number;
  range: number;
  pellets: number;
  automatic: boolean;
  /** Damage per pickaxe/harvest hit to structures and resource nodes. */
  buildDamage: number;
  /** Hitscan for guns; rocket for the launcher. */
  projectile: 'hitscan' | 'rocket';
  explosionRadius: number;
  explosionDamage: number;
  sound: WeaponSound;
  desc: string;
}

export interface ConsumableDef {
  id: ConsumableId;
  name: string;
  desc: string;
  /** Health or shield restored. */
  amount: number;
  /** Time to use in seconds. */
  useTime: number;
  kind: 'health' | 'shield';
  max: number;
}

export type ItemStack =
  | { kind: 'weapon'; weaponId: string; rarity: Rarity }
  | { kind: 'ammo'; ammoType: AmmoType; count: number }
  | { kind: 'consumable'; item: ConsumableId; count: number }
  | { kind: 'materials'; material: MaterialType; count: number };

export interface BuildPieceStats {
  type: BuildPieceType;
  name: string;
  /** Base hit points at common rarity; multiplied by material health multiplier. */
  baseHp: number;
  cost: number;
  desc: string;
}

// ------------------------------------------------------------ combat types

export interface HitInfo {
  damage: number;
  fromPlayer: boolean;
  fromTeam: number;
  weaponId: string;
  kind: 'bullet' | 'melee' | 'explosion' | 'pickaxe' | 'storm';
  dirX?: number;
  dirZ?: number;
  sourceX?: number;
  sourceZ?: number;
}

export interface CombatTarget {
  id: string;
  name: string;
  teamId: number;
  isPlayer: boolean;
  isAlly: boolean;
  alive: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  getTargetPoint(): Vec3;
  takeHit(damage: number, info: HitInfo): void;
}

export type WorldHitKind = 'none' | 'terrain' | 'water' | 'poi_building' | 'piece' | 'resource';

export interface WorldRayHit {
  kind: WorldHitKind;
  dist: number;
  x: number;
  y: number;
  z: number;
  pieceId?: string;
  resourceId?: string;
  resourceKind?: MaterialType;
  buildingId?: string;
}

export interface HarvestResult {
  material: MaterialType;
  amount: number;
  destroyed: boolean;
}

// ------------------------------------------------------------------ input

export interface InputFrame {
  moveX: number;
  moveZ: number;
  lookX: number;
  lookY: number;
  fire: boolean;
  aim: boolean;
  jump: boolean;
  sprint: boolean;
  interact: boolean;
  reload: boolean;
  pause: boolean;
  toggleBuild: boolean;
  buildRotate: boolean;
  dropItem: boolean;
  materialNext: boolean;
  /** Edge: selected hotbar index (0-4) or 5 for the pickaxe; null when none. */
  slotIndex: number | null;
  /** Edge: requested build piece; null when none. */
  pieceRequest: BuildPieceType | null;
  /** Edge: edit key pressed (rotate the friendly build under the crosshair). */
  edit?: boolean;
  /** True while the edit key is held (used for Edit on Release). */
  editHeld?: boolean;
}

// ------------------------------------------------------------------ HUD

export interface HudWeapon {
  id: string;
  name: string;
  category: WeaponCategory;
  rarity: Rarity | null;
  color: string;
  ammo: number;
  magazine: number;
  reserve: number;
  /** 0 when not reloading, otherwise 0..1 progress. */
  reloading: number;
  isPickaxe: boolean;
  automatic: boolean;
}

export interface HudSlot {
  kind: 'weapon' | 'consumable' | 'empty';
  label: string;
  rarity: Rarity | null;
  color: string;
  count: number;
  active: boolean;
  weaponId?: string;
  item?: ConsumableId;
}

export interface KillFeedEntry {
  id: number;
  killer: string;
  victim: string;
  weapon: string;
  playerInvolved: boolean;
  at: number;
}

export interface DropHud {
  active: boolean;
  /** 0..1 progress along the flight path. */
  progress: number;
  canJump: boolean;
  elapsed: number;
  duration: number;
  hint: string;
}

export interface StormHud {
  phase: number;
  totalPhases: number;
  label: string;
  centerX: number;
  centerZ: number;
  radius: number;
  nextCenterX: number;
  nextCenterZ: number;
  nextRadius: number;
  /** Seconds until the next shrink; 0 while shrinking. */
  timeToShrink: number;
  shrinking: boolean;
  damagePerSecond: number;
  inStorm: boolean;
}

export interface ArenaHud {
  round: number;
  scoreYou: number;
  scoreThem: number;
  roundsToWin: number;
  roundState: 'live' | 'between' | 'ended';
  respawnIn: number;
  banner: string;
}

export interface MatchResult {
  won: boolean;
  placement: number;
  totalTeams: number;
  kills: number;
  damage: number;
  timeSurvived: number;
  mode: GameMode;
  headline: string;
  subline: string;
}

export interface MatchHud {
  state: 'deploy' | 'ship' | 'playing' | 'ended';
  mode: GameMode;
  elapsed: number;
  teamsAlive: number;
  playersAlive: number;
  totalPlayers: number;
  kills: number;
  teamKills: number;
  placement: number;
  drop: DropHud;
  storm: StormHud;
  arena: ArenaHud | null;
  killFeed: KillFeedEntry[];
  result: MatchResult | null;
  spectating: boolean;
}

export interface HudPerf {
  fps: number;
  ms: number;
  draws: number;
  tris: number;
  bots: number;
}

export interface HudNotification {
  text: string;
  kind: NotifyKind;
  until: number;
}

export interface HudSnapshot {
  screen: 'menu' | 'match' | 'results';
  paused: boolean;
  inMatch: boolean;
  health: number;
  maxHealth: number;
  shield: number;
  maxShield: number;
  alive: boolean;
  materials: Record<MaterialType, number>;
  weapon: HudWeapon;
  slots: HudSlot[];
  activeSlot: number;
  buildMode: boolean;
  buildPiece: BuildPieceType;
  buildMaterial: MaterialType;
  isBuilding: boolean;
  playerX: number;
  playerY: number;
  playerZ: number;
  playerYaw: number;
  cameraYaw: number;
  prompt: string;
  notification: HudNotification | null;
  crosshairSpread: number;
  aiming: boolean;
  inStorm: boolean;
  stormTick: number;
  match: MatchHud;
  perf: HudPerf;
  quality: QualityPreset;
  settings: GameSettings;
  leftHanded: boolean;
  hudHidden: boolean;
  /** Drop-state hint for touch controls: 'ship' | 'skydive' | 'glide' | 'ground'. */
  movement: 'ship' | 'skydive' | 'glide' | 'ground';
  touchMode: boolean;
}

// ----------------------------------------------------------------- save
export type SprintMode = 'hold' | 'toggle' | 'always';

export type KeybindAction =
  | 'forward' | 'back' | 'left' | 'right' | 'jump' | 'sprint'
  | 'interact' | 'reload' | 'edit' | 'drop' | 'pause'
  | 'build' | 'wall' | 'floor' | 'ramp' | 'roof' | 'rotate' | 'material'
  | 'pickaxe' | 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5';

export type Keybinds = Record<KeybindAction, string>;

export interface GameSettings {
  quality: QualityPreset;
  sensitivity: number;
  /** Legacy mobile option, kept for save compatibility. */
  leftHanded: boolean;
  sound: boolean;
  showFps: boolean;
  // Display
  fov: number;
  renderScale: number;
  // Controls
  adsSensitivity: number;
  invertY: boolean;
  toggleAim: boolean;
  sprintMode: SprintMode;
  autoOpenGlider: boolean;
  editOnRelease: boolean;
  volume: number;
  keybinds: Keybinds;
}

export interface SaveData {
  version: number;
  settings: GameSettings;
  stats: {
    matches: number;
    wins: number;
    kills: number;
    bestPlacement: number;
    damage: number;
  };
  lastMode: GameMode;
}

// --------------------------------------------------------------- GameApi

/**
 * The only surface the UI uses to talk to the game. The engine implements it.
 * All methods are safe to call from DOM event handlers at any time.
 */
export interface GameApi {
  startMatch(mode: GameMode): void;
  restartMatch(): void;
  toMenu(): void;
  pauseMatch(): void;
  resumeMatch(): void;
  getHud(): HudSnapshot;
  setSetting<K extends keyof GameSettings>(key: K, value: GameSettings[K]): void;
  /** Remap a keybind (Esc / browser-reserved keys are rejected). */
  setKeybind(action: KeybindAction, code: string): { ok: boolean; swapped?: KeybindAction };
  resetKeybinds(): void;
  getStats(): SaveData['stats'];
  getMapAllies(): Array<{ x: number; z: number }>;
  /** Touch/HUD shortcuts. */
  selectSlot(index: number): void;
  toggleBuild(): void;
  setBuildPiece(piece: BuildPieceType): void;
  cycleBuildMaterial(): void;
  requestDrop(): void;
  useSelected(): void;
  /** Debug/test command bus (also exposed as window.__dropfall.exec). */
  exec(command: string): string;
}
