/**
 * Dropfall - building system.
 *
 * Grid-snapped, fast arcade building: wall, floor, ramp and roof pieces made of
 * wood, brick or metal. Pieces have hit points, block movement (walls), provide
 * walkable surfaces (floors and ramps) and can be shot or harvested down.
 *
 * Anchor rules (piece.y):
 *  - wall : bottom edge (box spans y .. y + 3.8)
 *  - floor: walkable top surface (slab spans y - 0.25 .. y)
 *  - ramp : low edge (rises 3.4 m toward its facing direction over 4 m)
 *  - roof : base plane (pyramid apex at y + 3.2)
 * Floors therefore do not add a step: standing on a floor and placing the next
 * piece snaps to the same level.
 */
import * as THREE from 'three';
import type { BuildPieceType, MaterialType, SoundName } from '../contracts';
import { ARENA, BUILD_GRID, BUILD_MAX_PIECES, BUILD_PIECES, MATERIALS } from './logic';

// ------------------------------------------------------------------- types

export interface PlacedPiece {
  id: string;
  type: BuildPieceType;
  material: MaterialType;
  x: number;
  y: number;
  z: number;
  /** 0 = +Z, 1 = +X, 2 = -Z, 3 = -X (quarter turns around Y). */
  rot: number;
  hp: number;
  maxHp: number;
  teamId: number;
  alive: boolean;
  createdAt: number;
  aabb?: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number };
}

export interface BuildHooks {
  sound(name: SoundName, x?: number, y?: number, z?: number): void;
  onBreak?(piece: PlacedPiece, fromPlayer: boolean): void;
}

export interface GhostPreview {
  type: BuildPieceType;
  material: MaterialType;
  x: number;
  y: number;
  z: number;
  rot: number;
  valid: boolean;
  reason: string;
}

export interface BuildContextOptions {
  enabled: boolean;
  boundsHalf?: number | null;
  minY?: number;
  maxY?: number;
}

export interface PlaceResult {
  ok: boolean;
  piece?: PlacedPiece;
  reason?: string;
}

// --------------------------------------------------------------- constants

const GRID = BUILD_GRID > 0 ? BUILD_GRID : 4;
const MAX_PIECES = BUILD_MAX_PIECES > 0 ? BUILD_MAX_PIECES : 220;
const HALF = GRID / 2;
const WALL_H = 3.8;
const FLOOR_T = 0.25;
const RAMP_H = 3.4;
const ROOF_H = 3.2;
const REACH = 13;
const PLACE_AHEAD = 2.2;

const PIECE_TYPES: BuildPieceType[] = ['wall', 'floor', 'ramp', 'roof'];

interface PieceBase {
  hp: number;
  cost: number;
}
const FALLBACK_BASE: Record<BuildPieceType, PieceBase> = {
  wall: { hp: 100, cost: 10 },
  floor: { hp: 80, cost: 10 },
  ramp: { hp: 80, cost: 10 },
  roof: { hp: 90, cost: 10 },
};

const MATERIAL_HEX: Record<MaterialType, string> = {
  wood: '#b98552',
  brick: '#c1663f',
  metal: '#93a1b2',
};

function baseStats(type: BuildPieceType): PieceBase {
  const def = BUILD_PIECES?.[type] as { baseHp?: number; cost?: number } | undefined;
  const fb = FALLBACK_BASE[type];
  return {
    hp: typeof def?.baseHp === 'number' && def.baseHp > 0 ? def.baseHp : fb.hp,
    cost: typeof def?.cost === 'number' ? def.cost : fb.cost,
  };
}

function materialHpMult(material: MaterialType): number {
  const def = MATERIALS?.[material] as { hpMult?: number } | undefined;
  return typeof def?.hpMult === 'number' && def.hpMult > 0 ? def.hpMult : material === 'wood' ? 1 : material === 'brick' ? 1.5 : material === 'metal' ? 2.2 : 1;
}

function materialColor(material: MaterialType): string {
  const def = MATERIALS?.[material] as { color?: string } | undefined;
  if (typeof def?.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(def.color)) return def.color;
  return MATERIAL_HEX[material] ?? '#b98552';
}

// ------------------------------------------------------------------ utils

function snapCell(v: number): number {
  return Math.round(v / GRID) * GRID;
}

function snapLevel(y: number): number {
  return Math.round(y * 2) / 2;
}

function rotFromDir(dx: number, dz: number): number {
  const a = Math.atan2(dx, dz);
  return ((Math.round(a / (Math.PI / 2)) % 4) + 4) % 4;
}

function facingOf(rot: number): { x: number; z: number } {
  const a = rot * (Math.PI / 2);
  return { x: Math.sin(a), z: Math.cos(a) };
}

