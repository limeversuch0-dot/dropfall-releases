/**
 * Dropfall - loot entities: treasure chests, floor pickups, death drops.
 *
 * Original IP only. The LootSystem renders and manages world loot, rolls its
 * contents from logic.ts tables, and returns picked-up ItemStacks to the
 * engine. It never mutates the player inventory itself.
 */
import * as THREE from 'three';
import type {
  AmmoType,
  ConsumableId,
  GameMode,
  ItemStack,
  MaterialType,
  NotifyKind,
  Rarity,
  SoundName,
} from '../contracts';
import {
  AMMO_PICKUP,
  AMMO_TYPES,
  CHEST_SPAWNS,
  CONSUMABLES,
  FLOOR_LOOT_SPAWNS,
  MATERIALS,
  RARITY_COLORS,
  WEAPON_MAP,
  createRng,
  describeItem,
  rollChestLoot,
  rollFloorLoot,
} from './logic';

// ---------------------------------------------------------------- contracts

export interface LootHooks {
  sound(name: SoundName, x?: number, y?: number, z?: number): void;
  notify(text: string, kind?: NotifyKind): void;
}

export interface LootPickup {
  title: string;
  items: ItemStack[];
  source: 'chest' | 'floor';
  x: number;
  z: number;
}

export interface LootStats {
  chestsRemaining: number;
  chestsOpened: number;
  floorItems: number;
}

export interface LootSpawnOpts {
  spread?: number;
  pop?: boolean;
  ttl?: number;
}

/**
 * Minimal view of WorldAssets that the loot system needs. The real
 * WorldAssets object is structurally compatible; every member is optional so
 * the loot system still works with partial or fallback asset containers.
 */
export interface LootAssetsLike {
  paths?: { chests?: string[]; crates?: string[]; weapons?: Record<string, string> };
  chests?: string[];
  crates?: string[];
  cloneToHeight?(path: string, targetHeight: number, anchor?: 'feet' | 'center'): THREE.Group | null;
  weaponModel?(key: string): THREE.Group | null;
}

/** Minimal view of World used for ground height and collision resolution. */
export interface LootWorldLike {
  heightAt(x: number, z: number): number;
  resolveCircle?(x: number, z: number, r: number): { x: number; z: number };
}

// ---------------------------------------------------------------- constants

const CHEST_RANGE = 3.0;
const PICKUP_RANGE = 2.3;
const VERTICAL_REACH = 2.8;
const CULL_DISTANCE = 170;
const CULL_DIST2 = CULL_DISTANCE * CULL_DISTANCE;
const DEFAULT_SEED = 1337;
const CHEST_BEAM_HEIGHT = 3.2;

const FALLBACK_RARITY: Record<Rarity, string> = {
  common: '#a8b3c2',
  uncommon: '#4fd66b',
  rare: '#3da5ff',
  epic: '#b565ff',
  legendary: '#ffb02e',
};
const RARITY_INDEX: Record<Rarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
};
const CONSUMABLE_COLORS: Record<ConsumableId, string> = {
  bandage: '#ff8a7a',
  medkit: '#ff4d5e',
  mini_shield: '#4da3ff',
  shield_potion: '#7b6dff',
};
const MATERIAL_COLORS: Record<MaterialType, string> = {
  wood: '#b98552',
  brick: '#c96f4a',
  metal: '#9aa7b6',
};
const AMMO_COLORS: Record<AmmoType, string> = {
  light: '#f2c14e',
  medium: '#7fd1ae',
  heavy: '#ff8a5b',
  shells: '#ffb86b',
  rockets: '#ff6b6b',
};

// ------------------------------------------------------------- helpers/types

interface ItemDesc {
  name: string;
  color: string;
  rarity: Rarity | null;
  kindLabel: string;
}

interface ChestSpawnDef {
  id?: string;
  poiId?: string;
  x: number;
  z: number;
  tier?: number;
}

interface ChestEntity {
  id: string;
  poiId: string;
  x: number;
  y: number;
  z: number;
  tier: number;
  opened: boolean;
  items: ItemStack[];
  root: THREE.Group;
  modelHolder: THREE.Group;
  lid: THREE.Object3D | null;
  lidBaseX: number;
  baseScaleY: number;
  ring: THREE.Mesh;
  beam: THREE.Mesh;
  openT: number;
  phase: number;
}

interface FloorPickup {
  id: number;
  items: ItemStack[];
  title: string;
  color: string;
  rarityIdx: number;
  x: number;
  baseY: number;
  z: number;
  root: THREE.Group;
  visual: THREE.Group;
  glow: THREE.Mesh;
  beam: THREE.Mesh | null;
  beamHeight: number;
  spawnedAt: number;
  ttl: number;
  phase: number;
  spinSpeed: number;
  yOffset: number;
  vy: number;
  hover: number;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  spin: number;
  scale: number;
}

