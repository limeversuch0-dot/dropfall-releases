import { beforeEach, describe, expect, it } from 'vitest';
import type { ItemStack, Rarity } from '../src/contracts';
import * as L from '../src/game/logic';

function isStack(s: ItemStack): boolean {
  switch (s.kind) {
    case 'weapon':
      return !!L.WEAPON_MAP[s.weaponId] && L.RARITY_ORDER.includes(s.rarity);
    case 'ammo':
      return L.AMMO_TYPES.includes(s.ammoType) && s.count > 0;
    case 'consumable':
      return !!L.CONSUMABLES[s.item] && s.count > 0;
    case 'materials':
      return s.material in L.MATERIALS && s.count > 0;
  }
}

describe('Dropfall logic core', () => {
  it('exposes the expected counts for weapons, consumables, ammo and build pieces', () => {
    expect(L.WEAPONS).toHaveLength(8);
    expect(Object.keys(L.WEAPON_MAP)).toHaveLength(8);
    expect(L.CONSUMABLE_LIST).toHaveLength(4);
    expect(L.AMMO_TYPES).toHaveLength(5);
    expect(Object.keys(L.BUILD_PIECES)).toEqual(['wall', 'floor', 'ramp', 'roof']);
    expect(L.GAME_NAME).toBe('Dropfall');
    expect(L.SAVE_KEY).toBe('dropfall_save_v1');
    expect(L.BUILD_MAX_PIECES).toBe(220);
    expect(L.BUILD_GRID).toBe(4);
  });

  it('has well-formed weapon definitions', () => {
    for (const w of L.WEAPONS) {
      expect(w.name.length).toBeGreaterThan(2);
      expect(w.damage).toBeGreaterThan(0);
      expect(w.fireRate).toBeGreaterThan(0);
      expect(w.buildDamage).toBeGreaterThan(0);
      expect(w.range).toBeGreaterThan(0);
      expect(w.color).toBe(L.RARITY_COLORS.common);
    }
    expect(L.WEAPON_MAP.pickaxe!.category).toBe('harvest');
    expect(L.WEAPON_MAP.pickaxe!.ammoType).toBeNull();
    expect(L.WEAPON_MAP.rpg!.projectile).toBe('rocket');
    expect(L.WEAPON_MAP.rpg!.explosionRadius).toBe(6.5);
    expect(L.WEAPON_MAP.shotgun!.pellets).toBe(9);
    expect(L.WEAPON_MAP.rifle!.automatic).toBe(true);
    expect(L.WEAPON_MAP.sniper!.magazine).toBe(1);
    for (const w of L.WEAPONS) {
      if (w.id === 'pickaxe') continue;
      expect(w.ammoType).not.toBeNull();
      expect(w.magazine).toBeGreaterThan(0);
      expect(w.reloadTime).toBeGreaterThan(0);
    }
  });

  it('places all 7 original POIs inside the island and away from the arena', () => {
    expect(L.POIS).toHaveLength(7);
    expect(new Set(L.POIS.map((p) => p.id)).size).toBe(7);
    expect(new Set(L.POIS.map((p) => p.name)).size).toBe(7);
    for (const p of L.POIS) {
      const d = Math.hypot(p.x, p.z);
      expect(d).toBeGreaterThanOrEqual(70);
      expect(d + p.radius * 0.68).toBeLessThanOrEqual(L.MAP.half);
      expect(p.groundY).toBeGreaterThanOrEqual(3);
      expect(p.groundY).toBeLessThanOrEqual(11);
      expect([1, 2, 3]).toContain(p.tier);
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(L.POIS.some((p) => p.tier === 3)).toBe(true);
  });

  it('keeps the arena and spawn points consistent', () => {
    expect(L.ARENA.flatRadius).toBeGreaterThan(L.ARENA.half);
    for (const s of [L.ARENA_SPAWNS.you, L.ARENA_SPAWNS.ally, ...L.ARENA_SPAWNS.enemies]) {
      expect(Math.abs(s.x)).toBeLessThan(L.ARENA.half - 2);
      expect(Math.abs(s.z)).toBeLessThan(L.ARENA.half - 2);
    }
  });

  it('generates 8-14 deterministic buildings for every POI', () => {
    expect(L.POI_BUILDINGS.length).toBeGreaterThanOrEqual(56);
    expect(L.POI_BUILDINGS.length).toBeLessThanOrEqual(98);
    for (const poi of L.POIS) {
      const list = L.POI_BUILDINGS.filter((b) => b.poiId === poi.id);
      expect(list.length).toBeGreaterThanOrEqual(8);
      expect(list.length).toBeLessThanOrEqual(14);
      for (const b of list) {
        expect(b.w).toBeGreaterThanOrEqual(7);
        expect(b.w).toBeLessThanOrEqual(18);
        expect(b.d).toBeGreaterThanOrEqual(6);
        expect(b.d).toBeLessThanOrEqual(14);
        expect(b.h).toBeGreaterThanOrEqual(4);
        expect(b.h).toBeLessThanOrEqual(11);
        expect([0, 90, 180, 270]).toContain(b.rot);
        expect(b.style).toBeGreaterThanOrEqual(0);
        expect(b.style).toBeLessThanOrEqual(19);
        const halfDiag = Math.hypot(b.w / 2, b.d / 2);
        expect(Math.hypot(b.x - poi.x, b.z - poi.z) + halfDiag).toBeLessThanOrEqual(poi.radius * 0.68 + 0.2);
      }
    }
    expect(new Set(L.POI_BUILDINGS.map((b) => b.id)).size).toBe(L.POI_BUILDINGS.length);
  });

  it('buildings do not overlap and leave a clear circle at each POI center', () => {
    for (let i = 0; i < L.POI_BUILDINGS.length; i += 1) {
      const a = L.POI_BUILDINGS[i]!;
      const poi = L.POI_MAP[a.poiId]!;
      const nx = L.clamp(poi.x, a.x - a.w / 2, a.x + a.w / 2);
      const nz = L.clamp(poi.z, a.z - a.d / 2, a.z + a.d / 2);
      expect(Math.hypot(nx - poi.x, nz - poi.z)).toBeGreaterThanOrEqual(6.95);
      for (let j = i + 1; j < L.POI_BUILDINGS.length; j += 1) {
        const b = L.POI_BUILDINGS[j]!;
        if (a.poiId !== b.poiId) continue;
        const overlapX = Math.abs(a.x - b.x) < (a.w + b.w) / 2;
        const overlapZ = Math.abs(a.z - b.z) < (a.d + b.d) / 2;
        expect(overlapX && overlapZ).toBe(false);
      }
    }
  });

  it('building footprints match the helper output', () => {
    const b = L.POI_BUILDINGS[0]!;
    const f = L.buildingFootprint(b);
    expect(f.x1 - f.x0).toBeCloseTo(b.w, 5);
    expect(f.z1 - f.z0).toBeCloseTo(b.d, 5);
  });

  it('spawns 35 chests and 70 floor loot spots outside buildings', () => {
    expect(L.CHEST_SPAWNS).toHaveLength(35);
    expect(L.FLOOR_LOOT_SPAWNS).toHaveLength(70);
    for (const list of [L.CHEST_SPAWNS, L.FLOOR_LOOT_SPAWNS]) {
      const per = new Map<string, number>();
      for (const s of list) {
        const poi = L.POI_MAP[s.poiId]!;
        per.set(s.poiId, (per.get(s.poiId) ?? 0) + 1);
        expect(s.tier).toBe(poi.tier);
        expect(L.dist2D(s.x, s.z, poi.x, poi.z)).toBeLessThanOrEqual(poi.radius * 0.6 + 0.2);
        for (const b of L.POI_BUILDINGS.filter((x) => x.poiId === poi.id)) {
          const inside = Math.abs(s.x - b.x) < b.w / 2 && Math.abs(s.z - b.z) < b.d / 2;
          expect(inside).toBe(false);
        }
      }
      expect([...per.values()].every((n) => n === (list === L.CHEST_SPAWNS ? 5 : 10))).toBe(true);
    }
  });

  it('orders rarities with rising multipliers and readable colours', () => {
    expect(L.RARITY_ORDER).toEqual(['common', 'uncommon', 'rare', 'epic', 'legendary']);
    for (let i = 1; i < L.RARITY_ORDER.length; i += 1) {
      expect(L.RARITY_MULT[L.RARITY_ORDER[i]!]).toBeGreaterThan(L.RARITY_MULT[L.RARITY_ORDER[i - 1]!]);
    }
    for (const r of L.RARITY_ORDER) {
      expect(L.RARITY_COLORS[r]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(L.RARITY_NAMES[r].length).toBeGreaterThan(2);
    }
  });

  it('calculates weapon damage, rarity multipliers and headshots', () => {
    expect(L.weaponDamage('pistol', 'common', false)).toBe(26);
    expect(L.weaponDamage('pistol', 'rare', false)).toBeCloseTo(29.12, 2);
    expect(L.weaponDamage('pistol', 'legendary', true)).toBeCloseTo(59.15, 2);
    expect(L.weaponDamage('sniper', 'legendary', true)).toBeCloseTo(321.75, 2);
    expect(L.weaponDamage('rpg', 'epic', true)).toBeCloseTo(72, 2);
    expect(L.weaponDamage('missing', 'rare', false)).toBe(0);
  });

  it('has a storm table that shrinks and gets deadlier', () => {
    expect(L.STORM_PHASES).toHaveLength(6);
    expect(L.STORM_INITIAL_RADIUS).toBe(340);
    for (let i = 0; i < L.STORM_PHASES.length; i += 1) {
      const p = L.STORM_PHASES[i]!;
      expect(p.wait).toBeGreaterThan(0);
      expect(p.shrink).toBeGreaterThan(0);
      expect(p.endRadius).toBeGreaterThan(0);
      if (i > 0) {
        expect(p.endRadius).toBeLessThan(L.STORM_PHASES[i - 1]!.endRadius);
        expect(p.dps).toBeGreaterThan(L.STORM_PHASES[i - 1]!.dps);
      }
    }
    expect(L.stormDamagePerSecond(0)).toBe(1);
    expect(L.stormDamagePerSecond(5)).toBe(12);
    expect(L.stormDamagePerSecond(99)).toBe(12);
    expect(L.isInStorm(0, 0, 0, 0, 10)).toBe(false);
    expect(L.isInStorm(11, 0, 0, 0, 10)).toBe(true);
  });

  it('has three modes with the right roster sizes', () => {
    expect(L.MODES.solo.bots).toBe(31);
    expect(L.MODES.solo.totalPlayers).toBe(32);
    expect(L.MODES.duo.teams).toBe(16);
    expect(L.MODES.duo.bots).toBe(30);
    expect(L.MODES.arena2v2.bots).toBe(3);
    expect(L.MODES.arena2v2.roundsToWin).toBe(2);
    for (const m of Object.values(L.MODES)) {
      expect(m.totalPlayers).toBe(m.teams * m.squadSize);
    }
    expect(L.MODES.solo.totalPlayers).toBe(L.MODES.solo.bots + 1);
    // Duo has 30 enemy bots plus one AI ally.
    expect(L.MODES.duo.totalPlayers).toBe(L.MODES.duo.bots + 2);
    expect(L.MODES.arena2v2.totalPlayers).toBe(L.MODES.arena2v2.bots + 1);
  });

  it('formats match time as M:SS', () => {
    expect(L.formatTime(0)).toBe('0:00');
    expect(L.formatTime(65)).toBe('1:05');
    expect(L.formatTime(61.9)).toBe('1:01');
    expect(L.formatTime(3599)).toBe('59:59');
    expect(L.formatTime(-5)).toBe('0:00');
    expect(L.formatTime(Number.NaN)).toBe('0:00');
  });

  it('creates deterministic mulberry32 random streams', () => {
    const a = L.createRng(1234);
    const b = L.createRng(1234);
    const c = L.createRng(1235);
    const seqA = Array.from({ length: 8 }, () => a());
    const seqB = Array.from({ length: 8 }, () => b());
    const seqC = Array.from({ length: 8 }, () => c());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('picks weighted values and skips zero-weight entries', () => {
    const rng = L.createRng(7);
    for (let i = 0; i < 50; i += 1) {
      const v = L.pickWeighted(rng, [
        { weight: 0, value: 'never' },
        { weight: 1, value: 'always' },
      ]);
      expect(v).toBe('always');
    }
    const seen = new Set<string>();
    const r2 = L.createRng(99);
    for (let i = 0; i < 400; i += 1) {
      seen.add(L.pickWeighted(r2, [{ weight: 9, value: 'a' }, { weight: 1, value: 'b' }]));
    }
    expect(seen.has('a')).toBe(true);
    expect(seen.has('b')).toBe(true);
  });

  it('rolls valid chest loot for every tier', () => {
    for (const tier of [1, 2, 3] as const) {
      const rng = L.createRng(100 + tier);
      for (let i = 0; i < 150; i += 1) {
        const loot = L.rollChestLoot(rng, tier);
        expect(loot.length).toBeGreaterThanOrEqual(3);
        expect(loot.length).toBeLessThanOrEqual(4);
        expect(loot[0]!.kind).toBe('weapon');
        expect(loot[1]!.kind).toBe('ammo');
        for (const s of loot) expect(isStack(s)).toBe(true);
        const weapon = loot[0] as Extract<ItemStack, { kind: 'weapon' }>;
        const w = L.WEAPON_MAP[weapon.weaponId]!;
        const ammo = loot[1] as Extract<ItemStack, { kind: 'ammo' }>;
        expect(w.id === 'pickaxe').toBe(false);
        expect(ammo.ammoType).toBe(w.ammoType);
      }
    }
  });

  it('gives tier 3 chests better average rarity than tier 1', () => {
    const avg = (tier: 1 | 2 | 3) => {
      const rng = L.createRng(4242 + tier);
      let sum = 0;
      for (let i = 0; i < 600; i += 1) {
        const loot = L.rollChestLoot(rng, tier);
        const w = loot[0] as Extract<ItemStack, { kind: 'weapon' }>;
        sum += L.RARITY_ORDER.indexOf(w.rarity);
      }
      return sum / 600;
    };
    expect(avg(3)).toBeGreaterThan(avg(2));
    expect(avg(2)).toBeGreaterThan(avg(1));
  });

  it('rolls valid single-stack floor loot', () => {
    for (const tier of [1, 2, 3] as const) {
      const rng = L.createRng(700 + tier);
      for (let i = 0; i < 200; i += 1) {
        const loot = L.rollFloorLoot(rng, tier);
        expect(loot).toHaveLength(1);
        expect(isStack(loot[0]!)).toBe(true);
      }
    }
  });

  it('rolls sensible bot loadouts', () => {
    for (const tier of [1, 2, 3] as const) {
      const rng = L.createRng(900 + tier);
      for (let i = 0; i < 100; i += 1) {
        const b = L.rollBotLoadout(rng, tier);
        expect(L.WEAPON_MAP[b.primary.weaponId]).toBeTruthy();
        expect(L.WEAPON_MAP[b.secondary.weaponId]).toBeTruthy();
        expect(b.primary.weaponId).not.toBe('pickaxe');
        expect(b.secondary.weaponId).not.toBe('pickaxe');
        expect(b.primary.weaponId).not.toBe(b.secondary.weaponId);
        expect(L.RARITY_ORDER).toContain(b.primary.rarity as Rarity);
        expect(b.shield).toBeGreaterThanOrEqual(0);
        expect(b.shield).toBeLessThanOrEqual(100);
        expect(b.meds).toBeGreaterThanOrEqual(1);
        expect(b.meds).toBeLessThanOrEqual(3);
        expect(b.mats.wood).toBeGreaterThan(0);
        expect(b.mats.brick).toBeGreaterThan(0);
        expect(b.mats.metal).toBeGreaterThan(0);
      }
    }
  });

  it('describes every item kind', () => {
    const w = L.describeItem({ kind: 'weapon', weaponId: 'rifle', rarity: 'epic' });
    expect(w.name).toBe('Epic Harbor AR');
    expect(w.color).toBe(L.RARITY_COLORS.epic);
    expect(w.rarity).toBe('epic');
    expect(w.kindLabel).toBe('Weapon');
    const a = L.describeItem({ kind: 'ammo', ammoType: 'shells', count: 8 });
    expect(a.name).toBe('Shells x8');
    expect(a.rarity).toBeNull();
    const c = L.describeItem({ kind: 'consumable', item: 'medkit', count: 2 });
    expect(c.name).toBe('Med Kit x2');
    expect(c.kindLabel).toBe('Healing');
    const s = L.describeItem({ kind: 'consumable', item: 'shield_potion', count: 1 });
    expect(s.kindLabel).toBe('Shield');
    const m = L.describeItem({ kind: 'materials', material: 'metal', count: 40 });
    expect(m.name).toBe('Metal x40');
    expect(m.color).toBe(L.MATERIALS.metal.color);
  });

  it('creates a default save', () => {
    const s = L.createDefaultSave();
    expect(s.version).toBe(1);
    expect(s.settings.quality).toBe('high');
    expect(s.settings.sensitivity).toBe(1);
    expect(s.settings.leftHanded).toBe(false);
    expect(s.settings.sound).toBe(true);
    expect(s.settings.showFps).toBe(false);
    expect(s.settings.fov).toBe(90);
    expect(s.settings.renderScale).toBe(1);
    expect(s.settings.adsSensitivity).toBe(0.8);
    expect(s.settings.invertY).toBe(false);
    expect(s.settings.toggleAim).toBe(false);
    expect(s.settings.sprintMode).toBe('hold');
    expect(s.settings.autoOpenGlider).toBe(true);
    expect(s.settings.editOnRelease).toBe(true);
    expect(s.settings.volume).toBe(0.8);
    expect(s.settings.keybinds).toEqual(L.DEFAULT_KEYBINDS);
    expect(s.stats).toEqual({ matches: 0, wins: 0, kills: 0, bestPlacement: 0, damage: 0 });
    expect(s.lastMode).toBe('solo');
  });

  it('normalizes broken and partial save data', () => {
    expect(L.normalizeSave(null)).toEqual(L.createDefaultSave());
    expect(L.normalizeSave('junk')).toEqual(L.createDefaultSave());
    const s = L.normalizeSave({
      settings: { quality: 'ultra', sensitivity: 99, leftHanded: 'yes', sound: false },
      stats: { matches: 5.7, wins: -3, kills: 'x', bestPlacement: 999, damage: 1234.9 },
      lastMode: 'squad',
    });
    expect(s.settings.quality).toBe('high');
    expect(s.settings.sensitivity).toBe(3);
    expect(s.settings.leftHanded).toBe(false);
    expect(s.settings.keybinds).toEqual(L.DEFAULT_KEYBINDS);
    expect(s.settings.sound).toBe(false);
    expect(s.settings.showFps).toBe(false);
    expect(s.stats.matches).toBe(5);
    expect(s.stats.wins).toBe(0);
    expect(s.stats.kills).toBe(0);
    expect(s.stats.bestPlacement).toBe(32);
    expect(s.stats.damage).toBe(1234);
    expect(s.lastMode).toBe('solo');
    const ok = L.normalizeSave({ settings: { quality: 'high', sensitivity: 0.1 }, lastMode: 'duo' });
    expect(ok.settings.quality).toBe('high');
    expect(ok.settings.sensitivity).toBe(0.2);
    expect(ok.lastMode).toBe('duo');
  });

  it('persists and loads saves through localStorage', () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
    const clean = L.loadSave();
    expect(clean.stats.matches).toBe(0);
    expect(clean.settings.quality).toBe('high');
    const save = L.createDefaultSave();
    save.settings.quality = 'high';
    save.stats.wins = 4;
    save.stats.kills = 21;
    save.lastMode = 'arena2v2';
    L.persistSave(save);
    const loaded = L.loadSave();
    expect(loaded.settings.quality).toBe('high');
    expect(loaded.stats.wins).toBe(4);
    expect(loaded.stats.kills).toBe(21);
    expect(loaded.lastMode).toBe('arena2v2');
    store.set(L.SAVE_KEY, '{not json');
    expect(L.loadSave()).toEqual(L.createDefaultSave());
  });

  it('validates keybind data and merges new defaults', () => {
    const s = L.normalizeSave({ settings: { keybinds: { jump: 'KeyJ', forward: 'F5', back: 'KeyJ', wall: 'KeyQ' } } });
    // Later actions in the list cannot steal a key already claimed by an earlier one.
    expect(s.settings.keybinds.back).toBe('KeyJ');
    expect(s.settings.keybinds.jump).toBe('Space');
    // Reserved key rejected -> default kept.
    expect(s.settings.keybinds.forward).toBe('KeyW');
    expect(s.settings.keybinds.wall).toBe('KeyQ');
    // A remapped key cannot steal a slot that was already read earlier in the list.
    const s2 = L.normalizeSave({ settings: { keybinds: { wall: 'KeyE' } } });
    expect(s2.settings.keybinds.wall).toBe('KeyQ');
    expect(s2.settings.keybinds.interact).toBe('KeyE');
    expect(L.isBindableCode('KeyZ')).toBe(true);
    expect(L.isBindableCode('F12')).toBe(false);
    expect(L.keyLabel('KeyW')).toBe('W');
    expect(L.keyLabel('Digit6')).toBe('6');
    expect(L.keyLabel('ShiftLeft')).toBe('L-Shift');
  });

  beforeEach(() => {
    delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
  });
});
