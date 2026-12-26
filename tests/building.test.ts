import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BuildSystem, type PlacedPiece } from '../src/game/building';
import { ARENA, BUILD_MAX_PIECES } from '../src/game/logic';
import type { BuildPieceType, MaterialType, SoundName } from '../src/contracts';

function makeWorld() {
  return {
    heightAt: () => 0,
    resolveCircle: (x: number, z: number) => ({ x, z }),
  };
}

function setup() {
  const scene = new THREE.Scene();
  const world = makeWorld();
  const sounds: SoundName[] = [];
  const breaks: Array<{ piece: PlacedPiece; fromPlayer: boolean }> = [];
  const sys = new BuildSystem(scene, world, {
    sound: (name) => { sounds.push(name); },
    onBreak: (piece, fromPlayer) => { breaks.push({ piece, fromPlayer }); },
  });
  return { scene, world, sys, sounds, breaks };
}

describe('building preview and placement', () => {
  it('snaps pieces to the 4m grid ahead of the player and snaps height to 0.5m', () => {
    const { sys } = setup();
    const p = sys.computePreview('wall', 'wood', 0.5, 4.1, 0.5, 0);
    expect(p.x).toBe(0);
    expect(p.z).toBe(4);
    expect(p.y).toBe(4);
    expect(p.rot).toBe(0);
    expect(p.valid).toBe(true);
  });

  it('uses camera direction for rotation and target cell', () => {
    const { sys } = setup();
    const p = sys.computePreview('wall', 'wood', 0, 4, 0, 0, { x: 1, z: 0 });
    expect(p.rot).toBe(1);
    expect(p.x).toBe(4);
    expect(p.z).toBe(0);
    const left = sys.computePreview('ramp', 'brick', 0, 4, 0, 0, { x: -1, z: 0 });
    expect(left.rot).toBe(3);
    expect(left.x).toBe(-4);
  });

  it('places pieces with material health multipliers and plays build sound', () => {
    const { scene, sys, sounds } = setup();
    const r = sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0);
    expect(r.ok).toBe(true);
    expect(r.piece?.hp).toBe(100);
    expect(r.piece?.maxHp).toBe(100);
    expect(sounds).toEqual(['build']);
    const brick = sys.place('floor', 'brick', 8.5, 4, 0.5, 0, 0);
    expect(brick.ok).toBe(true);
    expect(brick.piece?.maxHp).toBe(120);
    const metal = sys.place('ramp', 'metal', 16.5, 4, 0.5, 0, 0);
    expect(metal.ok).toBe(true);
    expect(metal.piece?.maxHp).toBe(176);
    expect(sys.count()).toBe(3);
    expect(scene.getObjectByName(r.piece!.id)).toBeTruthy();
  });

  it('rejects duplicate pieces in the same cell and level', () => {
    const { sys } = setup();
    expect(sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0).ok).toBe(true);
    const dup = sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0);
    expect(dup.ok).toBe(false);
    expect(dup.reason).toBe('Occupied');
    // Different piece type or rotation is allowed in the same cell.
    expect(sys.place('floor', 'wood', 0.5, 4, 0.5, 0, 0).ok).toBe(true);
    expect(sys.place('wall', 'wood', 0.5, 4, 0.5, 1, 0).ok).toBe(true);
    // Same cell, higher level is allowed.
    expect(sys.place('wall', 'wood', 0.5, 8, 0.5, 0, 0).ok).toBe(true);
    expect(sys.count()).toBe(4);
  });

  it('rejects placements when disabled or outside build height', () => {
    const { sys } = setup();
    sys.setContext({ enabled: false });
    const off = sys.computePreview('wall', 'wood', 0, 4, 0, 0);
    expect(off.valid).toBe(false);
    expect(off.reason).toBe('Building unavailable');
    expect(sys.place('wall', 'wood', 0, 4, 0, 0, 0).ok).toBe(false);

    sys.setContext({ enabled: true, minY: 2, maxY: 12 });
    expect(sys.computePreview('wall', 'wood', 0, 1, 0, 0).valid).toBe(false);
    expect(sys.computePreview('wall', 'wood', 0, 20, 0, 0).valid).toBe(false);
    expect(sys.computePreview('wall', 'wood', 0, 6, 0, 0).valid).toBe(true);
  });

  it('enforces the arena bounds and clamps the preview into the arena', () => {
    const { sys } = setup();
    sys.setContext({ enabled: true, boundsHalf: ARENA.half });
    const edge = sys.computePreview('wall', 'wood', 25, ARENA.y, 0, 0, { x: 1, z: 0 });
    expect(edge.x).toBe(24);
    expect(edge.valid).toBe(true);
    expect(sys.placeFromPreview(edge, 0).ok).toBe(true);
    // A forged preview outside the arena is rejected even if it says valid.
    const bad = { ...edge, x: 40, z: 0, rot: 2, valid: true };
    const badRes = sys.placeFromPreview(bad, 0);
    expect(badRes.ok).toBe(false);
    expect(badRes.reason).toBe('Outside arena bounds');
    expect(sys.count()).toBe(1);
    // Horizontal clamp keeps circles inside the arena.
    const clamped = sys.resolveCircle(100, -100, 0.4, ARENA.y);
    expect(clamped.x).toBeCloseTo(ARENA.half - 0.4, 5);
    expect(clamped.z).toBeCloseTo(-(ARENA.half - 0.4), 5);
  });

  it('rejects new pieces at the build cap', () => {
    const { sys } = setup();
    let placed = 0;
    outer: for (let row = 0; row < 14; row += 1) {
      for (let col = 0; col < 20; col += 1) {
        const px = col * 4;
        const pz = row * 8;
        const r = sys.place('wall', 'wood', px, 4, pz, 0, 0);
        if (r.ok) placed += 1;
        if (placed >= BUILD_MAX_PIECES) break outer;
      }
    }
    expect(placed).toBe(BUILD_MAX_PIECES);
    expect(sys.count()).toBe(BUILD_MAX_PIECES);
    const extra = sys.computePreview('wall', 'wood', 400, 4, 400, 0);
    expect(extra.valid).toBe(false);
    expect(extra.reason).toBe('Build limit reached');
    expect(sys.place('wall', 'wood', 400, 4, 400, 0, 0).ok).toBe(false);
  });
});

