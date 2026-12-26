/**
 * Dropfall - player controller, weapons, inventory and consumables (original code).
 * Third-person build-and-shoot controls for desktop and touch.
 */
import * as THREE from 'three';
import type {
  AmmoType,
  CombatTarget,
  ConsumableId,
  HitInfo,
  HudSlot,
  HudWeapon,
  InputFrame,
  ItemStack,
  MaterialType,
  NotifyKind,
  Rarity,
  SoundName,
  Vec3,
  WeaponDef,
  WorldRayHit,
  HarvestResult,
} from '../contracts';
import { CONSUMABLES, RARITY_COLORS, WEAPON_MAP, clamp } from './logic';
import {
  applyExplosion,
  computeShotDamage,
  damagePiecesInRadius,
  rarityDamageMult,
  raySphere,
  spreadDir,
} from './combat';

export type PlayerState = 'ship' | 'skydive' | 'glide' | 'ground' | 'dead';

/** Minimal structural view of the world used by the player. */
export interface PlayerWorld {
  heightAt(x: number, z: number): number;
  resolveCircle(x: number, z: number, radius: number): { x: number; z: number };
  raycastStatic?(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ): WorldRayHit | null;
  raycastResource?(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ): WorldRayHit | null;
  damageResource?(id: string, amount: number, fromPlayer: boolean): HarvestResult | null;
}

/** Minimal structural view of the building system used by the player. */
export interface PlayerBuilding {
  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ): { piece: { id: string; teamId?: number; alive?: boolean }; dist: number } | null;
  damagePiece(id: string, amount: number, fromPlayer: boolean): { destroyed?: boolean } | null | void;
  resolveCircle(x: number, z: number, radius: number, feetY: number): { x: number; z: number };
  surfaceAt(x: number, z: number, feetY: number): number | null;
}

/** Duck-typed asset source so the player works with any WorldAssets shape. */
export interface PlayerAssets {
  index?: { characters?: string[]; weapons?: Record<string, string> };
  models?: Map<string, THREE.Object3D> | Record<string, THREE.Object3D>;
  characters?: THREE.Object3D[];
  weapons?: Map<string, THREE.Object3D> | Record<string, THREE.Object3D>;
  character?: (index: number) => THREE.Object3D | null;
  cloneCharacter?: (index: number) => THREE.Object3D | null;
  weaponModel?: (key: string) => THREE.Object3D | null;
  cloneToHeight?: (path: string, targetHeight: number, anchor?: 'feet' | 'center') => THREE.Object3D | null;
  getModel?: (path: string) => THREE.Object3D | null;
}

export interface PlayerHooks {
  sound(name: SoundName, x?: number, y?: number, z?: number): void;
  notify(text: string, kind?: NotifyKind): void;
  onShot(weaponId: string, x: number, y: number, z: number): void;
  onDamaged(amount: number): void;
  onDeath(info: HitInfo | null): void;
}

export interface PlayerContext {
  world: PlayerWorld;
  building: PlayerBuilding;
  camera: THREE.Camera;
  targets: CombatTarget[];
  boundsHalf: number | null;
  allowControl: boolean;
  /** When false the glider only opens on a jump press (Auto Open Glider setting). */
  autoGlide?: boolean;
}

interface Rocket {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  smokeTimer: number;
  weapon: WeaponDef;
  rarity: Rarity;
}

interface Fx {
  object: THREE.Object3D;
  age: number;
  life: number;
  kind: 'tracer' | 'flash' | 'boom' | 'smoke' | 'spark';
  baseScale: number;
  endScale: number;
  material?: THREE.Material;
  geometry?: THREE.BufferGeometry;
  velocity?: THREE.Vector3;
}

const PICKAXE_FALLBACK: WeaponDef = {
  id: 'pickaxe',
  name: 'Ripper Pick',
  category: 'harvest',
  rarity: 'common',
  color: '#cbd5e1',
  ammoType: null,
  damage: 22,
  headshotMult: 1,
  fireRate: 1.5,
  magazine: 0,
  reloadTime: 0,
  spread: 0,
  adsSpreadMult: 1,
  range: 3.4,
  pellets: 1,
  automatic: false,
  buildDamage: 36,
  projectile: 'hitscan',
  explosionRadius: 0,
  explosionDamage: 0,
  sound: 'swing',
  desc: 'Harvest wood, brick and metal. Break builds.',
};

const AMMO_KEYS: AmmoType[] = ['light', 'medium', 'heavy', 'shells', 'rockets'];

function getWeaponDef(id: string): WeaponDef | null {
  const map = WEAPON_MAP as Record<string, WeaponDef | undefined>;
  const def = map ? map[id] : undefined;
  if (def) return def;
  if (id === 'pickaxe') return PICKAXE_FALLBACK;
  return null;
}

function rarityColor(rarity: Rarity | null | undefined): string {
  if (!rarity) return '#cbd5e1';
  const table = RARITY_COLORS as Record<string, string> | undefined;
  return (table && table[rarity]) || '#a8b3c2';
}

function weaponModelKey(weaponId: string): string {
  switch (weaponId) {
    case 'rpg':
      return 'rocket';
    case 'scoped':
      return 'sniper';
    default:
      return weaponId;
  }
}

function lookupModel(assets: PlayerAssets, path: string): THREE.Object3D | null {
  try {
    if (typeof assets.getModel === 'function') {
      const m = assets.getModel(path);
      if (m) return m;
    }
    const models = assets.models as unknown;
    if (models instanceof Map) {
      const m = models.get(path) as THREE.Object3D | undefined;
      if (m) return m;
    } else if (models && typeof models === 'object') {
      const m = (models as Record<string, THREE.Object3D>)[path];
      if (m) return m;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function lookupWeaponAsset(assets: PlayerAssets, key: string): THREE.Object3D | null {
  try {
    const w = assets.weapons as unknown;
    if (w instanceof Map) {
      const m = w.get(key) as THREE.Object3D | undefined;
      if (m) return m;
    } else if (w && typeof w === 'object') {
      const m = (w as Record<string, THREE.Object3D>)[key];
      if (m) return m;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function cloneObject(obj: THREE.Object3D): THREE.Object3D {
  const c = obj.clone(true);
  c.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = false;
    }
  });
  return c;
}

/** Clones a model into a wrapper scaled to an exact height, centered on X/Z, feet at y=0. */
function normalizeByHeight(src: THREE.Object3D, targetHeight: number): THREE.Group {
  const wrapper = new THREE.Group();
  const clone = cloneObject(src);
  wrapper.add(clone);
  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrapper);
  const size = new THREE.Vector3();
  box.getSize(size);
  const scale = targetHeight / Math.max(0.001, size.y);
  wrapper.scale.setScalar(scale);
  wrapper.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(wrapper);
  const center = new THREE.Vector3();
  box2.getCenter(center);
  wrapper.position.set(-center.x, -box2.min.y, -center.z);
  return wrapper;
}

/** Clones a weapon/prop model scaled by its largest dimension, centered, long axis on Z. */
function normalizeWeaponModel(src: THREE.Object3D, targetSize: number): THREE.Group {
  const outer = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(cloneObject(src));
  outer.add(inner);
  outer.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(outer);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  outer.scale.setScalar(targetSize / maxDim);
  outer.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(outer);
  box.getSize(size);
  if (size.x > size.z * 1.25) {
    inner.rotation.y = Math.PI / 2;
    outer.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(outer);
  }
  const center = new THREE.Vector3();
  box.getCenter(center);
  outer.position.set(-center.x, -center.y, -center.z);
  return outer;
}

function buildCharacterFromAssets(assets: PlayerAssets | null | undefined): THREE.Group | null {
  if (!assets) return null;
  try {
    let src: THREE.Object3D | null = null;
    if (typeof assets.character === 'function') src = assets.character(0) || null;
    if (!src && typeof assets.cloneCharacter === 'function') src = assets.cloneCharacter(0) || null;
    if (!src && Array.isArray(assets.characters) && assets.characters[0]) src = assets.characters[0] || null;
    const path = assets.index?.characters?.[0];
    if (!src && path) {
      if (typeof assets.cloneToHeight === 'function') src = assets.cloneToHeight(path, 1.8, 'feet') || null;
      else src = lookupModel(assets, path);
    }
    return src ? normalizeByHeight(src, 1.8) : null;
  } catch (err) {
    console.warn('[Dropfall] character model unavailable, using fallback rig', err);
    return null;
  }
}

function buildWeaponFromAssets(
  assets: PlayerAssets | null | undefined,
  key: string,
  targetSize: number,
): THREE.Group | null {
  if (!assets) return null;
  try {
    let src: THREE.Object3D | null = null;
    if (typeof assets.weaponModel === 'function') src = assets.weaponModel(key) || null;
    if (!src && typeof assets.cloneToHeight === 'function') {
      const path = assets.index?.weapons?.[key];
      if (path) src = assets.cloneToHeight(path, targetSize, 'center') || null;
    }
    if (!src) {
      const path = assets.index?.weapons?.[key];
      if (path) src = lookupModel(assets, path);
    }
    if (!src) src = lookupWeaponAsset(assets, key);
    return src ? normalizeWeaponModel(src, targetSize) : null;
  } catch (err) {
    console.warn(`[Dropfall] weapon model '${key}' unavailable, using fallback`, err);
    return null;
  }
}

function buildFallbackCharacter(): THREE.Group {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0xe0a878, roughness: 0.8 });
  const suit = new THREE.MeshStandardMaterial({ color: 0x27415f, roughness: 0.7 });
  const vest = new THREE.MeshStandardMaterial({ color: 0xf28c28, roughness: 0.6 });
  const boot = new THREE.MeshStandardMaterial({ color: 0x1a2230, roughness: 0.8 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.5, 4, 10), suit);
  torso.position.y = 1.05;
  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.44, 0.24), vest);
  pack.position.set(0, 1.15, -0.22);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), skin);
  head.position.y = 1.62;
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.235, 0.245, 0.13, 12), suit);
  cap.position.y = 1.77;
  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.62, 0.24), boot);
  legL.position.set(-0.15, 0.33, 0);
  const legR = legL.clone();
  legR.position.x = 0.15;
  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.56, 0.18), suit);
  armL.position.set(-0.4, 1.1, 0);
  const armR = armL.clone();
  armR.position.x = 0.4;
  for (const m of [torso, pack, head, cap, legL, legR, armL, armR]) {
    m.castShadow = true;
    g.add(m);
  }
  return g;
}

