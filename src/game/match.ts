/**
 * Dropfall match flow: cargo airship flight path, storm phases, 2v2 arena
 * rounds and win/lose results. Pure TypeScript (no rendering) for easy tests.
 */
import type { GameMode, KillFeedEntry, MatchResult } from '../contracts';
import {
  MODES,
  STORM_PHASES,
  STORM_INITIAL_RADIUS,
  MAP,
  ARENA,
  createRng,
  clamp,
  lerp,
} from './logic';

export interface DropState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  progress: number;
  elapsed: number;
  duration: number;
  canJump: boolean;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  altitude: number;
}

export interface StormState {
  active: boolean;
  phase: number;
  totalPhases: number;
  label: string;
  centerX: number;
  centerZ: number;
  radius: number;
  nextCenterX: number;
  nextCenterZ: number;
  nextRadius: number;
  timeToShrink: number;
  shrinking: boolean;
  dps: number;
}

export interface ArenaState {
  round: number;
  scoreYou: number;
  scoreThem: number;
  roundsToWin: number;
  roundState: 'live' | 'between' | 'ended';
  timer: number;
  banner: string;
}

export interface MatchUpdateInput {
  /** teamIds that still have at least one alive member (team 0 included when player or ally is alive). */
  aliveTeams: number[];
  playerTeamAlive: boolean;
  playerAlive: boolean;
}

interface StormStep {
  label: string;
  wait: number;
  shrink: number;
  dps: number;
  sx: number;
  sz: number;
  sr: number;
  nx: number;
  nz: number;
  nr: number;
}

const DROP_DURATION = 24;
const DROP_ALTITUDE = 92;

export class MatchSystem {
  readonly mode: GameMode;
  readonly seed: number;
  readonly totalTeams: number;
  readonly totalPlayers: number;
  readonly roundsToWin: number;

  state: 'ship' | 'playing' | 'ended' = 'ship';
  elapsed = 0;
  kills = 0;
  teamKills = 0;
  damage = 0;
  playerJumped = false;
  result: MatchResult | null = null;
  readonly killFeed: KillFeedEntry[] = [];
  /** Increments whenever a fresh arena round begins (engine resets player/bots). */
  roundSerial = 0;

  readonly drop: DropState;
  readonly storm: StormState;
  arena: ArenaState | null = null;

  private readonly steps: StormStep[] = [];
  private phaseIdx = 0;
  private stage: 'idle' | 'wait' | 'shrink' | 'done' = 'idle';
  private stageTimer = 0;
  private feedSeq = 1;
  private readonly rng: () => number;

