/**
 * Dropfall - shared combat helpers (original code).
 * Pure math + explosion resolution. Used by the player and the engine.
 */
import type { CombatTarget, HitInfo, Rarity, Vec3, WeaponDef } from '../contracts';
import { RARITY_MULT, WEAPON_MAP } from './logic';

export type Rng = () => number;

/** Multiplier for a weapon rarity, with a safe fallback. */
export function rarityDamageMult(rarity: Rarity | null | undefined): number {
  if (!rarity) return 1;
  const table = RARITY_MULT as Record<string, number> | undefined;
  const v = table ? table[rarity] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : 1;
}

/**
 * Final damage of one bullet/pellet. Accepts a weapon id or a weapon-like object.
 * Headshots multiply by the weapon's headshot multiplier; rarity multiplies everything.
 */
export function computeShotDamage(
  weapon: string | Pick<WeaponDef, 'damage' | 'headshotMult'>,
  rarity: Rarity,
  headshot: boolean,
): number {
  const def =
    typeof weapon === 'string'
      ? (WEAPON_MAP as Record<string, WeaponDef | undefined>)[weapon]
      : weapon;
  if (!def) return 0;
  const base = def.damage * rarityDamageMult(rarity) * (headshot ? Math.max(1, def.headshotMult) : 1);
  return Math.max(1, Math.round(base));
}

/** Builds a random direction inside a cone of `spreadDeg` degrees (half-angle) around `dir`. */
export function spreadDir(dir: Vec3, spreadDeg: number, rng: Rng = Math.random): Vec3 {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (len < 1e-6) return { x: 0, y: 0, z: 1 };
  const fx = dir.x / len;
  const fy = dir.y / len;
  const fz = dir.z / len;
  const deg = Math.max(0, spreadDeg);
  if (deg < 1e-4) return { x: fx, y: fy, z: fz };

  // Orthonormal basis around the forward vector.
  let ux: number;
  let uy: number;
  let uz: number;
  if (Math.abs(fy) < 0.95) {
    // u = normalize(cross(up, f))
    ux = fz;
    uy = 0;
    uz = -fx;
  } else {
    // f is nearly vertical: use right vector instead.
    ux = 1;
    uy = 0;
    uz = 0;
  }
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  // v = cross(f, u)
  const vx = fy * uz - fz * uy;
  const vy = fz * ux - fx * uz;
  const vz = fx * uy - fy * ux;

  const angle = (deg * Math.PI) / 180;
  const cosMax = Math.cos(angle);
  // Uniform sample over the spherical cap.
  const cosT = 1 - rng() * (1 - cosMax);
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const phi = rng() * Math.PI * 2;
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const x = fx * cosT + (ux * cp + vx * sp) * sinT;
  const y = fy * cosT + (uy * cp + vy * sp) * sinT;
  const z = fz * cosT + (uz * cp + vz * sp) * sinT;
  const l = Math.hypot(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/** Ray versus sphere. Returns the nearest non-negative hit distance, or null. */
export function raySphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
): number | null {
  const mx = ox - cx;
  const my = oy - cy;
  const mz = oz - cz;
  const c = mx * mx + my * my + mz * mz - r * r;
  if (c <= 0) return 0; // origin inside sphere
  const b = mx * dx + my * dy + mz * dz;
  if (b > 0) return null; // moving away
  const a = dx * dx + dy * dy + dz * dz;
  if (a < 1e-9) return null;
  const disc = b * b - a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / a;
  return t >= 0 ? t : null;
}

/** Distance between an explosion center and a target's aim point. */
function targetDistance(x: number, y: number, z: number, target: CombatTarget): number {
  const p = target.getTargetPoint();
  return Math.hypot(p.x - x, p.y - y, p.z - z);
}

export interface ExplosionOptions {
  x: number;
  y: number;
  z: number;
  radius: number;
  damage: number;
  weaponId: string;
  ownerTeam: number;
  fromPlayer: boolean;
  targets: CombatTarget[];
  /** The attacker itself (rocket jumps/self damage). */
  self?: CombatTarget | null;
  selfFactor?: number;
  /** Optional callback that damages structures in the blast. */
  damagePieces?: (x: number, y: number, z: number, radius: number, damage: number, fromPlayer: boolean) => number;
  /** Target id to skip (usually the attacker, already handled as `self`). */
  skipId?: string;
}

export interface ExplosionSummary {
  hits: number;
  kills: number;
  selfDamage: number;
  pieces: number;
}

/**
 * Resolves one explosion: enemies take falloff damage, teammates are ignored,
 * the attacker can hurt itself at reduced power, structures are handled by callback.
 */
export function applyExplosion(opts: ExplosionOptions): ExplosionSummary {
  const { x, y, z, radius, damage, weaponId, ownerTeam, fromPlayer, targets } = opts;
  const summary: ExplosionSummary = { hits: 0, kills: 0, selfDamage: 0, pieces: 0 };
  if (!(radius > 0) || !(damage > 0)) return summary;
  const infoBase = { fromPlayer, fromTeam: ownerTeam, weaponId, kind: 'explosion' as const };

  for (const target of targets) {
    if (!target || !target.alive) continue;
    if (opts.skipId && target.id === opts.skipId) continue;
    if (target.teamId === ownerTeam) continue;
    const dist = targetDistance(x, y, z, target);
    if (dist > radius) continue;
    const falloff = 1 - 0.65 * (dist / radius);
    const dmg = Math.max(1, Math.round(damage * falloff));
    const p = target.getTargetPoint();
    const dl = Math.hypot(p.x - x, p.z - z) || 1;
    const info: HitInfo = {
      ...infoBase,
      damage: dmg,
      dirX: (p.x - x) / dl,
      dirZ: (p.z - z) / dl,
      sourceX: x,
      sourceZ: z,
    };
    const wasAlive = target.alive;
    target.takeHit(dmg, info);
    summary.hits += 1;
    if (wasAlive && !target.alive) summary.kills += 1;
  }

  const self = opts.self;
  const selfFactor = opts.selfFactor ?? 0;
  if (self && self.alive && selfFactor > 0) {
    const dist = targetDistance(x, y, z, self);
    if (dist <= radius) {
      const falloff = 1 - 0.65 * (dist / radius);
      const dmg = Math.max(1, Math.round(damage * selfFactor * falloff));
      self.takeHit(dmg, { ...infoBase, damage: dmg, sourceX: x, sourceZ: z });
      summary.selfDamage = dmg;
    }
  }

  if (opts.damagePieces) {
    summary.pieces = opts.damagePieces(x, y, z, radius, damage, fromPlayer);
  }
  return summary;
}

/** Minimal structural view of the building system needed for blast damage. */
export interface PieceCaster {
  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ): { piece: { id: string; teamId?: number; alive?: boolean }; dist: number } | null;
  damagePiece(id: string, amount: number, fromPlayer: boolean): unknown;
}