type LootTarget =
  | { kind: 'chest'; chest: ChestEntity; d2: number }
  | { kind: 'floor'; pickup: FloorPickup; d2: number };

const weaponLookup = WEAPON_MAP as unknown as Record<
  string,
  { category?: string; ammoType?: string | null; name?: string } | undefined
>;
const consumableLookup = CONSUMABLES as unknown as Record<string, { name?: string } | undefined>;
const materialLookup = MATERIALS as unknown as Record<string, { name?: string; color?: string } | undefined>;
const rarityColorLookup = RARITY_COLORS as unknown as Record<string, string | undefined>;
const ammoPickupLookup = AMMO_PICKUP as unknown as Record<string, number | undefined>;

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function titleCase(s: string): string {
  return s
    .replace(/[_-]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function easeOut(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - (1 - c) * (1 - c);
}

function normalizeStacks(rolled: ItemStack | ItemStack[] | null | undefined): ItemStack[] {
  if (!rolled) return [];
  const arr = Array.isArray(rolled) ? rolled : [rolled];
  return arr.filter((s): s is ItemStack => Boolean(s) && typeof s === 'object' && 'kind' in s);
}

function weaponKeyFor(weaponId: string, category: string | null | undefined): string | null {
  const byCategory: Record<string, string> = {
    harvest: 'pickaxe',
    pistol: 'pistol',
    smg: 'smg',
    rifle: 'rifle',
    shotgun: 'shotgun',
    sniper: 'sniper',
    explosive: 'rocket',
  };
  if (category && byCategory[category]) return byCategory[category]!;
  const id = weaponId.toLowerCase();
  if (id.includes('pick') || id.includes('harvest')) return 'pickaxe';
  if (id.includes('rpg') || id.includes('rocket') || id.includes('launch')) return 'rocket';
  if (id.includes('shot') || id.includes('pump') || id.includes('breach')) return 'shotgun';
  if (id.includes('sni') || id.includes('bolt') || id.includes('marks') || id.includes('scout')) return 'sniper';
  if (id.includes('smg') || id.includes('uzi') || id.includes('rattle')) return 'smg';
  if (id.includes('pistol') || id.includes('sidearm')) return 'pistol';
  if (id.includes('rifle') || id === 'ar') return 'rifle';
  return null;
}

/** Scales a clone so its largest bounding-box dimension equals maxDim and centers it. */
function normalizeClone(g: THREE.Group, maxDim: number): THREE.Group {
  const holder = new THREE.Group();
  try {
    const box = new THREE.Box3().setFromObject(g);
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const largest = Math.max(size.x, size.y, size.z, 0.0001);
      const s = maxDim / largest;
      g.scale.multiplyScalar(s);
      g.position.set(-center.x * s, -center.y * s, -center.z * s);
    }
  } catch {
    /* Keep the model unscaled if the bounding box fails. */
  }
  holder.add(g);
  return holder;
}

function findLidNode(root: THREE.Object3D): THREE.Object3D | null {
  const hits: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o === root) return;
    const name = o.name || '';
    if (/lid|top|cover/i.test(name) && hits.length === 0) hits.push(o);
  });
  return hits[0] ?? null;
}

// ---------------------------------------------------------------- LootSystem

export class LootSystem {
  private readonly scene: THREE.Scene;
  private readonly world: LootWorldLike;
  private readonly assets: LootAssetsLike;
  private readonly hooks: LootHooks;

  private chests: ChestEntity[] = [];
  private pickups: FloorPickup[] = [];
  private particles: BurstParticle[] = [];

  private clock = 0;
  private mode: GameMode = 'solo';
  private nextPickupId = 1;
  private rng: () => number = Math.random;
  private visualRng: () => number = Math.random;
  private disposed = false;

  // Shared geometry / material caches (owned by this system).
  private readonly glowGeo: THREE.RingGeometry;
  private readonly beamGeo: THREE.CylinderGeometry;
  private readonly orbGeo: THREE.SphereGeometry;
  private readonly blockGeo: THREE.BoxGeometry;
  private readonly ammoGeo: THREE.BoxGeometry;
  private readonly shardGeo: THREE.OctahedronGeometry;
  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly glowMats = new Map<string, THREE.MeshBasicMaterial>();
  private readonly beamMats = new Map<string, THREE.MeshBasicMaterial>();
  private readonly solidMats = new Map<string, THREE.MeshStandardMaterial>();