describe('ghost preview', () => {
  it('updates, hides and reports preview state', () => {
    const { scene, sys } = setup();
    const ghost = scene.getObjectByName('build-ghost');
    expect(ghost?.visible).toBe(false);
    const p = sys.updateGhost('wall', 'wood', 0.5, 4, 0.5, 0);
    expect(p?.valid).toBe(true);
    expect(ghost?.visible).toBe(true);
    sys.setGhostVisible(false);
    expect(ghost?.visible).toBe(false);
    sys.setGhostVisible(true);
    expect(ghost?.visible).toBe(true);
    expect(sys.updateGhost(null, 'wood', 0, 4, 0, 0)).toBeNull();
    expect(ghost?.visible).toBe(false);
    sys.setContext({ enabled: false });
    expect(sys.updateGhost('wall', 'wood', 0, 4, 0, 0)).toBeNull();
    expect(ghost?.visible).toBe(false);
  });
});

describe('collision and walkable surfaces', () => {
  it('pushes circles out of walls when they overlap vertically', () => {
    const { sys } = setup();
    const wall = sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0).piece!;
    // Wall rot 0 is 0.25 m thick along Z (faces at wall.z +/- 0.125), y [4, 7.8].
    const push = sys.resolveCircle(0, wall.z + 0.125 + 0.3, 0.4, 4);
    expect(push.x).toBeCloseTo(0, 5);
    expect(push.z).toBeCloseTo(wall.z + 0.525, 5);
    // A player standing just outside the wall radius is not moved.
    const clear = sys.resolveCircle(0, wall.z + 0.8, 0.4, 4);
    expect(clear.z).toBeCloseTo(wall.z + 0.8, 5);
    const far = sys.resolveCircle(0, wall.z + 0.125 + 0.3, 0.4, 8); // feet above the wall top
    expect(far.z).toBeCloseTo(wall.z + 0.125 + 0.3, 5);
    const under = sys.resolveCircle(0, wall.z + 0.125 + 0.3, 0.4, 0); // wall above the head
    expect(under.z).toBeCloseTo(wall.z + 0.125 + 0.3, 5);
    // A circle at the wall center gets pushed out through the near face.
    const inside = sys.resolveCircle(0, wall.z, 0.4, 5);
    expect(Math.abs(inside.z - wall.z)).toBeCloseTo(0.525, 5);
  });

  it('rotates wall collision with quarter turns', () => {
    const { sys } = setup();
    const wall = sys.place('wall', 'brick', 0.5, 4, 0.5, 0, 0, { x: 1, z: 0 }).piece!;
    expect(wall.rot).toBe(1);
    expect(wall.x).toBe(4);
    // rot 1: thin on X (faces at wall.x +/- 0.125), spans z [-2, 2].
    const push = sys.resolveCircle(wall.x + 0.125 + 0.3, wall.z, 0.4, 4);
    expect(push.x).toBeCloseTo(wall.x + 0.525, 5);
    expect(push.z).toBeCloseTo(wall.z, 5);
  });

  it('returns floor tops for standing and ignores far or high floors', () => {
    const { sys } = setup();
    const floor = sys.place('floor', 'wood', 0.5, 4, 0.5, 0, 0).piece!;
    expect(sys.surfaceAt(floor.x, floor.z, 4)).toBeCloseTo(4, 5);
    expect(sys.surfaceAt(floor.x, floor.z, 3.4)).toBeCloseTo(4, 5);
    expect(sys.surfaceAt(floor.x, floor.z, 2.0)).toBeNull(); // too far below the floor
    expect(sys.surfaceAt(floor.x + 2.5, floor.z, 4)).toBeNull(); // outside the footprint
    // Walls and roofs are not walkable.
    sys.place('wall', 'wood', 0.5, 4, 8.5, 0, 0);
    const roof = sys.place('roof', 'wood', 0.5, 4, 16.5, 0, 0).piece!;
    expect(sys.surfaceAt(roof.x, roof.z, 4)).toBeNull();
  });

  it('interpolates ramp height from low to high edge along its facing', () => {
    const { sys } = setup();
    const ramp = sys.place('ramp', 'wood', 0.5, 4, 0.5, 0, 0).piece!; // rot 0: high at +Z
    expect(ramp.y).toBe(4);
    const low = sys.surfaceAt(ramp.x, ramp.z - 1.9, 4);
    const mid = sys.surfaceAt(ramp.x, ramp.z, 5.5);
    const high = sys.surfaceAt(ramp.x, ramp.z + 1.9, 7);
    expect(low).not.toBeNull();
    expect(mid).not.toBeNull();
    expect(high).not.toBeNull();
    expect(low!).toBeLessThan(4.3);
    expect(mid!).toBeCloseTo(4 + 1.7, 1);
    expect(high!).toBeGreaterThan(7.3);

    // rot 1: ramp faces +X, so the high edge is at +X.
    const rampX = sys.place('ramp', 'wood', 20.5, 4, 0.5, 0, 0, { x: 1, z: 0 }).piece!;
    expect(rampX.rot).toBe(1);
    const lowX = sys.surfaceAt(rampX.x - 1.9, rampX.z, 4);
    const highX = sys.surfaceAt(rampX.x + 1.9, rampX.z, 7);
    expect(lowX!).toBeLessThan(4.3);
    expect(highX!).toBeGreaterThan(7.3);
  });

  it('returns the highest valid surface when floors and ramps overlap', () => {
    const { sys } = setup();
    const floor = sys.place('floor', 'wood', 0.5, 4, 0.5, 0, 0).piece!; // cell (0,4), top 4.0
    const ramp = sys.place('ramp', 'wood', 0.5, 4.5, 0.5, 0, 0).piece!; // cell (0,4), base 4.5
    expect(ramp.x).toBe(floor.x);
    expect(ramp.z).toBe(floor.z);
    // Local ramp z = -0.8 -> 4.5 + (1.2 / 4) * 3.4 = 5.52; both surfaces are in range.
    expect(sys.surfaceAt(floor.x, floor.z - 0.8, 6)).toBeCloseTo(5.52, 2);
    // From lower feet only the floor is reachable.
    expect(sys.surfaceAt(floor.x, floor.z - 0.8, 4.5)).toBeCloseTo(4.0, 2);
  });
});