function buildFallbackWeapon(key: string): THREE.Group {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b3444, roughness: 0.55, metalness: 0.5 });
  const accent = new THREE.MeshStandardMaterial({
    color: key === 'pickaxe' ? 0xd9a441 : key === 'rocket' ? 0xd85a2a : 0x4fa7ff,
    roughness: 0.45,
    metalness: 0.4,
  });
  if (key === 'pickaxe') {
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.95, 8), new THREE.MeshStandardMaterial({ color: 0x8a5a2b }));
    handle.rotation.x = Math.PI / 2;
    handle.position.z = 0.05;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.1), dark);
    head.position.set(0, 0.08, 0.5);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.16), accent);
    tip.position.set(0.27, 0.08, 0.5);
    g.add(handle, head, tip);
  } else if (key === 'rocket') {
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.95, 10), accent);
    tube.rotation.x = Math.PI / 2;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.24, 0.14), dark);
    grip.position.set(0, -0.16, -0.1);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.32, 10), dark);
    cone.rotation.x = -Math.PI / 2;
    cone.position.z = 0.5;
    g.add(tube, grip, cone);
  } else {
    const long = key === 'sniper' ? 0.95 : key === 'smg' ? 0.55 : key === 'shotgun' ? 0.78 : key === 'pistol' ? 0.32 : 0.8;
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.15, long), dark);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, long * 0.65, 8), accent);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = long * 0.55;
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.24, 0.12), dark);
    mag.position.set(0, -0.15, -long * 0.05);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.13, 0.22), dark);
    stock.position.set(0, -0.03, -long * 0.55);
    if (key === 'sniper') {
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.32, 8), accent);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.12, 0.05);
      g.add(scope);
    }
    g.add(body, barrel, mag, stock);
  }
  for (const m of g.children) {
    const mesh = m as THREE.Mesh;
    if (mesh.isMesh) mesh.castShadow = true;
  }
  return g;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * clamp(t, 0, 1);
}

