import { describe, expect, it } from 'vitest';
import type { CombatTarget, HitInfo, Vec3 } from '../src/contracts';
import {
  applyExplosion,
  computeShotDamage,
  damagePiecesInRadius,
  rarityDamageMult,
  raySphere,
  spreadDir,
  type PieceCaster,
} from '../src/game/combat';

function makeTarget(id: string, teamId: number, x: number, y: number, z: number, hp = 100): CombatTarget & { hp: number; lastHit: HitInfo | null } {
  const t = {
    id,
    name: id,
    teamId,
    isPlayer: false,
    isAlly: false,
    alive: true,
    x,
    y,
    z,
    radius: 0.42,
    height: 1.8,
    hp,
    lastHit: null as HitInfo | null,
    getTargetPoint(): Vec3 {
      return { x: t.x, y: t.y + 1.0, z: t.z };
    },
    takeHit(damage: number, info: HitInfo): void {
      t.hp = Math.max(0, t.hp - damage);
      t.lastHit = info;
      if (t.hp <= 0) t.alive = false;
    },
  };
  return t;
}

describe('raySphere', () => {
  it('returns the entry distance of a direct hit', () => {
    const t = raySphere(0, 0, 0, 0, 0, 1, 0, 0, 10, 1);
    expect(t).toBeCloseTo(9, 5);
  });

  it('returns null for a miss', () => {
    expect(raySphere(0, 0, 0, 0, 0, 1, 5, 0, 10, 1)).toBeNull();
  });

  it('returns null when the sphere is behind the ray', () => {
    expect(raySphere(0, 0, 0, 0, 0, 1, 0, 0, -10, 1)).toBeNull();
  });

  it('returns 0 when the origin is inside the sphere', () => {
    expect(raySphere(0, 0, 0, 0, 0, 1, 0, 0, 0.2, 1)).toBe(0);
  });
});

describe('spreadDir', () => {
  it('keeps every sampled direction within the cone and normalized', () => {
    let seed = 12345;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const forward = { x: 0, y: 0, z: 1 };
    const maxRad = (5 * Math.PI) / 180;
    for (let i = 0; i < 300; i += 1) {
      const d = spreadDir(forward, 5, rng);
      const len = Math.hypot(d.x, d.y, d.z);
      expect(len).toBeCloseTo(1, 5);
      expect(d.z).toBeGreaterThan(0);
      const angle = Math.acos(Math.min(1, Math.max(-1, d.z / len)));
      expect(angle).toBeLessThanOrEqual(maxRad + 1e-6);
    }
  });

  it('returns the same direction for zero spread', () => {
    const d = spreadDir({ x: 0, y: 0, z: 3 }, 0);
    expect(d.x).toBe(0);
    expect(d.y).toBe(0);
    expect(d.z).toBeCloseTo(1, 8);
  });

  it('handles a nearly vertical forward vector', () => {
    const d = spreadDir({ x: 0, y: 1, z: 0 }, 2);
    expect(d.y).toBeGreaterThan(0.99);
    expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 6);
  });
});

describe('damage multipliers', () => {
  it('uses a neutral fallback for unknown rarity', () => {
    expect(rarityDamageMult(null)).toBe(1);
    expect(rarityDamageMult('rare')).toBeGreaterThan(1);
  });

  it('scales damage and headshots', () => {
    const body = computeShotDamage({ damage: 30, headshotMult: 1.5 }, 'common', false);
    const head = computeShotDamage({ damage: 30, headshotMult: 1.5 }, 'common', true);
    const legendary = computeShotDamage({ damage: 30, headshotMult: 1 }, 'legendary', false);
    expect(body).toBe(30);
    expect(head).toBe(45);
    expect(legendary).toBeGreaterThan(body);
  });
});

describe('applyExplosion', () => {
  it('hits enemies with falloff, ignores teammates, and hurts the attacker separately', () => {
    const near = makeTarget('near', 2, 3, 0, 0, 60);
    const far = makeTarget('far', 2, 7, 0, 0, 200);
    const outside = makeTarget('outside', 2, 12, 0, 0, 200);
    const ally = makeTarget('ally', 0, 2, 0, 0, 200);
    const self = makeTarget('self', 0, 0, 0, 0, 200);
    const result = applyExplosion({
      x: 0,
      y: 0,
      z: 0,
      radius: 8,
      damage: 100,
      weaponId: 'rpg',
      ownerTeam: 0,
      fromPlayer: true,
      targets: [near, far, outside, ally],
      self,
      selfFactor: 0.5,
      skipId: 'self',
    });
    expect(result.hits).toBe(2);
    expect(near.alive).toBe(false);
    expect(far.hp).toBeLessThan(200);
    expect(far.hp).toBeGreaterThan(100);
    expect(outside.hp).toBe(200);
    expect(ally.hp).toBe(200);
    expect(self.hp).toBeLessThan(200);
    expect(result.selfDamage).toBeGreaterThan(0);
    expect(near.lastHit?.fromPlayer).toBe(true);
    expect(near.lastHit?.kind).toBe('explosion');
  });

  it('does not hurt the attacker when selfFactor is zero', () => {
    const self = makeTarget('self', 0, 0, 0, 0, 200);
    const result = applyExplosion({
      x: 0,
      y: 0,
      z: 0,
      radius: 5,
      damage: 50,
      weaponId: 'rpg',
      ownerTeam: 0,
      fromPlayer: true,
      targets: [],
      self,
      selfFactor: 0,
    });
    expect(self.hp).toBe(200);
    expect(result.selfDamage).toBe(0);
  });

  it('calls the structure damage callback', () => {
    let called = 0;
    applyExplosion({
      x: 0,
      y: 0,
      z: 0,
      radius: 6,
      damage: 80,
      weaponId: 'rpg',
      ownerTeam: 0,
      fromPlayer: true,
      targets: [],
      damagePieces: () => {
        called += 1;
        return 3;
      },
    });
    expect(called).toBe(1);
  });
});

describe('damagePiecesInRadius', () => {
  it('damages each reachable piece once and skips pieces outside the radius', () => {
    const damaged: Array<{ id: string; amount: number; fromPlayer: boolean }> = [];
    const fakeBuilding: PieceCaster = {
      raycast(ox, _oy, _oz, dx, dy, dz, maxDist) {
        // A wall 2m in front along +Z; all rays with forward Z component hit it.
        if (dz > 0.2 && dy >= -0.2) {
          const t = 2 / dz;
          if (t > 0 && t <= maxDist) return { piece: { id: 'wall-1' }, dist: t };
        }
        return null;
      },
      damagePiece(id, amount, fromPlayer) {
        damaged.push({ id, amount, fromPlayer });
        return { destroyed: false };
      },
    };
    const count = damagePiecesInRadius(fakeBuilding, 0, 0, 0, 6, 100, true);
    expect(count).toBe(1);
    expect(damaged.length).toBe(1);
    expect(damaged[0]?.id).toBe('wall-1');
    expect(damaged[0]?.amount).toBeGreaterThan(50);
    expect(damaged[0]?.amount).toBeLessThanOrEqual(100);
    expect(damaged[0]?.fromPlayer).toBe(true);
    expect(damagePiecesInRadius(null, 0, 0, 0, 6, 100, true)).toBe(0);
  });
});