describe('raycast and damage', () => {
  it('hits the nearest piece along a ray and reports the hit point', () => {
    const { sys } = setup();
    const wall = sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0).piece!;
    // Ray from +Z toward -Z at wall height.
    const hit = sys.raycast(0, 5.5, 6, 0, 0, -1, 30);
    expect(hit).not.toBeNull();
    expect(hit!.piece.id).toBe(wall.id);
    expect(hit!.dist).toBeCloseTo(6 - (wall.z + 0.125), 4);
    expect(hit!.z).toBeCloseTo(wall.z + 0.125, 4);
    // A ray above the wall misses.
    expect(sys.raycast(0, 8.2, 6, 0, 0, -1, 30)).toBeNull();
    // A ray with too short a range misses (wall face is ~1.875 m away).
    expect(sys.raycast(0, 5.5, 6, 0, 0, -1, 1)).toBeNull();
    // A nearer piece blocks the farther one.
    const front = sys.place('wall', 'wood', 0.5, 4, 8.5, 0, 0).piece!;
    const hit2 = sys.raycast(0, 5.5, 16, 0, 0, -1, 40);
    expect(hit2!.piece.id).toBe(front.id);
  });

  it('damages pieces, marks destruction, fires break hooks and removes meshes', () => {
    const { scene, sys, sounds, breaks } = setup();
    const wall = sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0).piece!;
    const r1 = sys.damagePiece(wall.id, 40, true);
    expect(r1.destroyed).toBe(false);
    expect(r1.piece!.hp).toBe(60);
    expect(wall.alive).toBe(true);
    const r2 = sys.damagePiece(wall.id, 60, true);
    expect(r2.destroyed).toBe(true);
    expect(wall.alive).toBe(false);
    expect(sys.count()).toBe(0);
    expect(sounds).toEqual(['build', 'build_break']);
    expect(breaks).toHaveLength(1);
    expect(breaks[0].piece.id).toBe(wall.id);
    expect(breaks[0].fromPlayer).toBe(true);
    expect(scene.getObjectByName(wall.id)).toBeUndefined();
    expect(sys.damagePiece(wall.id, 10, true)).toEqual({ destroyed: false, piece: null });
    // The cell is free again after destruction.
    expect(sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0).ok).toBe(true);
  });

  it('applies falloff area damage to nearby pieces', () => {
    const { sys } = setup();
    const a = sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0).piece!; // cell (0,0)
    const b = sys.place('wall', 'wood', 8.5, 4, 0.5, 0, 0).piece!; // cell (8,0) adjacent
    const far = sys.place('wall', 'metal', 40.5, 4, 0.5, 0, 0).piece!;
    const affected = sys.damageArea(4, 5, 0, 6, 80, true);
    expect(affected).toBe(2);
    expect(a.hp).toBeLessThan(100);
    expect(a.hp).toBeGreaterThan(0);
    expect(b.hp).toBeLessThan(100);
    expect(far.hp).toBe(220);
    // Heavy area damage destroys the damaged wood walls.
    sys.damageArea(4, 5, 0, 6, 400, true);
    expect(sys.count()).toBe(1);
    expect(far.alive).toBe(true);
  });

  it('clears every piece and disposes without throwing', () => {
    const { scene, sys } = setup();
    for (let i = 0; i < 6; i += 1) sys.place('wall', 'wood', i * 8 + 0.5, 4, 0.5, 0, 0);
    expect(sys.count()).toBe(6);
    sys.clear();
    expect(sys.count()).toBe(0);
    expect(sys.getPieces()).toHaveLength(0);
    sys.place('wall', 'wood', 0.5, 4, 0.5, 0, 0);
    expect(sys.count()).toBe(1);
    sys.dispose();
    expect(scene.getObjectByName('build-ghost')).toBeUndefined();
    expect(sys.count()).toBe(0);
  });
});