  constructor(mode: GameMode, seed = 20261226) {
    this.mode = mode;
    this.seed = seed >>> 0;
    const info = MODES[mode];
    this.totalTeams = info.teams;
    this.totalPlayers = info.totalPlayers;
    this.roundsToWin = info.roundsToWin ?? 2;
    this.rng = createRng(this.seed);

    // Airship path: crosses the island through a random offset point.
    const ang = this.rng() * Math.PI * 2;
    const dx = Math.sin(ang);
    const dz = Math.cos(ang);
    const px = Math.cos(ang);
    const pz = -Math.sin(ang);
    const off = (this.rng() - 0.5) * 150;
    const dist = 300;
    const sx = -dx * dist + px * off;
    const sz = -dz * dist + pz * off;
    const ex = dx * dist + px * off;
    const ez = dz * dist + pz * off;
    this.drop = {
      active: true,
      x: sx,
      y: DROP_ALTITUDE,
      z: sz,
      yaw: Math.atan2(ex - sx, ez - sz),
      progress: 0,
      elapsed: 0,
      duration: DROP_DURATION,
      canJump: false,
      startX: sx,
      startZ: sz,
      endX: ex,
      endZ: ez,
      altitude: DROP_ALTITUDE,
    };

    // Storm circles for battle royale modes.
    if (mode !== 'arena2v2') {
      let cx = (this.rng() * 2 - 1) * 55;
      let cz = (this.rng() * 2 - 1) * 55;
      let curR = STORM_INITIAL_RADIUS;
      for (let i = 0; i < STORM_PHASES.length; i += 1) {
        const p = STORM_PHASES[i]!;
        const endR = p.endRadius;
        const maxShift = Math.max(0, curR - endR) * 0.62;
        let nx = cx;
        let nz = cz;
        for (let tries = 0; tries < 12; tries += 1) {
          const a = this.rng() * Math.PI * 2;
          const d = Math.sqrt(this.rng()) * maxShift;
          const tx = cx + Math.sin(a) * d;
          const tz = cz + Math.cos(a) * d;
          // Keep the new safe circle mostly on land.
          if (Math.hypot(tx, tz) + endR * 0.55 <= 290) {
            nx = tx;
            nz = tz;
            break;
          }
        }
        nx = clamp(nx, -250, 250);
        nz = clamp(nz, -250, 250);
        this.steps.push({
          label: p.label,
          wait: p.wait,
          shrink: p.shrink,
          dps: p.dps,
          sx: cx,
          sz: cz,
          sr: i === 0 ? STORM_INITIAL_RADIUS : STORM_PHASES[i - 1]!.endRadius,
          nx,
          nz,
          nr: endR,
        });
        cx = nx;
        cz = nz;
        curR = endR;
      }
      const s0 = this.steps[0]!;
      this.storm = {
        active: false,
        phase: 1,
        totalPhases: this.steps.length,
        label: s0.label,
        centerX: s0.sx,
        centerZ: s0.sz,
        radius: s0.sr,
        nextCenterX: s0.nx,
        nextCenterZ: s0.nz,
        nextRadius: s0.nr,
        timeToShrink: s0.wait,
        shrinking: false,
        dps: 0,
      };
    } else {
      this.storm = {
        active: false,
        phase: 0,
        totalPhases: 0,
        label: 'Arena',
        centerX: ARENA.centerX,
        centerZ: ARENA.centerZ,
        radius: 9999,
        nextCenterX: ARENA.centerX,
        nextCenterZ: ARENA.centerZ,
        nextRadius: 9999,
        timeToShrink: 0,
        shrinking: false,
        dps: 0,
      };
      // Arena is a ground round from the first frame: there is no airship drop.
      this.state = 'playing';
      this.playerJumped = true;
      this.drop.active = false;
      this.arena = {
        round: 1,
        scoreYou: 0,
        scoreThem: 0,
        roundsToWin: this.roundsToWin,
        roundState: 'live',
        timer: 0,
        banner: 'Round 1',
      };
      this.roundSerial = 1;
    }
  }

  get squadSize(): number {
    return MODES[this.mode].squadSize;
  }

  /** Called by the engine when the player leaves the airship. */
  onPlayerJumped(): void {
    if (this.state !== 'ship') return;
    this.playerJumped = true;
    this.drop.active = false;
    this.enterPlaying();
  }

  private enterPlaying(): void {
    if (this.state !== 'ship') return;
    this.state = 'playing';
    if (this.mode !== 'arena2v2' && this.steps.length > 0) {
      this.storm.active = true;
      this.stage = 'wait';
      this.phaseIdx = 0;
      this.stageTimer = this.steps[0]!.wait;
      this.syncStorm();
    }
  }

  update(dt: number, input: MatchUpdateInput): void {
    if (this.state === 'ended' || dt <= 0) return;
    this.elapsed += dt;

    if (this.state === 'ship') {
      const d = this.drop;
      d.elapsed = Math.min(d.duration, d.elapsed + dt);
      d.progress = clamp(d.elapsed / d.duration, 0, 1);
      d.x = lerp(d.startX, d.endX, d.progress);
      d.z = lerp(d.startZ, d.endZ, d.progress);
      d.canJump = d.progress >= 0.03 && d.progress <= 0.97;
      return;
    }

    if (this.mode === 'arena2v2') {
      this.updateArena(dt, input);
      return;
    }

    this.updateStorm(dt);

    if (this.state === 'playing' && this.stage !== 'idle') {
      const team0Alive = input.playerTeamAlive;
      const enemies = input.aliveTeams.filter((t) => t !== 0 && t >= 0);
      if (!team0Alive) {
        this.finish(false, Math.max(1, enemies.length + 1));
      } else if (enemies.length === 0) {
        this.finish(true, 1);
      }
    }
  }