function pieceBounds(p: Pick<PlacedPiece, 'type' | 'x' | 'y' | 'z' | 'rot'>): { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number } {
  let hx = HALF;
  let hz = HALF;
  let y0 = p.y;
  let y1 = p.y + WALL_H;
  if (p.type === 'wall') {
    hx = HALF;
    hz = 0.125;
    y0 = p.y;
    y1 = p.y + WALL_H;
  } else if (p.type === 'floor') {
    hx = HALF;
    hz = HALF;
    y0 = p.y - FLOOR_T;
    y1 = p.y;
  } else if (p.type === 'ramp') {
    hx = HALF;
    hz = HALF;
    y0 = p.y;
    y1 = p.y + RAMP_H;
  } else {
    hx = HALF;
    hz = HALF;
    y0 = p.y;
    y1 = p.y + ROOF_H;
  }
  if (p.rot % 2 === 1) {
    const t = hx;
    hx = hz;
    hz = t;
  }
  return { x0: p.x - hx, x1: p.x + hx, y0, y1, z0: p.z - hz, z1: p.z + hz };
}

function duplicateKey(type: BuildPieceType, x: number, y: number, z: number, rot: number): string {
  return `${type}:${x.toFixed(2)}:${y.toFixed(2)}:${z.toFixed(2)}:${rot}`;
}

