import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PlayerSystem, type PlayerHooks } from '../src/game/player';

function makePlayer() {
  const scene = new THREE.Scene();
  const calls: string[] = [];
  const hooks: PlayerHooks = {
    sound: (name) => calls.push(`sound:${name}`),
    notify: (text) => calls.push(`notify:${text}`),
    onShot: (id) => calls.push(`shot:${id}`),
    onDamaged: (n) => calls.push(`damaged:${n}`),
    onDeath: () => calls.push('death'),
  };
  const player = new PlayerSystem(scene, null, hooks);
  return { scene, player, calls };
}

describe('PlayerSystem inventory and state', () => {
  it('starts a Battle Royale match with only the pickaxe and no materials', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    expect(player.alive).toBe(true);
    expect(player.health).toBe(100);
    expect(player.shield).toBe(0);
    expect(player.getActiveSlot()).toBe(5);
    expect(player.getHudWeapon().isPickaxe).toBe(true);
    expect(player.getMaterials()).toEqual({ wood: 0, brick: 0, metal: 0 });
    expect(player.getHudSlots().every((s) => s.kind === 'empty')).toBe(true);
  });

  it('adds weapons to empty slots and auto-equips the first one', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    player.spawnGround(0, 0, 0, 0);
    expect(player.giveItem({ kind: 'weapon', weaponId: 'pistol', rarity: 'uncommon' })).toBeNull();
    expect(player.getActiveSlot()).toBe(0);
    const hud = player.getHudWeapon();
    expect(hud.isPickaxe).toBe(false);
    expect(hud.ammo).toBe(hud.magazine);
    expect(hud.ammo).toBeGreaterThan(0);
    expect(hud.reloading).toBe(0);
    expect(player.getHudSlots()[0]?.active).toBe(true);
    expect(player.getHudSlots()[0]?.kind).toBe('weapon');
  });

  it('returns a leftover stack when all five slots are full', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    const ids = ['pistol', 'smg', 'rifle', 'shotgun', 'sniper'];
    for (const id of ids) expect(player.giveItem({ kind: 'weapon', weaponId: id, rarity: 'rare' })).toBeNull();
    const leftover = player.giveItem({ kind: 'weapon', weaponId: 'rpg', rarity: 'epic' });
    expect(leftover).not.toBeNull();
    expect(leftover && leftover.kind === 'weapon' ? leftover.weaponId : '').toBe('rpg');
  });

  it('stacks consumables, adds ammo and materials with caps', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    player.giveItem({ kind: 'consumable', item: 'bandage', count: 3 });
    player.giveItem({ kind: 'consumable', item: 'bandage', count: 4 });
    const slots = player.getHudSlots();
    expect(slots[0]?.kind).toBe('consumable');
    expect(slots[0]?.count).toBe(5);
    expect(slots[1]?.count).toBe(2);
    player.giveItem({ kind: 'ammo', ammoType: 'medium', count: 5000 });
    expect(player.getReserve('medium')).toBe(999);
    player.addMaterials('wood', 1200);
    expect(player.getMaterials().wood).toBe(999);
    expect(player.spendMaterial('wood', 100)).toBe(true);
    expect(player.getMaterials().wood).toBe(899);
    expect(player.spendMaterial('wood', 5000)).toBe(false);
  });

  it('drops the active item and falls back to the pickaxe', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    player.spawnGround(0, 0, 0, 0);
    player.giveItem({ kind: 'weapon', weaponId: 'smg', rarity: 'rare' });
    const dropped = player.dropActive();
    expect(dropped?.kind).toBe('weapon');
    expect(player.getActiveSlot()).toBe(5);
    expect(player.getHudSlots()[0]?.kind).toBe('empty');
    expect(player.dropActive()).toBeNull();
  });

  it('gives a full arena kit with 100 shield and 300 of each material', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    player.resetForArenaRound({ x: -14, z: -6 });
    expect(player.alive).toBe(true);
    expect(player.health).toBe(100);
    expect(player.shield).toBe(100);
    expect(player.getActiveSlot()).toBe(0);
    expect(player.getHudSlots().filter((s) => s.kind === 'weapon').length).toBe(4);
    expect(player.getMaterials()).toEqual({ wood: 300, brick: 300, metal: 300 });
    expect(player.getHudWeapon().rarity).toBe('rare');
    expect(player.getReserve('rockets')).toBeGreaterThan(0);
  });
});

describe('PlayerSystem damage', () => {
  it('absorbs bullet damage with shield first, then health', () => {
    const { player, calls } = makePlayer();
    player.resetForMatch();
    player.resetForArenaRound({ x: 0, z: 0 });
    player.takeHit(40, { damage: 40, fromPlayer: false, fromTeam: 1, weaponId: 'rifle', kind: 'bullet' });
    expect(player.shield).toBe(60);
    expect(player.health).toBe(100);
    player.takeHit(80, { damage: 80, fromPlayer: false, fromTeam: 1, weaponId: 'shotgun', kind: 'bullet' });
    expect(player.shield).toBe(0);
    expect(player.health).toBe(80);
    expect(player.alive).toBe(true);
    expect(calls.some((c) => c.startsWith('damaged:'))).toBe(true);
  });

  it('storm damage bypasses shield and death is reported once', () => {
    const { player, calls } = makePlayer();
    player.resetForMatch();
    player.resetForArenaRound({ x: 0, z: 0 });
    player.applyStormDamage(30);
    expect(player.shield).toBe(100);
    expect(player.health).toBe(70);
    player.applyStormDamage(500);
    expect(player.alive).toBe(false);
    expect(player.getState()).toBe('dead');
    expect(player.health).toBe(0);
    player.applyStormDamage(50);
    expect(calls.filter((c) => c === 'death').length).toBe(1);
  });

  it('ignores damage while on the drop ship', () => {
    const { player } = makePlayer();
    player.resetForMatch();
    player.takeHit(999, { damage: 999, fromPlayer: false, fromTeam: 1, weaponId: 'sniper', kind: 'bullet' });
    expect(player.alive).toBe(true);
    expect(player.health).toBe(100);
    expect(player.getState()).toBe('ship');
  });
});