  constructor(scene: THREE.Scene, world: LootWorldLike, assets: LootAssetsLike, hooks: LootHooks) {
    this.scene = scene;
    this.world = world;
    this.assets = assets ?? {};
    this.hooks = hooks;

    this.glowGeo = this.trackGeo(new THREE.RingGeometry(0.34, 0.62, 24));
    this.beamGeo = this.trackGeo(new THREE.CylinderGeometry(0.045, 0.11, 1, 6, 1, true));
    this.orbGeo = this.trackGeo(new THREE.SphereGeometry(0.16, 12, 8));
    this.blockGeo = this.trackGeo(new THREE.BoxGeometry(0.3, 0.24, 0.3));
    this.ammoGeo = this.trackGeo(new THREE.BoxGeometry(0.3, 0.2, 0.2));
    this.shardGeo = this.trackGeo(new THREE.OctahedronGeometry(0.11, 0));
  }

  // ------------------------------------------------------------- public API

  /**
   * Clears the previous loot and spawns chests + floor loot for a match.
   * Arena mode spawns nothing (its loadout is granted directly).
   */
  startMatch(mode: GameMode, seed: number = DEFAULT_SEED): void {
    if (this.disposed) return;
    this.clear();
    this.mode = mode;
    const safeSeed = (Number.isFinite(seed) ? Math.floor(seed) : DEFAULT_SEED) >>> 0 || 1;
    const spawnRng = createRng(safeSeed);
    this.rng = createRng((safeSeed ^ 0x51f15e) >>> 0);
    this.visualRng = createRng((safeSeed ^ 0x9e3779b9) >>> 0);

    if (mode !== 'solo' && mode !== 'duo') return;

    const chestDefs = Array.isArray(CHEST_SPAWNS) ? (CHEST_SPAWNS as unknown as ChestSpawnDef[]) : [];
    for (const def of chestDefs) {
      if (!def || !Number.isFinite(def.x) || !Number.isFinite(def.z)) continue;
      const tier = Math.max(1, Math.min(3, Math.round(finiteOr(def.tier, 1))));
      let items = normalizeStacks(rollChestLoot(spawnRng, tier as 1 | 2 | 3) as ItemStack | ItemStack[]);
      if (items.length === 0) items = [{ kind: 'ammo', ammoType: 'light', count: 30 }];
      this.addChest(def, tier, items);
    }

    const floorDefs = Array.isArray(FLOOR_LOOT_SPAWNS) ? (FLOOR_LOOT_SPAWNS as unknown as ChestSpawnDef[]) : [];
    for (const def of floorDefs) {
      if (!def || !Number.isFinite(def.x) || !Number.isFinite(def.z)) continue;
      const tier = Math.max(1, Math.min(3, Math.round(finiteOr(def.tier, 1))));
      const stacks = normalizeStacks(rollFloorLoot(spawnRng, tier as 1 | 2 | 3) as ItemStack | ItemStack[]);
      if (stacks.length === 0) continue;
      const y = this.groundY(def.x, def.z);
      this.spawnPickups(def.x, y, def.z, stacks, { spread: 0, pop: false, ttl: Infinity });
    }
  }

  /** Removes every chest, pickup and particle. Shared GPU resources stay cached. */
  clear(): void {
    for (const c of this.chests) this.scene.remove(c.root);
    for (const p of this.pickups) this.scene.remove(p.root);
    for (const pt of this.particles) this.scene.remove(pt.mesh);
    this.chests = [];
    this.pickups = [];
    this.particles = [];
    this.clock = 0;
    this.mode = 'solo';
    this.nextPickupId = 1;
  }

  /** Prompt for the nearest reachable chest or pickup, or '' when none is near. */
  getPrompt(px: number, py: number, pz: number, _teamId: number): string {
    const target = this.findTarget(px, py, pz);
    if (!target) return '';
    if (target.kind === 'chest') return 'Open Supply Chest';
    return `Pick up ${target.pickup.title}`;
  }

  /**
   * Opens the nearest chest or takes the nearest floor pickup. Chest contents
   * are returned directly (with a short visual burst); floor pickups are removed.
   */
  interact(px: number, py: number, pz: number, _teamId: number): LootPickup | null {
    const target = this.findTarget(px, py, pz);
    if (!target) return null;
    if (target.kind === 'chest') {
      const chest = target.chest;
      const items = this.openChest(chest, false);
      return { title: 'Supply Chest', items, source: 'chest', x: chest.x, z: chest.z };
    }
    const pickup = target.pickup;
    const items = pickup.items.slice();
    const title = pickup.title;
    const x = pickup.x;
    const z = pickup.z;
    this.removePickup(pickup);
    this.sfx('pickup', x, pickup.baseY + 0.6, z);
    return { title, items, source: 'floor', x, z };
  }

