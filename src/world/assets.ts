/**
 * Dropfall world assets: loads the curated Kenney CC0 GLB set listed in
 * assets/model-index.json. All runtime paths are relative to the assets root
 * (Vite publicDir "assets" is served from the web root).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface ModelIndex {
  license: string;
  licenseUrl: string;
  credit: string;
  source: string;
  note: string;
  characters: string[];
  trees: string[];
  rocks: string[];
  bushes: string[];
  props: string[];
  buildings: string[];
  chests: string[];
  crates: string[];
  weapons: Record<string, string>;
  weaponAlternatives?: Record<string, string[]>;
}

export interface WorldAssetPaths {
  characters: string[];
  trees: string[];
  rocks: string[];
  bushes: string[];
  props: string[];
  buildings: string[];
  chests: string[];
  crates: string[];
  weapons: Record<string, string>;
}

export interface WorldAssets {
  index: ModelIndex;
  models: Map<string, THREE.Group>;
  paths: WorldAssetPaths;
  failed: string[];
  /** Deep clone of a loaded template. Materials and geometries are shared. */
  cloneRaw(path: string): THREE.Group | null;
  /**
   * Deep clone scaled so the bounding box height equals targetHeight, centred
   * on X/Z. anchor "feet" puts the bottom at y=0, "center" centres on y=0.
   */
  cloneToHeight(path: string, targetHeight: number, anchor?: 'feet' | 'center'): THREE.Group | null;
  /** Raw clone for a weapon key ("pistol", "rifle", ...). */
  weaponModel(key: string): THREE.Group | null;
  /** Normalised 1.8 m character clone for character index i (wraps around). */
  character(i: number): THREE.Group | null;
}

function assetUrl(relative: string): string {
  return new URL(relative, document.baseURI).href;
}

function shortName(path: string): string {
  const file = path.split('/').pop() ?? path;
  return file.replace(/\.glb$/i, '');
}

function prepareClone(template: THREE.Group): THREE.Group {
  const clone = template.clone(true);
  clone.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
    }
  });
  return clone;
}

function normaliseClone(clone: THREE.Group, targetHeight: number, anchor: 'feet' | 'center'): THREE.Group {
  const wrap = new THREE.Group();
  const box = new THREE.Box3().setFromObject(clone);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const height = Math.max(0.0001, size.y);
  const s = Math.max(0.0001, targetHeight) / height;
  clone.scale.multiplyScalar(s);
  clone.position.set(-center.x * s, -box.min.y * s, -center.z * s);
  if (anchor === 'center') clone.position.y -= (height * s) * 0.5;
  wrap.add(clone);
  wrap.userData.sourceHeight = size.y;
  wrap.userData.targetHeight = targetHeight;
  return wrap;
}

/**
 * Loads the indexed GLB set with limited concurrency. A missing or broken
 * model is logged and skipped; it never blocks the game from booting.
 */
export async function loadWorldAssets(
  onProgress: (fraction: number, label: string) => void,
): Promise<WorldAssets> {
  onProgress(0, 'Loading model index...');
  const indexUrl = assetUrl('model-index.json');
  const res = await fetch(indexUrl);
  if (!res.ok) throw new Error(`Could not load model-index.json (${res.status})`);
  const index = (await res.json()) as ModelIndex;

  const paths: WorldAssetPaths = {
    characters: index.characters ?? [],
    trees: index.trees ?? [],
    rocks: index.rocks ?? [],
    bushes: index.bushes ?? [],
    props: index.props ?? [],
    buildings: index.buildings ?? [],
    chests: index.chests ?? [],
    crates: index.crates ?? [],
    weapons: index.weapons ?? {},
  };

  // Only load models that are actually indexed. Some kits duplicate paths.
  const unique: string[] = [];
  const seen = new Set<string>();
  const add = (list: string[] | undefined) => {
    for (const p of list ?? []) {
      if (!p || seen.has(p)) continue;
      seen.add(p);
      unique.push(p);
    }
  };
  add(paths.characters);
  add(paths.trees);
  add(paths.rocks);
  add(paths.bushes);
  add(paths.props);
  add(paths.buildings);
  add(paths.chests);
  add(paths.crates);
  add(Object.values(paths.weapons));

  const loader = new GLTFLoader();
  const models = new Map<string, THREE.Group>();
  const failed: string[] = [];
  let done = 0;

  const loadOne = async (path: string): Promise<void> => {
    try {
      const gltf = await loader.loadAsync(assetUrl(path));
      const scene = gltf.scene ?? (gltf.scenes && gltf.scenes[0]);
      if (!scene) throw new Error('empty glTF scene');
      scene.updateMatrixWorld(true);
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh && mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            const m = mat as THREE.MeshStandardMaterial;
            if (m && 'map' in m && m.map) m.map.anisotropy = 2;
          }
        }
      });
      models.set(path, scene);
    } catch (err) {
      failed.push(path);
      console.warn('[Dropfall] model failed to load:', path, err);
    } finally {
      done += 1;
      onProgress(done / Math.max(1, unique.length), `${done} / ${unique.length} models`);
    }
  };

  // Small worker pool (6 concurrent loads).
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < unique.length) {
      const path = unique[cursor];
      cursor += 1;
      await loadOne(path);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, unique.length)) }, () => worker()));
  onProgress(1, `${models.size} models ready`);

  const api: WorldAssets = {
    index,
    models,
    paths,
    failed,
    cloneRaw(path: string): THREE.Group | null {
      const template = models.get(path);
      if (!template) return null;
      return prepareClone(template);
    },
    cloneToHeight(path: string, targetHeight: number, anchor: 'feet' | 'center' = 'feet'): THREE.Group | null {
      const clone = api.cloneRaw(path);
      if (!clone) return null;
      return normaliseClone(clone, targetHeight, anchor);
    },
    weaponModel(key: string): THREE.Group | null {
      const path = paths.weapons[key];
      if (!path) return null;
      const clone = api.cloneRaw(path);
      if (clone) clone.userData.weaponKey = key;
      return clone;
    },
    character(i: number): THREE.Group | null {
      const list = paths.characters;
      if (list.length === 0) return null;
      const idx = ((Math.floor(i) % list.length) + list.length) % list.length;
      return api.cloneToHeight(list[idx], 1.8, 'feet');
    },
  };
  return api;
}
