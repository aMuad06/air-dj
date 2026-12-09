// Scrolling three-band waveform with a fixed playhead, beat grid, cue markers
// and loop shading, plus a thin overview of the whole track.
import type { Deck, Track } from '../audio/deck';

const MAX_DPR = 2;

type RGB = [number, number, number];

export interface DeckColors {
  base: RGB;
  low: RGB;
  high: RGB;
}

const rgba = (c: RGB, a: number) => `rgb(${c[0]} ${c[1]} ${c[2]} / ${a})`;

function fit(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

export class WaveformView {
  private overviewCache: { track: Track; w: number; h: number; img: HTMLCanvasElement } | null = null;

  constructor(
    private main: HTMLCanvasElement,
    private overview: HTMLCanvasElement,
    private colors: DeckColors,
  ) {}

  draw(deck: Deck, zoomSeconds: number) {
    this.drawMain(deck, zoomSeconds);
    this.drawOverview(deck);
  }

  private drawMain(deck: Deck, zoom: number) {
    const f = fit(this.main);
    if (!f) return;
    const { ctx, w, h } = f;
    ctx.clearRect(0, 0, w, h);
    const t = deck.track;
    if (!t) return;
    const wf = t.waveform;
    const pos = deck.audiblePosition();
    const pxPerSec = w / zoom;
    const cx = Math.round(w / 2);
    const mid = h / 2;
    const half = h / 2 - 2;
    const c = this.colors;

    // Loop region.
    const l = deck.loop;
    if (l) {
      const x0 = cx + (l.start - pos) * pxPerSec;
      const x1 = cx + (l.end - pos) * pxPerSec;
      ctx.fillStyle = rgba(c.base, 0.12);
      ctx.fillRect(x0, 0, x1 - x0, h);
      ctx.fillStyle = rgba(c.base, 0.7);
      ctx.fillRect(x0, 0, 1, h);
      ctx.fillRect(x1 - 1, 0, 1, h);
    }

    // Bands: one path per band, a bar every 2 px, mirrored around the middle.
    const step = 2;
    const bands: [Uint8Array, RGB, number][] = [
      [wf.low, c.low, 1],
      [wf.mid, c.base, 0.8],
      [wf.high, c.high, 0.55],
    ];
    for (const [data, color, scale] of bands) {
      ctx.beginPath();
      for (let x = 0; x < w; x += step) {
        const t0 = pos + (x - cx) / pxPerSec;
        const t1 = pos + (x + step - cx) / pxPerSec;
        if (t1 < 0 || t0 > t.duration) continue;
        const b0 = Math.max(0, Math.floor(t0 * wf.binsPerSec));
        const b1 = Math.min(data.length, Math.max(b0 + 1, Math.ceil(t1 * wf.binsPerSec)));
        let m = 0;
        for (let b = b0; b < b1; b++) if (data[b] > m) m = data[b];
        const a = (m / 255) * half * scale;
        if (a < 0.5) continue;
        ctx.rect(x, mid - a, step - 0.5, a * 2);
      }
      ctx.fillStyle = rgba(color, 0.95);
      ctx.fill();
    }

    // Dim what has already played.
    ctx.fillStyle = 'rgb(10 10 11 / 0.38)';
    ctx.fillRect(0, 0, cx, h);

    // Beat grid.
    const spb = 60 / t.bpm;
    const firstBeat = Math.ceil(deck.beatAt(pos - cx / pxPerSec));
    const lastBeat = Math.floor(deck.beatAt(pos + (w - cx) / pxPerSec));
    if (spb * pxPerSec > 4) {
      for (let b = firstBeat; b <= lastBeat; b++) {
        const x = Math.round(cx + (deck.posOfBeat(b) - pos) * pxPerSec) + 0.5;
        const down = ((b % 4) + 4) % 4 === 0;
        ctx.fillStyle = down ? 'rgb(255 255 255 / 0.55)' : 'rgb(255 255 255 / 0.18)';
        const len = down ? 8 : 4;
        ctx.fillRect(x - 0.5, 0, 1, len);
        ctx.fillRect(x - 0.5, h - len, 1, len);
      }
    }

    // Cue point and hot cues.
    const marker = (p: number, label: string | null, color: string) => {
      const x = Math.round(cx + (p - pos) * pxPerSec);
      if (x < -20 || x > w + 20) return;
      ctx.fillStyle = color;
      ctx.fillRect(x, 0, 1, h);
      if (label) {
        ctx.beginPath();
        ctx.roundRect(x, 0, 14, 14, [0, 0, 4, 0]);
        ctx.fill();
        ctx.fillStyle = '#0a0a0b';
        ctx.font = '600 10px Inter Variable, Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + 7, 7.5);
      } else {
        ctx.beginPath();
        ctx.moveTo(x - 5, 0);
        ctx.lineTo(x + 5, 0);
        ctx.lineTo(x, 6);
        ctx.fill();
      }
    };
    marker(deck.cuePoint, null, 'rgb(237 237 237 / 0.9)');
    deck.hotCues.forEach((p, i) => {
      if (p !== null) marker(p, String(i + 1), rgba(c.base, 1));
    });

    // Playhead.
    ctx.fillStyle = '#ededed';
    ctx.fillRect(cx - 1, 0, 2, h);
  }

  private drawOverview(deck: Deck) {
    const f = fit(this.overview);
    if (!f) return;
    const { ctx, w, h } = f;
    ctx.clearRect(0, 0, w, h);
    const t = deck.track;
    if (!t) return;

    // The whole-track picture only changes with the track or the size: cache it.
    let cache = this.overviewCache;
    if (!cache || cache.track !== t || cache.w !== w || cache.h !== h) {
      const img = document.createElement('canvas');
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      img.width = Math.round(w * dpr);
      img.height = Math.round(h * dpr);
      const g = img.getContext('2d')!;
      g.scale(dpr, dpr);
      const wf = t.waveform;
      const n = wf.low.length;
      const mid = h / 2;
      const bands: [Uint8Array, RGB, number][] = [
        [wf.low, this.colors.low, 1],
        [wf.mid, this.colors.base, 0.8],
        [wf.high, this.colors.high, 0.55],
      ];
      for (const [data, color, scale] of bands) {
        g.beginPath();
        for (let x = 0; x < w; x++) {
          const b0 = Math.floor((x / w) * n);
          const b1 = Math.max(b0 + 1, Math.floor(((x + 1) / w) * n));
          let m = 0;
          for (let b = b0; b < b1; b++) if (data[b] > m) m = data[b];
          const a = (m / 255) * (h / 2 - 1) * scale;
          g.rect(x, mid - a, 1, a * 2);
        }
        g.fillStyle = rgba(color, 0.9);
        g.fill();
      }
      cache = this.overviewCache = { track: t, w, h, img };
    }
    ctx.drawImage(cache.img, 0, 0, w, h);

    const pos = deck.audiblePosition();
    const px = (pos / t.duration) * w;
    ctx.fillStyle = 'rgb(10 10 11 / 0.5)';
    ctx.fillRect(0, 0, px, h);
    const l = deck.loop;
    if (l) {
      ctx.fillStyle = rgba(this.colors.base, 0.3);
      ctx.fillRect((l.start / t.duration) * w, 0, Math.max(2, ((l.end - l.start) / t.duration) * w), h);
    }
    deck.hotCues.forEach((p) => {
      if (p === null) return;
      ctx.fillStyle = rgba(this.colors.base, 1);
      ctx.fillRect(Math.round((p / t.duration) * w), 0, 1, h);
    });
    ctx.fillStyle = '#ededed';
    ctx.fillRect(Math.round(px) - 1, 0, 2, h);
  }
}

/** Reads a deck's colors from the CSS tokens. */
export function deckColors(id: 'A' | 'B'): DeckColors {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string): RGB => {
    const parts = css.getPropertyValue(name).trim().split(/\s+/).map(Number);
    return [parts[0] || 255, parts[1] || 255, parts[2] || 255];
  };
  const k = id.toLowerCase();
  return { base: read(`--deck-${k}`), low: read(`--deck-${k}-low`), high: read(`--deck-${k}-high`) };
}
