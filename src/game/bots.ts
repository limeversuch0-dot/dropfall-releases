/**
 * Dropfall bots: rival combatants and the duo/arena ally. Bots ride the cargo
 * airship, skydive to their own landing spots, loot up with a rolled loadout,
 * rotate out of the storm, fight each other and the player, and heal.
 */
import * as THREE from 'three';
import type { HitInfo, CombatTarget, Vec3, Rarity } from '../contracts';
import type { PlayerAssets } from './player';
import {
  MODES,
  ARENA,
  ARENA_SPAWNS,
  WEAPON_MAP,
  createRng,
  clamp,
  dist2D,
  weaponDamage,
  rollBotLoadout,
  RARITY_MULT,
} from './logic';
import type { BotLoadout } from './logic';
import type { StormState } from './match';

export interface BotWorldLike {
  heightAt(x: number, z: number): number;
  resolveCircle(x: number, z: number, radius: number): { x: number; z: number };
}

export interface BotHooks {
  sound(name: 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper' | 'rocket' | 'hit' | 'hurt' | 'elim', x?: number, y?: number, z?: number): void;
  notify(text: string, kind?: 'info' | 'good' | 'bad' | 'warn'): void;
  /** Called once when a bot is eliminated. `info.fromPlayer` is true when the player landed the final hit. */
  onBotDeath(bot: Bot, info: HitInfo | null, killerName: string, killerIsPlayer: boolean): void;
  onShot?(weaponId: string, x: number, y: number, z: number, hit: boolean, hitPlayer: boolean): void;
  /** Called whenever the player deals damage to a bot (for end-of-match damage stats). */
  onPlayerHit?(amount: number): void;
}

interface DropPath {
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  duration: number;
}

const CALLSIGNS = [
  'Rook', 'Vex', 'Juno', 'Talon', 'Mako', 'Bram', 'Nyx', 'Onyx', 'Kestrel', 'Sable',
  'Pike', 'Wren', 'Haze', 'Dart', 'Gale', 'Flint', 'Jett', 'Lyra', 'Cove', 'Rusk',
  'Tarn', 'Moss', 'Vail', 'Bolt', 'Cinder', 'Drift', 'Ember', 'Frost', 'Grit', 'Hollow',
];

function angleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

type BotState = 'ship' | 'skydive' | 'glide' | 'ground' | 'dead';

export class Bot implements CombatTarget {
  readonly id: string;
  readonly name: string;
  readonly teamId: number;
  readonly isPlayer = false;
  readonly isAlly: boolean;
  readonly radius = 0.42;
  readonly height = 1.8;

  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  hp = 100;
  shield = 0;
  state: BotState = 'ship';
  medals = 0;
  kills = 0;
  readonly primaryId: string;
  readonly primaryRarity: Rarity;
  readonly secondaryId: string;
  readonly secondaryRarity: Rarity;
  meds: number;

  jumpProgress = 0.5;
  landX = 0;
  landZ = 0;
  private dropAt = 0;
  private activeId: string;
  private mag = 0;
  private fireTimer = 0;
  private reloadTimer = 0;
  private thinkTimer = 0;
  private healTimer = 0;
  private strafeSign = 1;
  private strafeFlip = 1.5;
  private wanderX = 0;
  private wanderZ = 0;
  private wanderTimer = 0;
  private currentTarget: CombatTarget | null = null;
  private deathReported = false;

  readonly mesh = new THREE.Group();
  private readonly body: THREE.Object3D;
  private readonly ring: THREE.Mesh;
  private readonly bar: THREE.Group;
  private readonly barFill: THREE.Mesh;
  private ownsBar = false;

  private readonly scene: THREE.Scene;
  private readonly owner: BotSystem;