  /**
   * Spawns item pickups around (x, y, z), resting on the world ground.
   * Used for chest bursts, dropped items and death drops.
   */
  spawnPickups(x: number, y: number, z: number, items: ItemStack[], opts: LootSpawnOpts = {}): void {
    if (this.disposed) return;
    const stacks = normalizeStacks(items);
    if (stacks.length === 0) return;
    const cx = finiteOr(x, 0);
    const cz = finiteOr(z, 0);
    const cy = finiteOr(y, NaN);
    const spread = Math.max(0, finiteOr(opts.spread, stacks.length > 1 ? 1.15 : 0.25));
    const pop = opts.pop === true;
    const ttl = typeof opts.ttl === 'number' && Number.isFinite(opts.ttl) ? Math.max(0.5, opts.ttl) : Infinity;
    const n = stacks.length;

    for (let i = 0; i < n; i += 1) {
      const stack = stacks[i]!;
      let tx = cx;
      let tz = cz;
      if (spread > 0) {
        const angle = n > 1 ? (i / n) * Math.PI * 2 + (this.rng() - 0.5) * 0.9 : this.rng() * Math.PI * 2;
        const dist = spread * (0.35 + 0.65 * Math.sqrt(this.rng()));
        tx = cx + Math.sin(angle) * dist;
        tz = cz + Math.cos(angle) * dist;
      }
      const spot = this.resolveSpot(tx, tz);
      const baseY = this.groundY(spot.x, spot.z);
      const popFrom = pop ? Math.max(baseY, Math.min(baseY + 14, Number.isFinite(cy) ? cy : baseY)) : baseY;
      this.spawnPickupAt(stack, spot.x, spot.z, baseY, popFrom, pop, ttl);
    }
  }

  /** Drops 2-4 pickups at an eliminated combatant's position. */
  spawnDeathDrop(x: number, y: number, z: number, _teamId: number, tier: number, rng?: () => number): void {
    if (this.disposed) return;
    const r = typeof rng === 'function' ? rng : this.rng;
    const safeTier = Math.max(1, Math.min(3, Math.round(finiteOr(tier, 1))));
    const items: ItemStack[] = [];

    const ammoTypes = Array.isArray(AMMO_TYPES) ? (AMMO_TYPES as unknown as string[]) : [];
    let ammoType: AmmoType = 'light';
    if (ammoTypes.length > 0) {
      const picked = ammoTypes[Math.min(ammoTypes.length - 1, Math.floor(r() * ammoTypes.length))] as AmmoType;
      if (picked) ammoType = picked;
    }
    const ammoCount = Math.max(4, Math.round(finiteOr(ammoPickupLookup[ammoType], 20)));
    items.push({ kind: 'ammo', ammoType, count: ammoCount });

    // One or two rolled world items (weapon, ammo, consumable or materials).
    const rolls = 1 + Math.floor(r() * 2);
    for (let i = 0; i < rolls; i += 1) {
      const rolled = normalizeStacks(rollFloorLoot(r, safeTier as 1 | 2 | 3) as ItemStack | ItemStack[]);
      for (const stack of rolled) {
        if (items.length < 4) items.push(stack);
      }
    }
    if (items.length < 2) items.push({ kind: 'consumable', item: 'bandage', count: 2 });

    this.spawnPickups(x, y, z, items.slice(0, 4), { spread: 1.5, pop: true, ttl: 90 });
  }

  /**
   * Bots loot abstractly: nearest unopened chest (or pickup) within radius is
   * consumed and its items returned. No sound is played for bot looting.
   */
  takeForBot(x: number, z: number, radius: number = 6): ItemStack[] | null {
    if (this.disposed) return null;
    const r = Math.max(0.5, finiteOr(radius, 6));
    const r2 = r * r;

    let bestChest: ChestEntity | null = null;
    let bestChestD = r2;
    for (const c of this.chests) {
      if (c.opened) continue;
      const dx = x - c.x;
      const dz = z - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= bestChestD) {
        bestChestD = d2;
        bestChest = c;
      }
    }
    if (bestChest) return this.openChest(bestChest, true).slice();