  private updateStorm(dt: number): void {
    if (!this.storm.active || this.stage === 'idle' || this.stage === 'done') {
      if (this.stage === 'done' && this.steps.length > 0) {
        const last = this.steps[this.steps.length - 1]!;
        this.storm.centerX = last.nx;
        this.storm.centerZ = last.nz;
        this.storm.radius = last.nr;
        this.storm.shrinking = false;
        this.storm.timeToShrink = 0;
        this.storm.dps = last.dps;
      }
      return;
    }
    const step = this.steps[this.phaseIdx]!;
    if (this.stage === 'wait') {
      this.stageTimer -= dt;
      if (this.stageTimer <= 0) {
        this.stage = 'shrink';
        this.stageTimer = step.shrink;
      }
    } else if (this.stage === 'shrink') {
      this.stageTimer -= dt;
      if (this.stageTimer <= 0) {
        if (this.phaseIdx < this.steps.length - 1) {
          this.phaseIdx += 1;
          this.stage = 'wait';
          this.stageTimer = this.steps[this.phaseIdx]!.wait;
        } else {
          this.stage = 'done';
          this.stageTimer = 0;
        }
      }
    }
    this.syncStorm();
  }

  private syncStorm(): void {
    const s = this.storm;
    if (this.steps.length === 0) return;
    const i = clamp(this.phaseIdx, 0, this.steps.length - 1);
    const step = this.steps[i]!;
    s.totalPhases = this.steps.length;
    s.phase = i + 1;
    s.label = step.label;
    s.nextCenterX = step.nx;
    s.nextCenterZ = step.nz;
    s.nextRadius = step.nr;
    if (this.stage === 'wait') {
      s.centerX = step.sx;
      s.centerZ = step.sz;
      s.radius = step.sr;
      s.timeToShrink = Math.max(0, this.stageTimer);
      s.shrinking = false;
      s.dps = i === 0 ? 0 : this.steps[i - 1]!.dps;
    } else if (this.stage === 'shrink') {
      const k = clamp(1 - this.stageTimer / Math.max(0.01, step.shrink), 0, 1);
      s.centerX = lerp(step.sx, step.nx, k);
      s.centerZ = lerp(step.sz, step.nz, k);
      s.radius = lerp(step.sr, step.nr, k);
      s.timeToShrink = 0;
      s.shrinking = true;
      s.dps = step.dps;
    } else if (this.stage === 'done') {
      const last = this.steps[this.steps.length - 1]!;
      s.centerX = last.nx;
      s.centerZ = last.nz;
      s.radius = last.nr;
      s.timeToShrink = 0;
      s.shrinking = false;
      s.dps = last.dps;
    }
  }

  private updateArena(dt: number, input: MatchUpdateInput): void {
    const a = this.arena;
    if (!a) return;
    if (a.roundState === 'live') {
      const youAlive = input.playerTeamAlive || input.aliveTeams.includes(0);
      const themAlive = input.aliveTeams.includes(1);
      if (youAlive && !themAlive) {
        a.scoreYou += 1;
        this.teamKills += 1;
        this.afterArenaRound(a, true);
      } else if (!youAlive && themAlive) {
        a.scoreThem += 1;
        this.afterArenaRound(a, false);
      } else if (!youAlive && !themAlive) {
        // Double wipe: replay the round with no score.
        this.startNextArenaRound('Replay round');
      }
    } else if (a.roundState === 'between') {
      a.timer = Math.max(0, a.timer - dt);
      if (a.timer <= 0) {
        if (a.scoreYou >= a.roundsToWin || a.scoreThem >= a.roundsToWin) {
          a.roundState = 'ended';
          const won = a.scoreYou > a.scoreThem;
          this.finish(won, won ? 1 : 2);
        } else {
          this.startNextArenaRound(`Round ${a.round + 1}`);
        }
      }
    }
  }