// Ray vs axis-aligned box. Returns entry distance or null.
function rayAabb(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  x0: number, x1: number, y0: number, y1: number, z0: number, z1: number,
  maxDist: number,
): number | null {
  let tmin = 0;
  let tmax = maxDist;
  // X slab
  if (Math.abs(dx) < 1e-9) {
    if (ox < x0 || ox > x1) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (x0 - ox) * inv;
    let t2 = (x1 - ox) * inv;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  // Y slab
  if (Math.abs(dy) < 1e-9) {
    if (oy < y0 || oy > y1) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (y0 - oy) * inv;
    let t2 = (y1 - oy) * inv;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  // Z slab
  if (Math.abs(dz) < 1e-9) {
    if (oz < z0 || oz > z1) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (z0 - oz) * inv;
    let t2 = (z1 - oz) * inv;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  return tmin;
}

// --------------------------------------------------------------- geometry

function addTri(
  arr: number[], uvs: number[],
  a: [number, number, number], b: [number, number, number], c: [number, number, number],
  uvA: [number, number], uvB: [number, number], uvC: [number, number],
): void {
  arr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  uvs.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1]);
}

function geometryFromTris(pos: number[], uvs: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

function buildWallGeometry(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(GRID, WALL_H, 0.25);
  g.translate(0, WALL_H / 2, 0);
  return g;
}

function buildFloorGeometry(): THREE.BufferGeometry {
  // Top surface sits at local y = 0 (piece.y), slab goes down by FLOOR_T.
  const g = new THREE.BoxGeometry(GRID, FLOOR_T, GRID);
  g.translate(0, -FLOOR_T / 2, 0);
  return g;
}

function buildRampGeometry(): THREE.BufferGeometry {
  const w = HALF;
  const l = HALF;
  const h = RAMP_H;
  const A: [number, number, number] = [-w, 0, -l];
  const B: [number, number, number] = [w, 0, -l];
  const C: [number, number, number] = [w, 0, l];
  const D: [number, number, number] = [-w, 0, l];
  const E: [number, number, number] = [w, h, l];
  const F: [number, number, number] = [-w, h, l];
  const pos: number[] = [];
  const uv: number[] = [];
  const u00: [number, number] = [0, 0];
  const u10: [number, number] = [1, 0];
  const u11: [number, number] = [1, 1];
  const u01: [number, number] = [0, 1];
  // bottom (A, B, C) (A, C, D)
  addTri(pos, uv, A, B, C, u00, u10, u11);
  addTri(pos, uv, A, C, D, u00, u11, u01);
  // sloped top (A, E, B) (A, F, E)
  addTri(pos, uv, A, E, B, u00, u11, u10);
  addTri(pos, uv, A, F, E, u00, u01, u11);
  // vertical back at +Z (D, C, E) (D, E, F)
  addTri(pos, uv, D, C, E, u00, u10, u11);
  addTri(pos, uv, D, E, F, u00, u11, u01);
  // left side x = -w (A, D, F)
  addTri(pos, uv, A, D, F, u00, u10, u11);
  // right side x = +w (B, E, C)
  addTri(pos, uv, B, E, C, u00, u11, u10);
  return geometryFromTris(pos, uv);
}

function buildRoofGeometry(): THREE.BufferGeometry {
  const w = HALF;
  const l = HALF;
  const h = ROOF_H;
  const A: [number, number, number] = [-w, 0, -l];
  const B: [number, number, number] = [w, 0, -l];
  const C: [number, number, number] = [w, 0, l];
  const D: [number, number, number] = [-w, 0, l];
  const P: [number, number, number] = [0, h, 0];
  const pos: number[] = [];
  const uv: number[] = [];
  addTri(pos, uv, A, P, B, [0, 0], [0.5, 1], [1, 0]);
  addTri(pos, uv, B, P, C, [0, 0], [0.5, 1], [1, 0]);
  addTri(pos, uv, C, P, D, [0, 0], [0.5, 1], [1, 0]);
  addTri(pos, uv, D, P, A, [0, 0], [0.5, 1], [1, 0]);
  return geometryFromTris(pos, uv);
}

// ------------------------------------------------------------- textures

function makeCanvasTexture(material: MaterialType): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  let canvas: HTMLCanvasElement;
  try {
    canvas = document.createElement('canvas');
  } catch {
    return null;
  }
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const hex = materialColor(material);
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, 128, 128);

  if (material === 'wood') {
    // Horizontal planks with grain streaks.
    for (let row = 0; row < 4; row += 1) {
      const y = row * 32;
      ctx.fillStyle = row % 2 === 0 ? 'rgba(255,225,180,0.10)' : 'rgba(60,30,10,0.12)';
      ctx.fillRect(0, y, 128, 32);
      ctx.fillStyle = 'rgba(50,26,10,0.55)';
      ctx.fillRect(0, y, 128, 2);
      ctx.fillStyle = 'rgba(255,230,190,0.16)';
      ctx.fillRect(0, y + 2, 128, 1);
      for (let k = 0; k < 5; k += 1) {
        const gy = y + 7 + k * 5;
        const gx = (row * 37 + k * 53) % 100;
        ctx.fillStyle = 'rgba(70,40,18,0.22)';
        ctx.fillRect(gx, gy, 18 + ((row + k) % 3) * 8, 1);
      }
      ctx.fillStyle = 'rgba(40,22,10,0.5)';
      ctx.fillRect(((row * 43) % 90) + 10, y, 2, 32);
    }
  } else if (material === 'brick') {
    ctx.fillStyle = 'rgba(40,18,12,0.55)';
    ctx.fillRect(0, 0, 128, 128);
    const bw = 32;
    const bh = 16;
    for (let row = 0; row < 8; row += 1) {
      const offset = row % 2 === 0 ? 0 : -bw / 2;
      for (let col = -1; col < 5; col += 1) {
        const x = col * bw + offset + 1.5;
        const y = row * bh + 1.5;
        const shade = (row * 7 + col * 13 + 20) % 3;
        ctx.fillStyle = shade === 0 ? 'rgba(255,190,150,0.14)' : shade === 1 ? 'rgba(70,20,10,0.12)' : 'rgba(255,255,255,0.03)';
        ctx.fillRect(x, y, bw - 3, bh - 3);
      }
    }
  } else {
    // Riveted metal panels.
    for (let py = 0; py < 2; py += 1) {
      for (let px = 0; px < 2; px += 1) {
        const x = px * 64;
        const y = py * 64;
        ctx.fillStyle = (px + py) % 2 === 0 ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.10)';
        ctx.fillRect(x, y, 64, 64);
        ctx.strokeStyle = 'rgba(20,26,34,0.55)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, 62, 62);
        ctx.fillStyle = 'rgba(25,32,42,0.6)';
        for (let i = 0; i < 4; i += 1) {
          ctx.beginPath();
          ctx.arc(x + 7 + (i % 2) * 50, y + 7 + Math.floor(i / 2) * 50, 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        for (let i = 0; i < 4; i += 1) {
          ctx.beginPath();
          ctx.arc(x + 6.4 + (i % 2) * 50, y + 6.4 + Math.floor(i / 2) * 50, 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 2;
  tex.needsUpdate = true;
  return tex;
}

// ------------------------------------------------------------------ system

interface Visual {
  mesh: THREE.Mesh;
  age: number;
  shake: number;
  phase: number;
  useDamaged: boolean;
}

export class BuildSystem {
  private readonly scene: THREE.Scene;
  private readonly world: { heightAt(x: number, z: number): number; resolveCircle(x: number, z: number, r: number): { x: number; z: number } };
  private readonly hooks: BuildHooks;

  private readonly pieces: PlacedPiece[] = [];
  private readonly byId = new Map<string, PlacedPiece>();
  private readonly byKey = new Map<string, string>();
  private readonly visuals = new Map<string, Visual>();

  private nextId = 1;
  private time = 0;

  private ctx: Required<BuildContextOptions> = { enabled: true, boundsHalf: null, minY: -2, maxY: 65 };

  private readonly geos: Record<BuildPieceType, THREE.BufferGeometry>;
  private readonly ghostEdges: Record<BuildPieceType, THREE.BufferGeometry>;
  private readonly pieceMats: Record<MaterialType, THREE.MeshStandardMaterial> = {} as Record<MaterialType, THREE.MeshStandardMaterial>;
  private readonly damagedMats: Record<MaterialType, THREE.MeshStandardMaterial> = {} as Record<MaterialType, THREE.MeshStandardMaterial>;
  private readonly textures: THREE.Texture[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private readonly ghostGroup: THREE.Group;
  private readonly ghostMesh: THREE.Mesh;
  private readonly ghostLines: THREE.LineSegments;
  private readonly ghostMat: THREE.MeshBasicMaterial;
  private readonly ghostLineMat: THREE.LineBasicMaterial;
  private ghostType: BuildPieceType | null = null;
  private ghostAllowed = true;
  private ghostPulse = 0;

  private disposed = false;

  constructor(scene: THREE.Scene, world: { heightAt(x: number, z: number): number; resolveCircle(x: number, z: number, r: number): { x: number; z: number } }, hooks: BuildHooks) {
    this.scene = scene;
    this.world = world;
    this.hooks = hooks;

    this.geos = {
      wall: buildWallGeometry(),
      floor: buildFloorGeometry(),
      ramp: buildRampGeometry(),
      roof: buildRoofGeometry(),
    };
    this.ghostEdges = {
      wall: new THREE.EdgesGeometry(this.geos.wall, 30),
      floor: new THREE.EdgesGeometry(this.geos.floor, 30),
      ramp: new THREE.EdgesGeometry(this.geos.ramp, 30),
      roof: new THREE.EdgesGeometry(this.geos.roof, 30),
    };

    for (const m of ['wood', 'brick', 'metal'] as MaterialType[]) {
      const tex = makeCanvasTexture(m);
      if (tex) this.textures.push(tex);
      const base = new THREE.MeshStandardMaterial({
        color: tex ? 0xffffff : new THREE.Color(materialColor(m)),
        map: tex,
        roughness: m === 'metal' ? 0.48 : 0.86,
        metalness: m === 'metal' ? 0.35 : 0.05,
      });
      const damaged = new THREE.MeshStandardMaterial({
        color: tex ? 0x9a8f86 : new THREE.Color(materialColor(m)).multiplyScalar(0.55),
        map: tex,
        roughness: m === 'metal' ? 0.55 : 0.9,
        metalness: m === 'metal' ? 0.3 : 0.05,
      });
      this.pieceMats[m] = base;
      this.damagedMats[m] = damaged;
      this.ownedMaterials.push(base, damaged);
    }

    // Ghost preview.
    this.ghostMat = new THREE.MeshBasicMaterial({
      color: 0x59e38f,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.ghostLineMat = new THREE.LineBasicMaterial({ color: 0xd9ffe9, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false });
    this.ownedMaterials.push(this.ghostMat, this.ghostLineMat);
    this.ghostMesh = new THREE.Mesh(this.geos.wall, this.ghostMat);
    this.ghostMesh.frustumCulled = false;
    this.ghostMesh.renderOrder = 4;
    this.ghostLines = new THREE.LineSegments(this.ghostEdges.wall, this.ghostLineMat);
    this.ghostLines.frustumCulled = false;
    this.ghostLines.renderOrder = 5;
    this.ghostGroup = new THREE.Group();
    this.ghostGroup.name = 'build-ghost';
    this.ghostGroup.visible = false;
    this.ghostGroup.add(this.ghostMesh, this.ghostLines);
    this.scene.add(this.ghostGroup);
  }

  // ------------------------------------------------------------- context

  setContext(opts: BuildContextOptions): void {
    const prev = this.ctx;
    this.ctx = {
      enabled: opts.enabled !== false,
      boundsHalf: opts.boundsHalf === undefined ? prev.boundsHalf : opts.boundsHalf,
      minY: typeof opts.minY === 'number' ? opts.minY : prev.minY,
      maxY: typeof opts.maxY === 'number' ? opts.maxY : prev.maxY,
    };
    if (!this.ctx.enabled) this.ghostGroup.visible = false;
  }

  private arenaCenter(): { x: number; z: number } {
    const a = ARENA as { centerX?: number; centerZ?: number } | undefined;
    return { x: typeof a?.centerX === 'number' ? a.centerX : 0, z: typeof a?.centerZ === 'number' ? a.centerZ : 0 };
  }

  private clampCellToBounds(cx: number, cz: number): { cx: number; cz: number } {
    const half = this.ctx.boundsHalf;
    if (half === null || !Number.isFinite(half)) return { cx, cz };
    const ac = this.arenaCenter();
    const lo = Math.ceil((ac.x - half + HALF) / GRID);
    const hi = Math.floor((ac.x + half - HALF) / GRID);
    const loZ = Math.ceil((ac.z - half + HALF) / GRID);
    const hiZ = Math.floor((ac.z + half - HALF) / GRID);
    let ix = Math.round(cx / GRID);
    let iz = Math.round(cz / GRID);
    if (lo <= hi) ix = Math.max(lo, Math.min(hi, ix));
    if (loZ <= hiZ) iz = Math.max(loZ, Math.min(hiZ, iz));
    return { cx: ix * GRID, cz: iz * GRID };
  }

  // ------------------------------------------------------------- preview

  computePreview(
    type: BuildPieceType,
    material: MaterialType,
    px: number, py: number, pz: number,
    yaw: number,
    cameraDir?: { x: number; z: number } | null,
  ): GhostPreview {
    let dx: number;
    let dz: number;
    if (cameraDir && (Math.abs(cameraDir.x) > 1e-4 || Math.abs(cameraDir.z) > 1e-4)) {
      const len = Math.hypot(cameraDir.x, cameraDir.z) || 1;
      dx = cameraDir.x / len;
      dz = cameraDir.z / len;
    } else {
      dx = Math.sin(yaw);
      dz = Math.cos(yaw);
    }

    const rot = rotFromDir(dx, dz);
    const rawX = px + dx * PLACE_AHEAD;
    const rawZ = pz + dz * PLACE_AHEAD;
    const snapped = this.clampCellToBounds(snapCell(rawX), snapCell(rawZ));
    const x = snapped.cx;
    const z = snapped.cz;
    let y = snapLevel(py);
    if (y < this.ctx.minY) y = this.ctx.minY;
    if (y > this.ctx.maxY) y = this.ctx.maxY;

    let valid = true;
    let reason = '';
    if (!this.ctx.enabled) {
      valid = false;
      reason = 'Building unavailable';
    } else if (!PIECE_TYPES.includes(type)) {
      valid = false;
      reason = 'Unknown piece';
    } else if (!(material in MATERIAL_HEX)) {
      valid = false;
      reason = 'Unknown material';
    } else if (snapLevel(py) < this.ctx.minY || snapLevel(py) > this.ctx.maxY) {
      valid = false;
      reason = 'Outside build height';
    } else if (this.pieces.length >= MAX_PIECES) {
      valid = false;
      reason = 'Build limit reached';
    } else {
      const key = duplicateKey(type, x, y, z, rot);
      if (this.byKey.has(key)) {
        valid = false;
        reason = 'Occupied';
      }
    }
    return { type, material, x, y, z, rot, valid, reason };
  }

  updateGhost(
    type: BuildPieceType | null,
    material: MaterialType,
    px: number, py: number, pz: number,
    yaw: number,
    cameraDir?: { x: number; z: number } | null,
  ): GhostPreview | null {
    if (this.disposed) return null;
    if (!type || !this.ctx.enabled) {
      this.ghostType = null;
      this.ghostGroup.visible = false;
      return null;
    }
    const preview = this.computePreview(type, material, px, py, pz, yaw, cameraDir);
    if (this.ghostType !== type) {
      this.ghostType = type;
      this.ghostMesh.geometry = this.geos[type];
      this.ghostLines.geometry = this.ghostEdges[type];
    }
    this.ghostGroup.position.set(preview.x, preview.y, preview.z);
    this.ghostGroup.rotation.set(0, preview.rot * (Math.PI / 2), 0);
    this.ghostMat.color.set(preview.valid ? 0x59e38f : 0xff5566);
    this.ghostLineMat.color.set(preview.valid ? 0xd9ffe9 : 0xffc2c8);
    this.ghostGroup.visible = this.ghostAllowed;
    return preview;
  }

  setGhostVisible(v: boolean): void {
    this.ghostAllowed = v;
    if (!v) this.ghostGroup.visible = false;
    else if (this.ghostType && this.ctx.enabled) this.ghostGroup.visible = true;
  }

  // ------------------------------------------------------------ placement

  placeFromPreview(preview: GhostPreview, teamId: number): PlaceResult {
    if (this.disposed) return { ok: false, reason: 'Building unavailable' };
    if (!this.ctx.enabled) return { ok: false, reason: 'Building unavailable' };
    if (!preview || !PIECE_TYPES.includes(preview.type)) return { ok: false, reason: 'Unknown piece' };
    if (!preview.valid) return { ok: false, reason: preview.reason || 'Invalid spot' };
    if (this.pieces.length >= MAX_PIECES) return { ok: false, reason: 'Build limit reached' };
    const key = duplicateKey(preview.type, preview.x, preview.y, preview.z, preview.rot);
    if (this.byKey.has(key)) return { ok: false, reason: 'Occupied' };
    if (preview.y < this.ctx.minY || preview.y > this.ctx.maxY) return { ok: false, reason: 'Outside build height' };
    if (this.ctx.boundsHalf !== null && Number.isFinite(this.ctx.boundsHalf)) {
      const ac = this.arenaCenter();
      const lim = Math.max(0, this.ctx.boundsHalf - HALF) + 0.01;
      if (Math.abs(preview.x - ac.x) > lim || Math.abs(preview.z - ac.z) > lim) {
        return { ok: false, reason: 'Outside arena bounds' };
      }
    }

    const base = baseStats(preview.type);
    const maxHp = Math.max(1, Math.round(base.hp * materialHpMult(preview.material)));
    const id = `bp_${this.nextId++}`;
    const piece: PlacedPiece = {
      id,
      type: preview.type,
      material: preview.material,
      x: preview.x,
      y: preview.y,
      z: preview.z,
      rot: preview.rot,
      hp: maxHp,
      maxHp,
      teamId,
      alive: true,
      createdAt: this.time,
    };
    piece.aabb = pieceBounds(piece);

    const mesh = new THREE.Mesh(this.geos[preview.type], this.pieceMats[preview.material] ?? this.pieceMats.wood);
    mesh.position.set(piece.x, piece.y, piece.z);
    mesh.rotation.y = piece.rot * (Math.PI / 2);
    mesh.scale.setScalar(0.05);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = id;
    mesh.matrixAutoUpdate = true;
    this.scene.add(mesh);

    this.pieces.push(piece);
    this.byId.set(id, piece);
    this.byKey.set(key, id);
    this.visuals.set(id, { mesh, age: 0, shake: 0, phase: (this.nextId * 1.7) % 6.28, useDamaged: false });

    this.hooks.sound('build', piece.x, piece.y + 1.2, piece.z);
    return { ok: true, piece };
  }

  place(
    type: BuildPieceType,
    material: MaterialType,
    px: number, py: number, pz: number,
    yaw: number,
    teamId: number,
    cameraDir?: { x: number; z: number } | null,
  ): PlaceResult {
    const preview = this.computePreview(type, material, px, py, pz, yaw, cameraDir);
    return this.placeFromPreview(preview, teamId);
  }

  // -------------------------------------------------------------- queries

  raycast(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
  ): { piece: PlacedPiece; dist: number; x: number; y: number; z: number } | null {
    if (maxDist <= 0) return null;
    let best: { piece: PlacedPiece; dist: number } | null = null;
    for (let i = 0; i < this.pieces.length; i += 1) {
      const p = this.pieces[i];
      if (!p.alive) continue;
      const b = p.aabb ?? pieceBounds(p);
      const rough = Math.hypot(p.x - ox, p.z - oz);
      if (rough - 3 > maxDist) continue;
      const t = rayAabb(ox, oy, oz, dx, dy, dz, b.x0, b.x1, b.y0, b.y1, b.z0, b.z1, maxDist);
      if (t === null) continue;
      // Walls are thin slabs; tighten AABB test to the actual wall thickness (already in pieceBounds).
      if (!best || t < best.dist) best = { piece: p, dist: t };
    }
    if (!best) return null;
    return {
      piece: best.piece,
      dist: best.dist,
      x: ox + dx * best.dist,
      y: oy + dy * best.dist,
      z: oz + dz * best.dist,
    };
  }

  private removePiece(piece: PlacedPiece, fromPlayer: boolean, silent = false): void {
    if (!piece.alive) return;
    piece.alive = false;
    piece.hp = 0;
    const vis = this.visuals.get(piece.id);
    if (vis) {
      this.scene.remove(vis.mesh);
      this.visuals.delete(piece.id);
    }
    this.byId.delete(piece.id);
    // Remove from key index.
    for (const [k, v] of this.byKey) {
      if (v === piece.id) {
        this.byKey.delete(k);
        break;
      }
    }
    const idx = this.pieces.indexOf(piece);
    if (idx >= 0) this.pieces.splice(idx, 1);
    if (!silent) {
      this.hooks.sound('build_break', piece.x, piece.y + 1, piece.z);
      this.hooks.onBreak?.(piece, fromPlayer);
    }
  }

  damagePiece(id: string, amount: number, fromPlayer: boolean): { destroyed: boolean; piece: PlacedPiece | null } {
    const piece = this.byId.get(id);
    if (!piece || !piece.alive) return { destroyed: false, piece: null };
    if (!Number.isFinite(amount) || amount <= 0) return { destroyed: false, piece };
    piece.hp = Math.max(0, piece.hp - amount);
    const vis = this.visuals.get(id);
    if (vis) {
      vis.shake = 0.18;
      const damaged = piece.hp / piece.maxHp < 0.45;
      if (damaged && !vis.useDamaged) {
        vis.useDamaged = true;
        vis.mesh.material = this.damagedMats[piece.material] ?? this.pieceMats.wood;
      }
    }
    if (piece.hp <= 0) {
      this.removePiece(piece, fromPlayer);
      return { destroyed: true, piece };
    }
    return { destroyed: false, piece };
  }

  damageArea(x: number, y: number, z: number, radius: number, damage: number, fromPlayer: boolean): number {
    if (!(radius > 0) || !(damage > 0)) return 0;
    // Collect first: damagePiece mutates the pieces array.
    const targets: Array<{ id: string; factor: number }> = [];
    for (let i = 0; i < this.pieces.length; i += 1) {
      const p = this.pieces[i];
      if (!p.alive) continue;
      const b = p.aabb ?? pieceBounds(p);
      const cx = Math.max(b.x0, Math.min(b.x1, x));
      const cy = Math.max(b.y0, Math.min(b.y1, y));
      const cz = Math.max(b.z0, Math.min(b.z1, z));
      const d = Math.hypot(cx - x, cy - y, cz - z);
      if (d > radius) continue;
      const factor = 1 - 0.55 * (d / radius);
      targets.push({ id: p.id, factor });
    }
    let affected = 0;
    for (const t of targets) {
      const res = this.damagePiece(t.id, damage * t.factor, fromPlayer);
      if (res.piece) affected += 1;
    }
    return affected;
  }

  // ---------------------------------------------------------------- editing

  /** Finds a placed piece under a ray (used by the build edit tool). */
  raycastPiece(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): { piece: PlacedPiece; dist: number } | null {
    const hit = this.raycast(ox, oy, oz, dx, dy, dz, maxDist);
    if (!hit) return null;
    const piece = this.byId.get(hit.piece.id);
    return piece && piece.alive ? { piece, dist: hit.dist } : null;
  }

  /** Rotates a friendly piece by one quarter turn. */
  rotatePiece(id: string, teamId: number): { ok: boolean; piece: PlacedPiece | null; reason?: string } {
    const piece = this.byId.get(id);
    if (!piece || !piece.alive) return { ok: false, piece: null, reason: 'No piece' };
    return this.setPieceRotation(id, teamId, (piece.rot + 1) % 4);
  }

  /** Sets the absolute rotation (0-3) of a friendly piece if the new orientation is free. */
  setPieceRotation(id: string, teamId: number, rot: number): { ok: boolean; piece: PlacedPiece | null; reason?: string } {
    const piece = this.byId.get(id);
    if (!piece || !piece.alive) return { ok: false, piece: null, reason: 'No piece' };
    if (piece.teamId !== teamId) return { ok: false, piece, reason: 'Not your build' };
    const r = ((Math.round(rot) % 4) + 4) % 4;
    if (r === piece.rot) return { ok: true, piece };
    const oldKey = duplicateKey(piece.type, piece.x, piece.y, piece.z, piece.rot);
    const newKey = duplicateKey(piece.type, piece.x, piece.y, piece.z, r);
    if (this.byKey.has(newKey)) return { ok: false, piece, reason: 'Occupied' };
    this.byKey.delete(oldKey);
    piece.rot = r;
    piece.aabb = pieceBounds(piece);
    this.byKey.set(newKey, piece.id);
    const vis = this.visuals.get(id);
    if (vis) {
      vis.mesh.rotation.y = r * (Math.PI / 2);
      vis.shake = 0.2;
    }
    this.hooks.sound('build', piece.x, piece.y + 1.2, piece.z);
    return { ok: true, piece };
  }

  // ------------------------------------------------------------ collision

  resolveCircle(x: number, z: number, r: number, feetY: number): { x: number; z: number } {
    let px = x;
    let pz = z;
    // Bounds clamp (arena).
    const half = this.ctx.boundsHalf;
    if (half !== null && Number.isFinite(half)) {
      const ac = this.arenaCenter();
      const lim = Math.max(0, half - r);
      if (px < ac.x - lim) px = ac.x - lim;
      if (px > ac.x + lim) px = ac.x + lim;
      if (pz < ac.z - lim) pz = ac.z - lim;
      if (pz > ac.z + lim) pz = ac.z + lim;
    }
    // Push out of walls that overlap the body's vertical range.
    const bodyLow = feetY + 0.2;
    const bodyHigh = feetY + 1.7;
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < this.pieces.length; i += 1) {
        const p = this.pieces[i];
        if (!p.alive || p.type !== 'wall') continue;
        if (bodyHigh <= p.y || bodyLow >= p.y + WALL_H) continue;
        const b = p.aabb ?? pieceBounds(p);
        const cx = Math.max(b.x0, Math.min(b.x1, px));
        const cz = Math.max(b.z0, Math.min(b.z1, pz));
        let dx = px - cx;
        let dz = pz - cz;
        let d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          const push = r - d;
          px += (dx / d) * push;
          pz += (dz / d) * push;
        } else {
          // Center is inside the wall footprint: push along the shallowest axis.
          const left = px - b.x0;
          const right = b.x1 - px;
          const back = pz - b.z0;
          const front = b.z1 - pz;
          const m = Math.min(left, right, back, front);
          if (m === left) px = b.x0 - r;
          else if (m === right) px = b.x1 + r;
          else if (m === back) pz = b.z0 - r;
          else pz = b.z1 + r;
        }
      }
    }
    return { x: px, z: pz };
  }

  surfaceAt(x: number, z: number, feetY: number): number | null {
    let best: number | null = null;
    const lowLimit = feetY - 2.5;
    const highLimit = feetY + 1.0;
    for (let i = 0; i < this.pieces.length; i += 1) {
      const p = this.pieces[i];
      if (!p.alive) continue;
      if (p.type !== 'floor' && p.type !== 'ramp') continue;
      const dx = x - p.x;
      const dz = z - p.z;
      if (Math.abs(dx) > HALF + 0.06 || Math.abs(dz) > HALF + 0.06) continue;
      let surf: number;
      if (p.type === 'floor') {
        surf = p.y;
      } else {
        const a = p.rot * (Math.PI / 2);
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        // Inverse rotation into piece-local space (+Z is the high end).
        const lz = dx * sin + dz * cos;
        const t = Math.max(0, Math.min(1, (lz + HALF) / GRID));
        surf = p.y + t * RAMP_H;
      }
      if (surf < lowLimit || surf > highLimit) continue;
      if (best === null || surf > best) best = surf;
    }
    return best;
  }

  // --------------------------------------------------------------- upkeep

  count(): number {
    return this.pieces.length;
  }

  getPieces(): ReadonlyArray<PlacedPiece> {
    return this.pieces;
  }

  clear(): void {
    for (const p of [...this.pieces]) this.removePiece(p, false, true);
    this.pieces.length = 0;
    this.byKey.clear();
    this.byId.clear();
    for (const v of this.visuals.values()) this.scene.remove(v.mesh);
    this.visuals.clear();
    this.ghostType = null;
    this.ghostGroup.visible = false;
  }

  update(dt: number): void {
    if (this.disposed) return;
    const step = Math.max(0, Math.min(0.1, dt || 0));
    this.time += step;
    this.ghostPulse += step;
    if (this.ghostGroup.visible) {
      this.ghostMat.opacity = 0.38 + Math.sin(this.ghostPulse * 6.5) * 0.08;
      this.ghostLines.visible = true;
    }
    for (const [id, vis] of this.visuals) {
      const piece = this.byId.get(id);
      if (!piece) {
        this.visuals.delete(id);
        continue;
      }
      vis.age += step;
      // Pop-in.
      if (vis.age < 0.14) {
        const t = Math.max(0.05, vis.age / 0.14);
        const s = 1 - Math.pow(1 - t, 3);
        vis.mesh.scale.setScalar(0.2 + 0.8 * s);
      } else if (vis.mesh.scale.x !== 1) {
        vis.mesh.scale.setScalar(1);
      }
      // Hit shake.
      if (vis.shake > 0) {
        vis.shake = Math.max(0, vis.shake - step);
        const k = vis.shake / 0.18;
        vis.mesh.position.set(
          piece.x + Math.sin(this.time * 67 + vis.phase) * 0.045 * k,
          piece.y + Math.cos(this.time * 53 + vis.phase) * 0.02 * k,
          piece.z + Math.cos(this.time * 71 + vis.phase) * 0.045 * k,
        );
      } else if (vis.mesh.position.x !== piece.x || vis.mesh.position.y !== piece.y || vis.mesh.position.z !== piece.z) {
        vis.mesh.position.set(piece.x, piece.y, piece.z);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.scene.remove(this.ghostGroup);
    for (const t of PIECE_TYPES) {
      this.geos[t].dispose();
      this.ghostEdges[t].dispose();
    }
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
