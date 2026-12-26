/**
 * Minimap: a compact tactical map drawn with 2D canvas. Shows the island,
 * named locations, storm circles, the player arrow and the duo ally.
 */
import type { HudSnapshot } from '../contracts';
import { POIS, MAP, ARENA } from '../game/logic';

export interface MapPoint {
  x: number;
  z: number;
}

const ISLAND_R = 306;

export class Minimap {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private size = 176;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.resize();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssSize = Math.max(96, Math.min(rect.width || 176, 220));
    this.size = cssSize;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(cssSize * this.dpr);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }

  private sx(x: number, s: number, cx: number): number {
    return cx + (x / MAP.half) * s;
  }

  private sz(z: number, s: number, cy: number): number {
    return cy + (z / MAP.half) * s;
  }

  draw(hud: HudSnapshot, allies: MapPoint[] = []): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const cx = W / 2;
    const cy = H / 2;
    const s = W * 0.45;
    const k = W / this.size; // logical -> device pixel scale

    ctx.clearRect(0, 0, W, H);

    // Water backdrop.
    const bg = ctx.createRadialGradient(cx, cy, W * 0.05, cx, cy, W * 0.7);
    bg.addColorStop(0, 'rgba(20, 64, 96, 0.92)');
    bg.addColorStop(1, 'rgba(5, 20, 38, 0.94)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(0, 0, W, H, 12 * k);
    ctx.fill();

    // Island blob (slightly irregular for a hand-drawn map feel).
    ctx.save();
    ctx.beginPath();
    const pts = 28;
    for (let i = 0; i <= pts; i += 1) {
      const a = (i / pts) * Math.PI * 2;
      const wobble = 1 + 0.05 * Math.sin(a * 3 + 0.7) + 0.035 * Math.cos(a * 5 - 1.1);
      const r = (ISLAND_R / MAP.half) * s * wobble;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(70, 112, 74, 0.92)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(190, 226, 190, 0.35)';
    ctx.lineWidth = 1.4 * k;
    ctx.stroke();
    ctx.clip();

    // Subtle terrain rings.
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1 * k;
    for (const f of [0.35, 0.62, 0.85]) {
      ctx.beginPath();
      ctx.arc(cx, cy, (ISLAND_R / MAP.half) * s * f, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Arena plate highlight.
    if (hud.match.mode === 'arena2v2') {
      const x0 = this.sx(ARENA.centerX - ARENA.half, s, cx);
      const z0 = this.sz(ARENA.centerZ - ARENA.half, s, cy);
      const w = (ARENA.half * 2 * s) / MAP.half;
      ctx.fillStyle = 'rgba(167, 139, 250, 0.35)';
      ctx.fillRect(x0, z0, w, w);
      ctx.strokeStyle = 'rgba(196, 181, 253, 0.9)';
      ctx.lineWidth = 1.5 * k;
      ctx.strokeRect(x0, z0, w, w);
    }

    // Storm: darken everything outside the current circle, then outline circles.
    const st = hud.match.storm;
    if (st.totalPhases > 0) {
      const px = this.sx(st.centerX, s, cx);
      const pz = this.sz(st.centerZ, s, cy);
      const pr = Math.max(1, (st.radius / MAP.half) * s);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.arc(px, pz, pr, 0, Math.PI * 2, true);
      ctx.fillStyle = 'rgba(92, 44, 150, 0.42)';
      ctx.fill('evenodd');
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.6 * k;
      ctx.beginPath();
      ctx.arc(px, pz, pr, 0, Math.PI * 2);
      ctx.stroke();
      // Next safe circle.
      const nx = this.sx(st.nextCenterX, s, cx);
      const nz = this.sz(st.nextCenterZ, s, cy);
      const nr = Math.max(1, (st.nextRadius / MAP.half) * s);
      ctx.strokeStyle = 'rgba(92, 214, 255, 0.95)';
      ctx.lineWidth = 1.5 * k;
      ctx.setLineDash([4 * k, 3 * k]);
      ctx.beginPath();
      ctx.arc(nx, nz, nr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // Frame.
    ctx.strokeStyle = 'rgba(140, 190, 255, 0.35)';
    ctx.lineWidth = 1.5 * k;
    ctx.beginPath();
    ctx.roundRect(0.75 * k, 0.75 * k, W - 1.5 * k, H - 1.5 * k, 12 * k);
    ctx.stroke();

    // POI markers and labels.
    const mode = hud.match.mode;
    if (mode !== 'arena2v2') {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const p of POIS) {
        const px = this.sx(p.x, s, cx);
        const pz = this.sz(p.z, s, cy);
        ctx.fillStyle = 'rgba(255, 238, 200, 0.85)';
        ctx.beginPath();
        ctx.arc(px, pz, 2.2 * k, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `600 ${Math.max(8, 8.5 * k)}px "Trebuchet MS", system-ui, sans-serif`;
        ctx.fillStyle = 'rgba(8, 18, 32, 0.85)';
        const tw = ctx.measureText(p.name).width;
        ctx.fillRect(px - tw / 2 - 2 * k, pz + 3.5 * k, tw + 4 * k, 9.5 * k);
        ctx.fillStyle = 'rgba(235, 246, 255, 0.92)';
        ctx.fillText(p.name, px, pz + 8.6 * k);
      }
    }

    // Ally dots.
    for (const a of allies) {
      const ax = this.sx(a.x, s, cx);
      const az = this.sz(a.z, s, cy);
      ctx.fillStyle = '#2dd4bf';
      ctx.beginPath();
      ctx.arc(ax, az, 3.4 * k, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(5, 20, 30, 0.9)';
      ctx.lineWidth = 1 * k;
      ctx.stroke();
    }

    // Player arrow (forward = sin(yaw), cos(yaw)).
    const ppx = this.sx(hud.playerX, s, cx);
    const ppz = this.sz(hud.playerZ, s, cy);
    const yaw = mode === 'arena2v2' ? hud.cameraYaw : hud.playerYaw;
    ctx.save();
    ctx.translate(ppx, ppz);
    ctx.rotate(-yaw + Math.PI); // canvas y is +z, arrow drawn pointing up (-y)
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ff9f43';
    ctx.lineWidth = 1.6 * k;
    ctx.beginPath();
    ctx.moveTo(0, -7 * k);
    ctx.lineTo(5 * k, 5.5 * k);
    ctx.lineTo(0, 2.6 * k);
    ctx.lineTo(-5 * k, 5.5 * k);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Compass "N" at the top.
    ctx.font = `700 ${9 * k}px "Trebuchet MS", system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(200, 225, 255, 0.85)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', cx, 5 * k);
  }
}