  private afterArenaRound(a: ArenaState, youWon: boolean): void {
    if (a.scoreYou >= a.roundsToWin || a.scoreThem >= a.roundsToWin) {
      a.roundState = 'between';
      a.timer = 1.6;
      a.banner = youWon ? 'Round won!' : 'Round lost!';
      return;
    }
    a.roundState = 'between';
    a.timer = 3.0;
    a.banner = youWon ? 'Round won!' : 'Round lost!';
  }

  private startNextArenaRound(banner: string): void {
    const a = this.arena;
    if (!a) return;
    a.round += 1;
    a.roundState = 'live';
    a.timer = 0;
    a.banner = banner;
    this.roundSerial += 1;
  }

  isInStorm(x: number, z: number): boolean {
    if (!this.storm.active || this.mode === 'arena2v2') return false;
    return Math.hypot(x - this.storm.centerX, z - this.storm.centerZ) > this.storm.radius;
  }

  registerKill(killer: string, victim: string, weapon: string, playerInvolved: boolean): void {
    this.killFeed.push({
      id: this.feedSeq++,
      killer,
      victim,
      weapon,
      playerInvolved,
      at: this.elapsed,
    });
    if (this.killFeed.length > 6) this.killFeed.splice(0, this.killFeed.length - 6);
  }

  addPlayerKill(): void {
    this.kills += 1;
    this.teamKills += 1;
  }

  addDamage(amount: number): void {
    if (Number.isFinite(amount) && amount > 0) this.damage += amount;
  }

  /** Debug helper: jump the storm to its next stage. */
  skipPhase(): void {
    if (this.mode === 'arena2v2') return;
    if (this.state === 'ship') this.enterPlaying();
    if (this.stage === 'wait' && this.steps[this.phaseIdx]) {
      this.stage = 'shrink';
      this.stageTimer = this.steps[this.phaseIdx]!.shrink;
    } else if (this.stage === 'shrink') {
      this.stageTimer = 0;
    } else if (this.stage === 'idle') {
      this.enterPlaying();
    }
    this.updateStorm(0.0001);
  }

  /** Debug helper: immediately end the match. */
  forceEnd(won: boolean): MatchResult {
    if (this.state !== 'ended') this.finish(won, won ? 1 : 2);
    return this.result!;
  }

  private finish(won: boolean, placement: number): void {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.drop.active = false;
    if (this.mode === 'arena2v2' && this.arena) {
      const a = this.arena;
      a.roundState = 'ended';
      this.result = {
        won,
        placement: won ? 1 : 2,
        totalTeams: 2,
        kills: this.kills,
        damage: Math.round(this.damage),
        timeSurvived: this.elapsed,
        mode: this.mode,
        headline: won ? 'ARENA CHAMPIONS' : 'DEFEATED',
        subline: won
          ? `You took the 2v2 series ${a.scoreYou}-${a.scoreThem}.`
          : `The rival duo took the series ${a.scoreThem}-${a.scoreYou}.`,
      };
      return;
    }
    const solo = this.mode === 'solo';
    this.result = {
      won,
      placement: clamp(placement, 1, this.totalTeams),
      totalTeams: this.totalTeams,
      kills: this.kills,
      damage: Math.round(this.damage),
      timeSurvived: this.elapsed,
      mode: this.mode,
      headline: won ? (solo ? 'LAST ONE STANDING' : 'DUO CHAMPIONS') : 'ELIMINATED',
      subline: won
        ? solo
          ? `You outlasted ${this.totalPlayers - 1} rivals on the island.`
          : `Your duo outlasted ${this.totalTeams - 1} rival teams.`
        : solo
          ? `Placed #${placement} of ${this.totalPlayers}. Drop again and go further.`
          : `Placed #${placement} of ${this.totalTeams} teams. Drop again and go further.`,
    };
  }
}

export { DROP_DURATION, DROP_ALTITUDE, MAP };
