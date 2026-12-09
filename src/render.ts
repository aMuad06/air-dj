// Canvas draw loop: waveforms (one canvas pair per deck) and the full-screen
// stage canvas, which carries the hand skeleton and the gesture HUDs.
import type { AudioEngine } from './audio/engine';
import type { DeckId } from './audio/deck';
import { HAND_CONNECTIONS, type P3 } from './tracker';
import type { DeckView } from './ui/decks';
import { HudRenderer } from './ui/hud';
import { deckColors, WaveformView } from './ui/waveform';
import type { Hud } from './mapping';

const MAX_DPR = 2;

export interface StageHand {
  points: P3[];
  dim: boolean;
}

export class Renderer {
  readonly ctx: CanvasRenderingContext2D;
  width = 0;
  height = 0;
  private waves: Record<DeckId, WaveformView>;
  private hud: HudRenderer;

  constructor(
    private canvas: HTMLCanvasElement,
    private engine: AudioEngine,
    private views: Record<DeckId, DeckView>,
  ) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    const colors = { A: deckColors('A'), B: deckColors('B') };
    this.waves = {
      A: new WaveformView(views.A.mainCanvas, views.A.overviewCanvas, colors.A),
      B: new WaveformView(views.B.mainCanvas, views.B.overviewCanvas, colors.B),
    };
    this.hud = new HudRenderer(ctx, colors);
  }

  resize(width: number, height: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  drawWaveforms() {
    for (const id of ['A', 'B'] as DeckId[]) this.waves[id].draw(this.engine.decks[id], this.views[id].zoom);
  }

  drawHud(hud: Hud, reducedMotion: boolean) {
    this.hud.draw(hud, reducedMotion, performance.now());
  }

  clearStage() {
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  drawSkeleton(hands: StageHand[], toScreen: (x: number, y: number) => [number, number]) {
    const ctx = this.ctx;
    ctx.lineCap = 'round';
    for (const h of hands) {
      ctx.strokeStyle = h.dim ? 'rgb(255 255 255 / 0.18)' : 'rgb(255 255 255 / 0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const c of HAND_CONNECTIONS) {
        const [ax, ay] = toScreen(h.points[c.start].x, h.points[c.start].y);
        const [bx, by] = toScreen(h.points[c.end].x, h.points[c.end].y);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      ctx.fillStyle = h.dim ? 'rgb(255 255 255 / 0.25)' : 'rgb(255 255 255 / 0.7)';
      for (const p of h.points) {
        const [x, y] = toScreen(p.x, p.y);
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