function finite(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function stackLabel(stack: ItemStack): string {
  switch (stack.kind) {
    case 'weapon': {
      const w = getWeaponDef(stack.weaponId);
      return w ? w.name : stack.weaponId;
    }
    case 'consumable': {
      const c = (CONSUMABLES as Record<string, { name?: string } | undefined>)[stack.item];
      return c?.name || stack.item;
    }
    case 'materials': {
      const n = stack.material.charAt(0).toUpperCase() + stack.material.slice(1);
      return `${n} x${stack.count}`;
    }
    case 'ammo':
      return `${stack.ammoType} ammo x${stack.count}`;
    default:
      return 'Item';
  }
}

export class PlayerSystem implements CombatTarget {
  readonly id = 'player';
  readonly name = 'You';
  readonly teamId = 0;
  readonly isPlayer = true;
  readonly isAlly = false;
  readonly radius = 0.42;
  readonly height = 1.8;

  readonly position = new THREE.Vector3();
  yaw = 0;
  state: PlayerState = 'ship';
  alive = true;
  health = 100;
  shield = 0;

  readonly mesh = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly hooks: PlayerHooks;
  private readonly assets: PlayerAssets | null;
  private readonly bodyGroup = new THREE.Group();
  private readonly weaponPivot = new THREE.Group();
  private readonly glider = new THREE.Group();
  private readonly fxGroup = new THREE.Group();
  private readonly heldModels = new Map<string, THREE.Object3D>();
  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];
  private currentHeldKey: string | null = null;

  private readonly slots: Array<ItemStack | null> = [null, null, null, null, null];
  private readonly loaded: number[] = [0, 0, 0, 0, 0];
  private readonly ammo: Record<AmmoType, number> = { light: 0, medium: 0, heavy: 0, shells: 0, rockets: 0 };
  private readonly materials: Record<MaterialType, number> = { wood: 0, brick: 0, metal: 0 };
  private activeSlot = 5;

  private reloadRemaining = 0;
  private reloadTotal = 0;
  private fireCooldown = 0;
  private recoil = 0;
  private prevFire = false;
  private useInfo: { slot: number; item: ConsumableId; elapsed: number; total: number } | null = null;

  private grounded = true;
  private vy = 0;
  private hvx = 0;
  private hvz = 0;
  private speed = 0;
  private walkPhase = 0;
  private pendingGroundSnap = false;
  private aiming = false;

  private readonly rockets: Rocket[] = [];
  private readonly effects: Fx[] = [];
  private readonly tracerGeoPool: THREE.BufferGeometry[] = [];
  private readonly sphereGeo: THREE.SphereGeometry;
  private readonly rocketGeo: THREE.BoxGeometry;
  private readonly rocketMat: THREE.MeshStandardMaterial;

  private readonly tmpV1 = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly tmpV3 = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor(scene: THREE.Scene, assets: PlayerAssets | null | undefined, hooks: PlayerHooks) {
    this.scene = scene;
    this.assets = assets ?? null;
    this.hooks = hooks;

    this.mesh.name = 'player-rig';
    this.mesh.add(this.bodyGroup, this.weaponPivot, this.glider);

    // Body: asset character, or an original procedural fallback.
    const bodyModel = buildCharacterFromAssets(this.assets);
    this.bodyGroup.add(bodyModel ?? buildFallbackCharacter());
    this.weaponPivot.position.set(0.36, 1.02, 0.3);

    // Glider wing (procedural, original design).
    const wingMat = new THREE.MeshStandardMaterial({ color: 0x28c2b8, roughness: 0.5, metalness: 0.2 });
    const strutMat = new THREE.MeshStandardMaterial({ color: 0x222b3a, roughness: 0.6, metalness: 0.4 });
    const wingL = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.06, 0.78), wingMat);
    wingL.position.set(-0.82, 2.95, 0);
    wingL.rotation.z = 0.18;
    const wingR = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.06, 0.78), wingMat);
    wingR.position.set(0.82, 2.95, 0);
    wingR.rotation.z = -0.18;
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.7), strutMat);
    strut.position.set(0, 2.82, 0.1);
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.05, 0.5), new THREE.MeshStandardMaterial({ color: 0xf28c28, roughness: 0.6 }));
    canopy.position.set(0, 3.0, -0.35);
    this.glider.add(wingL, wingR, strut, canopy);
    this.glider.visible = false;

    for (const m of [wingL, wingR, strut, canopy]) {
      m.castShadow = true;
      this.ownedGeos.push(m.geometry as THREE.BufferGeometry);
      this.ownedMats.push(m.material as THREE.Material);
    }

    this.sphereGeo = new THREE.SphereGeometry(1, 10, 8);
    this.rocketGeo = new THREE.BoxGeometry(0.14, 0.14, 0.85);
    this.rocketMat = new THREE.MeshStandardMaterial({ color: 0xe7e2d8, roughness: 0.5, metalness: 0.4, emissive: 0x552200, emissiveIntensity: 0.4 });
    this.ownedGeos.push(this.sphereGeo, this.rocketGeo);
    this.ownedMats.push(this.rocketMat);

    this.mesh.visible = false;
    scene.add(this.mesh);
    scene.add(this.fxGroup);
    this.refreshHeldModel();
  }

  // ------------------------------------------------------------ CombatTarget

  get x(): number {
    return this.position.x;
  }
  get y(): number {
    return this.position.y;
  }
  get z(): number {
    return this.position.z;
  }

  getTargetPoint(): Vec3 {
    return { x: this.position.x, y: this.position.y + this.height * 0.58, z: this.position.z };
  }

  // ------------------------------------------------------------ public state

  getState(): PlayerState {
    return this.state;
  }

  isAiming(): boolean {
    return this.aiming;
  }

  isGrounded(): boolean {
    return this.grounded;
  }

  getSpeed(): number {
    return this.speed;
  }

  getActiveSlot(): number {
    return this.activeSlot;
  }

  getMaterials(): Record<MaterialType, number> {
    return { ...this.materials };
  }

  getAmmo(): Record<AmmoType, number> {
    return { ...this.ammo };
  }

  getReserve(ammoType: AmmoType): number {
    return this.ammo[ammoType] ?? 0;
  }

  getUseInfo(): { name: string; progress: number } | null {
    if (!this.useInfo) return null;
    const def = (CONSUMABLES as Record<string, { name?: string } | undefined>)[this.useInfo.item];
    return {
      name: def?.name || this.useInfo.item,
      progress: clamp(this.useInfo.elapsed / Math.max(0.05, this.useInfo.total), 0, 1),
    };
  }

  isReloading(): boolean {
    return this.reloadRemaining > 0;
  }

  // ------------------------------------------------------------ lifecycle

  /** Full reset for a new Battle Royale match: pickaxe only, zero materials. */
  resetForMatch(): void {
    this.alive = true;
    this.health = 100;
    this.shield = 0;
    this.position.set(0, 0, 0);
    this.yaw = 0;
    this.state = 'ship';
    this.grounded = true;
    this.vy = 0;
    this.hvx = 0;
    this.hvz = 0;
    this.speed = 0;
    this.pendingGroundSnap = false;
    this.aiming = false;
    this.resetInventory();
    this.prevFire = false;
    this.mesh.visible = false;
    this.syncMesh(0);
  }

  startShip(): void {
    this.state = 'ship';
    this.alive = true;
    this.mesh.visible = false;
    this.cancelReload();
    this.cancelUse();
  }

  setShipTransform(x: number, y: number, z: number, yaw: number): void {
    this.position.set(finite(x), finite(y), finite(z));
    this.yaw = finite(yaw);
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.yaw;
    if (this.state === 'ship') this.mesh.visible = false;
  }

  jumpFromShip(x: number, y: number, z: number, yaw: number): void {
    if (this.state === 'dead' || !this.alive) return;
    this.position.set(finite(x), finite(y), finite(z));
    this.yaw = finite(yaw);
    this.state = 'skydive';
    this.grounded = false;
    this.vy = -4;
    this.hvx = 0;
    this.hvz = 0;
    this.speed = 0;
    this.mesh.visible = true;
    this.cancelReload();
    this.cancelUse();
    this.syncMesh(0);
  }

  spawnGround(x: number, y: number, z: number, yaw: number, snap = false): void {
    this.alive = true;
    this.state = 'ground';
    this.position.set(finite(x), finite(y), finite(z));
    this.yaw = finite(yaw);
    this.grounded = true;
    this.vy = 0;
    this.hvx = 0;
    this.hvz = 0;
    this.speed = 0;
    this.pendingGroundSnap = snap;
    this.mesh.visible = true;
    this.cancelReload();
    this.cancelUse();
    this.syncMesh(0);
  }

  /** Fresh 100/100 health + fixed arena loadout and 300 of each material. */
  resetForArenaRound(spawn: { x: number; z: number; yaw?: number }): void {
    this.alive = true;
    this.health = 100;
    this.shield = 100;
    this.resetInventory();
    this.yaw = finite(spawn.yaw, Math.PI / 2);
    this.state = 'ground';
    this.grounded = true;
    this.vy = 0;
    this.hvx = 0;
    this.hvz = 0;
    this.speed = 0;
    this.pendingGroundSnap = true;
    this.position.set(finite(spawn.x), 0, finite(spawn.z));
    this.giveItem({ kind: 'weapon', weaponId: 'rifle', rarity: 'rare' });
    this.giveItem({ kind: 'weapon', weaponId: 'shotgun', rarity: 'rare' });
    this.giveItem({ kind: 'weapon', weaponId: 'sniper', rarity: 'uncommon' });
    this.giveItem({ kind: 'weapon', weaponId: 'rpg', rarity: 'rare' });
    for (const k of AMMO_KEYS) this.ammo[k] = k === 'rockets' ? 40 : 300;
    this.materials.wood = 300;
    this.materials.brick = 300;
    this.materials.metal = 300;
    this.activeSlot = 0;
    this.prevFire = false;
    this.mesh.visible = true;
    this.refreshHeldModel();
    this.syncMesh(0);
  }

  private resetInventory(): void {
    for (let i = 0; i < 5; i += 1) {
      this.slots[i] = null;
      this.loaded[i] = 0;
    }
    for (const k of AMMO_KEYS) this.ammo[k] = 0;
    this.materials.wood = 0;
    this.materials.brick = 0;
    this.materials.metal = 0;
    this.activeSlot = 5;
    this.reloadRemaining = 0;
    this.reloadTotal = 0;
    this.fireCooldown = 0;
    this.recoil = 0;
    this.useInfo = null;
    this.clearRockets();
    this.refreshHeldModel();
  }

  // ------------------------------------------------------------ inventory

  private firstEmptySlot(): number {
    for (let i = 0; i < 5; i += 1) if (!this.slots[i]) return i;
    return -1;
  }

  /**
   * Adds an item stack. Returns null when everything fit, or the leftover stack
   * that could not be taken (inventory full / cap reached).
   */
  giveItem(stack: ItemStack): ItemStack | null {
    if (!stack) return null;
    if (stack.kind === 'ammo') {
      const cur = this.ammo[stack.ammoType] ?? 0;
      const add = Math.max(0, Math.min(Math.round(stack.count), 999 - cur));
      this.ammo[stack.ammoType] = cur + add;
      const left = Math.max(0, Math.round(stack.count) - add);
      return left > 0 ? { ...stack, count: left } : null;
    }
    if (stack.kind === 'materials') {
      const key = stack.material;
      const cur = this.materials[key] ?? 0;
      const add = Math.max(0, Math.min(Math.round(stack.count), 999 - cur));
      this.materials[key] = cur + add;
      const left = Math.max(0, Math.round(stack.count) - add);
      return left > 0 ? { ...stack, count: left } : null;
    }
    if (stack.kind === 'consumable') {
      let remaining = Math.max(0, Math.round(stack.count));
      const cap = 5;
      for (let i = 0; i < 5 && remaining > 0; i += 1) {
        const s = this.slots[i];
        if (s && s.kind === 'consumable' && s.item === stack.item && s.count < cap) {
          const add = Math.min(remaining, cap - s.count);
          s.count += add;
          remaining -= add;
        }
      }
      for (let i = 0; i < 5 && remaining > 0; i += 1) {
        if (!this.slots[i]) {
          const add = Math.min(remaining, cap);
          this.slots[i] = { kind: 'consumable', item: stack.item, count: add };
          remaining -= add;
        }
      }
      if (remaining <= 0) return null;
      return { ...stack, count: remaining };
    }
    if (stack.kind === 'weapon') {
      const def = getWeaponDef(stack.weaponId);
      if (!def) return stack;
      const slot = this.firstEmptySlot();
      if (slot < 0) return stack;
      this.slots[slot] = { kind: 'weapon', weaponId: stack.weaponId, rarity: stack.rarity };
      this.loaded[slot] = Math.max(1, def.magazine || 1);
      if (this.activeSlot === 5) {
        this.activeSlot = slot;
        this.cancelReload();
        this.cancelUse();
      }
      this.refreshHeldModel();
      return null;
    }
    return stack;
  }

  selectSlot(index: number): boolean {
    if (!Number.isFinite(index)) return false;
    const i = Math.round(index);
    if (i === 5) {
      if (this.activeSlot === 5) return true;
      this.activeSlot = 5;
      this.cancelReload();
      this.cancelUse();
      this.refreshHeldModel();
      return true;
    }
    if (i < 0 || i > 4) return false;
    if (!this.slots[i]) return false;
    if (this.activeSlot === i) return true;
    this.activeSlot = i;
    this.cancelReload();
    this.cancelUse();
    this.refreshHeldModel();
    return true;
  }

  cycleSlot(dir: number): void {
    const order = [0, 1, 2, 3, 4, 5];
    const start = order.indexOf(this.activeSlot);
    for (let step = 1; step <= 6; step += 1) {
      const idx = order[(start + (dir >= 0 ? step : -step) + 12) % 6]!;
      if (idx === 5 || this.slots[idx]) {
        this.selectSlot(idx);
        return;
      }
    }
  }

  dropActive(): ItemStack | null {
    if (this.activeSlot === 5) return null;
    const slot = this.activeSlot;
    const stack = this.slots[slot];
    if (!stack) return null;
    this.slots[slot] = null;
    this.loaded[slot] = 0;
    this.cancelReload();
    this.cancelUse();
    this.activeSlot = 5;
    this.refreshHeldModel();
    return stack;
  }

  addMaterials(material: MaterialType, count: number): void {
    const c = Math.max(0, Math.round(finite(count)));
    if (c <= 0) return;
    this.materials[material] = clamp((this.materials[material] ?? 0) + c, 0, 999);
  }

  spendMaterial(material: MaterialType, amount: number): boolean {
    const cost = Math.max(0, Math.round(finite(amount)));
    const cur = this.materials[material] ?? 0;
    if (cur < cost) return false;
    this.materials[material] = cur - cost;
    return true;
  }

  cancelReload(): void {
    this.reloadRemaining = 0;
    this.reloadTotal = 0;
  }

  cancelUse(): void {
    this.useInfo = null;
  }

  // ------------------------------------------------------------ HUD views

  private activeWeapon(): { weapon: WeaponDef; rarity: Rarity; slot: number } | null {
    if (this.activeSlot === 5) return null;
    const stack = this.slots[this.activeSlot];
    if (!stack || stack.kind !== 'weapon') return null;
    const weapon = getWeaponDef(stack.weaponId);
    if (!weapon) return null;
    return { weapon, rarity: stack.rarity, slot: this.activeSlot };
  }

  getHudWeapon(): HudWeapon {
    const active = this.activeWeapon();
    if (!active) {
      const pick = getWeaponDef('pickaxe') ?? PICKAXE_FALLBACK;
      return {
        id: 'pickaxe',
        name: pick.name,
        category: 'harvest',
        rarity: null,
        color: '#cbd5e1',
        ammo: 0,
        magazine: 0,
        reserve: 0,
        reloading: 0,
        isPickaxe: true,
        automatic: false,
      };
    }
    const { weapon, rarity, slot } = active;
    const ammoType = weapon.ammoType;
    const reserve = ammoType ? this.ammo[ammoType] ?? 0 : 0;
    const reloading = this.reloadRemaining > 0
      ? clamp(1 - this.reloadRemaining / Math.max(0.1, this.reloadTotal), 0.01, 1)
      : 0;
    return {
      id: weapon.id,
      name: weapon.name,
      category: weapon.category,
      rarity,
      color: rarityColor(rarity),
      ammo: this.loaded[slot] ?? 0,
      magazine: weapon.magazine,
      reserve,
      reloading,
      isPickaxe: false,
      automatic: weapon.automatic,
    };
  }

  getHudSlots(): HudSlot[] {
    const out: HudSlot[] = [];
    for (let i = 0; i < 5; i += 1) {
      const s = this.slots[i];
      const active = this.activeSlot === i;
      if (!s) {
        out.push({ kind: 'empty', label: 'Empty', rarity: null, color: '#64748b', count: 0, active: false });
        continue;
      }
      if (s.kind === 'weapon') {
        const def = getWeaponDef(s.weaponId);
        out.push({
          kind: 'weapon',
          label: def ? def.name : s.weaponId,
          rarity: s.rarity,
          color: rarityColor(s.rarity),
          count: 1,
          active,
          weaponId: s.weaponId,
        });
      } else if (s.kind === 'consumable') {
        out.push({
          kind: 'consumable',
          label: stackLabel(s),
          rarity: null,
          color: '#7dd3fc',
          count: s.count,
          active,
          item: s.item,
        });
      } else {
        out.push({ kind: 'empty', label: stackLabel(s), rarity: null, color: '#64748b', count: 0, active: false });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ held models

  private ensureHeldModel(key: string): THREE.Object3D {
    const existing = this.heldModels.get(key);
    if (existing) return existing;
    const size = key === 'pickaxe' ? 1.0 : key === 'pistol' ? 0.46 : key === 'rocket' ? 0.95 : key === 'sniper' ? 1.05 : 0.8;
    const model = buildWeaponFromAssets(this.assets, key, size) ?? buildFallbackWeapon(key);
    model.visible = false;
    this.weaponPivot.add(model);
    this.heldModels.set(key, model);
    return model;
  }

  private refreshHeldModel(): void {
    let key: string | null = null;
    if (this.activeSlot === 5) key = 'pickaxe';
    else {
      const s = this.slots[this.activeSlot];
      if (s && s.kind === 'weapon') key = weaponModelKey(s.weaponId);
    }
    if (key) this.ensureHeldModel(key);
    for (const [k, m] of this.heldModels) m.visible = k === key;
    this.currentHeldKey = key;
  }

  // ------------------------------------------------------------ combat helpers

  private tryReload(): void {
    const active = this.activeWeapon();
    if (!active || this.reloadRemaining > 0 || this.useInfo) return;
    const { weapon, slot } = active;
    const ammoType = weapon.ammoType;
    if (!ammoType || weapon.magazine <= 0) return;
    if ((this.loaded[slot] ?? 0) >= weapon.magazine) return;
    if ((this.ammo[ammoType] ?? 0) <= 0) return;
    this.reloadTotal = Math.max(0.15, weapon.reloadTime || 1.2);
    this.reloadRemaining = this.reloadTotal;
    this.hooks.sound('reload', this.position.x, this.position.y, this.position.z);
  }

  private finishReload(): void {
    const active = this.activeWeapon();
    this.reloadRemaining = 0;
    this.reloadTotal = 0;
    if (!active) return;
    const { weapon, slot } = active;
    const ammoType = weapon.ammoType;
    if (!ammoType) return;
    const need = Math.max(0, weapon.magazine - (this.loaded[slot] ?? 0));
    const reserve = this.ammo[ammoType] ?? 0;
    const take = Math.min(need, reserve);
    if (take > 0) {
      this.ammo[ammoType] = reserve - take;
      this.loaded[slot] = (this.loaded[slot] ?? 0) + take;
    }
  }

  private cameraYaw(camera: THREE.Camera): number {
    camera.getWorldDirection(this.tmpDir);
    const len = Math.hypot(this.tmpDir.x, this.tmpDir.z);
    if (len < 0.05) return this.yaw;
    return Math.atan2(this.tmpDir.x, this.tmpDir.z);
  }

  private castWorld(world: PlayerWorld, ox: number, oy: number, oz: number, d: Vec3, maxDist: number): WorldRayHit | null {
    let best: WorldRayHit | null = null;
    if (typeof world.raycastStatic === 'function') {
      try {
        best = world.raycastStatic(ox, oy, oz, d.x, d.y, d.z, maxDist) ?? null;
      } catch {
        best = null;
      }
    }
    if (typeof world.raycastResource === 'function') {
      try {
        const r = world.raycastResource(ox, oy, oz, d.x, d.y, d.z, maxDist);
        if (r && (!best || r.dist < best.dist)) best = r;
      } catch {
        /* ignore */
      }
    }
    if (best && best.kind !== 'none' && best.dist >= 0 && best.dist <= maxDist + 0.05) return best;
    return null;
  }

  private muzzlePosition(): THREE.Vector3 {
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = -Math.cos(this.yaw);
    const rz = Math.sin(this.yaw);
    return new THREE.Vector3(
      this.position.x + fx * 0.85 + rx * 0.28,
      this.position.y + 1.28,
      this.position.z + fz * 0.85 + rz * 0.28,
    );
  }

  private fireGun(ctx: PlayerContext, camDir: THREE.Vector3, weapon: WeaponDef, rarity: Rarity, slot: number): void {
    const origin = ctx.camera.getWorldPosition(this.tmpV1);
    const spread = Math.max(0, weapon.spread) * (this.aiming ? Math.max(0.05, weapon.adsSpreadMult) : 1) * (this.speed > 2 ? 1.5 : 1);
    const pellets = Math.max(1, Math.round(weapon.pellets || 1));
    const dirBase: Vec3 = { x: camDir.x, y: camDir.y, z: camDir.z };
    for (let p = 0; p < pellets; p += 1) {
      const dir = spreadDir(dirBase, spread, Math.random);
      this.resolveHitscan(ctx, origin, dir, weapon, rarity);
    }
    this.loaded[slot] = Math.max(0, (this.loaded[slot] ?? 0) - 1);
    this.recoil = 1;
    const muzzle = this.muzzlePosition();
    this.spawnMuzzleFlash(muzzle, 0xffd27a);
    this.hooks.onShot(weapon.id, muzzle.x, muzzle.y, muzzle.z);
    this.hooks.sound(weapon.sound as SoundName, muzzle.x, muzzle.y, muzzle.z);
    // Rotate the body toward the camera while shooting.
    this.yaw = this.cameraYaw(ctx.camera);
    if ((this.loaded[slot] ?? 0) <= 0) {
      const ammoType = weapon.ammoType;
      if (ammoType && (this.ammo[ammoType] ?? 0) > 0) this.tryReload();
    }
  }

  private resolveHitscan(ctx: PlayerContext, origin: THREE.Vector3, dir: Vec3, weapon: WeaponDef, rarity: Rarity): void {
    const maxRange = Math.max(5, weapon.range || 120);
    let bestDist = maxRange;
    let bestKind: 'none' | 'target' | 'piece' | 'world' = 'none';
    let bestTarget: CombatTarget | null = null;
    let headshot = false;
    let bestPieceId: string | null = null;

    for (const t of ctx.targets) {
      if (!t || !t.alive || t.teamId === 0) continue;
      const chest = t.getTargetPoint();
      const tr = Math.max(0.55, t.radius * 1.25);
      const tc = raySphere(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, chest.x, chest.y, chest.z, tr);
      if (tc !== null && tc >= 0 && tc < bestDist) {
        bestDist = tc;
        bestKind = 'target';
        bestTarget = t;
        headshot = false;
      }
      const headY = t.y + t.height * 0.86;
      const th = raySphere(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, t.x, headY, t.z, 0.34);
      if (th !== null && th >= 0 && th < bestDist) {
        bestDist = th;
        bestKind = 'target';
        bestTarget = t;
        headshot = true;
      }
    }

    try {
      const pieceHit = ctx.building.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, bestDist);
      if (pieceHit && pieceHit.piece?.id && pieceHit.dist >= 0 && pieceHit.dist < bestDist) {
        bestDist = pieceHit.dist;
        bestKind = 'piece';
        bestPieceId = pieceHit.piece.id;
        bestTarget = null;
      }
    } catch {
      /* ignore */
    }

    const worldHit = this.castWorld(ctx.world, origin.x, origin.y, origin.z, dir, bestDist);
    if (worldHit && worldHit.dist < bestDist) {
      bestDist = worldHit.dist;
      bestKind = 'world';
      bestTarget = null;
      bestPieceId = null;
    }

    const endX = origin.x + dir.x * bestDist;
    const endY = origin.y + dir.y * bestDist;
    const endZ = origin.z + dir.z * bestDist;
    const muzzle = this.muzzlePosition();
    this.spawnTracer(muzzle, new THREE.Vector3(endX, endY, endZ), 0xfff0a6);

    if (bestKind === 'target' && bestTarget) {
      const dmg = computeShotDamage(weapon, rarity, headshot);
      bestTarget.takeHit(dmg, {
        damage: dmg,
        fromPlayer: true,
        fromTeam: 0,
        weaponId: weapon.id,
        kind: 'bullet',
        dirX: dir.x,
        dirZ: dir.z,
        sourceX: origin.x,
        sourceZ: origin.z,
      });
      this.hooks.sound('hitmarker');
      this.spawnSpark(endX, endY, endZ, 0xffe08a);
    } else if (bestKind === 'piece' && bestPieceId) {
      try {
        ctx.building.damagePiece(bestPieceId, Math.max(1, weapon.buildDamage * rarityDamageMult(rarity)), true);
      } catch {
        /* piece gone */
      }
      this.spawnSpark(endX, endY, endZ, 0xf3c98f);
    } else if (bestKind === 'world') {
      this.spawnSpark(endX, endY, endZ, worldHit?.kind === 'water' ? 0x9fd8ff : 0xd8d0bd);
    }
  }

  private swingPickaxe(ctx: PlayerContext, weapon: WeaponDef): void {
    const camDir = ctx.camera.getWorldDirection(this.tmpDir);
    const dir: Vec3 = { x: camDir.x, y: camDir.y, z: camDir.z };
    const eye = { x: this.position.x, y: this.position.y + 1.35, z: this.position.z };
    const range = Math.max(2.8, weapon.range || 3.4);
    let bestDist = range;
    let bestKind: 'none' | 'target' | 'piece' | 'world' = 'none';
    let bestTarget: CombatTarget | null = null;
    let headshot = false;
    let bestPieceId: string | null = null;
    let bestWorld: WorldRayHit | null = null;

    for (const t of ctx.targets) {
      if (!t || !t.alive || t.teamId === 0) continue;
      const chest = t.getTargetPoint();
      const tc = raySphere(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, chest.x, chest.y, chest.z, Math.max(0.6, t.radius * 1.35));
      if (tc !== null && tc >= 0 && tc < bestDist) {
        bestDist = tc;
        bestKind = 'target';
        bestTarget = t;
        headshot = false;
      }
      const th = raySphere(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, t.x, t.y + t.height * 0.86, t.z, 0.38);
      if (th !== null && th >= 0 && th < bestDist) {
        bestDist = th;
        bestKind = 'target';
        bestTarget = t;
        headshot = true;
      }
    }

    try {
      const ph = ctx.building.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, bestDist);
      if (ph && ph.piece?.id && ph.dist >= 0 && ph.dist < bestDist) {
        bestDist = ph.dist;
        bestKind = 'piece';
        bestPieceId = ph.piece.id;
        bestTarget = null;
      }
    } catch {
      /* ignore */
    }
    const wh = this.castWorld(ctx.world, eye.x, eye.y, eye.z, dir, bestDist);
    if (wh && wh.dist < bestDist) {
      bestDist = wh.dist;
      bestKind = 'world';
      bestWorld = wh;
      bestTarget = null;
      bestPieceId = null;
    }

    this.recoil = 0.75;
    this.hooks.onShot('pickaxe', eye.x, eye.y, eye.z);
    if (bestKind === 'target' && bestTarget) {
      const dmg = computeShotDamage(weapon, 'common', headshot);
      bestTarget.takeHit(dmg, {
        damage: dmg,
        fromPlayer: true,
        fromTeam: 0,
        weaponId: 'pickaxe',
        kind: 'melee',
        dirX: dir.x,
        dirZ: dir.z,
        sourceX: eye.x,
        sourceZ: eye.z,
      });
      this.hooks.sound('hitmarker', eye.x, eye.y, eye.z);
    } else if (bestKind === 'piece' && bestPieceId) {
      try {
        ctx.building.damagePiece(bestPieceId, weapon.buildDamage, true);
      } catch {
        /* ignore */
      }
      this.hooks.sound('hit', eye.x, eye.y, eye.z);
    } else if (bestKind === 'world' && bestWorld && bestWorld.kind === 'resource' && bestWorld.resourceId) {
      const res = typeof ctx.world.damageResource === 'function'
        ? ctx.world.damageResource(bestWorld.resourceId, Math.max(10, weapon.buildDamage), true)
        : null;
      if (res) {
        this.addMaterials(res.material, res.amount);
        this.hooks.sound('harvest', eye.x, eye.y, eye.z);
        this.spawnSpark(bestWorld.x, bestWorld.y, bestWorld.z, res.material === 'wood' ? 0xc9935a : res.material === 'brick' ? 0xd27a58 : 0xb9c4d0);
      } else {
        this.hooks.sound('hit', eye.x, eye.y, eye.z);
      }
    } else {
      this.hooks.sound('swing', eye.x, eye.y, eye.z);
      this.walkPhase += 0.25;
    }
  }

  private fireRocket(ctx: PlayerContext, camDir: THREE.Vector3, weapon: WeaponDef, rarity: Rarity, slot: number): void {
    const spread = Math.max(0, weapon.spread) * (this.aiming ? Math.max(0.1, weapon.adsSpreadMult) : 1);
    const dir = spreadDir({ x: camDir.x, y: camDir.y, z: camDir.z }, spread, Math.random);
    const muzzle = this.muzzlePosition();
    const speed = 55;
    const mesh = new THREE.Mesh(this.rocketGeo, this.rocketMat);
    mesh.position.copy(muzzle);
    mesh.lookAt(muzzle.x + dir.x, muzzle.y + dir.y, muzzle.z + dir.z);
    this.fxGroup.add(mesh);
    this.rockets.push({
      mesh,
      x: muzzle.x,
      y: muzzle.y,
      z: muzzle.z,
      vx: dir.x * speed,
      vy: dir.y * speed,
      vz: dir.z * speed,
      life: 4,
      smokeTimer: 0,
      weapon,
      rarity,
    });
    this.loaded[slot] = Math.max(0, (this.loaded[slot] ?? 0) - 1);
    this.recoil = 1.4;
    this.spawnMuzzleFlash(muzzle, 0xffa040);
    this.hooks.onShot(weapon.id, muzzle.x, muzzle.y, muzzle.z);
    this.hooks.sound('rocket', muzzle.x, muzzle.y, muzzle.z);
    this.yaw = this.cameraYaw(ctx.camera);
  }

  private explodeAt(ctx: PlayerContext, x: number, y: number, z: number, weapon: WeaponDef, rarity: Rarity): void {
    const mult = rarityDamageMult(rarity);
    const dmg = Math.max(1, Math.round((weapon.explosionDamage || weapon.damage) * mult));
    const radius = Math.max(1, weapon.explosionRadius || 6);
    applyExplosion({
      x,
      y,
      z,
      radius,
      damage: dmg,
      weaponId: weapon.id,
      ownerTeam: 0,
      fromPlayer: true,
      targets: ctx.targets,
      self: this,
      selfFactor: 0.45,
      skipId: 'player',
      damagePieces: (px, py, pz, pr, _pd, fp) =>
        damagePiecesInRadius(ctx.building, px, py, pz, pr, Math.max(1, weapon.buildDamage * mult), fp),
    });
    this.spawnExplosionFx(x, y, z, radius);
    this.hooks.sound('explosion', x, y, z);
  }

  private startUse(slot: number): void {
    const stack = this.slots[slot];
    if (!stack || stack.kind !== 'consumable') return;
    const def = (CONSUMABLES as Record<string, { name?: string; kind?: string; amount?: number; useTime?: number; max?: number } | undefined>)[stack.item];
    if (!def) return;
    if (def.kind === 'health' && this.health >= (def.max ?? 100)) {
      this.hooks.notify('Health is already full.', 'info');
      return;
    }
    if (def.kind === 'shield' && this.shield >= (def.max ?? 100)) {
      this.hooks.notify('Shield is already full.', 'info');
      return;
    }
    this.cancelReload();
    this.useInfo = { slot, item: stack.item, elapsed: 0, total: Math.max(0.2, def.useTime ?? 2) };
    this.hooks.sound('ui');
  }

  private finishUse(): void {
    const info = this.useInfo;
    this.useInfo = null;
    if (!info) return;
    const stack = this.slots[info.slot];
    if (!stack || stack.kind !== 'consumable' || stack.item !== info.item) return;
    const def = (CONSUMABLES as Record<string, { name?: string; kind?: string; amount?: number; max?: number } | undefined>)[info.item];
    if (!def) return;
    if (def.kind === 'shield') {
      const max = def.max ?? 100;
      this.shield = clamp(this.shield + (def.amount ?? 25), 0, max);
      this.hooks.sound('shield');
    } else {
      const max = def.max ?? 100;
      this.health = clamp(this.health + (def.amount ?? 15), 0, max);
      this.hooks.sound('heal');
    }
    this.hooks.notify(`Used ${def.name ?? info.item}.`, 'good');
    stack.count -= 1;
    if (stack.count <= 0) {
      this.slots[info.slot] = null;
      if (this.activeSlot === info.slot) {
        let next = -1;
        for (let i = 0; i < 5; i += 1) {
          if (i !== info.slot && this.slots[i]) {
            next = i;
            break;
          }
        }
        this.activeSlot = next >= 0 ? next : 5;
        this.cancelReload();
        this.refreshHeldModel();
      }
    }
  }

  // ------------------------------------------------------------ damage

  takeHit(damage: number, info: HitInfo): void {
    if (!this.alive || this.state === 'dead' || this.state === 'ship') return;
    const dmg = finite(damage);
    if (dmg <= 0) return;
    if (info && info.kind === 'storm') {
      this.health = Math.max(0, this.health - dmg);
      this.hooks.onDamaged(dmg);
    } else {
      let left = dmg;
      if (this.shield > 0) {
        const absorb = Math.min(this.shield, left);
        this.shield -= absorb;
        left -= absorb;
      }
      if (left > 0) this.health = Math.max(0, this.health - left);
      this.hooks.onDamaged(dmg);
      if (left > 0 || this.health <= 0) this.hooks.sound('hurt', this.position.x, this.position.y, this.position.z);
    }
    if (this.health <= 0) {
      this.health = 0;
      this.shield = 0;
      this.alive = false;
      this.state = 'dead';
      this.aiming = false;
      this.speed = 0;
      this.cancelReload();
      this.cancelUse();
      this.clearRockets();
      this.mesh.visible = false;
      this.hooks.onDeath(info ?? null);
    }
  }

  /** Storm damage goes straight to health and ignores shields. */
  applyStormDamage(amount: number): void {
    if (!(amount > 0)) return;
    this.takeHit(amount, { damage: amount, fromPlayer: false, fromTeam: -1, weaponId: 'storm', kind: 'storm' });
  }

  // ------------------------------------------------------------ update

  update(dtIn: number, input: InputFrame, ctx: PlayerContext): void {
    const dt = clamp(dtIn, 0, 0.05);
    this.updateEffects(dt);
    if (this.state === 'dead' || !this.alive) {
      this.speed = 0;
      return;
    }
    if (this.state === 'ship') {
      this.mesh.visible = false;
      return;
    }
    if (this.fireCooldown > 0) this.fireCooldown = Math.max(0, this.fireCooldown - dt);
    if (this.state === 'ground') {
      if (input.slotIndex !== null && input.slotIndex !== undefined) this.selectSlot(input.slotIndex);
      this.updateGround(dt, input, ctx);
    } else {
      this.updateAir(dt, input, ctx);
    }
    if (this.alive && this.state === 'ground') this.updateWeapons(dt, input, ctx);
    this.syncMesh(dt);
    if (this.alive && this.rockets.length > 0) this.updateRockets(dt, ctx);
  }

  private updateGround(dt: number, input: InputFrame, ctx: PlayerContext): void {
    const camYaw = this.cameraYaw(ctx.camera);
    const allow = ctx.allowControl && this.alive;
    const mx = allow ? clamp(finite(input.moveX), -1, 1) : 0;
    const mz = allow ? clamp(finite(input.moveZ), -1, 1) : 0;
    const rawMag = Math.hypot(mx, mz);
    const mag = Math.min(1, rawMag);
    const moving = mag > 0.05;
    this.aiming = allow && !!input.aim;
    const fwdX = Math.sin(camYaw);
    const fwdZ = Math.cos(camYaw);
    const rightX = -Math.cos(camYaw);
    const rightZ = Math.sin(camYaw);
    const dirX = fwdX * mz + rightX * mx;
    const dirZ = fwdZ * mz + rightZ * mx;

    let targetSpeed = 0;
    if (moving && allow) {
      if (this.useInfo) targetSpeed = 2.4;
      else if (this.aiming) targetSpeed = 3.2;
      else if (input.sprint && mz > 0.1) targetSpeed = 6.8;
      else targetSpeed = 4.8;
    }
    this.speed = targetSpeed * mag;

    // Jump (also cancels consumable use).
    if (input.jump && allow) {
      if (this.useInfo) this.cancelUse();
      if (this.grounded) {
        this.vy = 6.5;
        this.grounded = false;
        this.pendingGroundSnap = false;
        this.position.y += this.vy * dt;
        this.hooks.sound('jump', this.position.x, this.position.y, this.position.z);
      }
    }

    const oldX = this.position.x;
    const oldZ = this.position.z;
    const feetY = this.position.y;
    let nx = oldX + dirX * targetSpeed * dt;
    let nz = oldZ + dirZ * targetSpeed * dt;
    if (nx !== oldX || nz !== oldZ) {
      try {
        const r1 = ctx.world.resolveCircle(nx, nz, this.radius);
        if (r1) {
          nx = finite(r1.x, nx);
          nz = finite(r1.z, nz);
        }
      } catch {
        /* ignore */
      }
      try {
        const r2 = ctx.building.resolveCircle(nx, nz, this.radius, feetY);
        if (r2) {
          nx = finite(r2.x, nx);
          nz = finite(r2.z, nz);
        }
      } catch {
        /* ignore */
      }
      if (ctx.boundsHalf != null) {
        const lim = Math.max(1, ctx.boundsHalf - 0.55);
        nx = clamp(nx, -lim, lim);
        nz = clamp(nz, -lim, lim);
      }
      // Do not walk up cliffs that are too steep.
      const aheadY = ctx.world.heightAt(nx, nz);
      if (this.grounded && aheadY > feetY + 0.7) {
        nx = oldX;
        nz = oldZ;
      }
    }
    this.position.x = nx;
    this.position.z = nz;

    // Vertical motion, terrain, build surfaces and gravity.
    const terrainY = ctx.world.heightAt(nx, nz);
    let surf: number | null = null;
    try {
      surf = ctx.building.surfaceAt(nx, nz, feetY);
    } catch {
      surf = null;
    }
    const groundY = Math.max(terrainY, surf !== null && Number.isFinite(surf) ? surf : -Infinity);

    if (this.pendingGroundSnap) {
      this.position.y = groundY;
      this.grounded = true;
      this.vy = 0;
      this.pendingGroundSnap = false;
    }

    if (this.grounded) {
      if (groundY <= this.position.y + 0.66 && groundY >= this.position.y - 0.8) {
        this.position.y = groundY;
        this.vy = 0;
      } else if (groundY < this.position.y - 0.8) {
        this.grounded = false;
        this.vy = 0;
      } else {
        // Something above the feet blocks the step: undo horizontal motion.
        this.position.x = oldX;
        this.position.z = oldZ;
      }
    } else {
      this.vy -= 18 * dt;
      this.position.y += this.vy * dt;
      const landY = Math.max(groundY, ctx.world.heightAt(this.position.x, this.position.z));
      if (this.position.y <= landY) {
        const impact = -this.vy;
        this.position.y = landY;
        this.vy = 0;
        this.grounded = true;
        if (impact > 5.5) this.hooks.sound('land', this.position.x, this.position.y, this.position.z);
      }
    }

    // Facing.
    if (this.aiming || input.fire || this.useInfo) {
      this.yaw = lerpAngle(this.yaw, camYaw, Math.min(1, dt * 14));
    } else if (moving && this.speed > 0.2) {
      const dl = Math.hypot(dirX, dirZ);
      if (dl > 1e-4) this.yaw = lerpAngle(this.yaw, Math.atan2(dirX, dirZ), Math.min(1, dt * 12));
    }
    if (this.grounded && this.speed > 0.3) this.walkPhase += dt * this.speed * 1.5;
  }

  private updateAir(dt: number, input: InputFrame, ctx: PlayerContext): void {
    const camYaw = this.cameraYaw(ctx.camera);
    this.aiming = false;
    const allow = ctx.allowControl && this.alive;
    const mx = allow ? clamp(finite(input.moveX), -1, 1) : 0;
    const mz = allow ? clamp(finite(input.moveZ), -1, 1) : 0;
    const fwdX = Math.sin(camYaw);
    const fwdZ = Math.cos(camYaw);
    const rightX = -Math.cos(camYaw);
    const rightZ = Math.sin(camYaw);
    const dx = fwdX * mz + rightX * mx;
    const dz = fwdZ * mz + rightZ * mx;
    const dm = Math.hypot(dx, dz);
    const power = Math.min(1, dm);
    const ux = dm > 1e-4 ? dx / dm : 0;
    const uz = dm > 1e-4 ? dz / dm : 0;

    let groundY = ctx.world.heightAt(this.position.x, this.position.z);
    const alt = this.position.y - groundY;

    if (this.state === 'skydive') {
      if ((input.jump && allow && alt > 5) || (alt < 24 && ctx.autoGlide !== false)) this.state = 'glide';
    }

    if (this.state === 'skydive') {
      const hs = 11;
      const wantX = ux * hs * power;
      const wantZ = uz * hs * power;
      const k = Math.min(1, dt * 3.5);
      this.hvx += (wantX - this.hvx) * k;
      this.hvz += (wantZ - this.hvz) * k;
      this.vy = Math.max(-20, this.vy - 30 * dt);
      this.position.x += this.hvx * dt;
      this.position.z += this.hvz * dt;
      this.position.y += this.vy * dt;
      this.speed = Math.hypot(this.hvx, this.hvz, this.vy);
    } else {
      const hs = 12;
      const wantX = ux * hs * power;
      const wantZ = uz * hs * power;
      const k = Math.min(1, dt * 2.8);
      this.hvx += (wantX - this.hvx) * k;
      this.hvz += (wantZ - this.hvz) * k;
      this.vy = -4.5;
      this.position.x += this.hvx * dt;
      this.position.z += this.hvz * dt;
      this.position.y += this.vy * dt;
      this.speed = Math.hypot(this.hvx, this.hvz, this.vy);
    }
    this.pendingGroundSnap = false;

    if (power > 0.05 && dm > 1e-4) {
      this.yaw = lerpAngle(this.yaw, Math.atan2(ux, uz), Math.min(1, dt * 6));
    }

    groundY = ctx.world.heightAt(this.position.x, this.position.z);
    if (this.position.y <= groundY + 0.05) {
      this.position.y = groundY;
      this.state = 'ground';
      this.grounded = true;
      this.vy = 0;
      this.hvx = 0;
      this.hvz = 0;
      this.speed = 0;
      this.hooks.sound('land', this.position.x, this.position.y, this.position.z);
    }
  }

  private updateWeapons(dt: number, input: InputFrame, ctx: PlayerContext): void {
    // No firing, reloading or channel progress while control is suspended (pause / round freeze).
    if (!ctx.allowControl) {
      this.prevFire = input.fire;
      return;
    }
    // Reload timer.
    if (this.reloadRemaining > 0) {
      this.reloadRemaining -= dt;
      if (this.reloadRemaining <= 0) this.finishReload();
    }

    // Consumable channel.
    if (this.useInfo) {
      this.useInfo.elapsed += dt;
      if (this.useInfo.elapsed >= this.useInfo.total) {
        this.finishUse();
      }
    }

    const active = this.activeWeapon();
    const stack = this.activeSlot >= 0 && this.activeSlot < 5 ? this.slots[this.activeSlot] : null;

    if (input.reload && active && !this.useInfo) this.tryReload();

    if (this.useInfo) {
      this.prevFire = input.fire;
      return;
    }

    if (stack && stack.kind === 'consumable') {
      if (input.fire && !this.prevFire && this.fireCooldown <= 0) {
        this.startUse(this.activeSlot);
        this.fireCooldown = 0.15;
      }
      this.prevFire = input.fire;
      return;
    }

    if (active) {
      const { weapon, rarity, slot } = active;
      const firePressed = weapon.automatic ? input.fire : input.fire && !this.prevFire;
      if (firePressed && this.fireCooldown <= 0 && this.reloadRemaining <= 0 && this.alive) {
        if ((this.loaded[slot] ?? 0) > 0) {
          if (weapon.projectile === 'rocket') {
            const camDir = ctx.camera.getWorldDirection(this.tmpDir);
            this.fireRocket(ctx, camDir, weapon, rarity, slot);
          } else {
            const camDir = ctx.camera.getWorldDirection(this.tmpDir);
            this.fireGun(ctx, camDir, weapon, rarity, slot);
          }
          this.fireCooldown = 1 / Math.max(0.2, weapon.fireRate || 1);
          if ((this.loaded[slot] ?? 0) <= 0) {
            const ammoType = weapon.ammoType;
            if (ammoType && (this.ammo[ammoType] ?? 0) > 0) this.tryReload();
          }
        } else if (weapon.ammoType && (this.ammo[weapon.ammoType] ?? 0) > 0) {
          this.tryReload();
        } else {
          this.hooks.sound('empty', this.position.x, this.position.y, this.position.z);
          this.fireCooldown = 0.25;
        }
      }
    } else {
      // Pickaxe (virtual slot 5).
      const pick = getWeaponDef('pickaxe') ?? PICKAXE_FALLBACK;
      if (input.fire && this.fireCooldown <= 0) {
        this.swingPickaxe(ctx, pick);
        this.fireCooldown = 1 / Math.max(0.2, pick.fireRate || 1.5);
      }
    }
    this.prevFire = input.fire;
  }

  // ------------------------------------------------------------ rockets

  private clearRockets(): void {
    for (const r of this.rockets) {
      this.fxGroup.remove(r.mesh);
    }
    this.rockets.length = 0;
  }

  private updateRockets(dt: number, ctx: PlayerContext): void {
    for (let i = this.rockets.length - 1; i >= 0; i -= 1) {
      const r = this.rockets[i];
      if (!r) continue;
      r.life -= dt;
      const speed = Math.hypot(r.vx, r.vy, r.vz) || 1;
      const dx = r.vx / speed;
      const dy = r.vy / speed;
      const dz = r.vz / speed;
      const step = speed * dt;
      const reach = step + 0.5;

      let hitTarget = false;
      for (const t of ctx.targets) {
        if (!t || !t.alive || t.teamId === 0) continue;
        const chest = t.getTargetPoint();
        const tc = raySphere(r.x, r.y, r.z, dx, dy, dz, chest.x, chest.y, chest.z, Math.max(0.6, t.radius * 1.6));
        if (tc !== null && tc >= 0 && tc <= reach) {
          hitTarget = true;
          break;
        }
        const th = raySphere(r.x, r.y, r.z, dx, dy, dz, t.x, t.y + t.height * 0.86, t.z, 0.5);
        if (th !== null && th >= 0 && th <= reach) {
          hitTarget = true;
          break;
        }
      }

      let hitPiece = false;
      try {
        const ph = ctx.building.raycast(r.x, r.y, r.z, dx, dy, dz, reach);
        if (ph && ph.piece?.id && ph.dist >= 0 && ph.dist <= reach) hitPiece = true;
      } catch {
        hitPiece = false;
      }

      const wh = this.castWorld(ctx.world, r.x, r.y, r.z, { x: dx, y: dy, z: dz }, reach);

      const nx = r.x + r.vx * dt;
      const ny = r.y + r.vy * dt;
      const nz = r.z + r.vz * dt;
      const groundY = ctx.world.heightAt(nx, nz);

      let trigger = hitTarget || hitPiece || r.life <= 0;
      let ex = nx;
      let ey = ny;
      let ez = nz;
      if (wh) {
        trigger = true;
        ex = wh.x;
        ey = wh.y;
        ez = wh.z;
      }
      if (ny <= groundY + 0.12) {
        trigger = true;
        ex = nx;
        ey = Math.max(groundY, ny) + 0.15;
        ez = nz;
      }

      if (trigger) {
        this.fxGroup.remove(r.mesh);
        this.rockets.splice(i, 1);
        this.explodeAt(ctx, ex, ey, ez, r.weapon, r.rarity);
        if (!this.alive) break;
        continue;
      }

      r.x = nx;
      r.y = ny;
      r.z = nz;
      r.mesh.position.set(nx, ny, nz);
      r.mesh.lookAt(nx + r.vx, ny + r.vy, nz + r.vz);
      r.smokeTimer -= dt;
      if (r.smokeTimer <= 0) {
        r.smokeTimer = 0.045;
        this.spawnSmokePuff(nx, ny, nz, 0.3, 0.55, 0xc3c8d0);
      }
    }
  }

  // ------------------------------------------------------------ mesh + fx

  private syncMesh(dt: number): void {
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.yaw;
    const moving = this.state === 'ground' && this.speed > 0.4;
    const bob = moving && this.grounded ? Math.sin(this.walkPhase * 2) * 0.035 : 0;
    this.mesh.position.y += bob;

    let tilt = 0;
    if (this.state === 'skydive') tilt = 1.05;
    else if (this.state === 'glide') tilt = 0.28;
    else if (this.state === 'ground' && moving && !this.aiming) tilt = this.speed > 5.2 ? 0.09 : 0.045;
    const k = dt > 0 ? Math.min(1, dt * 10) : 1;
    this.bodyGroup.rotation.x += (tilt - this.bodyGroup.rotation.x) * k;
    this.glider.visible = this.state === 'glide';
    this.mesh.visible = this.alive && this.state !== 'ship' && this.state !== 'dead';

    if (dt > 0) this.recoil = Math.max(0, this.recoil - dt * 7);
    this.weaponPivot.position.set(0.36, 1.02 - this.recoil * 0.02, 0.3 - this.recoil * 0.14);
    this.weaponPivot.rotation.x = -this.recoil * 0.22;

    const using = !!this.useInfo;
    for (const [key, model] of this.heldModels) {
      model.visible = !using && key === this.currentHeldKey;
    }
  }

  private addFx(fx: Fx): void {
    this.fxGroup.add(fx.object);
    this.effects.push(fx);
    while (this.effects.length > 48) {
      const old = this.effects.shift();
      if (!old) break;
      this.removeFx(old);
    }
  }

  private removeFx(fx: Fx): void {
    this.fxGroup.remove(fx.object);
    if (fx.kind === 'tracer') {
      if (fx.geometry) fx.geometry.dispose();
      if (fx.material) fx.material.dispose();
    } else if (fx.material) {
      fx.material.dispose();
    }
  }

  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color: number): void {
    const geo = new THREE.BufferGeometry().setFromPoints([from.clone(), to.clone()]);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    this.addFx({ object: line, age: 0, life: 0.08, kind: 'tracer', baseScale: 1, endScale: 1, material: mat, geometry: geo });
  }

  private spawnMuzzleFlash(pos: THREE.Vector3, color: number): void {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false });
    const mesh = new THREE.Mesh(this.sphereGeo, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(0.1);
    this.addFx({ object: mesh, age: 0, life: 0.06, kind: 'flash', baseScale: 0.1, endScale: 1.9, material: mat });
  }

  private spawnSpark(x: number, y: number, z: number, color: number): void {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false });
    const mesh = new THREE.Mesh(this.sphereGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(0.09);
    this.addFx({ object: mesh, age: 0, life: 0.16, kind: 'spark', baseScale: 0.09, endScale: 0.02, material: mat });
  }

  private spawnSmokePuff(x: number, y: number, z: number, size: number, life: number, color: number): void {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false });
    const mesh = new THREE.Mesh(this.sphereGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(size);
    const velocity = new THREE.Vector3((Math.random() - 0.5) * 0.7, 0.7 + Math.random() * 0.6, (Math.random() - 0.5) * 0.7);
    this.addFx({ object: mesh, age: 0, life, kind: 'smoke', baseScale: size, endScale: size * 2.2, material: mat, velocity });
  }

  private spawnExplosionFx(x: number, y: number, z: number, radius: number): void {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffa23a, transparent: true, opacity: 0.8, depthWrite: false });
    const mesh = new THREE.Mesh(this.sphereGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(0.4);
    this.addFx({ object: mesh, age: 0, life: 0.3, kind: 'boom', baseScale: 0.4, endScale: Math.max(1.5, radius * 1.05), material: mat });
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2;
      const d = radius * 0.28 * (0.4 + Math.random() * 0.6);
      this.spawnSmokePuff(x + Math.cos(a) * d, y + 0.3 + Math.random() * 0.8, z + Math.sin(a) * d, 0.5 + Math.random() * 0.4, 0.75 + Math.random() * 0.35, 0x7d7f86);
    }
    for (let i = 0; i < 5; i += 1) {
      this.spawnSpark(x + (Math.random() - 0.5) * radius * 0.6, y + Math.random() * 0.8, z + (Math.random() - 0.5) * radius * 0.6, 0xffd27a);
    }
  }

  private updateEffects(dt: number): void {
    for (let i = this.effects.length - 1; i >= 0; i -= 1) {
      const fx = this.effects[i];
      if (!fx) continue;
      fx.age += dt;
      const t = clamp(fx.age / Math.max(0.01, fx.life), 0, 1);
      const mat = fx.material as (THREE.Material & { opacity: number }) | undefined;
      const obj = fx.object as THREE.Mesh;
      if (fx.kind === 'tracer') {
        if (mat) mat.opacity = 0.9 * (1 - t);
      } else if (fx.kind === 'flash') {
        obj.scale.setScalar(fx.baseScale + (fx.endScale - fx.baseScale) * t);
        if (mat) mat.opacity = 0.95 * (1 - t);
      } else if (fx.kind === 'spark') {
        obj.scale.setScalar(fx.baseScale + (fx.endScale - fx.baseScale) * t);
        if (mat) mat.opacity = 0.95 * (1 - t);
      } else if (fx.kind === 'boom') {
        obj.scale.setScalar(fx.baseScale + (fx.endScale - fx.baseScale) * t);
        if (mat) mat.opacity = 0.8 * (1 - t);
      } else if (fx.kind === 'smoke') {
        if (fx.velocity) obj.position.addScaledVector(fx.velocity, dt);
        obj.scale.setScalar(fx.baseScale + (fx.endScale - fx.baseScale) * Math.sqrt(t));
        if (mat) mat.opacity = 0.5 * (1 - t);
      }
      if (fx.age >= fx.life) {
        this.removeFx(fx);
        this.effects.splice(i, 1);
      }
    }
  }

  dispose(): void {
    this.clearRockets();
    for (const fx of this.effects.splice(0)) this.removeFx(fx);
    this.scene.remove(this.mesh);
    this.scene.remove(this.fxGroup);
    for (const g of this.ownedGeos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    this.ownedGeos.length = 0;
    this.ownedMats.length = 0;
    this.heldModels.clear();
  }
}