  constructor(
    scene: THREE.Scene,
    owner: BotSystem,
    spec: {
      id: string;
      name: string;
      teamId: number;
      isAlly: boolean;
      loadout: BotLoadout;
      characterIndex: number;
      assets: PlayerAssets | null;
    },
  ) {
    this.scene = scene;
    this.owner = owner;
    this.id = spec.id;
    this.name = spec.name;
    this.teamId = spec.teamId;
    this.isAlly = spec.isAlly;
    this.primaryId = spec.loadout.primary.weaponId;
    this.primaryRarity = spec.loadout.primary.rarity;
    this.secondaryId = spec.loadout.secondary.weaponId;
    this.secondaryRarity = spec.loadout.secondary.rarity;
    this.shield = spec.loadout.shield;
    this.meds = spec.loadout.meds;
    this.activeId = this.primaryId;
    this.mag = WEAPON_MAP[this.activeId]?.magazine ?? 0;

    // Body model from the CC0 kit, with a simple original fallback.
    const model = spec.assets?.character ? spec.assets.character(spec.characterIndex) : null;
    if (model) {
      this.body = model;
    } else {
      const g = new THREE.Group();
      const torso = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.32, 0.85, 4, 8),
        new THREE.MeshStandardMaterial({ color: spec.isAlly ? 0x2dd4bf : 0xd9534f, roughness: 0.7 }),
      );
      torso.position.y = 1.05;
      g.add(torso);
      this.body = g;
    }
    this.body.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = true;
      }
    });
    this.mesh.add(this.body);

    // Team ring at the feet (teal = ally, red = rival) and a simple health bar.
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.52, 0.66, 18),
      new THREE.MeshBasicMaterial({
        color: spec.isAlly ? 0x2dd4bf : 0xff5a4f,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.06;
    this.mesh.add(this.ring);

    this.bar = new THREE.Group();
    const barBg = new THREE.Mesh(
      new THREE.PlaneGeometry(0.96, 0.13),
      new THREE.MeshBasicMaterial({ color: 0x0a1220, transparent: true, opacity: 0.75, depthWrite: false }),
    );
    this.barFill = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.08),
      new THREE.MeshBasicMaterial({ color: spec.isAlly ? 0x2dd4bf : 0xff5a4f, depthWrite: false }),
    );
    this.barFill.position.z = 0.002;
    this.bar.add(barBg, this.barFill);
    this.bar.position.y = 2.18;
    this.bar.visible = false;
    this.ownsBar = true;
    this.mesh.add(this.bar);

    this.mesh.visible = false;
    this.mesh.name = `bot-${this.id}`;
    this.scene.add(this.mesh);
  }

  /** True when the bot can be shot right now (on foot and alive). */
  get alive(): boolean {
    return this.state === 'ground' && this.hp > 0;
  }

  /** True while the bot still counts for match placement (includes airship / skydive). */
  get inMatch(): boolean {
    return this.state !== 'dead' && this.hp > 0;
  }

  getTargetPoint(): Vec3 {
    return { x: this.x, y: this.y + 1.12, z: this.z };
  }

  getMats(): Record<'wood' | 'brick' | 'metal', number> {
    return { wood: 0, brick: 0, metal: 0 };
  }

  takeHit(damage: number, info: HitInfo): void {
    if (this.state !== 'ground' || this.hp <= 0 || damage <= 0) return;
    const effective = this.shield + this.hp;
    if (info.kind === 'storm') {
      this.hp -= damage;
    } else {
      let dmg = damage;
      if (this.shield > 0) {
        const absorbed = Math.min(this.shield, dmg);
        this.shield -= absorbed;
        dmg -= absorbed;
      }
      this.hp -= dmg;
    }
    if (info.fromPlayer) {
      this.owner.flashHit(this, true);
      this.owner.hooksRef.onPlayerHit?.(Math.min(damage, effective));
    }
    if (this.hp <= 0) {
      this.hp = 0;
      this.die(info);
    }
  }

  /** Storm damage goes straight to health. */
  applyStorm(amount: number): void {
    if (this.state !== 'ground' || this.hp <= 0 || amount <= 0) return;
    this.hp -= amount;
    if (this.hp <= 0) {
      this.hp = 0;
      this.die({
        damage: amount,
        fromPlayer: false,
        fromTeam: -1,
        weaponId: 'storm',
        kind: 'storm',
      });
    }
  }

  private die(info: HitInfo | null): void {
    if (this.deathReported) return;
    this.deathReported = true;
    this.state = 'dead';
    this.mesh.visible = false;
    this.bar.visible = false;
    const killer = this.owner.resolveKiller(this, info);
    this.owner.onDeath(this, info, killer.name, killer.isPlayer);
  }

  /** Start the drop from the airship. */
  launch(drop: DropPath, elapsed: number): void {
    if (this.state !== 'ship') return;
    this.dropAt = this.jumpProgress * drop.duration;
    if (elapsed >= this.dropAt - 0.01) this.beginSkydive(drop, elapsed);
  }

  private beginSkydive(drop: DropPath, elapsed: number, forceProgress?: number): void {
    const p = forceProgress ?? clamp(elapsed / drop.duration, 0, 1);
    const sx = drop.startX + (drop.endX - drop.startX) * p;
    const sz = drop.startZ + (drop.endZ - drop.startZ) * p;
    this.x = sx;
    this.z = sz;
    this.y = 88 + (this.teamId % 3) * 2;
    this.state = 'skydive';
    this.mesh.visible = true;
    this.mesh.position.set(this.x, this.y, this.z);
  }

  /** Arena: place directly on the flat centre plate. */
  placeArena(x: number, y: number, z: number, yaw: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
    this.yaw = yaw;
    this.hp = 100;
    this.shield = Math.max(this.shield, 25);
    this.state = 'ground';
    this.deathReported = false;
    this.currentTarget = null;
    this.thinkTimer = 0;
    this.fireTimer = 0.8 + Math.random() * 0.8;
    this.reloadTimer = 0;
    this.mag = WEAPON_MAP[this.activeId]?.magazine ?? 0;
    this.mesh.visible = true;
    this.mesh.position.set(x, y, z);
    this.mesh.rotation.y = yaw;
  }

  /** Battle royale round reset: respawn on the airship roster with full health. */
  resetForMatch(loadout: BotLoadout, jumpProgress: number, landX: number, landZ: number): void {
    this.hp = 100;
    this.shield = loadout.shield;
    this.meds = loadout.meds;
    this.jumpProgress = jumpProgress;
    this.landX = landX;
    this.landZ = landZ;
    this.state = 'ship';
    this.deathReported = false;
    this.mesh.visible = false;
    this.bar.visible = false;
    this.currentTarget = null;
    this.activeId = this.primaryId;
    this.mag = WEAPON_MAP[this.activeId]?.magazine ?? 0;
    this.fireTimer = 0;
    this.thinkTimer = 0;
    this.healTimer = 0;
    this.kills = 0;
  }

  updateShip(drop: DropPath, elapsed: number): void {
    if (this.state !== 'ship') return;
    if (elapsed >= this.jumpProgress * drop.duration) this.beginSkydive(drop, elapsed);
  }

  updateAir(dt: number, elapsed: number, drop: DropPath, world: BotWorldLike): void {
    if (this.state === 'ship') this.updateShip(drop, elapsed);
    if (this.state !== 'skydive' && this.state !== 'glide') return;
    const gx = this.landX;
    const gz = this.landZ;
    const groundY = Math.max(0.2, world.heightAt(gx, gz));
    const dx = gx - this.x;
    const dz = gz - this.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.2) {
      const sp = Math.min(dist, (this.state === 'skydive' ? 17 : 13) * dt);
      this.x += (dx / dist) * sp;
      this.z += (dz / dist) * sp;
      this.yaw = Math.atan2(dx, dz);
    }
    const alt = this.y - groundY;
    if (this.state === 'skydive' && alt < 26) this.state = 'glide';
    this.y -= (this.state === 'skydive' ? 30 : 15) * dt;
    if (this.y <= groundY + 0.05) {
      this.y = groundY;
      this.x = gx;
      this.z = gz;
      this.state = 'ground';
      this.thinkTimer = 0;
      this.wanderTimer = 0;
      this.mesh.position.set(this.x, this.y, this.z);
    } else {
      this.mesh.position.set(this.x, this.y, this.z);
      this.mesh.rotation.y = this.yaw;
    }
  }

  updateGround(dt: number, time: number, player: (CombatTarget & { state?: string }) | null, storm: StormState | null, world: BotWorldLike): void {
    if (this.state !== 'ground' || this.hp <= 0) return;

    // ------------------------------------------------ storm awareness / damage
    let inStorm = false;
    let stormDps = 0;
    let mustRotate = false;
    let goalStormX = 0;
    let goalStormZ = 0;
    if (storm && storm.active && storm.totalPhases > 0) {
      const d = Math.hypot(this.x - storm.centerX, this.z - storm.centerZ);
      if (d > storm.radius) {
        inStorm = true;
        stormDps = storm.dps;
      }
      const dn = Math.hypot(this.x - storm.nextCenterX, this.z - storm.nextCenterZ);
      const soon = storm.shrinking || storm.timeToShrink < 16;
      mustRotate = d > storm.radius * 0.9 || (soon && dn > storm.nextRadius * 0.86);
      // During a shrink, head to the target circle; while waiting, also the next circle.
      goalStormX = soon ? storm.nextCenterX : storm.centerX;
      goalStormZ = soon ? storm.nextCenterZ : storm.centerZ;
      if (storm.shrinking) {
        goalStormX = storm.nextCenterX;
        goalStormZ = storm.nextCenterZ;
      }
    }
    if (inStorm && stormDps > 0) {
      this.applyStorm(stormDps * dt);
      if (this.state !== 'ground') return;
    }

    // -------------------------------------------------------------- thinking
    this.thinkTimer -= dt;
    if (this.thinkTimer <= 0) {
      this.thinkTimer = 0.3 + (this.medals % 5) * 0.025;
      this.currentTarget = this.pickTarget(player);
    }
    const target = this.currentTarget;
    const targetOk = target && target.alive && (target.teamId !== this.teamId) && this.validTarget(target, player);
    if (!targetOk) this.currentTarget = null;

    let moveX = 0;
    let moveZ = 0;
    let speed = 0;
    let faceYaw = this.yaw;

    if (mustRotate) {
      const dx = goalStormX - this.x;
      const dz = goalStormZ - this.z;
      const d = Math.hypot(dx, dz);
      if (d > 1.5) {
        moveX = dx / d;
        moveZ = dz / d;
        speed = 6.1;
      }
    } else if (target) {
      const dx = target.x - this.x;
      const dz = target.z - this.z;
      const d = Math.hypot(dx, dz) || 0.001;
      faceYaw = Math.atan2(dx, dz);
      const pref = this.preferredRange(d);
      this.strafeFlip -= dt;
      if (this.strafeFlip <= 0) {
        this.strafeFlip = 1.6 + ((this.medals * 37) % 16) * 0.11;
        this.strafeSign = -this.strafeSign;
      }
      if (d > pref + 5) {
        moveX = dx / d;
        moveZ = dz / d;
        speed = 5.0;
      } else if (d < pref * 0.45) {
        moveX = -dx / d;
        moveZ = -dz / d;
        speed = 3.8;
      } else {
        // Strafe sideways around the target, with a slight pull to preferred range.
        const err = (d - pref) / pref;
        moveX = (-dz / d) * this.strafeSign + (dx / d) * clamp(err, -0.6, 0.6);
        moveZ = (dx / d) * this.strafeSign + (dz / d) * clamp(err, -0.6, 0.6);
        const ml = Math.hypot(moveX, moveZ) || 1;
        moveX /= ml;
        moveZ /= ml;
        speed = 3.6;
      }
    } else {
      // No target: wander around (or toward the middle of the arena).
      this.wanderTimer -= dt;
      if (this.wanderTimer <= 0) {
        this.wanderTimer = 5 + ((this.medals * 13) % 50) * 0.1;
        if (this.owner.isArena) {
          this.wanderX = (Math.random() - 0.5) * 24;
          this.wanderZ = (Math.random() - 0.5) * 24;
        } else {
          const a = Math.random() * Math.PI * 2;
          const r = 8 + Math.random() * 26;
          this.wanderX = clamp(this.x + Math.sin(a) * r, -280, 280);
          this.wanderZ = clamp(this.z + Math.cos(a) * r, -280, 280);
        }
      }
      const dx = this.wanderX - this.x;
      const dz = this.wanderZ - this.z;
      const d = Math.hypot(dx, dz);
      if (d > 2.0) {
        moveX = dx / d;
        moveZ = dz / d;
        speed = 4.2;
        faceYaw = Math.atan2(dx, dz);
      }
    }

    // --------------------------------------------------------------- movement
    if (speed > 0 && (moveX !== 0 || moveZ !== 0)) {
      const step = speed * dt;
      let nx = this.x + moveX * step;
      let nz = this.z + moveZ * step;
      const res = world.resolveCircle(nx, nz, 0.42);
      nx = res.x;
      nz = res.z;
      const obstacle = Math.hypot(nx - (this.x + moveX * step), nz - (this.z + moveZ * step)) > step * 0.6;
      // Stay out of deep water and off the map edge.
      const rFromCenter = Math.hypot(nx, nz);
      if (rFromCenter > 302) {
        nx = (nx / rFromCenter) * 302;
        nz = (nz / rFromCenter) * 302;
      }
      const gy = world.heightAt(nx, nz);
      if (gy < 0.35 && world.heightAt(this.x, this.z) > 1.0) {
        // Would walk into water: turn back toward the island.
        this.wanderTimer = 0;
        const back = Math.atan2(moveX, moveZ) + Math.PI * 0.6;
        nx = this.x + Math.sin(back) * step;
        nz = this.z + Math.cos(back) * step;
        const res2 = world.resolveCircle(nx, nz, 0.42);
        nx = res2.x;
        nz = res2.z;
      } else if (obstacle) {
        // Slide around: try a sideways step.
        const side = Math.atan2(moveZ, moveX) + Math.PI / 2;
        const sx = this.x + Math.cos(side) * step * 0.8;
        const sz = this.z + Math.sin(side) * step * 0.8;
        const resS = world.resolveCircle(sx, sz, 0.42);
        const gyS = world.heightAt(resS.x, resS.z);
        if (gyS > 0.35 && Math.hypot(resS.x - this.x, resS.z - this.z) > step * 0.5) {
          nx = resS.x;
          nz = resS.z;
        }
      }
      const gy2 = world.heightAt(nx, nz);
      if (gy2 > 0.3) {
        this.x = nx;
        this.z = nz;
        this.y += (gy2 - this.y) * Math.min(1, dt * 14);
      }
    }
    if (!mustRotate && !target) faceYaw = this.yaw;
    this.yaw += angleDiff(this.yaw, faceYaw) * Math.min(1, dt * 9);

    // -------------------------------------------------------------- self heal
    this.healTimer -= dt;
    if (this.hp < 48 && this.meds > 0 && this.healTimer <= 0 && !inStorm) {
      this.meds -= 1;
      this.hp = Math.min(100, this.hp + 38);
      this.healTimer = 7;
    }

    // ---------------------------------------------------------------- combat
    this.fireTimer -= dt;
    if (this.reloadTimer > 0) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) this.mag = WEAPON_MAP[this.activeId]?.magazine ?? 0;
    }
    if (target && this.fireTimer <= 0 && this.reloadTimer <= 0) {
      const dx = target.x - this.x;
      const dz = target.z - this.z;
      const d = Math.hypot(dx, dz);
      const weaponId = this.pickWeapon(d);
      const def = WEAPON_MAP[weaponId];
      if (def && d <= def.range * 0.92 && Math.abs(target.y - this.y) < 20) {
        if (this.activeId !== weaponId) {
          this.activeId = weaponId;
          this.mag = def.magazine;
          this.fireTimer = 0.5 + (this.medals % 4) * 0.08;
        } else {
          if (this.mag <= 0) {
            this.mag = def.magazine;
            this.reloadTimer = def.reloadTime;
            this.hooks().sound('rifle', this.x, this.y + 1, this.z);
          } else {
            this.mag -= 1;
            this.fireShot(target, d, def.id, this.rarityFor(def.id), player);
            this.fireTimer = (1 / def.fireRate) * (1.25 + ((this.medals * 7 + Math.floor(time * 3)) % 10) * 0.05);
            if (this.mag <= 0) this.reloadTimer = def.reloadTime;
          }
        }
      }
    }

    // -------------------------------------------------------------- presentation
    const barVis = target != null && dist2D(this.x, this.z, this.owner.viewX(), this.owner.viewZ()) < 46;
    this.bar.visible = barVis;
    if (barVis) {
      const frac = clamp(this.hp / 100, 0.001, 1);
      this.barFill.scale.x = frac;
      this.barFill.position.x = -(1 - frac) * 0.45;
      this.bar.quaternion.copy(this.owner.cameraQuat());
    }
    this.syncMesh();
  }

  private hooks(): BotHooks {
    return this.owner.hooksRef;
  }

  private validTarget(t: CombatTarget, player: (CombatTarget & { state?: string }) | null): boolean {
    if (t.isPlayer) {
      const ps = player?.state;
      return !!player && player.alive && (ps === 'ground' || ps === undefined);
    }
    const anyT = t as unknown as { state?: string };
    return anyT.state === 'ground';
  }

  private pickTarget(player: (CombatTarget & { state?: string }) | null): CombatTarget | null {
    const candidates: Array<{ t: CombatTarget; d: number }> = [];
    if (player && player.teamId !== this.teamId && this.validTarget(player, player)) {
      candidates.push({ t: player, d: dist2D(this.x, this.z, player.x, player.z) });
    }
    for (const other of this.owner.allBots()) {
      if (other === this || other.teamId === this.teamId || !other.alive) continue;
      const d = dist2D(this.x, this.z, other.x, other.z);
      candidates.push({ t: other, d });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.d - b.d);
    // Prefer the closest hostile within a generous aggro radius; rivals also
    // trade shots with each other, which keeps the island lively.
    const aggro = this.owner.isArena ? 80 : 62;
    const best = candidates[0]!;
    // The player is a bit more "visible" to bots so fights actually happen.
    const playerCand = candidates.find((c) => c.t.isPlayer);
    if (playerCand && playerCand.d < aggro && best.d > playerCand.d * 0.85) return playerCand.t;
    return best.d <= aggro ? best.t : null;
  }

  private preferredRange(d: number): number {
    const id = this.pickWeapon(d);
    switch (WEAPON_MAP[id]?.category) {
      case 'shotgun':
        return 7;
      case 'smg':
        return 13;
      case 'pistol':
        return 20;
      case 'explosive':
        return 24;
      case 'sniper':
        return 44;
      case 'rifle':
        return WEAPON_MAP[id]?.id === 'scoped' ? 38 : 28;
      default:
        return 22;
    }
  }

  private pickWeapon(dist: number): string {
    const p = WEAPON_MAP[this.primaryId];
    const s = WEAPON_MAP[this.secondaryId];
    if (!p) return this.secondaryId;
    if (!s) return this.primaryId;
    const shortRange = dist < 10;
    if (shortRange && (s.category === 'shotgun' || s.category === 'smg')) return s.id;
    if ((p.category === 'shotgun' || p.category === 'smg') && dist > 26 && s.category !== 'shotgun') return s.id;
    if (p.category === 'sniper' && dist < 9 && s.category !== 'shotgun' && s.category !== 'smg') return s.id;
    return this.primaryId;
  }

  private rarityFor(weaponId: string): Rarity {
    return weaponId === this.primaryId ? this.primaryRarity : this.secondaryRarity;
  }

  private fireShot(target: CombatTarget, dist: number, weaponId: string, rarity: Rarity, player: (CombatTarget & { state?: string }) | null): void {
    const def = WEAPON_MAP[weaponId]!;
    const hooks = this.hooks();
    hooks.sound(def.sound as 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper' | 'rocket', this.x, this.y + 1.2, this.z);
    const mult = RARITY_MULT[rarity];
    let chance = 0.5;
    let dmg = weaponDamage(weaponId, rarity, false);
    switch (def.category) {
      case 'shotgun':
        chance = dist <= 9 ? 0.86 : dist <= 17 ? 0.52 : 0.14;
        dmg = dmg * 4;
        break;
      case 'smg':
        chance = clamp(0.72 - dist * 0.014, 0.12, 0.72);
        break;
      case 'pistol':
        chance = clamp(0.66 - dist * 0.01, 0.14, 0.66);
        break;
      case 'rifle':
        chance = clamp((weaponId === 'scoped' ? 0.72 : 0.62) - dist * (weaponId === 'scoped' ? 0.004 : 0.006), 0.12, 0.72);
        break;
      case 'sniper':
        chance = clamp(0.74 - dist * 0.003, 0.2, 0.74);
        break;
      case 'explosive':
        chance = clamp(0.56 - dist * 0.003, 0.24, 0.56);
        dmg = def.explosionDamage * mult * 0.62;
        break;
      default:
        chance = 0.4;
    }
    if (target.isPlayer) chance *= 0.82;
    // Rivals fight each other with slightly lower accuracy so the player gets agency.
    if (!target.isPlayer) chance *= 0.78;
    const hit = Math.random() < chance;
    const tp = target.getTargetPoint();
    if (hit) {
      target.takeHit(dmg, {
        damage: dmg,
        fromPlayer: false,
        fromTeam: this.teamId,
        weaponId,
        kind: def.projectile === 'rocket' ? 'explosion' : 'bullet',
        sourceX: this.x,
        sourceZ: this.z,
      });
      hooks.sound('hit', target.x, target.y + 1, target.z);
    }
    const ox = this.x + Math.sin(this.yaw) * 0.5;
    const oy = this.y + 1.35;
    const oz = this.z + Math.cos(this.yaw) * 0.5;
    let tx = tp.x;
    let ty = tp.y;
    let tz = tp.z;
    if (!hit) {
      const spread = 1.4 + dist * 0.04;
      tx += (Math.random() - 0.5) * spread * 2;
      ty += (Math.random() - 0.5) * spread;
      tz += (Math.random() - 0.5) * spread * 2;
    }
    this.owner.spawnTracer(ox, oy, oz, tx, ty, tz, def.category === 'sniper' ? 0xfff2c0 : 0xffd27a);
    hooks.onShot?.(weaponId, this.x, this.y + 1.2, this.z, hit, hit && target.isPlayer);
  }

  syncMesh(): void {
    this.mesh.position.set(this.x, this.y, this.z);
    this.mesh.rotation.y = this.yaw;
    if (this.ring.material) {
      const mat = this.ring.material as THREE.MeshBasicMaterial;
      mat.opacity = playerNear(this, this.owner) ? 0.75 : 0.35;
    }
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.bar.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      }
    });
  }
}