const BLAST_DIRS: Vec3[] = (() => {
  const out: Vec3[] = [];
  // 6 axes + 8 diagonals + 12 edge diagonals.
  for (const x of [-1, 0, 1]) {
    for (const y of [-1, 0, 1]) {
      for (const z of [-1, 0, 1]) {
        if (x === 0 && y === 0 && z === 0) continue;
        const l = Math.hypot(x, y, z);
        out.push({ x: x / l, y: y / l, z: z / l });
      }
    }
  }
  return out;
})();

/**
 * Damages every build piece that can be reached by a short ray fan from the blast
 * center. Works with only `raycast` and `damagePiece`; each piece is hit once.
 */
export function damagePiecesInRadius(
  building: PieceCaster | null | undefined,
  x: number,
  y: number,
  z: number,
  radius: number,
  damage: number,
  fromPlayer: boolean,
): number {
  if (!building || !(radius > 0) || !(damage > 0)) return 0;
  const hitIds = new Set<string>();
  let count = 0;
  // Two vertical origins so low ground blasts still reach walls, and high blasts reach floors.
  const origins: Array<{ ox: number; oy: number; oz: number; scale: number }> = [
    { ox: x, oy: y + 0.25, oz: z, scale: 1 },
    { ox: x, oy: y + 1.1, oz: z, scale: 0.8 },
    { ox: x, oy: y - 1.6, oz: z, scale: 0.8 },
  ];
  for (const origin of origins) {
    for (const d of BLAST_DIRS) {
      let hit: { piece: { id: string }; dist: number } | null = null;
      try {
        hit = building.raycast(origin.ox, origin.oy, origin.oz, d.x, d.y, d.z, radius);
      } catch {
        hit = null;
      }
      if (!hit || !hit.piece || hit.dist > radius + 0.01) continue;
      const id = hit.piece.id;
      if (hitIds.has(id)) continue;
      hitIds.add(id);
      const falloff = 1 - 0.5 * Math.min(1, Math.max(0, hit.dist / radius));
      const dmg = Math.max(1, Math.round(damage * origin.scale * falloff));
      try {
        building.damagePiece(id, dmg, fromPlayer);
      } catch {
        /* piece may already be gone */
      }
      count += 1;
    }
  }
  return count;
}
