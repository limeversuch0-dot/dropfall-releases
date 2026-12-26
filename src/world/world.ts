/**
 * Dropfall world renderer: procedural island terrain, POI buildings, trees,
 * rocks, metal piles, water, sky, clouds, storm wall, cargo airship and the
 * over-the-shoulder third-person camera. Built with Three.js r188.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { QualityPreset, WorldRayHit, HarvestResult, MaterialType } from '../contracts';
import { WorldAssets } from './assets';
import { MAP, ARENA, POIS, POI_BUILDINGS, createRng } from '../game/logic';

export interface FocusState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  state: 'ship' | 'skydive' | 'glide' | 'ground' | 'dead';
  aiming: boolean;
  airborne: boolean;
}

export interface StormVisual {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  nextX: number;
  nextZ: number;
  nextRadius: number;
  shrinking: boolean;
}

export interface DropShipVisual {
  active: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface WorldEnv {
  storm?: StormVisual | null;
  dropShip?: DropShipVisual;
  menu?: boolean;
}

export interface ResourceNode {
  id: string;
  kind: MaterialType;
  kindLabel: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  mesh: THREE.Object3D;
  shake: number;
}

interface BuildingCollider {
  id: string;
  x: number;
  z: number;
  halfX: number;
  halfZ: number;
  y: number;
  h: number;
  kind: string;
}

interface MergedTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  box: THREE.Box3;
}

interface CloudPuff {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  speed: number;
  phase: number;
}

interface PlacementOpts {
  height?: number;
  width?: number;
  depth?: number;
  shrink?: number;
}

// ------------------------------------------------------------------ helpers

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function coastRadius(x: number, z: number): number {
  const a = Math.atan2(z, x);
  const bay = Math.pow(Math.max(0, Math.sin(a * 3 + 0.5)), 3) * 20;
  const bay2 = Math.pow(Math.max(0, Math.sin(a * 2 - 1.2)), 4) * 14;
  return 302 - bay - bay2;
}

function poiGroundY(p: { groundY?: number }): number {
  return typeof p.groundY === 'number' && Number.isFinite(p.groundY) ? p.groundY : 6;
}

function raySphere(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number, r: number,
): number {
  const mx = ox - cx;
  const my = oy - cy;
  const mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - r * r;
  if (c > 0 && b > 0) return Infinity;
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : 0;
}

function rayVerticalCylinder(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, baseY: number, cz: number, r: number, topY: number,
): number {
  const px = ox - cx;
  const pz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-8) {
    if (px * px + pz * pz > r * r) return Infinity;
    const t = dy > 0 ? (topY - oy) / dy : dy < 0 ? (baseY - oy) / dy : Infinity;
    return t >= 0 ? t : Infinity;
  }
  const b = px * dx + pz * dz;
  const c = px * px + pz * pz - r * r;
  const disc = b * b - a * c;
  if (disc < 0) return Infinity;
  const sq = Math.sqrt(disc);
  const t0 = (-b - sq) / a;
  const t1 = (-b + sq) / a;
  for (const t of [t0, t1]) {
    if (t < 0) continue;
    const y = oy + dy * t;
    if (y >= baseY && y <= topY) return t;
  }
  return Infinity;
}

function rayAABB(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): number {
  let tmin = 0;
  let tmax = Infinity;
  const axes: Array<[number, number, number, number]> = [
    [ox, dx, minX, maxX],
    [oy, dy, minY, maxY],
    [oz, dz, minZ, maxZ],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return Infinity;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return Infinity;
  }
  return tmin >= 0 ? tmin : Infinity;
}

// ===================================================================== World

export class World {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  readonly assets: WorldAssets;

  private quality: QualityPreset = 'medium';
  private renderScale = 1;
  private fovScale = 1;
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly skyMesh: THREE.Mesh;
  private readonly water: THREE.Mesh;
  private readonly waterGeo: THREE.PlaneGeometry;
  private readonly terrain: THREE.Mesh;
  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly clouds: THREE.InstancedMesh;
  private readonly cloudPuffs: CloudPuff[] = [];
  private readonly worldGroup = new THREE.Group();
  private readonly merged = new Map<string, MergedTemplate | null>();
  private readonly buildingColliders: BuildingCollider[] = [];
  private readonly resources: ResourceNode[] = [];
  private readonly resourceById = new Map<string, ResourceNode>();
  private readonly resourceGroups = new Map<string, THREE.Object3D[]>();
  private readonly stormGroup = new THREE.Group();
  private readonly stormWall: THREE.Mesh;
  private readonly stormWallMat: THREE.ShaderMaterial;
  private readonly stormRing: THREE.Mesh;
  private readonly stormNextRing: THREE.Mesh;
  private readonly dropShip: THREE.Group;
  private readonly propellers: THREE.Object3D[] = [];
  private dropShipActive = false;
  private stormActive = false;
  private stormShrinking = false;
  private stormCurrentRadius = 340;

  private time = 0;
  private lastCalls = 0;
  private lastTris = 0;
  private eventCount = 0;
  private menuMode = false;

  // Camera state.
  private orbitYaw = 0;
  private orbitPitch = 0.24;
  private camTarget = new THREE.Vector3(0, 10, 0);
  private camFov = 62;
  private menuAngle = 0.6;
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly sunDir = new THREE.Vector3(0.45, 0.78, 0.34).normalize();

  constructor(canvas: HTMLCanvasElement, assets: WorldAssets) {
    this.canvas = canvas;
    this.assets = assets;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xbcdcf5, 120, 390);

    this.camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.12, 1500);
    this.camera.position.set(0, 16, 20);
    this.scene.add(this.camera);

    // ---------------------------------------------------------------- sky
    const skyGeo = new THREE.SphereGeometry(1200, 24, 14);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x2f7fdc) },
        uMid: { value: new THREE.Color(0x86bdf0) },
        uBottom: { value: new THREE.Color(0xd9eeff) },
      },
      vertexShader: `
        varying vec3 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uBottom;
        varying vec3 vWorld;
        void main() {
          float h = normalize(vWorld + vec3(0.0, 90.0, 0.0)).y;
          vec3 col = mix(uBottom, uMid, smoothstep(-0.05, 0.22, h));
          col = mix(col, uTop, smoothstep(0.18, 0.85, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.frustumCulled = false;
    this.scene.add(this.skyMesh);

    // --------------------------------------------------------------- light
    this.hemi = new THREE.HemisphereLight(0xdff1ff, 0x4d6a3d, 1.05);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff2da, 2.35);
    this.sun.position.copy(this.sunDir).multiplyScalar(120);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 320;
    this.sun.shadow.camera.left = -75;
    this.sun.shadow.camera.right = 75;
    this.sun.shadow.camera.top = 75;
    this.sun.shadow.camera.bottom = -75;
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.05;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // -------------------------------------------------------------- terrain
    this.terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      map: World.makeGroundDetailTexture(),
    });
    this.terrain = this.buildTerrain();
    this.worldGroup.add(this.terrain);

    // --------------------------------------------------------------- water
    this.waterGeo = new THREE.PlaneGeometry(2600, 2600, 1, 1);
    this.waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x2b83bd,
      roughness: 0.22,
      metalness: 0.08,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
    });
    this.water = new THREE.Mesh(this.waterGeo, waterMat);
    this.water.position.y = MAP.waterLevel + 0.15;
    this.water.renderOrder = 1;
    this.worldGroup.add(this.water);

    // Deep-water horizon backdrop under the animated surface.
    const deepGeo = new THREE.PlaneGeometry(2600, 2600, 1, 1);
    deepGeo.rotateX(-Math.PI / 2);
    const deep = new THREE.Mesh(
      deepGeo,
      new THREE.MeshBasicMaterial({ color: 0x1a5f8a }),
    );
    deep.position.y = MAP.waterLevel - 2.2;
    this.worldGroup.add(deep);

    // ---------------------------------------------------------------- arena
    this.buildArenaFloor();
    this.buildPois();

    // ------------------------------------------------------------ resources
    this.buildResources();
    this.buildDecorBushes();

    // --------------------------------------------------------------- clouds
    const puffCount = 26 * 4;
    const cloudGeo = new THREE.IcosahedronGeometry(1, 1);
    const cloudMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.86,
      fog: false,
      depthWrite: false,
    });
    this.clouds = new THREE.InstancedMesh(cloudGeo, cloudMat, puffCount);
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = -1;
    const crng = createRng(77123);
    for (let c = 0; c < 26; c += 1) {
      const cx = (crng() - 0.5) * 1150;
      const cz = (crng() - 0.5) * 1150;
      const cy = 115 + crng() * 70;
      const scale = 12 + crng() * 20;
      const speed = 1.4 + crng() * 2.2;
      for (let k = 0; k < 4; k += 1) {
        this.cloudPuffs.push({
          x: cx + (crng() - 0.5) * scale * 3.4,
          y: cy + (crng() - 0.5) * scale * 0.35,
          z: cz + (crng() - 0.5) * scale * 2.0,
          sx: scale * (0.9 + crng() * 0.6),
          sy: scale * (0.32 + crng() * 0.22),
          sz: scale * (0.8 + crng() * 0.5),
          speed,
          phase: crng() * 6.28,
        });
      }
    }
    this.worldGroup.add(this.clouds);

    // ---------------------------------------------------------------- storm
    this.stormWallMat = World.makeStormMaterial();
    const wallGeo = new THREE.CylinderGeometry(1, 1, 140, 72, 1, true);
    wallGeo.translate(0, 66, 0);
    this.stormWall = new THREE.Mesh(wallGeo, this.stormWallMat);
    this.stormWall.frustumCulled = false;
    this.stormWall.renderOrder = 6;
    this.stormGroup.add(this.stormWall);

    const ringGeo = new THREE.RingGeometry(0.972, 1.0, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xd58cff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.stormRing = new THREE.Mesh(ringGeo, ringMat);
    this.stormRing.renderOrder = 5;
    this.stormGroup.add(this.stormRing);

    const nextGeo = new THREE.RingGeometry(0.992, 1.0, 96);
    nextGeo.rotateX(-Math.PI / 2);
    const nextMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.stormNextRing = new THREE.Mesh(nextGeo, nextMat);
    this.stormNextRing.renderOrder = 5;
    this.stormGroup.add(this.stormNextRing);
    this.stormGroup.visible = false;
    this.scene.add(this.stormGroup);

    // -------------------------------------------------------------- dropship
    this.dropShip = this.buildDropShip();
    this.dropShip.visible = false;
    this.scene.add(this.dropShip);

    this.worldGroup.add(this.stormGroup);

    this.scene.add(this.worldGroup);

    // Defaults.
    this.setQuality('medium');
    this.loadSettingsQuality();
    this.resize();
    window.addEventListener('resize', this.onResize);

    // Initial camera position.
    this.orbitYaw = 0;
    this.orbitPitch = 0.24;
    this.camTarget.set(0, 10, 0);

    // Warm up renderer info.
    this.renderer.render(this.scene, this.camera);
    this.readRenderInfo();
  }

  private readonly onResize = (): void => {
    this.resize();
  };

  private resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private loadSettingsQuality(): void {
    // Engine calls setQuality after reading save; nothing persisted here.
  }

  // ------------------------------------------------------------ terrain math

  /** Analytic terrain height in metres. Must stay fast and deterministic. */
  heightAt(x: number, z: number): number {
    const d = Math.hypot(x, z);
    const R = coastRadius(x, z);
    const land = smoothstep(R + 14, R - 40, d);
    const base =
      Math.sin(x * 0.013 + 1.3) * 2.8 +
      Math.cos(z * 0.011 - 0.4) * 2.4 +
      Math.sin((x + z) * 0.021 + 0.7) * 1.6 +
      (valueNoise(x * 0.026 + 17.3, z * 0.026 - 4.1) - 0.5) * 9.0 +
      (valueNoise(x * 0.07 + 5.1, z * 0.07 - 3.7) - 0.5) * 2.6;
    let h = -7.5 + land * (15.5 + base);

    // Arena plateau.
    const da = Math.hypot(x - ARENA.centerX, z - ARENA.centerZ);
    if (da < ARENA.flatRadius + 18) {
      const w = 1 - smoothstep(ARENA.flatRadius, ARENA.flatRadius + 18, da);
      h = h + (ARENA.y - h) * w;
    }

    // POI terraces.
    for (let i = 0; i < POIS.length; i += 1) {
      const p = POIS[i]!;
      const r0 = p.radius * 0.72;
      const dp = Math.hypot(x - p.x, z - p.z);
      if (dp < r0 + 13) {
        const w = 1 - smoothstep(r0, r0 + 13, dp);
        const gy = poiGroundY(p as { groundY?: number });
        h = h + (gy - h) * w;
      }
    }
    return h;
  }

  private slopeAt(x: number, z: number): number {
    const e = 1.4;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return Math.hypot(hx, hz) / (2 * e);
  }

  isWater(x: number, z: number): boolean {
    return this.heightAt(x, z) < MAP.waterLevel + 0.15;
  }

  // ------------------------------------------------------------- terrain mesh

  private buildTerrain(): THREE.Mesh {
    const seg = this.quality === 'low' ? 96 : this.quality === 'medium' ? 128 : 160;
    const geo = new THREE.PlaneGeometry(MAP.size, MAP.size, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const cGrassA = new THREE.Color(0x4f9a3a);
    const cGrassB = new THREE.Color(0x7db556);
    const cDry = new THREE.Color(0x9da85a);
    const cSand = new THREE.Color(0xdcc987);
    const cRock = new THREE.Color(0x8a8d92);
    const cDirt = new THREE.Color(0x9a7a4f);
    const cArena = new THREE.Color(0xa7afb6);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = this.heightAt(x, z);
      pos.setY(i, y);

      const n1 = valueNoise(x * 0.045 + 9.1, z * 0.045 - 2.2);
      const n2 = valueNoise(x * 0.11 - 3.7, z * 0.11 + 8.4);
      tmp.copy(cGrassA).lerp(cGrassB, n1);
      tmp.lerp(cDry, smoothstep(0.58, 0.9, n2) * 0.55);

      // Sand near the coastline (including underwater seabed).
      const sandW = 1 - smoothstep(1.0, 2.5, y + (n2 - 0.5) * 0.9);
      tmp.lerp(cSand, sandW);

      // Rock on steep slopes and high ground.
      const slope = this.slopeAt(x, z);
      const rockW = Math.max(smoothstep(0.52, 0.95, slope), smoothstep(17.5, 23.5, y) * 0.85);
      tmp.lerp(cRock, clamp(rockW, 0, 1));

      // Dirt around POIs.
      for (let p = 0; p < POIS.length; p += 1) {
        const poi = POIS[p]!;
        const dp = Math.hypot(x - poi.x, z - poi.z);
        const w = 1 - smoothstep(poi.radius * 0.66, poi.radius * 0.92, dp);
        if (w > 0.001) tmp.lerp(cDirt, w * (0.55 + n2 * 0.25));
      }
      // Arena rim blend.
      const da = Math.hypot(x - ARENA.centerX, z - ARENA.centerZ);
      const aw = 1 - smoothstep(ARENA.flatRadius - 2, ARENA.flatRadius + 9, da);
      tmp.lerp(cArena, aw * 0.7);

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.name = 'terrain';
    return mesh;
  }

  private static makeGroundDetailTexture(): THREE.Texture {
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    if (ctx) {
      ctx.fillStyle = 'rgb(236,236,236)';
      ctx.fillRect(0, 0, size, size);
      const rng = createRng(448811);
      for (let i = 0; i < 3600; i += 1) {
        const x = Math.floor(rng() * size);
        const y = Math.floor(rng() * size);
        const v = 190 + Math.floor(rng() * 60);
        const s = rng() < 0.85 ? 1 : 2;
        ctx.fillStyle = `rgba(${v},${v},${v},${0.35 + rng() * 0.35})`;
        ctx.fillRect(x, y, s, s);
      }
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(52, 52);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }

  // -------------------------------------------------------------- arena floor

  private buildArenaFloor(): void {
    const group = new THREE.Group();
    const y = ARENA.y + 0.035;
    const plate = new THREE.Mesh(
      new THREE.CircleGeometry(ARENA.half + 2.2, 56),
      new THREE.MeshStandardMaterial({
        color: 0x8e979f,
        roughness: 0.92,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    plate.rotation.x = -Math.PI / 2;
    plate.position.set(ARENA.centerX, y, ARENA.centerZ);
    plate.receiveShadow = true;
    group.add(plate);

    // Painted outer ring and centre ring (original arena markings).
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(ARENA.half - 0.9, ARENA.half - 0.25, 56),
      new THREE.MeshBasicMaterial({ color: 0xff8a2b, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(ARENA.centerX, y + 0.02, ARENA.centerZ);
    group.add(ring);

    const centre = new THREE.Mesh(
      new THREE.RingGeometry(5.7, 6.2, 40),
      new THREE.MeshBasicMaterial({ color: 0xffc36b, side: THREE.DoubleSide }),
    );
    centre.rotation.x = -Math.PI / 2;
    centre.position.set(ARENA.centerX, y + 0.02, ARENA.centerZ);
    group.add(centre);

    // Team spawn pads (faint teal / red markings).
    const padMatA = new THREE.MeshBasicMaterial({ color: 0x39c7c1, transparent: true, opacity: 0.7, side: THREE.DoubleSide });
    const padMatB = new THREE.MeshBasicMaterial({ color: 0xff6b6b, transparent: true, opacity: 0.7, side: THREE.DoubleSide });
    for (let i = 0; i < 2; i += 1) {
      const padA = new THREE.Mesh(new THREE.RingGeometry(1.4, 1.8, 24), padMatA);
      padA.rotation.x = -Math.PI / 2;
      padA.position.set(-15, y + 0.025, i === 0 ? -5.5 : 5.5);
      group.add(padA);
      const padB = new THREE.Mesh(new THREE.RingGeometry(1.4, 1.8, 24), padMatB);
      padB.rotation.x = -Math.PI / 2;
      padB.position.set(15, y + 0.025, i === 0 ? -5.5 : 5.5);
      group.add(padB);
    }
    // Low rim blocks around the arena (decorative, outside play bounds).
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x5c6670, roughness: 0.9 });
    for (let i = 0; i < 4; i += 1) {
      const ang = (i * Math.PI) / 2;
      const block = new THREE.Mesh(new THREE.BoxGeometry(ARENA.half * 2 + 3, 0.7, 1.2), rimMat);
      block.position.set(
        ARENA.centerX + Math.sin(ang) * (ARENA.half + 1.8),
        ARENA.y + 0.35,
        ARENA.centerZ + Math.cos(ang) * (ARENA.half + 1.8),
      );
      block.rotation.y = ang;
      block.castShadow = true;
      block.receiveShadow = true;
      group.add(block);
    }
    this.worldGroup.add(group);
  }

  // ------------------------------------------------------ merged template kit

  private getMerged(path: string): MergedTemplate | null {
    if (this.merged.has(path)) return this.merged.get(path) ?? null;
    let result: MergedTemplate | null = null;
    const raw = this.assets.cloneRaw(path);
    if (raw) {
      raw.updateMatrixWorld(true);
      const byMat = new Map<string, { mat: THREE.Material; geoms: THREE.BufferGeometry[] }>();
      raw.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material | undefined;
        if (!mat) return;
        let g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        g.applyMatrix4(mesh.matrixWorld);
        for (const name of Object.keys(g.attributes)) {
          if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
        }
        if (!g.getAttribute('normal')) g.computeVertexNormals();
        if (!g.getAttribute('uv')) {
          const count = g.getAttribute('position').count;
          g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
        }
        g.morphAttributes = {};
        g.clearGroups();
        const entry = byMat.get(mat.uuid) ?? { mat, geoms: [] };
        entry.geoms.push(g);
        byMat.set(mat.uuid, entry);
      });
      const entries = [...byMat.values()];
      if (entries.length > 0) {
        try {
          let geometry: THREE.BufferGeometry | null = null;
          let material: THREE.Material | THREE.Material[] = entries[0]!.mat;
          if (entries.length === 1) {
            geometry = mergeGeometries(entries[0]!.geoms, false);
          } else {
            const orderedGeoms: THREE.BufferGeometry[] = [];
            const orderedMats: THREE.Material[] = [];
            for (const entry of entries) {
              for (const g of entry.geoms) {
                orderedGeoms.push(g);
                orderedMats.push(entry.mat);
              }
            }
            geometry = mergeGeometries(orderedGeoms, true);
            material = orderedMats;
          }
          if (geometry) {
            geometry.computeBoundingBox();
            geometry.computeBoundingSphere();
            const box = (geometry.boundingBox ?? new THREE.Box3()).clone();
            result = { geometry, material, box };
          }
        } catch (err) {
          console.warn('[Dropfall] merge failed for', path, err);
        }
      }
    }
    this.merged.set(path, result);
    return result;
  }

  /** Creates a shared-geometry placement of the given model, feet anchored at y=0. */
  private placement(path: string, opts: PlacementOpts = {}): THREE.Group | null {
    const tpl = this.getMerged(path);
    if (tpl) {
      const mesh = new THREE.Mesh(tpl.geometry, tpl.material);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      tpl.box.getSize(size);
      tpl.box.getCenter(center);
      const sy = opts.height ? opts.height / Math.max(0.001, size.y) : 1;
      const sx = opts.width ? (opts.width * (opts.shrink ?? 0.94)) / Math.max(0.001, size.x) : sy;
      const sz = opts.depth ? (opts.depth * (opts.shrink ?? 0.94)) / Math.max(0.001, size.z) : sy;
      mesh.scale.set(sx, sy, sz);
      mesh.position.set(-center.x * sx, -tpl.box.min.y * sy, -center.z * sz);
      const g = new THREE.Group();
      g.add(mesh);
      return g;
    }
    const h = opts.height ?? 1;
    return this.assets.cloneToHeight(path, h, 'feet');
  }

  // ---------------------------------------------------------------- POIs

  private buildPois(): void {
    const rng = createRng(190735);
    const buildingPaths = this.assets.paths.buildings;
    const propPaths = this.assets.paths.props;
    const cratePaths = this.assets.paths.crates;

    for (const poi of POIS) {
      const gy = poiGroundY(poi as { groundY?: number });
      // Packed ground patch (inside the flattened radius).
      const patch = new THREE.Mesh(
        new THREE.CircleGeometry(poi.radius * 0.72, 40),
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(poi.color || '#7d8862').lerp(new THREE.Color(0x9c8a68), 0.35),
          roughness: 1,
          metalness: 0,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      patch.rotation.x = -Math.PI / 2;
      patch.position.set(poi.x, gy + 0.03, poi.z);
      patch.receiveShadow = true;
      this.worldGroup.add(patch);
    }

    // Buildings from POI_BUILDINGS.
    for (const b of POI_BUILDINGS) {
      const poi = POIS.find((p) => p.id === b.poiId);
      const gy = poi ? poiGroundY(poi as { groundY?: number }) : this.heightAt(b.x, b.z);
      const path = buildingPaths.length > 0 ? buildingPaths[((b.style % buildingPaths.length) + buildingPaths.length) % buildingPaths.length]! : '';
      let placed: THREE.Group | null = path ? this.placement(path, { height: b.h, width: b.w, depth: b.d, shrink: 0.93 }) : null;
      if (!placed) {
        // Procedural fallback house.
        placed = new THREE.Group();
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(b.w * 0.92, b.h * 0.82, b.d * 0.92),
          new THREE.MeshStandardMaterial({ color: 0xcbb89a, roughness: 0.9 }),
        );
        body.position.y = b.h * 0.41;
        body.castShadow = true;
        const roof = new THREE.Mesh(
          new THREE.ConeGeometry(Math.max(b.w, b.d) * 0.72, b.h * 0.32, 4),
          new THREE.MeshStandardMaterial({ color: 0x7d4a3a, roughness: 0.85 }),
        );
        roof.rotation.y = Math.PI / 4;
        roof.position.y = b.h * 0.95;
        roof.castShadow = true;
        placed.add(body, roof);
      }
      placed.position.set(b.x, gy, b.z);
      placed.rotation.y = THREE.MathUtils.degToRad(b.rot || 0);
      this.worldGroup.add(placed);

      const rad = THREE.MathUtils.degToRad(b.rot || 0);
      const c = Math.abs(Math.cos(rad));
      const s = Math.abs(Math.sin(rad));
      this.buildingColliders.push({
        id: b.id,
        x: b.x,
        z: b.z,
        halfX: (c * b.w + s * b.d) * 0.5 + 0.15,
        halfZ: (s * b.w + c * b.d) * 0.5 + 0.15,
        y: gy,
        h: b.h,
        kind: 'building',
      });
    }

    // Loose props / crates inside each POI.
    for (const poi of POIS) {
      const gy = poiGroundY(poi as { groundY?: number });
      let placedCount = 0;
      for (let attempt = 0; attempt < 40 && placedCount < 6; attempt += 1) {
        const ang = rng() * Math.PI * 2;
        const rr = 4 + rng() * poi.radius * 0.6;
        const x = poi.x + Math.cos(ang) * rr;
        const z = poi.z + Math.sin(ang) * rr;
        if (this.insideBuilding(x, z, 1.6)) continue;
        const useCrate = rng() < 0.5;
        const list = useCrate ? cratePaths : propPaths;
        if (list.length === 0) continue;
        const path = list[Math.floor(rng() * list.length)]!;
        const h = useCrate ? 0.8 + rng() * 0.45 : 0.9 + rng() * 0.9;
        const g = this.placement(path, { height: h });
        if (!g) continue;
        g.position.set(x, gy, z);
        g.rotation.y = rng() * Math.PI * 2;
        this.worldGroup.add(g);
        placedCount += 1;
      }
    }
  }

  private insideBuilding(x: number, z: number, margin = 0): boolean {
    for (const b of this.buildingColliders) {
      if (Math.abs(x - b.x) < b.halfX + margin && Math.abs(z - b.z) < b.halfZ + margin) return true;
    }
    return false;
  }

  // ------------------------------------------------------------- resources

  private buildResources(): void {
    const rng = createRng(884213);
    const treePaths = this.assets.paths.trees;
    const rockPaths = this.assets.paths.rocks;
    const propPaths = this.assets.paths.props;
    const woodModels = treePaths.slice(0, Math.min(12, treePaths.length));
    const rockModels = rockPaths.slice(0, Math.min(10, rockPaths.length));
    const metalModels = propPaths.filter((p) => /metal|barrel/i.test(p));
    const metalFallback = this.assets.paths.crates[1] ?? this.assets.paths.crates[0] ?? '';
    if (metalModels.length === 0 && metalFallback) metalModels.push(metalFallback);

    let counter = 0;
    const taken: Array<{ x: number; z: number; r: number }> = [];

    const placeNode = (kind: MaterialType, labels: string[], tryCount: number, pathPicker: () => string, heightFn: () => number, radiusFn: () => number, hp: number): void => {
      let placed = 0;
      for (let attempt = 0; attempt < tryCount * 14 && placed < tryCount; attempt += 1) {
        if (labels.length === 0) break;
        const x = (rng() - 0.5) * 580;
        const z = (rng() - 0.5) * 580;
        const h = this.heightAt(x, z);
        if (h < 1.1) continue;
        if (Math.hypot(x - ARENA.centerX, z - ARENA.centerZ) < ARENA.flatRadius + 10) continue;
        let bad = false;
        for (const poi of POIS) {
          if (Math.hypot(x - poi.x, z - poi.z) < poi.radius * 0.86) {
            bad = true;
            break;
          }
        }
        if (bad) continue;
        if (this.insideBuilding(x, z, 4.0)) continue;
        let overlaps = false;
        for (const t of taken) {
          if (Math.hypot(x - t.x, z - t.z) < t.r + 3.0) {
            overlaps = true;
            break;
          }
        }
        if (overlaps) continue;
        const path = pathPicker();
        const height = heightFn();
        const radius = radiusFn();
        const g = this.placement(path, { height });
        if (!g) continue;
        g.position.set(x, h - 0.05, z);
        g.rotation.y = rng() * Math.PI * 2;
        this.worldGroup.add(g);
        const id = `res_${counter}`;
        counter += 1;
        const node: ResourceNode = {
          id,
          kind,
          kindLabel: labels[Math.floor(rng() * labels.length)] ?? kind,
          x,
          y: h - 0.05,
          z,
          radius,
          height,
          hp,
          maxHp: hp,
          alive: true,
          mesh: g,
          shake: 0,
        };
        this.resources.push(node);
        this.resourceById.set(id, node);
        let list = this.resourceGroups.get(path);
        if (!list) {
          list = [];
          this.resourceGroups.set(path, list);
        }
        list.push(g);
        taken.push({ x, z, r: Math.max(radius, 1.2) });
        placed += 1;
      }
    };

    placeNode(
      'wood',
      ['Oak', 'Pine', 'Birch', 'Cedar'],
      120,
      () => woodModels[Math.floor(rng() * woodModels.length)] ?? woodModels[0] ?? '',
      () => 5.2 + rng() * 3.6,
      () => 0.55,
      80,
    );
    placeNode(
      'brick',
      ['Stone', 'Granite', 'Rock'],
      55,
      () => rockModels[Math.floor(rng() * rockModels.length)] ?? rockModels[0] ?? '',
      () => 1.3 + rng() * 1.5,
      () => 0.85 + rng() * 0.5,
      100,
    );
    placeNode(
      'metal',
      ['Scrap', 'Steel pile'],
      24,
      () => metalModels[Math.floor(rng() * metalModels.length)] ?? metalFallback,
      () => 1.1 + rng() * 0.7,
      () => 0.8,
      120,
    );
  }

  private buildDecorBushes(): void {
    const rng = createRng(553311);
    const bushPaths = this.assets.paths.bushes.slice(0, 9);
    if (bushPaths.length === 0) return;
    const buckets = new Map<string, Array<{ x: number; y: number; z: number; rot: number; scale: number }>>();
    let placed = 0;
    for (let attempt = 0; attempt < 1400 && placed < 110; attempt += 1) {
      const x = (rng() - 0.5) * 590;
      const z = (rng() - 0.5) * 590;
      const h = this.heightAt(x, z);
      if (h < 1.6) continue;
      if (Math.hypot(x - ARENA.centerX, z - ARENA.centerZ) < ARENA.flatRadius + 4) continue;
      let bad = false;
      for (const poi of POIS) {
        if (Math.hypot(x - poi.x, z - poi.z) < poi.radius * 0.72) {
          bad = true;
          break;
        }
      }
      if (bad || this.insideBuilding(x, z, 1.0)) continue;
      const path = bushPaths[Math.floor(rng() * bushPaths.length)]!;
      const tpl = this.getMerged(path);
      if (!tpl) continue;
      const targetH = 0.55 + rng() * 0.75;
      const scale = targetH / Math.max(0.001, tpl.box.max.y - tpl.box.min.y);
      let list = buckets.get(path);
      if (!list) {
        list = [];
        buckets.set(path, list);
      }
      list.push({ x, y: h, z, rot: rng() * Math.PI * 2, scale });
      placed += 1;
    }
    const dummy = new THREE.Object3D();
    for (const [path, spots] of buckets) {
      const tpl = this.getMerged(path);
      if (!tpl || spots.length === 0) continue;
      const inst = new THREE.InstancedMesh(tpl.geometry, tpl.material, spots.length);
      inst.castShadow = false;
      inst.receiveShadow = false;
      spots.forEach((s, i) => {
        dummy.position.set(s.x, s.y - tpl.box.min.y * s.scale - 0.03, s.z);
        dummy.rotation.set(0, s.rot, 0);
        dummy.scale.setScalar(s.scale);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.worldGroup.add(inst);
    }
  }

  // ------------------------------------------------------------- collisions

  /** Pushes a walking circle out of buildings and harvest resources, clamps to the island. */
  resolveCircle(x: number, z: number, r: number): { x: number; z: number } {
    let px = x;
    let pz = z;

    for (const b of this.buildingColliders) {
      const minX = b.x - b.halfX;
      const maxX = b.x + b.halfX;
      const minZ = b.z - b.halfZ;
      const maxZ = b.z + b.halfZ;
      const cx = clamp(px, minX, maxX);
      const cz = clamp(pz, minZ, maxZ);
      let dx = px - cx;
      let dz = pz - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r) {
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          px = cx + (dx / d) * r;
          pz = cz + (dz / d) * r;
        } else {
          // Centre is inside the box: push out along the shallowest side.
          const dl = px - minX;
          const dr = maxX - px;
          const dt = pz - minZ;
          const db = maxZ - pz;
          const m = Math.min(dl, dr, dt, db);
          if (m === dl) px = minX - r;
          else if (m === dr) px = maxX + r;
          else if (m === dt) pz = minZ - r;
          else pz = maxZ + r;
        }
      }
    }

    for (const n of this.resources) {
      if (!n.alive) continue;
      const rr = r + n.radius;
      const dx = px - n.x;
      const dz = pz - n.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < rr * rr) {
        const d = Math.sqrt(d2) || 0.0001;
        px = n.x + (dx / d) * rr;
        pz = n.z + (dz / d) * rr;
      }
    }

    const d = Math.hypot(px, pz);
    const maxR = 306;
    if (d > maxR) {
      px = (px / d) * maxR;
      pz = (pz / d) * maxR;
    }
    return { x: px, z: pz };
  }

  // --------------------------------------------------------------- raycasts

  private hitResource(node: ResourceNode, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
    if (!node.alive) return Infinity;
    if (node.kind === 'wood') {
      return rayVerticalCylinder(ox, oy, oz, dx, dy, dz, node.x, node.y, node.z, Math.max(0.35, node.radius), node.y + node.height);
    }
    const cy = node.y + node.height * 0.45;
    const rr = Math.max(node.radius, node.height * 0.42);
    return raySphere(ox, oy, oz, dx, dy, dz, node.x, cy, node.z, rr);
  }

  /** Resources only (pickaxe targeting). */
  raycastResource(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): WorldRayHit {
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    let best = Infinity;
    let bestNode: ResourceNode | null = null;
    for (const node of this.resources) {
      if (!node.alive) continue;
      const t = this.hitResource(node, ox, oy, oz, dx, dy, dz);
      if (t < best && t <= maxDist) {
        best = t;
        bestNode = node;
      }
    }
    if (bestNode) {
      return {
        kind: 'resource',
        dist: best,
        x: ox + dx * best,
        y: oy + dy * best,
        z: oz + dz * best,
        resourceId: bestNode.id,
        resourceKind: bestNode.kind,
      };
    }
    return { kind: 'none', dist: maxDist, x: ox + dx * maxDist, y: oy + dy * maxDist, z: oz + dz * maxDist };
  }

  /** Nearest static hit: terrain, water, POI buildings or resource nodes. */
  raycastStatic(ox: number, oy: number, oz: number, dxIn: number, dyIn: number, dzIn: number, maxDistIn: number): WorldRayHit {
    const maxDist = Math.max(0.1, maxDistIn);
    const len = Math.hypot(dxIn, dyIn, dzIn) || 1;
    const dx = dxIn / len;
    const dy = dyIn / len;
    const dz = dzIn / len;
    const waterY = MAP.waterLevel + 0.15;

    let bestT = maxDist + 1;
    let kind: WorldRayHit['kind'] = 'none';
    let resourceId: string | undefined;
    let resourceKind: MaterialType | undefined;
    let buildingId: string | undefined;

    // Terrain ray-march.
    if (this.heightAt(ox, oz) >= oy) {
      bestT = 0.01;
      kind = 'terrain';
    } else {
      let prevT = 0;
      let t = 1.2;
      let hit = false;
      while (t <= maxDist + 1.2) {
        const tt = Math.min(t, maxDist);
        const px = ox + dx * tt;
        const py = oy + dy * tt;
        const pz = oz + dz * tt;
        if (py <= this.heightAt(px, pz)) {
          let lo = prevT;
          let hi = tt;
          for (let k = 0; k < 7; k += 1) {
            const mid = (lo + hi) * 0.5;
            const my = oy + dy * mid;
            if (my <= this.heightAt(ox + dx * mid, oz + dz * mid)) hi = mid;
            else lo = mid;
          }
          bestT = hi;
          kind = 'terrain';
          hit = true;
          break;
        }
        prevT = tt;
        if (tt >= maxDist) break;
        t += 1.2;
      }
      if (!hit) bestT = maxDist + 1;
    }

    // Water (only when it is in front of the terrain hit and over submerged ground).
    if (dy < -1e-5) {
      const tw = (waterY - oy) / dy;
      if (tw > 0 && tw < bestT && tw <= maxDist) {
        const wx = ox + dx * tw;
        const wz = oz + dz * tw;
        if (this.heightAt(wx, wz) < waterY - 0.02) {
          bestT = tw;
          kind = 'water';
          resourceId = undefined;
          resourceKind = undefined;
          buildingId = undefined;
        }
      }
    }

    // POI buildings.
    for (const b of this.buildingColliders) {
      const tb = rayAABB(
        ox, oy, oz, dx, dy, dz,
        b.x - b.halfX, b.y - 0.2, b.z - b.halfZ,
        b.x + b.halfX, b.y + b.h, b.z + b.halfZ,
      );
      if (tb < bestT && tb <= maxDist) {
        bestT = tb;
        kind = 'poi_building';
        buildingId = b.id;
        resourceId = undefined;
        resourceKind = undefined;
      }
    }

    // Resources.
    for (const node of this.resources) {
      if (!node.alive) continue;
      // Cheap reject: skip nodes whose centre is far behind the ray.
      const t = this.hitResource(node, ox, oy, oz, dx, dy, dz);
      if (t < bestT && t <= maxDist) {
        bestT = t;
        kind = 'resource';
        resourceId = node.id;
        resourceKind = node.kind;
        buildingId = undefined;
      }
    }

    if (kind === 'none' || bestT > maxDist) {
      return { kind: 'none', dist: maxDist, x: ox + dx * maxDist, y: oy + dy * maxDist, z: oz + dz * maxDist };
    }
    return {
      kind,
      dist: bestT,
      x: ox + dx * bestT,
      y: oy + dy * bestT,
      z: oz + dz * bestT,
      resourceId,
      resourceKind,
      buildingId,
    };
  }

  /** Damages a harvest node and returns the material yield of this hit. */
  damageResource(id: string, amount: number, _fromPlayer: boolean): HarvestResult | null {
    const node = this.resourceById.get(id);
    if (!node || !node.alive || amount <= 0) return null;
    node.hp -= amount;
    node.shake = 1;
    const baseYield = node.kind === 'wood' ? 10 : node.kind === 'brick' ? 9 : 8;
    let destroyed = false;
    if (node.hp <= 0) {
      node.hp = 0;
      node.alive = false;
      destroyed = true;
      node.mesh.visible = false;
    }
    return { material: node.kind, amount: baseYield + (destroyed ? 15 : 0), destroyed };
  }

  getResourceNodes(): ReadonlyArray<ResourceNode> {
    return this.resources;
  }

  // ---------------------------------------------------------------- storm

  private static makeStormMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uColorA: { value: new THREE.Color(0x7436e8) },
        uColorB: { value: new THREE.Color(0xf08cff) },
        uOpacity: { value: 0.58 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime; uniform vec3 uColorA; uniform vec3 uColorB; uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float streak = 0.5 + 0.5 * sin(vUv.y * 42.0 + uTime * 2.4 + sin(vUv.x * 34.0 + uTime * 0.8) * 2.6);
          float bands = 0.5 + 0.5 * sin(vUv.x * 68.0 - uTime * 1.4 + vUv.y * 12.0);
          float edge = smoothstep(0.0, 0.10, vUv.y) * (1.0 - smoothstep(0.70, 1.0, vUv.y) * 0.6);
          float alpha = uOpacity * (0.40 + 0.60 * streak) * (0.82 + 0.18 * bands) * edge;
          vec3 col = mix(uColorA, uColorB, clamp(streak * 0.75 + 0.2 * sin(vUv.y * 22.0 - uTime * 2.0), 0.0, 1.0));
          gl_FragColor = vec4(col * (0.72 + 0.45 * streak), alpha);
        }
      `,
    });
  }

  /** Updates/hides the storm visuals. Called every frame through update(env.storm). */
  setStorm(storm: StormVisual | null): void {
    if (!storm || !storm.active) {
      this.stormActive = false;
      this.stormGroup.visible = false;
      return;
    }
    this.stormActive = true;
    this.stormShrinking = Boolean(storm.shrinking);
    this.stormCurrentRadius = storm.radius;
    this.stormGroup.visible = true;
    this.stormWall.position.set(storm.x, 0, storm.z);
    this.stormWall.scale.set(Math.max(1, storm.radius), 1, Math.max(1, storm.radius));
    const ringY = 22;
    this.stormRing.position.set(storm.x, ringY, storm.z);
    this.stormRing.scale.set(Math.max(1, storm.radius), 1, Math.max(1, storm.radius));
    this.stormNextRing.visible = storm.nextRadius > 0 && storm.nextRadius < storm.radius - 0.5;
    this.stormNextRing.position.set(storm.nextX, ringY - 5, storm.nextZ);
    this.stormNextRing.scale.set(Math.max(1, storm.nextRadius), 1, Math.max(1, storm.nextRadius));
  }

  // -------------------------------------------------------------- drop ship

  private buildDropShip(): THREE.Group {
    const ship = new THREE.Group();
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x52697f, roughness: 0.52, metalness: 0.42 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a3747, roughness: 0.6, metalness: 0.35 });
    const orangeMat = new THREE.MeshStandardMaterial({ color: 0xff8a2b, roughness: 0.5, metalness: 0.2 });
    const glowMat = new THREE.MeshBasicMaterial({ color: 0x8ff4ff });
    const flameMat = new THREE.MeshBasicMaterial({ color: 0xffb066 });

    const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), hullMat);
    hull.scale.set(4.6, 3.9, 13.2);
    ship.add(hull);

    const keel = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.5, 22), darkMat);
    keel.position.y = -3.0;
    ship.add(keel);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.28, 0.55, 13.2), orangeMat);
    stripe.scale.set(0.99, 1, 0.999);
    stripe.position.y = 0.2;
    ship.add(stripe);

    const gondola = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.1, 6.6), darkMat);
    gondola.position.set(0, -4.35, 0.8);
    ship.add(gondola);
    const windowStrip = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.5, 0.25), glowMat);
    windowStrip.position.set(0, -4.2, 4.18);
    ship.add(windowStrip);
    const windowStripBack = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.5, 0.25), glowMat);
    windowStripBack.position.set(0, -4.2, -2.58);
    ship.add(windowStripBack);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.5, 3.4, 12), hullMat);
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, -0.4, 14.6);
    ship.add(nose);

    // Tail fins.
    for (const sx of [-1, 1]) {
      const finA = new THREE.Mesh(new THREE.BoxGeometry(0.45, 5.4, 4.6), orangeMat);
      finA.position.set(sx * 2.4, 3.6, -11.2);
      finA.rotation.z = -sx * 0.55;
      ship.add(finA);
      const finB = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.4, 4.2), hullMat);
      finB.position.set(sx * 4.9, 0.2, -11.0);
      finB.rotation.z = sx * 0.25;
      ship.add(finB);
    }
    const topFin = new THREE.Mesh(new THREE.BoxGeometry(0.45, 4.4, 5.0), orangeMat);
    topFin.position.set(0, 5.2, -10.4);
    ship.add(topFin);

    // Engine pods + propellers.
    const podPos: Array<[number, number, number]> = [
      [-6.6, 0.4, 3.4], [6.6, 0.4, 3.4],
      [-6.6, 0.4, -3.6], [6.6, 0.4, -3.6],
    ];
    for (const [px, py, pz] of podPos) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.05, 4.4, 10), darkMat);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(px, py, pz);
      ship.add(pod);
      const strut = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.4, 1.1), hullMat);
      strut.position.set(px * 0.78, py + 0.2, pz);
      strut.rotation.z = px > 0 ? 0.35 : -0.35;
      ship.add(strut);
      const flame = new THREE.Mesh(new THREE.SphereGeometry(0.72, 8, 6), flameMat);
      flame.scale.set(1, 1, 1.7);
      flame.position.set(px, py, pz + 2.4);
      ship.add(flame);
      const prop = new THREE.Group();
      for (let b = 0; b < 4; b += 1) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.28, 6.4, 0.16), hullMat);
        blade.rotation.z = (b * Math.PI) / 4;
        prop.add(blade);
      }
      prop.position.set(px, py, pz - 2.55);
      this.propellers.push(prop);
      ship.add(prop);
    }

    ship.scale.setScalar(1.3);
    ship.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = false;
        m.receiveShadow = false;
      }
    });
    return ship;
  }

  private shipBaseY = 0;

  setDropShip(active: boolean, x: number, y: number, z: number, yaw: number): void {
    this.dropShipActive = active;
    this.dropShip.visible = active;
    if (!active) return;
    this.shipBaseY = y;
    this.dropShip.position.set(x, y, z);
    this.dropShip.rotation.y = yaw;
  }

  // ---------------------------------------------------------------- camera

  /** Mouse/touch look deltas in pixels; yaw turns right when dx > 0. */
  applyLook(dx: number, dy: number): void {
    if (this.menuMode) return;
    this.orbitYaw += dx * 0.0022;
    this.orbitPitch = clamp(this.orbitPitch + dy * 0.0022, -0.38, 1.05);
    const twoPi = Math.PI * 2;
    if (this.orbitYaw > twoPi) this.orbitYaw -= twoPi;
    else if (this.orbitYaw < -twoPi) this.orbitYaw += twoPi;
  }

  /** Facing yaw: forward = (sin(yaw), 0, cos(yaw)). */
  getCameraYaw(): number {
    return this.orbitYaw;
  }

  getCameraPitch(): number {
    return this.orbitPitch;
  }

  setCameraYaw(yaw: number): void {
    this.orbitYaw = yaw;
  }

  setCameraPitch(pitch: number): void {
    this.orbitPitch = clamp(pitch, -0.38, 1.05);
  }

  setMenuMode(on: boolean): void {
    this.menuMode = on;
  }

  snapCamera(focus: FocusState | null): void {
    if (!focus) {
      this.computeCamera(0, null, true, true);
      return;
    }
    if (focus.state === 'ship') {
      this.orbitYaw = focus.yaw;
      this.orbitPitch = 0.3;
    }
    this.camTarget.set(focus.x, focus.y + (focus.state === 'ground' || focus.state === 'dead' ? 1.55 : 1.0), focus.z);
    this.computeCamera(0, focus, true, false);
  }

  getCameraDir(): { x: number; y: number; z: number } {
    this.camera.getWorldDirection(this.tmpV);
    return { x: this.tmpV.x, y: this.tmpV.y, z: this.tmpV.z };
  }

  private computeCamera(dt: number, focus: FocusState | null, snap: boolean, menu: boolean): void {
    if (menu || !focus) {
      this.menuAngle += dt * 0.045;
      const a = this.menuAngle;
      const radius = 268;
      const px = Math.sin(a) * radius;
      const pz = Math.cos(a) * radius;
      let py = 86 + Math.sin(a * 0.63) * 14;
      py = Math.max(py, this.heightAt(px, pz) + 24);
      this.camera.position.set(px, py, pz);
      this.camera.lookAt(0, 10, 0);
      this.camTarget.set(0, 10, 0);
      const targetFov = 56;
      this.camFov = snap ? targetFov : this.camFov + (targetFov - this.camFov) * Math.min(1, dt * 6);
      if (Math.abs(this.camera.fov - this.camFov) > 0.01) {
        this.camera.fov = this.camFov;
        this.camera.updateProjectionMatrix();
      }
      return;
    }

    const state = focus.state;
    const air = state === 'ship' || state === 'skydive' || state === 'glide';
    const aiming = focus.aiming && state === 'ground';
    let dist: number;
    let shoulder: number;
    let targetFov: number;
    if (state === 'ship') {
      dist = 30;
      shoulder = 0;
      targetFov = 66;
    } else if (state === 'skydive') {
      dist = 9.6;
      shoulder = 0;
      targetFov = 70;
    } else if (state === 'glide') {
      dist = 8.2;
      shoulder = 0;
      targetFov = 68;
    } else if (state === 'dead') {
      dist = 6.8;
      shoulder = 0.7;
      targetFov = 62 * this.fovScale;
    } else {
      dist = aiming ? 3.2 : 5.6;
      shoulder = 0.85;
      targetFov = (aiming ? 46 : 62) * this.fovScale;
    }
    const p = air ? clamp(this.orbitPitch, 0.08, 0.95) : clamp(this.orbitPitch, -0.38, 1.05);
    const eyeLift = state === 'ground' || state === 'dead' ? 1.55 : 1.1;
    const baseY = focus.y + eyeLift;
    const k = snap ? 1 : 1 - Math.exp(-dt * (state === 'ground' ? 22 : 12));
    this.camTarget.x += (focus.x - this.camTarget.x) * k;
    this.camTarget.y += (baseY - this.camTarget.y) * k;
    this.camTarget.z += (focus.z - this.camTarget.z) * k;

    const fwdX = Math.sin(this.orbitYaw);
    const fwdZ = Math.cos(this.orbitYaw);
    const rightX = Math.cos(this.orbitYaw);
    const rightZ = -Math.sin(this.orbitYaw);
    const cosP = Math.cos(p);
    const sinP = Math.sin(p);
    const horiz = cosP * dist;
    let px = this.camTarget.x - fwdX * horiz + rightX * shoulder;
    let pz = this.camTarget.z - fwdZ * horiz + rightZ * shoulder;
    let py = this.camTarget.y + sinP * dist + (air ? 1.8 : 0.25);
    const minY = Math.max(this.heightAt(px, pz) + 0.5, 0.7);
    if (py < minY) py = minY;
    if (state === 'ship' && !Number.isFinite(py)) py = 100;

    this.camera.position.set(px, py, pz);
    this.tmpV.set(fwdX * cosP, -sinP, fwdZ * cosP);
    this.tmpV2.copy(this.camera.position).addScaledVector(this.tmpV, 12);
    this.camera.lookAt(this.tmpV2);

    this.camFov = snap ? targetFov : this.camFov + (targetFov - this.camFov) * Math.min(1, dt * 11);
    if (Math.abs(this.camera.fov - this.camFov) > 0.01) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }
  }

  // -------------------------------------------------------------- animation

  private updateClouds(dt: number): void {
    const dummy = new THREE.Object3D();
    for (let i = 0; i < this.cloudPuffs.length; i += 1) {
      const c = this.cloudPuffs[i]!;
      c.x += c.speed * dt;
      if (c.x > 620) c.x -= 1240;
      dummy.position.set(c.x, c.y + Math.sin(this.time * 0.15 + c.phase) * 2.2, c.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(c.sx, c.sy, c.sz);
      dummy.updateMatrix();
      this.clouds.setMatrixAt(i, dummy.matrix);
    }
    this.clouds.instanceMatrix.needsUpdate = true;
  }

  private updateResources(dt: number): void {
    for (let i = 0; i < this.resources.length; i += 1) {
      const n = this.resources[i]!;
      if (n.shake <= 0) continue;
      n.shake = Math.max(0, n.shake - dt * 3.8);
      if (n.shake <= 0) {
        n.mesh.rotation.z = 0;
        n.mesh.scale.setScalar(1);
      } else {
        n.mesh.rotation.z = Math.sin(this.time * 55 + n.x * 0.7) * 0.035 * n.shake;
        n.mesh.scale.setScalar(1 + 0.025 * n.shake);
      }
    }
  }

  /**
   * Advances the world, updates camera/sky/sun/storm/ship and renders.
   * The engine calls this once per frame after gameplay systems update.
   */
  update(dt: number, focus: FocusState | null, env: WorldEnv = {}): void {
    const d = clamp(dt, 0, 0.1);
    this.time += d;

    // Water motion.
    this.water.position.y = MAP.waterLevel + 0.15 + Math.sin(this.time * 0.7) * 0.035;

    this.updateClouds(d);
    this.updateResources(d);

    // Storm visuals.
    if (env.storm !== undefined) this.setStorm(env.storm ?? null);
    this.stormWallMat.uniforms.uTime.value = this.time;
    if (this.stormActive) {
      const pulse = 0.78 + 0.16 * Math.sin(this.time * (this.stormShrinking ? 6.5 : 2.4));
      (this.stormRing.material as THREE.MeshBasicMaterial).opacity = pulse;
      (this.stormNextRing.material as THREE.MeshBasicMaterial).opacity = 0.42 + 0.22 * Math.sin(this.time * 3.1 + 1.3);
      this.stormWallMat.uniforms.uOpacity.value = this.stormShrinking ? 0.68 : 0.55;
    }

    // Cargo airship.
    if (env.dropShip) {
      const s = env.dropShip;
      this.setDropShip(s.active, s.x, s.y, s.z, s.yaw);
    }
    if (this.dropShipActive) {
      this.dropShip.position.y = this.shipBaseY + Math.sin(this.time * 1.15) * 0.45;
      for (const prop of this.propellers) prop.rotation.z += d * 19;
      const s = env.dropShip;
      if (s) this.dropShip.rotation.z = Math.sin(this.time * 0.8) * 0.025;
    }

    // Sun + shadow frustum follow the player (or island centre in menus).
    const menu = Boolean(env.menu) || this.menuMode || !focus;
    const cx = menu || !focus ? 0 : focus.x;
    const cz = menu || !focus ? 0 : focus.z;
    const cy = menu || !focus ? 4 : focus.y;
    this.sun.target.position.set(cx, cy, cz);
    this.sun.target.updateMatrixWorld();
    this.sun.position.set(cx + this.sunDir.x * 135, cy + this.sunDir.y * 135, cz + this.sunDir.z * 135);

    this.computeCamera(d, focus, false, menu);
    this.skyMesh.position.set(this.camera.position.x, 0, this.camera.position.z);

    this.renderer.render(this.scene, this.camera);
    this.readRenderInfo();
  }

  private readRenderInfo(): void {
    const r = this.renderer.info.render;
    this.lastCalls = r.calls;
    this.lastTris = r.triangles;
  }

  // -------------------------------------------------------------- quality

  /** Render resolution multiplier (0.5 - 1) applied on top of the quality preset. */
  setRenderScale(scale: number): void {
    this.renderScale = clamp(scale, 0.5, 1);
    this.applyPixelRatio();
  }

  /** Field of view in degrees (70 - 110, 90 = default look). */
  setFov(fov: number): void {
    this.fovScale = clamp(fov, 70, 110) / 90;
  }

  private applyPixelRatio(): void {
    const dpr = window.devicePixelRatio || 1;
    const q = this.quality;
    const base = q === 'low' ? Math.min(dpr, 1) * 0.75 : q === 'medium' ? Math.min(dpr, 1) : Math.min(dpr, 1.5);
    this.renderer.setPixelRatio(Math.max(0.5, base * this.renderScale));
    this.resize();
  }

  setQuality(q: QualityPreset): void {
    this.quality = q;
    this.applyPixelRatio();
    const shadows = q !== 'low';
    this.renderer.shadowMap.enabled = shadows;
    this.sun.castShadow = shadows;
    const size = q === 'high' ? 2048 : 1024;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = q === 'low' ? 90 : 120;
      this.scene.fog.far = q === 'low' ? 300 : 390;
    }
    if (this.terrainMat.map) this.terrainMat.map.anisotropy = q === 'high' ? 8 : 4;
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }

  getQuality(): QualityPreset {
    return this.quality;
  }

  getStats(): { calls: number; triangles: number } {
    return { calls: this.lastCalls, triangles: this.lastTris };
  }

  getRenderInfo(): { calls: number; triangles: number; geometries: number; textures: number; quality: QualityPreset } {
    const mem = this.renderer.info.memory;
    return {
      calls: this.lastCalls,
      triangles: this.lastTris,
      geometries: mem.geometries,
      textures: mem.textures,
      quality: this.quality,
    };
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.scene.clear();
    this.renderer.dispose();
  }
}