function playerNear(bot: Bot, owner: BotSystem): boolean {
  return dist2D(bot.x, bot.z, owner.viewX(), owner.viewZ()) < 46;
}

interface Tracer {
  line: THREE.Line;
  life: number;
  mat: THREE.LineBasicMaterial;
}

export class BotSystem {
  readonly hooksRef: BotHooks;
  timeRef = 0;
  viewX(): number {
    return this.focusX;
  }
  viewZ(): number {
    return this.focusZ;
  }
  cameraQuat(): THREE.Quaternion {
    return this.camQuat;
  }

  private readonly scene: THREE.Scene;
  private readonly world: BotWorldLike;
  private readonly assets: PlayerAssets | null;
  private bots: Bot[] = [];
  private arena = false;
  private tracers: Tracer[] = [];
  private tracerCursor = 0;
  private focusX = 0;
  private focusZ = 0;
  private readonly camQuat = new THREE.Quaternion();
  private readonly tmpV = new THREE.Vector3();
  private nextId = 0;

  constructor(scene: THREE.Scene, world: BotWorldLike, assets: PlayerAssets | null, hooks: BotHooks) {
    this.scene = scene;
    this.world = world;
    this.assets = assets;
    this.hooksRef = hooks;
    // Pooled tracer lines.
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    for (let i = 0; i < 20; i += 1) {
      const mat = new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0, depthWrite: false });
      const line = new THREE.Line(geo.clone(), mat);
      line.frustumCulled = false;
      line.visible = false;
      scene.add(line);
      this.tracers.push({ line, life: 0, mat });
    }
  }

  get isArena(): boolean {
    return this.arena;
  }

  hooks(): BotHooks {
    return this.hooksRef;
  }

  allBots(): readonly Bot[] {
    return this.bots;
  }

  getTargets(): Bot[] {
    return this.bots;
  }

  getAliveTeams(): number[] {
    const set = new Set<number>();
    for (const b of this.bots) if (b.inMatch) set.add(b.teamId);
    return Array.from(set);
  }

  getAlivePlayers(): number {
    let n = 0;
    for (const b of this.bots) if (b.inMatch) n += 1;
    return n;
  }

  getAliveBotCount(): number {
    return this.getAlivePlayers();
  }

  findByTeam(teamId: number, exclude?: Bot): Bot | null {
    for (const b of this.bots) {
      if (b !== exclude && b.teamId === teamId && b.hp > 0) return b;
    }
    return null;
  }

  resolveKiller(victim: Bot, info: HitInfo | null): { name: string; isPlayer: boolean } {
    if (!info) return { name: 'Storm', isPlayer: false };
    if (info.fromPlayer) return { name: 'You', isPlayer: true };
    if (info.kind === 'storm' || info.fromTeam < 0) return { name: 'Storm', isPlayer: false };
    if (info.fromTeam === 0) return { name: victim.isAlly ? 'Rival' : 'Echo', isPlayer: false };
    const killer = this.findByTeam(info.fromTeam, victim);
    if (killer) return { name: killer.name, isPlayer: false };
    return { name: 'Rival', isPlayer: false };
  }

  onDeath(bot: Bot, info: HitInfo | null, killerName: string, killerIsPlayer: boolean): void {
    const killerBot = info && !killerIsPlayer && info.kind !== 'storm' ? this.findByTeam(info.fromTeam, bot) : null;
    if (killerBot && killerBot.teamId !== bot.teamId) killerBot.kills += 1;
    if (killerIsPlayer) this.hooksRef.sound('elim');
    this.hooksRef.onBotDeath(bot, info, killerName, killerIsPlayer);
  }

  flashHit(_bot: Bot, _byPlayer: boolean): void {
    /* reserved for future hit flash effects */
  }

  spawnTracer(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number, color = 0xffd27a): void {
    const tr = this.tracers[this.tracerCursor % this.tracers.length]!;
    this.tracerCursor += 1;
    const pos = tr.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, ox, oy, oz);
    pos.setXYZ(1, tx, ty, tz);
    pos.needsUpdate = true;
    tr.mat.color.setHex(color);
    tr.mat.opacity = 0.85;
    tr.life = 0.07;
    tr.line.visible = true;
  }

  /** Remove all bots and return to an idle state (used when leaving a match). */
  clear(): void {
    this.clearBots();
    this.arena = false;
    this.dropPath = null;
  }

  private clearBots(): void {
    for (const b of this.bots) b.dispose();
    this.bots = [];
    this.nextId = 0;
  }

  private makeBot(teamId: number, isAlly: boolean, rng: () => number, name: string, idx: number): Bot {
    const primaryKilled = 0; // reserved
    void primaryKilled;
    const tierRoll = rng();
    // Late drops get slightly better gear, like a hot-drop progression.
    const tier: 1 | 2 | 3 = tierRoll < 0.45 ? 1 : tierRoll < 0.82 ? 2 : 3;
    const loadout = rollBotLoadout(rng, tier);
    const bot = new Bot(this.scene, this, {
      id: `b${this.nextId++}`,
      name,
      teamId,
      isAlly,
      loadout,
      characterIndex: idx,
      assets: this.assets,
    });
    this.bots.push(bot);
    return bot;
  }

  /** Battle royale: solo (31 bots) or duo (1 ally + 29 rivals in 15 teams). */
  setupBattleRoyale(mode: 'solo' | 'duo', seed: number, drop: DropPath): void {
    this.clearBots();
    this.arena = false;
    const rng = createRng((seed ^ 0x9e3779b9) >>> 0);
    const names = [...CALLSIGNS].sort(() => rng() - 0.5);
    const isDuo = mode === 'duo';
    const enemyCount = isDuo ? MODES.duo.totalPlayers - 2 : MODES.solo.totalPlayers - 1;
    const total = enemyCount + (isDuo ? 1 : 0);
    const tb = this.world;

    const pickLanding = (progress: number, offsetSide: number): { x: number; z: number } => {
      const sx = drop.startX + (drop.endX - drop.startX) * progress;
      const sz = drop.startZ + (drop.endZ - drop.startZ) * progress;
      const dirX = drop.endX - drop.startX;
      const dirZ = drop.endZ - drop.startZ;
      const dl = Math.hypot(dirX, dirZ) || 1;
      const px = dirZ / dl;
      const pz = -dirX / dl;
      for (let tries = 0; tries < 14; tries += 1) {
        const off = offsetSide + (tries === 0 ? 0 : (rng() - 0.5) * 2 * (40 + tries * 9));
        const bx = sx + px * off + (rng() - 0.5) * 22;
        const bz = sz + pz * off + (rng() - 0.5) * 22;
        if (Math.hypot(bx, bz) < 288 && tb.heightAt(bx, bz) > 1.2) return { x: bx, z: bz };
      }
      return { x: 0, z: 0 };
    };

    let idx = 0;
    if (isDuo) {
      const ally = this.makeBot(0, true, rng, 'Echo', 0);
      ally.hp = 100;
      const p = 0.42;
      const land = pickLanding(p, 14);
      ally.resetForMatch(this.loadoutOfAlly(ally), p, land.x, land.z);
      idx = 1;
    }
    for (let i = 0; i < enemyCount; i += 1) {
      const teamId = isDuo ? 1 + Math.floor(i / 2) : 1 + i;
      const name = i < names.length ? names[i]! : `Rival-${i + 1}`;
      const bot = this.makeBot(teamId, false, rng, name, idx);
      const progress = clamp(0.07 + (i / Math.max(1, enemyCount - 1)) * 0.84 + (rng() - 0.5) * 0.05, 0.05, 0.94);
      // Duo partners land close to each other.
      const pairSide = isDuo ? ((i % 2 === 0 ? -1 : 1) * 18 + (teamId % 5) * 6) : (rng() - 0.5) * 170;
      const baseProgress = isDuo ? clamp(progress + (teamId % 7) * 0.02, 0.06, 0.94) : progress;
      const land = pickLanding(baseProgress, pairSide);
      const jitterX = isDuo && i % 2 === 1 ? ((teamId * 53) % 13) - 6 : 0;
      bot.resetForMatch(this.loadoutForBot(bot), baseProgress, land.x + jitterX, land.z + (isDuo && i % 2 === 1 ? 3 : 0));
      idx += 1;
    }
    // Keep the drop path for updates.
    this.dropPath = drop;
    void total;
  }

  private loadoutOfAlly(bot: Bot): BotLoadout {
    return {
      primary: { weaponId: bot.primaryId, rarity: bot.primaryRarity },
      secondary: { weaponId: bot.secondaryId, rarity: bot.secondaryRarity },
      shield: bot.shield,
      meds: bot.meds,
      mats: { wood: 60, brick: 40, metal: 30 },
    };
  }

  private loadoutForBot(bot: Bot): BotLoadout {
    return {
      primary: { weaponId: bot.primaryId, rarity: bot.primaryRarity },
      secondary: { weaponId: bot.secondaryId, rarity: bot.secondaryRarity },
      shield: bot.shield,
      meds: bot.meds,
      mats: { wood: 60, brick: 40, metal: 30 },
    };
  }

  /** Arena 2v2: one ally plus two rivals on the centre plate. */
  setupArena(seed: number): void {
    this.clearBots();
    this.arena = true;
    this.dropPath = null;
    const rng = createRng((seed ^ 0x51ed270b) >>> 0);
    const ally = this.makeBot(0, true, rng, 'Echo', 0);
    ally.placeArena(ARENA_SPAWNS.ally.x, ARENA.y, ARENA_SPAWNS.ally.z, Math.PI / 2);
    for (let i = 0; i < 2; i += 1) {
      const s = ARENA_SPAWNS.enemies[i]!;
      const bot = this.makeBot(1, false, rng, i === 0 ? 'Rook' : 'Vex', i + 1);
      bot.placeArena(s.x, ARENA.y, s.z, -Math.PI / 2);
    }
    this.bots[0]!.shield = 50;
    for (let i = 1; i < this.bots.length; i += 1) this.bots[i]!.shield = 50;
  }

  /** Restart the current arena round (new loadouts, back to spawn points). */
  resetArenaRound(seed: number, round: number): void {
    if (!this.arena) return;
    this.setupArena(seed + round * 7919);
  }

  private dropPath: DropPath | null = null;

  /** Advance every bot. Call once per frame while a match is running. */
  update(
    dt: number,
    elapsed: number,
    player: (CombatTarget & { state?: string }) | null,
    storm: StormState | null,
    focusX: number,
    focusZ: number,
    cameraQuat?: THREE.Quaternion | null,
  ): void {
    this.timeRef = elapsed;
    this.focusX = focusX;
    this.focusZ = focusZ;
    if (cameraQuat) this.camQuat.copy(cameraQuat);

    for (const bot of this.bots) {
      if (bot.hp <= 0 || bot.state === 'dead') continue;
      if (bot.state === 'ship' && this.dropPath) {
        bot.updateShip(this.dropPath, elapsed);
      }
      if ((bot.state === 'skydive' || bot.state === 'glide') && this.dropPath) {
        bot.updateAir(dt, elapsed, this.dropPath, this.world);
        continue;
      }
      if (bot.state === 'ground') {
        bot.updateGround(dt, elapsed, player, storm, this.world);
      }
    }

    // Fade pooled tracers.
    for (const tr of this.tracers) {
      if (tr.life > 0) {
        tr.life -= dt;
        tr.mat.opacity = Math.max(0, tr.life / 0.07) * 0.85;
        if (tr.life <= 0) tr.line.visible = false;
      }
    }
  }

  dispose(): void {
    this.clearBots();
    for (const tr of this.tracers) {
      this.scene.remove(tr.line);
      tr.line.geometry.dispose();
      tr.mat.dispose();
    }
    this.tracers = [];
  }
}

