// Draws the gesture HUD on the stage canvas: a ring per hand with the active
// control's value, hold progress for gestures about to fire, live indicators
// (tilt, jog, roll, zoom), the dwell ring, the two-hand line, and toasts.
import type { DeckId } from '../audio/deck';
import type { Hud, HudHand, HudTwo } from '../mapping';
import type { DeckColors } from './waveform';

type RGB = [number, number, number];
const rgba = (c: RGB, a: number) => `rgb(${c[0]} ${c[1]} ${c[2]} / ${a})`;
const FONT = 'Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif';
const TAU = Math.PI * 2;
// Gauge sweep: 270° with the gap at the bottom.
const G0 = Math.PI * 0.75;
const GSPAN = Math.PI * 1.5;
const TOAST_MS = 800;
const TOAST_FADE = 300;

export class HudRenderer {
  constructor(
    private ctx: CanvasRenderingContext2D,
    private colors: Record<DeckId, DeckColors>,
  ) {}

  draw(hud: Hud, reducedMotion: boolean, now: number) {
    for (const h of hud.hands) this.hand(h, reducedMotion, now);
    if (hud.two) this.two(hud.two);
    this.toasts(hud, reducedMotion, now);
  }

  private pill(text: string, x: number, y: number, opts: { color?: string; bg?: string; size?: number; weight?: number; alpha?: number } = {}) {
    const c = this.ctx;
    const size = opts.size ?? 12;
    c.font = `${opts.weight ?? 500} ${size}px ${FONT}`;
    const w = c.measureText(text).width + 16;
    const h = size + 10;
    c.globalAlpha = opts.alpha ?? 1;
    c.fillStyle = opts.bg ?? 'rgb(20 20 22 / 0.78)';
    c.beginPath();
    c.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    c.fill();
    c.strokeStyle = 'rgb(255 255 255 / 0.08)';
    c.lineWidth = 1;
    c.stroke();
    c.fillStyle = opts.color ?? '#ededed';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x, y + 0.5);
    c.globalAlpha = 1;
  }

  private hand(h: HudHand, reduced: boolean, now: number) {
    const c = this.ctx;
    const col = this.colors[h.deck].base;
    const [x, y] = h.palm;
    const r = h.radius;

    if (h.dim) {
      c.setLineDash([3, 5]);
      c.strokeStyle = 'rgb(255 255 255 / 0.25)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      c.stroke();
      c.setLineDash([]);
      if (h.dimReason) this.pill(h.dimReason, x, y + r + 18, { color: '#8a8a8e' });
      return;
    }

    // Pinch strength fills the ring softly.
    if (h.pinch > 0.15) {
      c.fillStyle = rgba(col, 0.1 * h.pinch);
      c.beginPath();
      c.arc(x, y, r * (0.4 + 0.6 * h.pinch), 0, TAU);
      c.fill();
    }

    // Base ring: thin, thicker while clutched.
    c.lineCap = 'round';
    c.strokeStyle = rgba(col, h.clutched ? 0.35 : 0.22);
    c.lineWidth = h.clutched ? 4 : 1.5;
    c.beginPath();
    c.arc(x, y, r, G0, G0 + GSPAN);
    c.stroke();

    // Value arc.
    if (h.band) {
      // EQ: three segments, the selected band highlighted, its value as the arc inside.
      const seg = GSPAN / 3;
      (['low', 'mid', 'high'] as const).forEach((b, i) => {
        c.strokeStyle = rgba(col, b === h.band ? 0.95 : 0.3);
        c.lineWidth = b === h.band ? (h.clutched ? 5 : 3) : 2;
        c.beginPath();
        c.arc(x, y, r + 7, G0 + i * seg + 0.06, G0 + (i + 1) * seg - 0.06);
        c.stroke();
      });
    }
    if (h.value !== null) {
      c.strokeStyle = rgba(col, 0.95);
      c.lineWidth = h.clutched ? 5 : 3;
      c.beginPath();
      if (h.bipolar) {
        const mid = G0 + GSPAN / 2;
        const end = G0 + GSPAN * h.value;
        c.arc(x, y, r, Math.min(mid, end), Math.max(mid, end) + 0.001);
      } else {
        c.arc(x, y, r, G0, G0 + GSPAN * Math.max(0.001, h.value));
      }
      c.stroke();
    }
    if (h.value2 !== null) {
      c.strokeStyle = rgba(this.colors[h.deck].high, 0.85);
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, r - 8, G0, G0 + GSPAN * Math.max(0.001, h.value2));
      c.stroke();
    }

    // Hold progress: a white arc on the outside, and what is about to happen.
    if (h.hold > 0) {
      c.strokeStyle = 'rgb(237 237 237 / 0.9)';
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, r + 14, -Math.PI / 2, -Math.PI / 2 + TAU * h.hold);
      c.stroke();
      if (h.holdLabel) this.pill(h.holdLabel, x, y - r - 28, { size: 12 });
    }

    // Label under the ring.
    this.pill(h.label, x, y + r + 20, { color: h.clutched ? rgba(col, 1) : '#ededed' });

    // Live indicators.
    const ind = h.indicator;
    if (ind) {
      const ix = h.side === 'left' ? x - r - 30 : x + r + 30;
      switch (ind.kind) {
        case 'tilt': {
          // An arrow that grows with the nudge, pointing up (faster) or down (slower).
          const len = 10 + 26 * Math.abs(ind.value);
          const dir = ind.value > 0 ? -1 : 1;
          c.strokeStyle = rgba(col, 0.95);
          c.fillStyle = rgba(col, 0.95);
          c.lineWidth = 3;
          c.beginPath();
          c.moveTo(ix, y);
          c.lineTo(ix, y + dir * len);
          c.stroke();
          c.beginPath();
          c.moveTo(ix - 7, y + dir * (len - 6));
          c.lineTo(ix, y + dir * (len + 3));
          c.lineTo(ix + 7, y + dir * (len - 6));
          c.fill();
          break;
        }
        case 'jog': {
          const a = reduced ? 0 : (ind.value * Math.PI) / 180;
          c.strokeStyle = rgba(col, 0.95);
          c.lineWidth = 4;
          c.beginPath();
          c.arc(x, y, r + 7, a - 0.5, a + 0.5);
          c.stroke();
          break;
        }
        default:
          break;
      }
      this.pill(ind.label, x, y - r - (h.hold > 0 ? 54 : 28), { color: rgba(col, 1) });
    }

    // Dwell: a ring that fills at the fingertip.
    if (h.dwell) {
      const { x: dx, y: dy, progress } = h.dwell;
      c.strokeStyle = 'rgb(255 255 255 / 0.25)';
      c.lineWidth = 3;
      c.beginPath();
      c.arc(dx, dy, 16, 0, TAU);
      c.stroke();
      c.strokeStyle = 'rgb(249 124 61 / 0.95)';
      c.beginPath();
      c.arc(dx, dy, 16, -Math.PI / 2, -Math.PI / 2 + TAU * progress);
      c.stroke();
    }
    void now;
  }

  private two(t: HudTwo) {
    const c = this.ctx;
    const [ax, ay] = t.a;
    const [bx, by] = t.b;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const ca = this.colors.A.base;
    const cb = this.colors.B.base;
    const grad = c.createLinearGradient(ax, ay, bx, by);
    grad.addColorStop(0, rgba(ca, 0.8));
    grad.addColorStop(1, rgba(cb, 0.8));
    c.strokeStyle = t.kind === 'panicHold' ? 'rgb(242 109 109 / 0.8)' : grad;
    c.lineWidth = t.kind === 'filter' ? 2 + 4 * t.value : 2;
    c.setLineDash(t.kind === 'filterHold' || t.kind === 'panicHold' ? [4, 6] : []);
    c.beginPath();
    c.moveTo(ax, ay);
    c.lineTo(bx, by);
    c.stroke();
    c.setLineDash([]);
    if (t.kind === 'crossfader') {
      // Handle along the line at the crossfader position.
      const hx = ax + (bx - ax) * t.value;
      const hy = ay + (by - ay) * t.value;
      c.fillStyle = '#ededed';
      c.beginPath();
      c.roundRect(hx - 5, hy - 10, 10, 20, 3);
      c.fill();
    } else if (t.kind === 'filterHold' || t.kind === 'panicHold') {
      c.strokeStyle = 'rgb(237 237 237 / 0.9)';
      c.lineWidth = 2;
      c.beginPath();
      c.arc(mx, my, 14, -Math.PI / 2, -Math.PI / 2 + TAU * t.value);
      c.stroke();
    }
    this.pill(t.label, mx, my - 30, { weight: 600 });
  }

  private toasts(hud: Hud, reduced: boolean, now: number) {
    for (const t of hud.toasts) {
      const age = now - t.born;
      if (age > TOAST_MS + TOAST_FADE) continue;
      const alpha = age < TOAST_MS ? 1 : 1 - (age - TOAST_MS) / TOAST_FADE;
      let x = window.innerWidth / 2;
      let y = window.innerHeight * 0.42;
      let color = '#ededed';
      if (t.side !== 'both') {
        const h = hud.hands.find((hh) => hh.side === t.side);
        if (h) {
          x = h.palm[0];
          y = h.palm[1] - h.radius - (h.hold > 0 || h.indicator ? 80 : 54);
          color = rgba(this.colors[h.deck].base, 1);
        }
      }
      const rise = reduced ? 0 : Math.min(1, age / 200) * -6;
      this.pill(t.text, x, y + rise, { size: 14, weight: 600, color, alpha, bg: 'rgb(20 20 22 / 0.88)' });
    }
  }
}
