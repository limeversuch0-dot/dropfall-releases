/**
 * Dropfall procedural audio. All sounds are synthesized with WebAudio at
 * runtime - no audio files and no third-party sounds are bundled.
 */
import type { SoundName } from '../contracts';

type ToneType = OscillatorType;

export class SoundSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private enabled: boolean;
  private volume: number;
  private stormGain: GainNode | null = null;
  private stormSource: AudioBufferSourceNode | null = null;
  private stormTarget = 0;

  constructor(enabled = true, volume = 0.8) {
    this.enabled = enabled;
    this.volume = Math.max(0, Math.min(1, volume));
  }

  /** Master volume 0..1. */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.enabled ? 0.32 * this.volume : 0, this.ctx.currentTime, 0.02);
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Call from a user gesture (tap / click / key) to create/resume the AudioContext. */
  unlock(): void {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.ctx = new Ctor();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.enabled ? 0.32 * this.volume : 0;
        this.master.connect(this.ctx.destination);
        const len = Math.floor(this.ctx.sampleRate * 1.5);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
        this.noiseBuf = buf;
        this.startStormLoop();
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    } catch {
      /* Audio is optional; never break gameplay. */
    }
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(on ? 0.32 * this.volume : 0, this.ctx.currentTime, 0.02);
    }
    if (this.stormGain && this.ctx) {
      this.stormGain.gain.setTargetAtTime(on ? this.stormTarget * 0.35 : 0, this.ctx.currentTime, 0.15);
    }
  }

  private startStormLoop(): void {
    if (!this.ctx || !this.noiseBuf || !this.master || this.stormSource) return;
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 320;
      filter.Q.value = 0.7;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start();
      this.stormSource = src;
      this.stormGain = gain;
    } catch {
      /* ignore */
    }
  }

  /** Storm wind bed: level 0..1 (0 = silent). */
  setStorm(level: number): void {
    this.stormTarget = Math.max(0, Math.min(1, level));
    if (this.stormGain && this.ctx) {
      const target = this.enabled ? this.stormTarget * 0.35 : 0;
      this.stormGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.25);
    }
  }

  private tone(freq: number, dur: number, type: ToneType, vol: number, slideTo?: number, delay = 0): void {
    if (!this.ctx || !this.master || !this.enabled) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (slideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    } catch {
      /* ignore */
    }
  }

  private noise(dur: number, vol: number, filterFreq: number, filterType: BiquadFilterType = 'lowpass', slideTo?: number, delay = 0): void {
    if (!this.ctx || !this.master || !this.noiseBuf || !this.enabled) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(Math.max(40, filterFreq), t0);
      if (slideTo !== undefined) filter.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + dur);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(this.master);
      src.start(t0, Math.random() * 0.5, dur + 0.05);
    } catch {
      /* ignore */
    }
  }

  play(name: SoundName, opts?: { volume?: number; pitch?: number }): void {
    if (!this.enabled || !this.ctx) return;
    const v = opts?.volume ?? 1;
    const p = opts?.pitch ?? 1 + (Math.random() - 0.5) * 0.12;
    switch (name) {
      case 'pistol':
        this.noise(0.11, 0.5 * v, 2400 * p, 'bandpass', 700, 0);
        this.tone(190 * p, 0.07, 'square', 0.18 * v, 70);
        break;
      case 'smg':
        this.noise(0.07, 0.38 * v, 2000 * p, 'bandpass', 800, 0);
        this.tone(160 * p, 0.05, 'square', 0.12 * v, 80);
        break;
      case 'rifle':
        this.noise(0.14, 0.55 * v, 1700 * p, 'bandpass', 420, 0);
        this.tone(130 * p, 0.1, 'sawtooth', 0.2 * v, 55);
        break;
      case 'shotgun':
        this.noise(0.26, 0.7 * v, 1100 * p, 'lowpass', 220, 0);
        this.tone(95 * p, 0.16, 'square', 0.25 * v, 42);
        break;
      case 'sniper':
        this.noise(0.32, 0.72 * v, 2600 * p, 'bandpass', 280, 0);
        this.tone(210 * p, 0.22, 'sawtooth', 0.24 * v, 48);
        break;
      case 'rocket':
        this.noise(0.55, 0.55 * v, 500 * p, 'lowpass', 1600, 0);
        this.tone(95, 0.35, 'sawtooth', 0.22 * v, 260);
        break;
      case 'explosion':
        this.noise(0.75, 0.9 * v, 650 * p, 'lowpass', 70, 0);
        this.tone(70, 0.5, 'sine', 0.5 * v, 28);
        break;
      case 'swing':
        this.noise(0.14, 0.22 * v, 900 * p, 'bandpass', 2500, 0);
        break;
      case 'reload':
        this.tone(420, 0.05, 'square', 0.1 * v, 260, 0);
        this.tone(300, 0.06, 'square', 0.12 * v, 480, 0.16);
        break;
      case 'hit':
        this.noise(0.06, 0.3 * v, 1200 * p, 'bandpass', 500, 0);
        break;
      case 'hitmarker':
        this.tone(1150, 0.045, 'square', 0.11 * v, 1500);
        break;
      case 'elim':
        this.tone(660, 0.09, 'triangle', 0.22 * v, 880, 0);
        this.tone(990, 0.14, 'triangle', 0.22 * v, 1320, 0.09);
        break;
      case 'hurt':
        this.tone(160 * p, 0.16, 'sawtooth', 0.24 * v, 75);
        this.noise(0.1, 0.25 * v, 500, 'lowpass');
        break;
      case 'harvest':
        this.noise(0.1, 0.34 * v, 650 * p, 'bandpass', 320, 0);
        this.tone(140 * p, 0.07, 'triangle', 0.2 * v, 82);
        break;
      case 'build':
        this.tone(330, 0.06, 'square', 0.16 * v, 520, 0);
        this.noise(0.09, 0.22 * v, 900 * p, 'bandpass', 500, 0.01);
        break;
      case 'build_break':
        this.noise(0.24, 0.5 * v, 900 * p, 'lowpass', 180, 0);
        this.tone(120, 0.18, 'square', 0.15 * v, 48);
        break;
      case 'chest':
        this.tone(440, 0.1, 'triangle', 0.2 * v, 660, 0);
        this.tone(660, 0.12, 'triangle', 0.2 * v, 880, 0.09);
        this.tone(880, 0.16, 'triangle', 0.18 * v, 1180, 0.18);
        break;
      case 'pickup':
        this.tone(660, 0.06, 'triangle', 0.16 * v, 900, 0);
        this.tone(990, 0.08, 'triangle', 0.14 * v, 1200, 0.06);
        break;
      case 'jump':
        this.noise(0.11, 0.14 * v, 700, 'bandpass', 1600, 0);
        break;
      case 'land':
        this.noise(0.16, 0.3 * v, 300, 'lowpass', 120, 0);
        this.tone(85, 0.12, 'sine', 0.2 * v, 45);
        break;
      case 'drop':
        this.noise(0.9, 0.5 * v, 300, 'lowpass', 1400, 0);
        break;
      case 'glide':
        this.noise(0.5, 0.28 * v, 700, 'bandpass', 1200, 0);
        break;
      case 'storm':
        this.tone(62, 0.9, 'sawtooth', 0.12 * v, 48, 0);
        break;
      case 'win':
        this.tone(523, 0.16, 'triangle', 0.26 * v, 523, 0);
        this.tone(659, 0.16, 'triangle', 0.26 * v, 659, 0.14);
        this.tone(784, 0.16, 'triangle', 0.26 * v, 784, 0.28);
        this.tone(1047, 0.5, 'triangle', 0.28 * v, 1047, 0.42);
        break;
      case 'lose':
        this.tone(392, 0.22, 'triangle', 0.22 * v, 370, 0);
        this.tone(311, 0.24, 'triangle', 0.22 * v, 294, 0.2);
        this.tone(233, 0.55, 'triangle', 0.24 * v, 196, 0.42);
        break;
      case 'heal':
        this.tone(520, 0.12, 'sine', 0.2 * v, 700, 0);
        this.tone(700, 0.16, 'sine', 0.2 * v, 900, 0.12);
        break;
      case 'shield':
        this.tone(880, 0.14, 'sine', 0.16 * v, 1320, 0);
        this.tone(1320, 0.2, 'sine', 0.14 * v, 1760, 0.12);
        break;
      case 'empty':
        this.tone(220, 0.04, 'square', 0.1 * v, 180);
        break;
      case 'ui':
      default:
        this.tone(720, 0.045, 'triangle', 0.13 * (opts?.volume ?? 1), 900);
        break;
    }
  }

  dispose(): void {
    try {
      this.stormSource?.stop();
      this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.stormSource = null;
    this.stormGain = null;
  }
}