    let bestPickup: FloorPickup | null = null;
    let bestPickupD = r2;
    for (const p of this.pickups) {
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= bestPickupD) {
        bestPickupD = d2;
        bestPickup = p;
      }
    }
    if (bestPickup) {
      const items = bestPickup.items.slice();
      this.removePickup(bestPickup);
      return items;
    }
    return null;
  }

  /** Advances animations, pop arcs, TTL expiry and distance culling. */
  update(dt: number, time: number, px: number, pz: number): void {
    if (this.disposed) return;
    const d = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const t = Number.isFinite(time) ? time : 0;
    const playerX = finiteOr(px, 0);
    const playerZ = finiteOr(pz, 0);
    this.clock += d;

    // ---- chests
    for (const c of this.chests) {
      const dx = playerX - c.x;
      const dz = playerZ - c.z;
      const visible = dx * dx + dz * dz < CULL_DIST2;
      if (c.root.visible !== visible) c.root.visible = visible;

      if (c.opened) {
        if (c.openT < 1) {
          c.openT = Math.min(1, c.openT + d * 3.0);
          const e = easeOut(c.openT);
          if (c.lid) c.lid.rotation.x = c.lidBaseX - 1.15 * e;
          else c.modelHolder.scale.y = c.baseScaleY * (1 - 0.16 * e);
        }
        continue;
      }
      if (!visible) continue;
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.4 + c.phase);
      c.ring.scale.setScalar(1.55 + pulse * 0.3);
      const h = CHEST_BEAM_HEIGHT + pulse * 0.35;
      c.beam.scale.set(1.35, h, 1.35);
      c.beam.position.y = h / 2;
    }

    // ---- pickups (iterate backwards because expiry removes entries)
    for (let i = this.pickups.length - 1; i >= 0; i -= 1) {
      const p = this.pickups[i]!;

      if (p.vy !== 0 || p.yOffset > 0) {
        p.yOffset += p.vy * d;
        p.vy -= 12 * d;
        if (p.yOffset <= 0) {
          p.yOffset = 0;
          p.vy = 0;
        }
      }

      const dx = playerX - p.x;
      const dz = playerZ - p.z;
      const visible = dx * dx + dz * dz < CULL_DIST2;
      if (p.root.visible !== visible) p.root.visible = visible;

      let fade = 1;
      if (Number.isFinite(p.ttl)) {
        const remain = p.ttl - (this.clock - p.spawnedAt);
        if (remain <= 0) {
          this.removePickupAt(i);
          continue;
        }
        if (remain < 1.2) fade = Math.max(0.05, remain / 1.2);
      }
      if (!visible) continue;

      p.visual.rotation.y += d * p.spinSpeed;
      const bob = Math.sin(t * 2.2 + p.phase) * 0.07;
      p.visual.position.y = p.hover + p.yOffset + bob;
      p.visual.scale.setScalar(fade);

      const pulse = 0.5 + 0.5 * Math.sin(t * 3.0 + p.phase);
      const baseScale = (p.rarityIdx >= 2 ? 1.05 : 0.85) + pulse * 0.14;
      p.glow.scale.setScalar(baseScale * fade);
      if (p.beam) {
        const h = p.beamHeight + pulse * 0.25;
        p.beam.scale.set(1, h, 1);
        p.beam.position.y = h / 2;
      }
    }

    // ---- burst particles
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const pt = this.particles[i]!;
      pt.age += d;
      if (pt.age >= pt.life) {
        this.scene.remove(pt.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      pt.vy -= 7 * d;
      pt.mesh.position.x += pt.vx * d;
      pt.mesh.position.y += pt.vy * d;
      pt.mesh.position.z += pt.vz * d;
      pt.mesh.rotation.x += pt.spin * d;
      pt.mesh.rotation.y += pt.spin * 0.7 * d;
      const k = Math.max(0.01, 1 - pt.age / pt.life);
      pt.mesh.scale.setScalar(pt.scale * k);
    }
  }

  getStats(): LootStats {
    let opened = 0;
    for (const c of this.chests) if (c.opened) opened += 1;
    return {
      chestsRemaining: this.chests.length - opened,
      chestsOpened: opened,
      floorItems: this.pickups.length,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.clear();
    for (const g of this.ownedGeos) g.dispose();
    this.ownedGeos.length = 0;
    for (const m of this.glowMats.values()) m.dispose();
    this.glowMats.clear();
    for (const m of this.beamMats.values()) m.dispose();
    this.beamMats.clear();
    for (const m of this.solidMats.values()) m.dispose();
    this.solidMats.clear();
    this.disposed = true;
  }

  // ------------------------------------------------------------ internals

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.ownedGeos.push(g);
    return g;
  }

  private groundY(x: number, z: number): number {
    try {
      const h = this.world.heightAt(x, z);
      return Number.isFinite(h) ? h : 0;
    } catch {
      return 0;
    }
  }

  private resolveSpot(x: number, z: number): { x: number; z: number } {
    try {
      if (typeof this.world.resolveCircle === 'function') {
        const res = this.world.resolveCircle(x, z, 0.32);
        if (res && Number.isFinite(res.x) && Number.isFinite(res.z)) return { x: res.x, z: res.z };
      }
    } catch {
      /* World collision is optional; fall back to the raw point. */
    }
    return { x, z };
  }

  private sfx(name: SoundName, x?: number, y?: number, z?: number): void {
    try {
      this.hooks?.sound?.(name, x, y, z);
    } catch {
      /* Audio must never break loot flow. */
    }
  }

  private rarityOfStack(stack: ItemStack): Rarity | null {
    return stack.kind === 'weapon' ? stack.rarity : null;
  }

  private fallbackColor(stack: ItemStack): string {
    if (stack.kind === 'weapon') {
      return rarityColorLookup[stack.rarity] ?? FALLBACK_RARITY[stack.rarity] ?? '#a8b3c2';
    }
    if (stack.kind === 'ammo') return AMMO_COLORS[stack.ammoType] ?? '#e0b25a';
    if (stack.kind === 'consumable') return CONSUMABLE_COLORS[stack.item] ?? '#7fd1ae';
    return materialLookup[stack.material]?.color ?? MATERIAL_COLORS[stack.material] ?? '#b98552';
  }

  private fallbackName(stack: ItemStack): string {
    if (stack.kind === 'weapon') {
      const def = weaponLookup[stack.weaponId];
      return def?.name ?? titleCase(stack.weaponId);
    }
    if (stack.kind === 'ammo') return `${titleCase(stack.ammoType)} Ammo`;
    if (stack.kind === 'consumable') {
      return consumableLookup[stack.item]?.name ?? titleCase(stack.item);
    }
    return materialLookup[stack.material]?.name ?? titleCase(stack.material);
  }

  /** Item label + color + rarity, preferring logic.describeItem with a safe fallback. */
  private describe(stack: ItemStack): ItemDesc {
    let d: Partial<ItemDesc> | null = null;
    try {
      d = describeItem(stack) as Partial<ItemDesc> | null;
    } catch {
      d = null;
    }
    const rarity = (d && d.rarity !== undefined ? d.rarity : this.rarityOfStack(stack)) ?? null;
    const color = d && typeof d.color === 'string' && d.color ? d.color : this.fallbackColor(stack);
    const name = d && typeof d.name === 'string' && d.name ? d.name : this.fallbackName(stack);
    const kindLabel = d && typeof d.kindLabel === 'string' ? d.kindLabel : stack.kind;
    return { name, color, rarity, kindLabel };
  }

  private makeChestModel(): THREE.Group | null {
    const a = this.assets as unknown as {
      paths?: { chests?: string[] };
      chests?: string[];
      cloneToHeight?: (path: string, targetHeight: number, anchor?: 'feet' | 'center') => THREE.Group | null;
    };
    const path = a.paths?.chests?.[0] ?? a.chests?.[0];
    if (!path || typeof a.cloneToHeight !== 'function') return null;
    try {
      const g = a.cloneToHeight(path, 1.0, 'feet');
      return g ?? null;
    } catch {
      return null;
    }
  }

  private makeFallbackChest(): THREE.Group {
    const g = new THREE.Group();
    const body = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.92, 0.5, 0.62)), this.getSolidMat('#8a5a2b'));
    body.position.y = 0.25;
    const lid = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.98, 0.2, 0.68)), this.getSolidMat('#a86a32'));
    lid.name = 'lid';
    lid.position.y = 0.6;
    const band = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.16, 0.56, 0.66)), this.getSolidMat('#ffc24a'));
    band.position.y = 0.34;
    g.add(body, lid, band);
    return g;
  }

  private makeWeaponModel(weaponId: string): THREE.Group | null {
    const def = weaponLookup[weaponId];
    const key = weaponKeyFor(weaponId, def?.category ?? null);
    const a = this.assets as unknown as {
      weaponModel?: (key: string) => THREE.Group | null | undefined;
      paths?: { weapons?: Record<string, string> };
      cloneToHeight?: (path: string, targetHeight: number, anchor?: 'feet' | 'center') => THREE.Group | null;
    };
    let raw: THREE.Group | null = null;
    try {
      if (typeof a.weaponModel === 'function') {
        raw = (key ? a.weaponModel(key) : null) ?? a.weaponModel(weaponId) ?? null;
      }
      if (!raw && key && typeof a.cloneToHeight === 'function') {
        const path = a.paths?.weapons?.[key];
        if (path) raw = a.cloneToHeight(path, 0.9, 'center');
      }
    } catch {
      raw = null;
    }
    if (!raw) return this.makeFallbackWeapon(weaponId);
    let clone: THREE.Group;
    try {
      clone = raw.clone(true);
    } catch {
      clone = raw;
    }
    return normalizeClone(clone, 0.95);
  }

  private makeFallbackWeapon(weaponId: string): THREE.Group {
    const def = weaponLookup[weaponId];
    const stack = { kind: 'weapon', weaponId, rarity: 'common' as Rarity } as ItemStack;
    const color = this.fallbackColor(stack);
    const g = new THREE.Group();
    const key = weaponKeyFor(weaponId, def?.category ?? null);
    if (key === 'rocket') {
      const tube = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.07, 0.07, 0.95, 8)), this.getSolidMat(color));
      tube.rotation.z = Math.PI / 2;
      g.add(tube);
    } else if (key === 'pickaxe') {
      const handle = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.08, 0.85, 0.08)), this.getSolidMat('#9b7653'));
      const head = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.42, 0.1, 0.1)), this.getSolidMat(color));
      head.position.y = 0.4;
      g.add(handle, head);
    } else {
      const body = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.72, 0.11, 0.14)), this.getSolidMat(color));
      const grip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.13, 0.24, 0.12)), this.getSolidMat('#2d3748'));
      grip.position.set(-0.16, -0.14, 0);
      g.add(body, grip);
    }
    return g;
  }

  private getGlowMat(color: string): THREE.MeshBasicMaterial {
    const key = color.toLowerCase();
    let mat = this.glowMats.get(key);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      this.glowMats.set(key, mat);
    }
    return mat;
  }

  private getBeamMat(color: string): THREE.MeshBasicMaterial {
    const key = color.toLowerCase();
    let mat = this.beamMats.get(key);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      this.beamMats.set(key, mat);
    }
    return mat;
  }

  private getSolidMat(color: string): THREE.MeshStandardMaterial {
    const key = color.toLowerCase();
    let mat = this.solidMats.get(key);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.58,
        metalness: 0.06,
        emissive: color,
        emissiveIntensity: 0.12,
      });
      this.solidMats.set(key, mat);
    }
    return mat;
  }

  private addChest(def: ChestSpawnDef, tier: number, items: ItemStack[]): void {
    const x = finiteOr(def.x, 0);
    const z = finiteOr(def.z, 0);
    const y = this.groundY(x, z);
    const phase = this.visualRng() * Math.PI * 2;

    const root = new THREE.Group();
    root.position.set(x, y, z);
    root.rotation.y = this.visualRng() * Math.PI * 2;

    const modelHolder = new THREE.Group();
    const model = this.makeChestModel() ?? this.makeFallbackChest();
    modelHolder.add(model);
    root.add(modelHolder);

    let lid: THREE.Object3D | null = null;
    try {
      lid = findLidNode(model);
    } catch {
      lid = null;
    }
    const lidBaseX = lid ? lid.rotation.x : 0;

    const gold = '#ffc24a';
    const ring = new THREE.Mesh(this.glowGeo, this.getGlowMat(gold));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    ring.scale.setScalar(1.7);
    ring.renderOrder = 2;
    root.add(ring);

    const beam = new THREE.Mesh(this.beamGeo, this.getBeamMat(gold));
    beam.scale.set(1.35, CHEST_BEAM_HEIGHT, 1.35);
    beam.position.y = CHEST_BEAM_HEIGHT / 2;
    beam.renderOrder = 1;
    root.add(beam);

    this.scene.add(root);

    const chest: ChestEntity = {
      id: String(def.id ?? `chest_${this.chests.length}`),
      poiId: String(def.poiId ?? ''),
      x,
      y,
      z,
      tier,
      opened: false,
      items,
      root,
      modelHolder,
      lid,
      lidBaseX,
      baseScaleY: modelHolder.scale.y,
      ring,
      beam,
      openT: 0,
      phase,
    };
    this.chests.push(chest);
  }

  private spawnPickupAt(
    stack: ItemStack,
    x: number,
    z: number,
    baseY: number,
    popFromY: number,
    pop: boolean,
    ttl: number,
  ): void {
    const desc = this.describe(stack);
    const rarityIdx = desc.rarity ? (RARITY_INDEX[desc.rarity] ?? 0) : -1;

    const root = new THREE.Group();
    root.position.set(x, baseY, z);

    const glow = new THREE.Mesh(this.glowGeo, this.getGlowMat(desc.color));
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.05;
    glow.scale.setScalar(rarityIdx >= 2 ? 1.05 : 0.85);
    glow.renderOrder = 2;
    root.add(glow);

    let beam: THREE.Mesh | null = null;
    let beamHeight = 0;
    if (rarityIdx >= 2) {
      beamHeight = rarityIdx >= 4 ? 3.0 : rarityIdx === 3 ? 2.4 : 1.9;
      beam = new THREE.Mesh(this.beamGeo, this.getBeamMat(desc.color));
      beam.scale.set(1, beamHeight, 1);
      beam.position.y = beamHeight / 2;
      beam.renderOrder = 1;
      root.add(beam);
    }

    const visual = new THREE.Group();
    const kind = stack.kind;
    if (kind === 'weapon') {
      const model = this.makeWeaponModel(stack.weaponId);
      if (model) visual.add(model);
      else visual.add(this.makeFallbackWeapon(stack.weaponId));
    } else if (kind === 'consumable') {
      const mesh = new THREE.Mesh(this.orbGeo, this.getSolidMat(desc.color));
      mesh.scale.set(1, 1.15, 1);
      visual.add(mesh);
    } else if (kind === 'ammo') {
      const mesh = new THREE.Mesh(this.ammoGeo, this.getSolidMat(desc.color));
      visual.add(mesh);
    } else {
      const mesh = new THREE.Mesh(this.blockGeo, this.getSolidMat(desc.color));
      mesh.scale.setScalar(0.85);
      visual.add(mesh);
    }
    const hover = kind === 'weapon' ? 0.78 : 0.62;
    visual.position.y = hover;
    root.add(visual);

    this.scene.add(root);

    const phase = this.visualRng() * Math.PI * 2;
    const popStart = pop ? Math.max(0, Math.min(14, popFromY - baseY + 0.35)) : 0;
    const pickup: FloorPickup = {
      id: this.nextPickupId++,
      items: [stack],
      title: desc.name,
      color: desc.color,
      rarityIdx,
      x,
      baseY,
      z,
      root,
      visual,
      glow,
      beam,
      beamHeight,
      spawnedAt: this.clock,
      ttl,
      phase,
      spinSpeed: 0.55 + this.rng() * 0.45,
      yOffset: popStart,
      vy: pop ? 2.4 + this.rng() * 1.0 : 0,
      hover,
    };
    this.pickups.push(pickup);
  }

  private openChest(chest: ChestEntity, silent: boolean): ItemStack[] {
    if (chest.opened) return [];
    chest.opened = true;
    chest.openT = 0;
    chest.ring.visible = false;
    chest.beam.visible = false;
    if (!silent) {
      this.sfx('chest', chest.x, chest.y + 0.5, chest.z);
      const colors = chest.items.map((it) => this.describe(it).color);
      this.spawnBurst(chest.x, chest.y, chest.z, colors, Math.min(7, 3 + chest.items.length));
    }
    return chest.items.slice();
  }

  private spawnBurst(x: number, y: number, z: number, colors: string[], count: number): void {
    const n = Math.max(1, Math.min(8, count));
    for (let i = 0; i < n; i += 1) {
      const color = colors.length > 0 ? colors[i % colors.length]! : '#ffc24a';
      const mesh = new THREE.Mesh(this.shardGeo, this.getGlowMat(color));
      mesh.position.set(x, y + 0.7, z);
      const angle = this.visualRng() * Math.PI * 2;
      const speed = 1.3 + this.visualRng() * 2.0;
      const life = 0.55 + this.visualRng() * 0.35;
      const scale = 0.7 + this.visualRng() * 0.7;
      mesh.scale.setScalar(scale);
      mesh.renderOrder = 3;
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        vx: Math.sin(angle) * speed,
        vy: 2.2 + this.visualRng() * 2.2,
        vz: Math.cos(angle) * speed,
        age: 0,
        life,
        spin: (this.visualRng() - 0.5) * 9,
        scale,
      });
    }
  }

  private findTarget(px: number, py: number, pz: number): LootTarget | null {
    const x = finiteOr(px, 0);
    const y = finiteOr(py, NaN);
    const z = finiteOr(pz, 0);
    const hasY = Number.isFinite(y);
    let best: LootTarget | null = null;

    for (const c of this.chests) {
      if (c.opened) continue;
      const dx = x - c.x;
      const dz = z - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > CHEST_RANGE * CHEST_RANGE) continue;
      if (hasY && Math.abs(y - c.y) > VERTICAL_REACH) continue;
      if (!best || d2 < best.d2) best = { kind: 'chest', chest: c, d2 };
    }

    for (const p of this.pickups) {
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > PICKUP_RANGE * PICKUP_RANGE) continue;
      if (hasY && Math.abs(y - p.baseY) > VERTICAL_REACH) continue;
      if (!best || d2 < best.d2) best = { kind: 'floor', pickup: p, d2 };
    }
    return best;
  }

  private removePickup(pickup: FloorPickup): void {
    const i = this.pickups.indexOf(pickup);
    if (i >= 0) this.removePickupAt(i);
  }

  private removePickupAt(index: number): void {
    const p = this.pickups[index];
    if (!p) return;
    this.scene.remove(p.root);
    this.pickups.splice(index, 1);
  }
}
