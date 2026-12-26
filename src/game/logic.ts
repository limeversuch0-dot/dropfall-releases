/**
 * Dropfall - pure game data and rules (no three.js, no DOM except guarded storage).
 * All names, locations, weapons and text are original Dropfall content.
 */
import type {
  AmmoType,
  BuildPieceStats,
  BuildPieceType,
  ConsumableDef,
  ConsumableId,
  GameMode,
  GameSettings,
  ItemStack,
  KeybindAction,
  Keybinds,
  MaterialType,
  QualityPreset,
  Rarity,
  SaveData,
  SprintMode,
  Vec2,
  WeaponDef,
} from '../contracts';

export const GAME_NAME = 'Dropfall';
export const VERSION = '1.0.0';
export const SAVE_KEY = 'dropfall_save_v1';

// ----------------------------------------------------------------- helpers

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function dist2D(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx;
  const dz = az - bz;
  return Math.sqrt(dx * dx + dz * dz);
}

export function createRng(seed: number): () => number {
  let a = (Math.floor(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickWeighted<T>(rng: () => number, entries: Array<{ weight: number; value: T }>): T {
  if (entries.length === 0) throw new Error('pickWeighted: empty entries');
  let total = 0;
  for (const e of entries) if (e.weight > 0) total += e.weight;
  if (total <= 0) return entries[0]!.value;
  let roll = rng() * total;
  for (const e of entries) {
    if (e.weight <= 0) continue;
    roll -= e.weight;
    if (roll < 0) return e.value;
  }
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]!.weight > 0) return entries[i]!.value;
  }
  return entries[0]!.value;
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

// -------------------------------------------------------------------- map

export const MAP = { size: 640, half: 320, waterLevel: 0, maxHeight: 42 } as const;

export const ARENA = {
  centerX: 0,
  centerZ: 0,
  half: 26,
  y: 4,
  flatRadius: 44,
} as const;

export const ARENA_SPAWNS = {
  you: { x: -14, z: -6 },
  ally: { x: -14, z: 6 },
  enemies: [
    { x: 14, z: -6 },
    { x: 14, z: 6 },
  ],
} as const;

export interface PoiDef {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
  tier: 1 | 2 | 3;
  kind: string;
  groundY: number;
  color: string;
}

export interface PoiBuildingDef {
  id: string;
  poiId: string;
  x: number;
  z: number;
  /** Final axis-aligned footprint width (X). */
  w: number;
  /** Final axis-aligned footprint depth (Z). */
  d: number;
  h: number;
  rot: 0 | 90 | 180 | 270;
  style: number;
}

export interface LootSpawn {
  id: string;
  poiId: string;
  x: number;
  z: number;
  tier: 1 | 2 | 3;
}

export const POIS: PoiDef[] = [
  { id: 'mosswood', name: 'Mosswood', x: -220, z: -170, radius: 54, tier: 2, kind: 'town', groundY: 6, color: '#6fbf73' },
  { id: 'pinecrest', name: 'Pinecrest Lodge', x: -170, z: 165, radius: 50, tier: 1, kind: 'lodge', groundY: 9, color: '#2f9e8f' },
  { id: 'rusty_ridge', name: 'Rusty Ridge', x: 30, z: -235, radius: 52, tier: 2, kind: 'industrial', groundY: 5, color: '#b08968' },
  { id: 'saltbreeze', name: 'Saltbreeze Harbor', x: 235, z: -100, radius: 56, tier: 3, kind: 'harbor', groundY: 3, color: '#3d8bd9' },
  { id: 'copper_quarry', name: 'Copper Quarry', x: 215, z: 190, radius: 46, tier: 2, kind: 'quarry', groundY: 8, color: '#c98a4b' },
  { id: 'hilltop_ranch', name: 'Hilltop Ranch', x: -10, z: 225, radius: 46, tier: 1, kind: 'farm', groundY: 11, color: '#d9a441' },
  { id: 'willow_mill', name: 'Willow Mill', x: -245, z: 10, radius: 44, tier: 1, kind: 'mill', groundY: 4, color: '#7c9a5b' },
];

export const POI_MAP: Record<string, PoiDef> = Object.fromEntries(POIS.map((p) => [p.id, p]));

export function buildingFootprint(b: PoiBuildingDef): { x0: number; x1: number; z0: number; z1: number } {
  return { x0: b.x - b.w / 2, x1: b.x + b.w / 2, z0: b.z - b.d / 2, z1: b.z + b.d / 2 };
}

function pointInBuilding(x: number, z: number, b: PoiBuildingDef, pad: number): boolean {
  return Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad;
}

function pointInPoiCenter(x: number, z: number, poi: PoiDef, r: number): boolean {
  return dist2D(x, z, poi.x, poi.z) < r;
}

function tryPlaceBuilding(
  rng: () => number,
  poi: PoiDef,
  placed: PoiBuildingDef[],
  index: number,
  style: number,
  minW: number,
  maxW: number,
  minD: number,
  maxD: number,
  gap: number,
  maxR: number,
  attempts: number,
): PoiBuildingDef | null {
  const rots = [0, 90, 180, 270] as const;
  for (let i = 0; i < attempts; i += 1) {
    const w = Math.round(minW + rng() * (maxW - minW));
    const d = Math.round(minD + rng() * (maxD - minD));
    const h = Math.round(4 + rng() * 7);
    const rot = rots[Math.floor(rng() * 4)]!;
    const halfDiag = Math.hypot(w / 2, d / 2);
    const reach = Math.max(0, maxR - halfDiag);
    const r = Math.sqrt(rng()) * reach;
    const a = rng() * Math.PI * 2;
    const x = poi.x + Math.cos(a) * r;
    const z = poi.z + Math.sin(a) * r;
    if (dist2D(x, z, poi.x, poi.z) + halfDiag > maxR + 0.01) continue;
    const nx = clamp(poi.x, x - w / 2, x + w / 2);
    const nz = clamp(poi.z, z - d / 2, z + d / 2);
    if (Math.hypot(nx - poi.x, nz - poi.z) < 7) continue;
    let ok = true;
    for (const b of placed) {
      if (
        Math.abs(x - b.x) < (w + b.w) / 2 + gap &&
        Math.abs(z - b.z) < (d + b.d) / 2 + gap
      ) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    return {
      id: `${poi.id}_b${index}`,
      poiId: poi.id,
      x: Math.round(x * 10) / 10,
      z: Math.round(z * 10) / 10,
      w,
      d,
      h,
      rot,
      style: style % 20,
    };
  }
  return null;
}

function generateBuildings(): PoiBuildingDef[] {
  const rng = createRng(0xd20fa11);
  const out: PoiBuildingDef[] = [];
  let style = 0;
  for (const poi of POIS) {
    const target = 10;
    const placed: PoiBuildingDef[] = [];
    const maxR = poi.radius * 0.68;
    for (let i = 0; i < target; i += 1) {
      let b = tryPlaceBuilding(rng, poi, placed, i, style, 8, 14, 7, 11, 4, maxR, 4000);
      if (!b) b = tryPlaceBuilding(rng, poi, placed, i, style, 8, 11, 7, 9, 2.5, maxR, 12000);
      if (!b) b = tryPlaceBuilding(rng, poi, placed, i, style, 8, 9, 7, 8, 1.2, maxR, 20000);
      if (b) {
        placed.push(b);
        style += 1;
      }
    }
    out.push(...placed);
  }
  return out;
}

export const POI_BUILDINGS: PoiBuildingDef[] = generateBuildings();

function generateLootSpawns(kind: 'chest' | 'floor'): LootSpawn[] {
  const rng = createRng(kind === 'chest' ? 0xc4e57 : 0xf100a);
  const perPoi = kind === 'chest' ? 5 : 10;
  const out: LootSpawn[] = [];
  for (const poi of POIS) {
    const buildings = POI_BUILDINGS.filter((b) => b.poiId === poi.id);
    const placed: LootSpawn[] = [];
    const maxR = poi.radius * 0.6;
    for (let i = 0; i < perPoi; i += 1) {
      let spot: LootSpawn | null = null;
      for (let attempt = 0; attempt < 6000; attempt += 1) {
        const r = Math.sqrt(rng()) * maxR;
        const a = rng() * Math.PI * 2;
        const x = Math.round((poi.x + Math.cos(a) * r) * 10) / 10;
        const z = Math.round((poi.z + Math.sin(a) * r) * 10) / 10;
        if (buildings.some((b) => pointInBuilding(x, z, b, 1.4))) continue;
        if (placed.some((p) => dist2D(x, z, p.x, p.z) < 2.4)) continue;
        spot = { id: `${kind}_${poi.id}_${i}`, poiId: poi.id, x, z, tier: poi.tier };
        break;
      }
      if (!spot) {
        // Deterministic fallback on a ring just outside the POI center if random placement was blocked.
        for (let k = 0; k < 48 && !spot; k += 1) {
          const a = (k / 48) * Math.PI * 2 + i * 0.37;
          const r = poi.radius * 0.32 + (i % 3) * 2.5;
          const x = Math.round((poi.x + Math.cos(a) * r) * 10) / 10;
          const z = Math.round((poi.z + Math.sin(a) * r) * 10) / 10;
          if (buildings.some((b) => pointInBuilding(x, z, b, 1.2))) continue;
          if (placed.some((p) => dist2D(x, z, p.x, p.z) < 1.5)) continue;
          spot = { id: `${kind}_${poi.id}_${i}`, poiId: poi.id, x, z, tier: poi.tier };
        }
      }
      if (spot) placed.push(spot);
    }
    out.push(...placed);
  }
  return out;
}

export const CHEST_SPAWNS: LootSpawn[] = generateLootSpawns('chest');
export const FLOOR_LOOT_SPAWNS: LootSpawn[] = generateLootSpawns('floor');

// ------------------------------------------------------------------ rarity

export const RARITY_ORDER: Rarity[] = ['common', 'uncommon', 'rare', 'epic', 'legendary'];

export const RARITY_NAMES: Record<Rarity, string> = {
  common: 'Common',
  uncommon: 'Uncommon',
  rare: 'Rare',
  epic: 'Epic',
  legendary: 'Legendary',
};

export const RARITY_COLORS: Record<Rarity, string> = {
  common: '#a8b3c2',
  uncommon: '#4fd66b',
  rare: '#3da5ff',
  epic: '#b565ff',
  legendary: '#ffb02e',
};

export const RARITY_MULT: Record<Rarity, number> = {
  common: 1.0,
  uncommon: 1.06,
  rare: 1.12,
  epic: 1.2,
  legendary: 1.3,
};

// ----------------------------------------------------------------- weapons

function mkWeapon(
  id: string,
  name: string,
  category: WeaponDef['category'],
  partial: Partial<WeaponDef> & { damage: number; buildDamage: number; fireRate: number; range: number },
): WeaponDef {
  return {
    id,
    name,
    category,
    rarity: 'common',
    color: RARITY_COLORS.common,
    ammoType: null,
    headshotMult: 1,
    magazine: 0,
    reloadTime: 0,
    spread: 0,
    adsSpreadMult: 1,
    pellets: 1,
    automatic: false,
    projectile: 'hitscan',
    explosionRadius: 0,
    explosionDamage: 0,
    sound: 'pistol',
    desc: '',
    ...partial,
  };
}

export const WEAPONS: WeaponDef[] = [
  mkWeapon('pickaxe', 'Ripper Pick', 'harvest', {
    damage: 22,
    headshotMult: 1,
    fireRate: 1.5,
    range: 3.4,
    buildDamage: 36,
    sound: 'swing',
    desc: 'Harvest wood, brick and metal. Break builds.',
  }),
  mkWeapon('pistol', 'P-9 Sidearm', 'pistol', {
    damage: 26,
    headshotMult: 1.75,
    fireRate: 4.5,
    magazine: 12,
    reloadTime: 1.3,
    spread: 1.5,
    adsSpreadMult: 0.55,
    range: 90,
    buildDamage: 28,
    ammoType: 'light',
    automatic: false,
    sound: 'pistol',
    desc: 'Accurate starter pistol with a quick reload.',
  }),
  mkWeapon('smg', 'Rattle SMG', 'smg', {
    damage: 15,
    headshotMult: 1.5,
    fireRate: 11,
    magazine: 30,
    reloadTime: 2.1,
    spread: 3.6,
    adsSpreadMult: 0.7,
    range: 60,
    buildDamage: 20,
    ammoType: 'light',
    automatic: true,
    sound: 'smg',
    desc: 'Fast close-range spray. Weak at long distance.',
  }),
  mkWeapon('rifle', 'Harbor AR', 'rifle', {
    damage: 31,
    headshotMult: 1.5,
    fireRate: 5.5,
    magazine: 30,
    reloadTime: 2.3,
    spread: 2.2,
    adsSpreadMult: 0.45,
    range: 130,
    buildDamage: 32,
    ammoType: 'medium',
    automatic: true,
    sound: 'rifle',
    desc: 'Reliable automatic rifle for every fight.',
  }),
  mkWeapon('scoped', 'Ridge Marksman', 'rifle', {
    damage: 48,
    headshotMult: 2.0,
    fireRate: 1.8,
    magazine: 10,
    reloadTime: 2.6,
    spread: 0.35,
    adsSpreadMult: 0.15,
    range: 190,
    buildDamage: 34,
    ammoType: 'medium',
    automatic: false,
    sound: 'rifle',
    desc: 'Semi-auto marksman rifle with a tight aim cone.',
  }),
  mkWeapon('shotgun', 'Breach Pump', 'shotgun', {
    damage: 10,
    headshotMult: 1.5,
    fireRate: 0.85,
    magazine: 5,
    reloadTime: 2.7,
    spread: 5.5,
    adsSpreadMult: 0.85,
    range: 22,
    pellets: 9,
    buildDamage: 48,
    ammoType: 'shells',
    automatic: false,
    sound: 'shotgun',
    desc: 'Nine pellets. Devastating up close, shreds builds.',
  }),
  mkWeapon('sniper', 'Longshot Bolt', 'sniper', {
    damage: 110,
    headshotMult: 2.25,
    fireRate: 0.6,
    magazine: 1,
    reloadTime: 2.4,
    spread: 0.1,
    adsSpreadMult: 0.05,
    range: 240,
    buildDamage: 40,
    ammoType: 'heavy',
    automatic: false,
    sound: 'sniper',
    desc: 'Single-shot bolt rifle with huge headshot damage.',
  }),
  mkWeapon('rpg', 'Boomtube', 'explosive', {
    damage: 60,
    headshotMult: 1,
    fireRate: 0.7,
    magazine: 1,
    reloadTime: 3.2,
    spread: 0.4,
    adsSpreadMult: 0.4,
    range: 200,
    buildDamage: 120,
    ammoType: 'rockets',
    automatic: false,
    projectile: 'rocket',
    explosionRadius: 6.5,
    explosionDamage: 95,
    sound: 'rocket',
    desc: 'Slow rocket with a wide blast. Demolishes builds.',
  }),
];

export const WEAPON_MAP: Record<string, WeaponDef> = Object.fromEntries(WEAPONS.map((w) => [w.id, w]));

// ------------------------------------------------------------- consumables

export const CONSUMABLES: Record<ConsumableId, ConsumableDef> = {
  bandage: {
    id: 'bandage',
    name: 'Bandage',
    desc: 'Restores 15 health, up to 75.',
    amount: 15,
    useTime: 2.0,
    kind: 'health',
    max: 75,
  },
  medkit: {
    id: 'medkit',
    name: 'Med Kit',
    desc: 'Restores health to 100.',
    amount: 100,
    useTime: 4.5,
    kind: 'health',
    max: 100,
  },
  mini_shield: {
    id: 'mini_shield',
    name: 'Mini Shield',
    desc: 'Adds 25 shield, up to 50.',
    amount: 25,
    useTime: 1.5,
    kind: 'shield',
    max: 50,
  },
  shield_potion: {
    id: 'shield_potion',
    name: 'Shield Flask',
    desc: 'Adds 50 shield, up to 100.',
    amount: 50,
    useTime: 3.5,
    kind: 'shield',
    max: 100,
  },
};

export const CONSUMABLE_LIST: ConsumableDef[] = Object.values(CONSUMABLES);

// -------------------------------------------------------------------- ammo

export const AMMO_TYPES: AmmoType[] = ['light', 'medium', 'heavy', 'shells', 'rockets'];

export const AMMO_NAMES: Record<AmmoType, string> = {
  light: 'Light Rounds',
  medium: 'Medium Rounds',
  heavy: 'Heavy Rounds',
  shells: 'Shells',
  rockets: 'Rockets',
};

export const AMMO_COLORS: Record<AmmoType, string> = {
  light: '#f4d35e',
  medium: '#7dd3fc',
  heavy: '#f472b6',
  shells: '#fb923c',
  rockets: '#f87171',
};

export const AMMO_PICKUP: Record<AmmoType, number> = {
  light: 30,
  medium: 30,
  heavy: 8,
  shells: 8,
  rockets: 2,
};

// --------------------------------------------------------------- materials

export interface MaterialDef {
  name: string;
  color: string;
  hpMult: number;
  harvestMin: number;
  harvestMax: number;
}

export const MATERIALS: Record<MaterialType, MaterialDef> = {
  wood: { name: 'Wood', color: '#b98552', hpMult: 1.0, harvestMin: 9, harvestMax: 12 },
  brick: { name: 'Brick', color: '#c96f4a', hpMult: 1.5, harvestMin: 8, harvestMax: 11 },
  metal: { name: 'Metal', color: '#9aa7b6', hpMult: 2.2, harvestMin: 7, harvestMax: 10 },
};

export const BUILD_PIECES: Record<BuildPieceType, BuildPieceStats> = {
  wall: { type: 'wall', name: 'Wall', baseHp: 100, cost: 10, desc: 'Vertical cover that blocks movement and shots.' },
  floor: { type: 'floor', name: 'Floor', baseHp: 80, cost: 10, desc: 'Flat platform you can stand on.' },
  ramp: { type: 'ramp', name: 'Ramp', baseHp: 80, cost: 10, desc: 'Sloped stair for quick high ground.' },
  roof: { type: 'roof', name: 'Roof', baseHp: 90, cost: 10, desc: 'Pointed cover for tight boxes.' },
};

export const BUILD_GRID = 4;
export const BUILD_MAX_PIECES = 220;

// ------------------------------------------------------------------- modes

export interface ModeInfo {
  id: GameMode;
  name: string;
  tagline: string;
  description: string;
  squadSize: number;
  teams: number;
  totalPlayers: number;
  bots: number;
  roundsToWin?: number;
}

export const MODES: Record<GameMode, ModeInfo> = {
  solo: {
    id: 'solo',
    name: 'Solo',
    tagline: '32 drop. One walks away.',
    description: 'Skydive onto the island, loot, build and outlast 31 rival fighters in the closing storm.',
    squadSize: 1,
    teams: 32,
    totalPlayers: 32,
    bots: 31,
  },
  duo: {
    id: 'duo',
    name: 'Duo',
    tagline: 'You and an ally against 15 teams.',
    description: 'Drop with an AI partner and fight 15 rival duos across the island for the last team standing.',
    squadSize: 2,
    teams: 16,
    totalPlayers: 32,
    bots: 30,
  },
  arena2v2: {
    id: 'arena2v2',
    name: '2v2 Arena',
    tagline: 'Build. Fight. First to 2 rounds.',
    description: 'Quick build-and-shoot duels on the arena platform. Full loadout and plenty of materials each round.',
    squadSize: 2,
    teams: 2,
    totalPlayers: 4,
    bots: 3,
    roundsToWin: 2,
  },
};

// ------------------------------------------------------------------- storm

export interface StormPhaseDef {
  label: string;
  wait: number;
  shrink: number;
  endRadius: number;
  dps: number;
}

export const STORM_PHASES: StormPhaseDef[] = [
  { label: 'Storm 1', wait: 60, shrink: 35, endRadius: 240, dps: 1 },
  { label: 'Storm 2', wait: 45, shrink: 30, endRadius: 160, dps: 2 },
  { label: 'Storm 3', wait: 38, shrink: 25, endRadius: 100, dps: 3 },
  { label: 'Storm 4', wait: 30, shrink: 20, endRadius: 56, dps: 5 },
  { label: 'Storm 5', wait: 24, shrink: 16, endRadius: 26, dps: 8 },
  { label: 'Storm 6', wait: 18, shrink: 14, endRadius: 6, dps: 12 },
];

export const STORM_INITIAL_RADIUS = 340;

export function stormDamagePerSecond(phaseIndex: number): number {
  const i = clamp(Math.floor(phaseIndex), 0, STORM_PHASES.length - 1);
  return STORM_PHASES[i]!.dps;
}

export function isInStorm(x: number, z: number, centerX: number, centerZ: number, radius: number): boolean {
  return dist2D(x, z, centerX, centerZ) > radius;
}

// ------------------------------------------------------------------ damage

export function weaponDamage(weaponId: string, rarity: Rarity, headshot: boolean): number {
  const w = WEAPON_MAP[weaponId];
  if (!w) return 0;
  const mult = RARITY_MULT[rarity] ?? 1;
  const hs = headshot ? w.headshotMult : 1;
  return Math.round(w.damage * mult * hs * 100) / 100;
}

// -------------------------------------------------------------------- loot

const RARITY_WEIGHTS: Record<1 | 2 | 3, Record<Rarity, number>> = {
  1: { common: 38, uncommon: 32, rare: 20, epic: 8, legendary: 2 },
  2: { common: 22, uncommon: 30, rare: 27, epic: 15, legendary: 6 },
  3: { common: 10, uncommon: 22, rare: 30, epic: 24, legendary: 14 },
};

export function rollRarity(rng: () => number, tier: 1 | 2 | 3): Rarity {
  const table = RARITY_WEIGHTS[tier] ?? RARITY_WEIGHTS[1];
  return pickWeighted(
    rng,
    RARITY_ORDER.map((r) => ({ weight: table[r], value: r })),
  );
}

const LOOT_WEAPON_IDS = ['pistol', 'smg', 'rifle', 'scoped', 'shotgun', 'sniper', 'rpg'] as const;

function pickLootWeaponId(rng: () => number, tier: 1 | 2 | 3): string {
  const entries: Array<{ weight: number; value: string }> = [
    { weight: 15, value: 'pistol' },
    { weight: 16, value: 'smg' },
    { weight: 17, value: 'rifle' },
    { weight: 16, value: 'shotgun' },
    { weight: 9, value: 'scoped' },
    { weight: tier >= 2 ? 7 : 3, value: 'sniper' },
    { weight: tier >= 2 ? 5 : 1, value: 'rpg' },
  ];
  return pickWeighted(rng, entries);
}

function rollConsumableStack(rng: () => number): ItemStack {
  const id = pickWeighted<ConsumableId>(rng, [
    { weight: 34, value: 'bandage' },
    { weight: 16, value: 'medkit' },
    { weight: 30, value: 'mini_shield' },
    { weight: 20, value: 'shield_potion' },
  ]);
  const count = id === 'bandage' ? 2 + Math.floor(rng() * 3) : 1;
  return { kind: 'consumable', item: id, count };
}

function rollAmmoStack(rng: () => number, preferred?: AmmoType | null): ItemStack {
  if (preferred) {
    return { kind: 'ammo', ammoType: preferred, count: AMMO_PICKUP[preferred] * 2 };
  }
  const ammoType = pickWeighted<AmmoType>(rng, [
    { weight: 30, value: 'light' },
    { weight: 30, value: 'medium' },
    { weight: 15, value: 'heavy' },
    { weight: 18, value: 'shells' },
    { weight: 7, value: 'rockets' },
  ]);
  return { kind: 'ammo', ammoType, count: AMMO_PICKUP[ammoType] };
}

function rollMaterialStack(rng: () => number, tier: 1 | 2 | 3): ItemStack {
  const material = pickWeighted<MaterialType>(rng, [
    { weight: 45, value: 'wood' },
    { weight: 33, value: 'brick' },
    { weight: 22, value: 'metal' },
  ]);
  const base = 25 + tier * 10;
  const count = Math.round(base + rng() * base);
  return { kind: 'materials', material, count };
}

export function rollChestLoot(rng: () => number, tier: 1 | 2 | 3): ItemStack[] {
  const weaponId = pickLootWeaponId(rng, tier);
  const weapon = WEAPON_MAP[weaponId]!;
  const rarity = rollRarity(rng, tier);
  const out: ItemStack[] = [{ kind: 'weapon', weaponId, rarity }];
  out.push(rollAmmoStack(rng, weapon.ammoType));
  const extras = rng() < 0.5 ? 1 : 2;
  for (let i = 0; i < extras; i += 1) {
    const roll = rng();
    if (roll < 0.38) out.push(rollConsumableStack(rng));
    else if (roll < 0.68) out.push(rollAmmoStack(rng));
    else out.push(rollMaterialStack(rng, tier));
  }
  return out;
}

export function rollFloorLoot(rng: () => number, tier: 1 | 2 | 3): ItemStack[] {
  const roll = rng();
  if (roll < 0.48) {
    const weaponId = pickLootWeaponId(rng, tier);
    return [{ kind: 'weapon', weaponId, rarity: rollRarity(rng, tier) }];
  }
  if (roll < 0.68) return [rollAmmoStack(rng)];
  if (roll < 0.88) return [rollConsumableStack(rng)];
  return [rollMaterialStack(rng, tier)];
}

export interface BotLoadout {
  primary: { weaponId: string; rarity: Rarity };
  secondary: { weaponId: string; rarity: Rarity };
  shield: number;
  meds: number;
  mats: Record<MaterialType, number>;
}

const BOT_SECONDARY_IDS = ['pistol', 'smg', 'shotgun', 'rifle'] as const;

export function rollBotLoadout(rng: () => number, tier: 1 | 2 | 3): BotLoadout {
  const primaryId = pickLootWeaponId(rng, tier);
  const primary = { weaponId: primaryId, rarity: rollRarity(rng, tier) };
  let secondaryId = pickWeighted<string>(rng, [
    { weight: 25, value: 'pistol' },
    { weight: 30, value: 'smg' },
    { weight: 30, value: 'shotgun' },
    { weight: 15, value: 'rifle' },
  ]);
  if (secondaryId === primaryId) {
    const alt = BOT_SECONDARY_IDS.filter((id) => id !== primaryId);
    secondaryId = alt[Math.floor(rng() * alt.length)] ?? 'pistol';
  }
  const secondary = { weaponId: secondaryId, rarity: rollRarity(rng, tier) };
  const shieldSteps = tier === 1 ? [0, 25] : tier === 2 ? [25, 50] : [50, 75, 100];
  const shield = shieldSteps[Math.floor(rng() * shieldSteps.length)] ?? 0;
  const meds = 1 + Math.floor(rng() * 3);
  const side = (min: number, max: number) => Math.round(min + rng() * (max - min));
  const mult = tier === 1 ? 1 : tier === 2 ? 1.4 : 1.8;
  return {
    primary,
    secondary,
    shield,
    meds,
    mats: {
      wood: side(50, 110) * mult,
      brick: side(35, 90) * mult,
      metal: side(25, 70) * mult,
    },
  };
}

export function describeItem(stack: ItemStack): { name: string; color: string; rarity: Rarity | null; kindLabel: string } {
  switch (stack.kind) {
    case 'weapon': {
      const w = WEAPON_MAP[stack.weaponId];
      const base = w?.name ?? stack.weaponId;
      const rarity = stack.rarity;
      return {
        name: `${RARITY_NAMES[rarity] ?? rarity} ${base}`,
        color: RARITY_COLORS[rarity] ?? RARITY_COLORS.common,
        rarity,
        kindLabel: 'Weapon',
      };
    }
    case 'ammo':
      return {
        name: `${AMMO_NAMES[stack.ammoType]} x${stack.count}`,
        color: AMMO_COLORS[stack.ammoType],
        rarity: null,
        kindLabel: 'Ammo',
      };
    case 'consumable': {
      const def = CONSUMABLES[stack.item];
      return {
        name: `${def?.name ?? stack.item} x${stack.count}`,
        color: def?.kind === 'shield' ? '#60a5fa' : '#7ee0c3',
        rarity: null,
        kindLabel: def?.kind === 'shield' ? 'Shield' : 'Healing',
      };
    }
    case 'materials': {
      const m = MATERIALS[stack.material];
      return {
        name: `${m?.name ?? stack.material} x${stack.count}`,
        color: m?.color ?? '#b98552',
        rarity: null,
        kindLabel: 'Materials',
      };
    }
    default:
      return { name: 'Item', color: '#ffffff', rarity: null, kindLabel: 'Item' };
  }
}

// -------------------------------------------------------------------- save

// --------------------------------------------------------------- keybinds

export interface KeybindDef {
  id: KeybindAction;
  label: string;
  group: 'Movement' | 'Combat' | 'Building' | 'Items';
}

export const KEYBIND_ACTIONS: KeybindDef[] = [
  { id: 'forward', label: 'Move forward', group: 'Movement' },
  { id: 'back', label: 'Move back', group: 'Movement' },
  { id: 'left', label: 'Strafe left', group: 'Movement' },
  { id: 'right', label: 'Strafe right', group: 'Movement' },
  { id: 'jump', label: 'Jump / open glider', group: 'Movement' },
  { id: 'sprint', label: 'Sprint', group: 'Movement' },
  { id: 'interact', label: 'Interact / loot', group: 'Combat' },
  { id: 'reload', label: 'Reload', group: 'Combat' },
  { id: 'edit', label: 'Edit build', group: 'Combat' },
  { id: 'drop', label: 'Drop item', group: 'Combat' },
  { id: 'pause', label: 'Pause menu', group: 'Combat' },
  { id: 'build', label: 'Toggle build mode', group: 'Building' },
  { id: 'wall', label: 'Wall', group: 'Building' },
  { id: 'floor', label: 'Floor', group: 'Building' },
  { id: 'ramp', label: 'Ramp', group: 'Building' },
  { id: 'roof', label: 'Roof', group: 'Building' },
  { id: 'rotate', label: 'Rotate piece / edit', group: 'Building' },
  { id: 'material', label: 'Next material', group: 'Building' },
  { id: 'slot1', label: 'Hotbar slot 1', group: 'Items' },
  { id: 'slot2', label: 'Hotbar slot 2', group: 'Items' },
  { id: 'slot3', label: 'Hotbar slot 3', group: 'Items' },
  { id: 'slot4', label: 'Hotbar slot 4', group: 'Items' },
  { id: 'slot5', label: 'Hotbar slot 5', group: 'Items' },
  { id: 'pickaxe', label: 'Pickaxe', group: 'Items' },
];

export const DEFAULT_KEYBINDS: Keybinds = {
  forward: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  sprint: 'ShiftLeft',
  interact: 'KeyE',
  reload: 'KeyR',
  edit: 'KeyG',
  drop: 'KeyN',
  pause: 'Escape',
  build: 'KeyB',
  wall: 'KeyQ',
  floor: 'KeyF',
  ramp: 'KeyC',
  roof: 'KeyV',
  rotate: 'KeyT',
  material: 'KeyZ',
  slot1: 'Digit1',
  slot2: 'Digit2',
  slot3: 'Digit3',
  slot4: 'Digit4',
  slot5: 'Digit5',
  pickaxe: 'Digit6',
};

export function defaultKeybinds(): Keybinds {
  return { ...DEFAULT_KEYBINDS };
}

/** Human-readable key name for UI labels (e.g. KeyW -> W, Digit1 -> 1). */
export function keyLabel(code: string): string {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  const map: Record<string, string> = {
    Space: 'Space',
    ShiftLeft: 'L-Shift',
    ShiftRight: 'R-Shift',
    ControlLeft: 'L-Ctrl',
    ControlRight: 'R-Ctrl',
    AltLeft: 'L-Alt',
    AltRight: 'R-Alt',
    Escape: 'Esc',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    CapsLock: 'Caps',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
  };
  return map[code] ?? code;
}

export interface KeyPressLike {
  code: string;
}

/** Returns false for keys that must stay reserved for the browser / capture UI. */
export function isBindableCode(code: string): boolean {
  if (!code) return false;
  if (code === 'Escape') return true;
  if (/^(F5|F11|F12)$/.test(code)) return false;
  return /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Space|Shift(Left|Right)|Control(Left|Right)|Alt(Left|Right)|Arrow(Up|Down|Left|Right)|Tab|Enter|Backspace|CapsLock|[A-Za-z0-9`\-=\[\]\\;',./])$/.test(code);
}

export function createDefaultSave(): SaveData {
  return {
    version: 1,
    settings: {
      quality: 'high',
      sensitivity: 1,
      leftHanded: false,
      sound: true,
      showFps: false,
      fov: 90,
      renderScale: 1,
      adsSensitivity: 0.8,
      invertY: false,
      toggleAim: false,
      sprintMode: 'hold',
      autoOpenGlider: true,
      editOnRelease: true,
      volume: 0.8,
      keybinds: defaultKeybinds(),
    },
    stats: {
      matches: 0,
      wins: 0,
      kills: 0,
      bestPlacement: 0,
      damage: 0,
    },
    lastMode: 'solo',
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function nonNegInt(v: unknown, fallback: number): number {
  return Math.max(0, Math.floor(num(v, fallback)));
}

export function normalizeSave(raw: unknown): SaveData {
  const base = createDefaultSave();
  if (!isRecord(raw)) return base;
  const settingsRaw = isRecord(raw.settings) ? raw.settings : {};
  const statsRaw = isRecord(raw.stats) ? raw.stats : {};
  const qualities: QualityPreset[] = ['low', 'medium', 'high'];
  const quality = qualities.includes(settingsRaw.quality as QualityPreset)
    ? (settingsRaw.quality as QualityPreset)
    : base.settings.quality;
  const sensitivity = clamp(num(settingsRaw.sensitivity, base.settings.sensitivity), 0.2, 3);
  const modes: GameMode[] = ['solo', 'duo', 'arena2v2'];
  const lastMode = modes.includes(raw.lastMode as GameMode) ? (raw.lastMode as GameMode) : base.lastMode;
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
  const sprintModes: SprintMode[] = ['hold', 'toggle', 'always'];
  const sprintMode = sprintModes.includes(settingsRaw.sprintMode as SprintMode)
    ? (settingsRaw.sprintMode as SprintMode)
    : base.settings.sprintMode;
  const rawBinds = isRecord(settingsRaw.keybinds) ? settingsRaw.keybinds : {};
  const keybinds: Keybinds = defaultKeybinds();
  const used = new Set<string>();
  for (const def of KEYBIND_ACTIONS) {
    const id = def.id;
    const candidate = rawBinds[id];
    let code = keybinds[id];
    if (typeof candidate === 'string' && isBindableCode(candidate) && !used.has(candidate)) code = candidate;
    else if (used.has(code)) code = DEFAULT_KEYBINDS[id];
    if (used.has(code) && DEFAULT_KEYBINDS[id] && !used.has(DEFAULT_KEYBINDS[id])) code = DEFAULT_KEYBINDS[id];
    keybinds[id] = code;
    used.add(code);
  }
  const rawScale = settingsRaw.renderScale;
  const settings: GameSettings = {
    quality,
    sensitivity,
    leftHanded: false,
    sound: bool(settingsRaw.sound, base.settings.sound),
    showFps: bool(settingsRaw.showFps, base.settings.showFps),
    fov: clamp(num(settingsRaw.fov, base.settings.fov), 70, 110),
    renderScale: clamp(typeof rawScale === 'number' && Number.isFinite(rawScale) ? rawScale : base.settings.renderScale, 0.6, 1),
    adsSensitivity: clamp(num(settingsRaw.adsSensitivity, base.settings.adsSensitivity), 0.3, 1.5),
    invertY: bool(settingsRaw.invertY, base.settings.invertY),
    toggleAim: bool(settingsRaw.toggleAim, base.settings.toggleAim),
    sprintMode,
    autoOpenGlider: bool(settingsRaw.autoOpenGlider, base.settings.autoOpenGlider),
    editOnRelease: bool(settingsRaw.editOnRelease, base.settings.editOnRelease),
    volume: clamp(num(settingsRaw.volume, base.settings.volume), 0, 1),
    keybinds,
  };
  return {
    version: 1,
    settings,
    stats: {
      matches: nonNegInt(statsRaw.matches, 0),
      wins: nonNegInt(statsRaw.wins, 0),
      kills: nonNegInt(statsRaw.kills, 0),
      bestPlacement: clamp(nonNegInt(statsRaw.bestPlacement, 0), 0, 32),
      damage: nonNegInt(statsRaw.damage, 0),
    },
    lastMode,
  };
}

export function loadSave(): SaveData {
  try {
    if (typeof localStorage === 'undefined') return createDefaultSave();
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return createDefaultSave();
    return normalizeSave(JSON.parse(raw));
  } catch {
    return createDefaultSave();
  }
}

export function persistSave(save: SaveData): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SAVE_KEY, JSON.stringify(normalizeSave(save)));
  } catch {
    /* Storage can be unavailable in private mode or in tests. */
  }
}

export type { Vec2 };
