// Gesture events → deck and mixer actions, plus the HUD model that render.ts
// draws next to each hand. Left hand drives Deck A and right hand Deck B
// (swappable). Continuous controls are relative with soft takeover: grabbing
// a control starts from its current value, never from the hand's position.
import type { Actions } from './actions';
import type { Deck, DeckId } from './audio/deck';
import { beatLabel, filterLabel, ROLL_BEATS, type Band } from './audio/effects';
import type { AudioEngine } from './audio/engine';
import { GESTURES as G, sensitivityScale } from './gestures/config';
import type { HandFeatures, Side, TwoHandFeatures } from './gestures/features';
import { Recognizer, type HandEvent } from './gestures/recognizer';
import { TwoHandRecognizer, type TwoEvent } from './gestures/twoHand';
import type { Settings } from './store';
import type { ControlSlot, DeckView } from './ui/decks';

export const SLOT_FOR_COUNT: ControlSlot[] = [null, 'volume', 'filter', 'eq', 'echo', 'fx2'];

export interface HudIndicator {
  kind: 'tilt' | 'jog' | 'roll' | 'zoom' | 'fist';
  value: number;
  label: string;
}

export interface HudHand {
  side: Side;
  deck: DeckId;
  /** Screen pixels. */
  palm: [number, number];
  tip: [number, number];
  radius: number;
  dim: boolean;
  dimReason: string;
  label: string;
  slot: ControlSlot;
  /** Main value 0..1 for the arc (bipolar controls are mapped so 0.5 is center). */
  value: number | null;
  bipolar: boolean;
  /** Second arc (effect mix) 0..1. */
  value2: number | null;
  band: Band | null;
  clutched: boolean;
  /** Index pinch strength 0..1 (fills the ring). */
  pinch: number;
  /** Hold progress 0..1 of a gesture about to fire, and what it is. */
  hold: number;
  holdLabel: string;
  indicator: HudIndicator | null;
  dwell: { x: number; y: number; progress: number } | null;
}

export interface HudTwo {
  kind: 'crossfader' | 'filter' | 'filterHold' | 'panicHold';
  a: [number, number];
  b: [number, number];
  value: number;
  label: string;
}

export interface HudToast {
  text: string;
  side: Side | 'both';
  born: number;
}

export interface Hud {
  hands: HudHand[];
  two: HudTwo | null;
  toasts: HudToast[];
}

export interface MapperHost {
  actions: Actions;
  engine: AudioEngine;
  settings: Settings;
  views: Record<DeckId, DeckView>;
  toScreen(nx: number, ny: number): [number, number];
  /** Wave: closes the topmost panel, toast or tutorial step. Returns what it closed. */
  dismiss(): string;
  /** Every recognized event, for the tutorial and practice mode. */
  onEvent(side: Side | 'both', e: HandEvent | TwoEvent): void;
}

interface ClutchRef {
  roll: number;
  y: number;
  spread: number;
  value: number;
  value2: number;
  bandRoll: number;
  band: Band;
  bandY: number;
  bandValue: number;
}

interface DwellState {
  el: HTMLElement | null;
  since: number;
  done: boolean;
  cooldownUntil: number;
  progress: number;
}

const SLOT_NAMES: Record<Exclude<ControlSlot, null>, string> = { volume: 'Volume', filter: 'Filter', eq: 'EQ', echo: 'Echo', fx2: 'Reverb' };
const BAND_NAMES: Record<Band, string> = { low: 'Low', mid: 'Mid', high: 'High' };
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const fmtBeats = (b: number) => (b >= 1 ? String(b) : `1/${Math.round(1 / b)}`);

export class GestureMapper {
  readonly rec: Record<Side, Recognizer> = { left: new Recognizer(), right: new Recognizer() };
  readonly two = new TwoHandRecognizer();
  readonly slot: Record<DeckId, ControlSlot> = { A: 'filter', B: 'filter' };
  readonly band: Record<DeckId, Band> = { A: 'mid', B: 'mid' };
  readonly hud: Hud = { hands: [], two: null, toasts: [] };
  private clutch: Partial<Record<Side, ClutchRef>> = {};
  private rollRef: Partial<Record<Side, { y: number; idx: number }>> = {};
  private dwell: Record<Side, DwellState> = {
    left: { el: null, since: 0, done: false, cooldownUntil: 0, progress: 0 },
    right: { el: null, since: 0, done: false, cooldownUntil: 0, progress: 0 },
  };
  private xfadeRef = { x: 0, value: 0.5 };
  private lastT = 0;
  private suppressed = false;

  constructor(private h: MapperHost) {}

  deckFor(side: Side): DeckId {
    return (side === 'left') !== this.h.settings.swapHands ? 'A' : 'B';
  }

  private deck(side: Side): Deck {
    return this.h.engine.decks[this.deckFor(side)];
  }

  toast(text: string, side: Side | 'both') {
    if (!text) return;
    const now = performance.now();
    // Replace an existing toast for the same hand rather than stacking.
    this.hud.toasts = this.hud.toasts.filter((t) => t.side !== side);
    this.hud.toasts.push({ text, side, born: now });
  }

  // ---------- Per frame ----------

  update(feats: Partial<Record<Side, HandFeatures>>, twoF: TwoHandFeatures | null, tMs: number) {
    const t = tMs / 1000;
    const dt = this.lastT ? Math.min(0.1, t - this.lastT) : 1 / 30;
    this.lastT = t;
    const s = this.h.settings;

    // Two-hand gestures first: they take priority.
    const tw = this.two.update(feats.left, feats.right, twoF, t, s);
    this.suppressed = tw.suppress;
    for (const e of tw.events) this.onTwo(e);
    this.applyTwo(twoF);

    for (const side of ['left', 'right'] as Side[]) {
      const f = feats[side];
      const dw = this.dwell[side];
      const events = this.rec[side].update(f, t, s, { overTarget: !!dw.el, suppressed: tw.suppress });
      for (const e of events) this.onHand(side, e, f);
      if (f) this.applyContinuous(side, f, dt);
      this.updateDwell(side, f, t);
    }
    this.buildHud(feats, twoF);
  }

  // ---------- Discrete events ----------

  private onHand(side: Side, e: HandEvent, f?: HandFeatures) {
    this.h.onEvent(side, e);
    const a = this.h.actions;
    const id = this.deckFor(side);
    const d = this.deck(side);
    a.focus = id;
    switch (e.type) {
      case 'select': {
        const slot = SLOT_FOR_COUNT[e.count] ?? null;
        if (!slot) return;
        this.slot[id] = slot;
        this.h.views[id].activeSlot = slot;
        this.toast(this.slotName(slot), side);
        break;
      }
      case 'clutchStart': {
        if (!f) return;
        const slot = this.slot[id];
        const [value, value2] = this.readSlot(id, slot);
        this.clutch[side] = { roll: f.roll, y: f.palm.y, spread: f.spread, value, value2, bandRoll: f.roll, band: this.band[id], bandY: f.palm.y, bandValue: d.eq.values[this.band[id]] };
        if (slot === 'echo' && !d.echo.on) d.echo.setOn(true);
        if (slot === 'fx2') {
          const fx = d.fx2(this.h.settings.slot5);
          if (!fx.on) fx.setOn(true);
        }
        break;
      }
      case 'clutchEnd':
        delete this.clutch[side];
        break;
      case 'rollStart':
        if (!f) return;
        this.rollRef[side] = { y: f.palm.y, idx: 2 };
        this.toast(a.roll(id, ROLL_BEATS[2]), side);
        break;
      case 'rollEnd':
        delete this.rollRef[side];
        a.roll(id, null);
        break;
      case 'loop':
        this.toast(a.loop(id), side);
        break;
      case 'sync':
        this.toast(a.sync(id), side);
        break;
      case 'flip':
        this.toast(d.track ? (d.intendsToPlay ? 'Pause' : 'Play') : 'No track', side);
        a.play(id);
        break;
      case 'fist':
        this.toast(a.cue(id), side);
        break;
      case 'fistArmed':
        this.toast('Open hand to play from cue', side);
        break;
      case 'fistRelease':
        if (e.armed) this.toast(a.playFromCue(id), side);
        break;
      case 'thumbsUp':
        this.toast(a.nextHotCue(id), side);
        break;
      case 'thumbsDown':
        this.toast(a.resetFx(id), side);
        break;
      case 'tiltEnd':
        d.setNudge(0);
        break;
      case 'jogStart':
      case 'jogEnd':
        break;
      case 'swipe':
        if (e.dir === 'in') this.toast(a.jump(id, -1), side);
        else if (e.dir === 'out') this.toast(a.jump(id, 1), side);
        else if (d.loop) this.toast(a.resizeLoop(id, e.dir === 'up' ? 2 : 0.5), side);
        break;
      case 'wave': {
        const what = this.h.dismiss();
        if (what) this.toast(what, side);
        break;
      }
    }
  }

  private onTwo(e: TwoEvent) {
    this.h.onEvent('both', e);
    const a = this.h.actions;
    switch (e.type) {
      case 'crossfaderStart':
        this.xfadeRef = { x: this.two.startMidX, value: this.h.engine.crossfader };
        break;
      case 'filterEnd':
        this.h.engine.setMasterFilter(0, G.twoHand.filterRelease);
        break;
      case 'drop':
        this.toast(a.drop(), 'both');
        break;
      case 'clap':
        this.toast(a.tap(), 'both');
        break;
      case 'panic':
        this.toast(a.panic(), 'both');
        break;
    }
  }

  // ---------- Continuous controls ----------

  private applyTwo(two: TwoHandFeatures | null) {
    const tw = this.two;
    if (tw.mode === 'crossfader' && two) {
      const travel = G.twoHand.crossfaderTravel / sensitivityScale(this.h.settings.sensitivity);
      this.h.actions.crossfader(this.xfadeRef.value + (tw.midX - this.xfadeRef.x) / travel);
    } else if (tw.mode === 'filter') {
      this.h.engine.setMasterFilter(tw.filterAmount, 0.03);
    }
  }

  private applyContinuous(side: Side, f: HandFeatures, dt: number) {
    const r = this.rec[side];
    const id = this.deckFor(side);
    const d = this.deck(side);
    const a = this.h.actions;
    const sens = sensitivityScale(this.h.settings.sensitivity);
    if (r.phase !== 'clutched') return;
    switch (r.current) {
      case 'clutch': {
        const c = this.clutch[side];
        if (!c || !r.clutchLive) return;
        const K = G.knob;
        const dRoll = ((f.roll - c.roll) / K.degreesForFull) * sens;
        const dY = ((c.y - f.palm.y) / K.faderTravel) * sens;
        switch (this.slot[id]) {
          case 'volume':
            a.setVolume(id, clamp(c.value + dY));
            break;
          case 'filter':
            a.setFilter(id, clamp(c.value + dRoll * 2, -1, 1));
            break;
          case 'eq': {
            // Roll picks the band (three segments), vertical movement sets its gain.
            const off = f.roll - c.bandRoll;
            const hy = K.eqBandHysteresis;
            let band = c.band;
            const lowAt = -K.eqBandDeg;
            const highAt = K.eqBandDeg;
            if (band === 'mid') band = off < lowAt - hy / 2 ? 'low' : off > highAt + hy / 2 ? 'high' : 'mid';
            else if (band === 'low' && off > lowAt + hy / 2) band = off > highAt + hy / 2 ? 'high' : 'mid';
            else if (band === 'high' && off < highAt - hy / 2) band = off < lowAt - hy / 2 ? 'low' : 'mid';
            if (band !== c.band) {
              // Soft takeover on the new band: start from its current value.
              c.band = band;
              c.bandY = f.palm.y;
              c.bandValue = d.eq.values[band];
              this.band[id] = band;
              this.h.views[id].activeBand = band;
            }
            a.setEq(id, band, clamp(c.bandValue + ((c.bandY - f.palm.y) / K.faderTravel) * sens));
            break;
          }
          case 'echo':
            d.echo.setParam(clamp(c.value + dRoll));
            d.echo.setMix(clamp(c.value2 + (f.spread - c.spread) * 1.2));
            break;
          case 'fx2': {
            const fx = d.fx2(this.h.settings.slot5);
            fx.setParam(clamp(c.value + dRoll));
            fx.setMix(clamp(c.value2 + (f.spread - c.spread) * 1.2));
            break;
          }
        }
        break;
      }
      case 'roll': {
        const rr = this.rollRef[side];
        if (!rr) return;
        // Higher hand → shorter roll. One step per ~7% of the frame.
        const steps = Math.round(((rr.y - f.palm.y) / 0.07) * sens);
        const idx = clamp(2 - steps, 0, ROLL_BEATS.length - 1);
        if (idx !== rr.idx) {
          rr.idx = idx;
          this.toast(a.roll(id, ROLL_BEATS[idx]), side);
        }
        break;
      }
      case 'tilt':
        d.setNudge(r.tiltAmount);
        break;
      case 'circle':
        if (f.circle.delta) d.jog((f.circle.delta / 360) * G.circle.beatsPerRev, dt);
        break;
      case 'zoom': {
        const v = this.h.views[id];
        v.setZoom(v.zoom * Math.exp(-f.depthRate * dt * G.zoom.gain));
        break;
      }
    }
  }

  // ---------- Dwell click ----------

  private updateDwell(side: Side, f: HandFeatures | undefined, t: number) {
    const dw = this.dwell[side];
    const enabled = this.h.settings.enabled.dwell;
    const r = this.rec[side];
    const pointing = !!f && enabled && f.quality === 'good' && f.shape === 'point' && !this.suppressed && (r.phase === 'idle' || r.current === 'select' || r.current === 'zoom') && !f.circle.engaged;
    if (!pointing || !f) {
      dw.el = null;
      dw.progress = 0;
      return;
    }
    const [x, y] = this.h.toScreen(f.tipImg.x, f.tipImg.y);
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-dwell]') ?? null;
    const target = hit && !(hit as HTMLButtonElement).disabled && !hit.closest('[inert]') ? hit : null;
    if (target !== dw.el) {
      dw.el = target;
      dw.since = t;
      dw.done = false;
    }
    const still = f.tipSpeed < G.dwell.stillSpeed * sensitivityScale(this.h.settings.sensitivity);
    if (!target || dw.done || t < dw.cooldownUntil) {
      dw.progress = 0;
      if (!still) dw.since = t;
      return;
    }
    if (!still) {
      dw.since = t;
      dw.progress = 0;
      return;
    }
    dw.progress = Math.min(1, (t - dw.since) / (G.holds.dwell / 1000));
    if (dw.progress >= 1) {
      dw.done = true;
      dw.cooldownUntil = t + G.dwell.cooldownMs / 1000;
      dw.progress = 0;
      target.click();
      this.h.onEvent(side, { type: 'dwell' });
      const name = target.getAttribute('aria-label') || target.textContent?.trim() || 'Button';
      this.toast(name.split(',')[0].slice(0, 32), side);
    }
  }

  // ---------- HUD ----------

  private slotName(slot: ControlSlot): string {
    if (!slot) return '';
    if (slot === 'fx2') return this.h.settings.slot5 === 'reverb' ? 'Reverb' : 'Flanger';
    return SLOT_NAMES[slot];
  }

  /** Current value(s) of a control slot, normalized: [main, second]. */
  private readSlot(id: DeckId, slot: ControlSlot): [number, number] {
    const d = this.h.engine.decks[id];
    switch (slot) {
      case 'volume':
        return [d.volume, 0];
      case 'filter':
        return [d.filter.value, 0];
      case 'eq':
        return [d.eq.values[this.band[id]], 0];
      case 'echo':
        return [d.echo.param, d.echo.mix];
      case 'fx2': {
        const fx = d.fx2(this.h.settings.slot5);
        return [fx.param, fx.mix];
      }
      default:
        return [0, 0];
    }
  }

  private slotLabel(id: DeckId, slot: ControlSlot): { text: string; value: number | null; bipolar: boolean; value2: number | null } {
    const d = this.h.engine.decks[id];
    switch (slot) {
      case 'volume':
        return { text: `Volume ${Math.round(d.volume * 100)}%`, value: d.volume, bipolar: false, value2: null };
      case 'filter':
        return { text: `Filter · ${filterLabel(d.filter.value)}`, value: (d.filter.value + 1) / 2, bipolar: true, value2: null };
      case 'eq': {
        const b = this.band[id];
        const v = d.eq.values[b];
        return { text: `EQ · ${BAND_NAMES[b]} ${v < 0.02 ? 'kill' : `${v >= 0.5 ? '+' : ''}${Math.round((v - 0.5) * 200)}%`}`, value: v, bipolar: true, value2: null };
      }
      case 'echo':
        return { text: `Echo · ${beatLabel(d.echo.beats)} · ${Math.round(d.echo.mix * 100)}%${d.echo.on ? '' : ' (off)'}`, value: d.echo.param, bipolar: false, value2: d.echo.mix };
      case 'fx2': {
        const fx = d.fx2(this.h.settings.slot5);
        return { text: `${this.slotName('fx2')} · ${fx.paramLabel()} · ${Math.round(fx.mix * 100)}%${fx.on ? '' : ' (off)'}`, value: fx.param, bipolar: false, value2: fx.mix };
      }
      default:
        return { text: 'Show 1–5 fingers to pick a control', value: null, bipolar: false, value2: null };
    }
  }

  private holdLabel(r: Recognizer, id: DeckId): string {
    switch (r.current) {
      case 'fist':
        return 'Cue';
      case 'flip':
        return this.h.engine.decks[id].intendsToPlay ? 'Pause' : 'Play';
      case 'thumbsUp':
        return 'Hot cue';
      case 'thumbsDown':
        return 'Reset';
      case 'select':
        return this.slotName(SLOT_FOR_COUNT[r.pendingCount] ?? null);
      case 'loop':
        return 'Loop';
      case 'sync':
        return 'Sync';
      case 'roll':
        return 'Roll';
      default:
        return '';
    }
  }

  private buildHud(feats: Partial<Record<Side, HandFeatures>>, two: TwoHandFeatures | null) {
    const hands: HudHand[] = [];
    const ts = this.h.toScreen;
    const H = window.innerHeight;
    for (const side of ['left', 'right'] as Side[]) {
      const f = feats[side];
      if (!f) continue;
      const r = this.rec[side];
      const id = this.deckFor(side);
      const d = this.h.engine.decks[id];
      const palm = ts(f.palmImg.x, f.palmImg.y);
      const tip = ts(f.tipImg.x, f.tipImg.y);
      const slot = this.slot[id];
      const lab = this.slotLabel(id, slot);
      let indicator: HudIndicator | null = null;
      if (r.phase === 'clutched') {
        if (r.current === 'tilt') indicator = { kind: 'tilt', value: r.tiltAmount, label: `Nudge ${r.tiltAmount > 0 ? '+' : '−'}${Math.abs(r.tiltAmount * this.h.engine.nudgeAmount * 100).toFixed(1)}%` };
        else if (r.current === 'circle') indicator = { kind: 'jog', value: f.circle.angle, label: d.playing ? 'Jog · nudge' : 'Jog · scrub' };
        else if (r.current === 'roll') indicator = { kind: 'roll', value: 0, label: `Roll ${fmtBeats(d.rollBeats ?? 0.25)}` };
        else if (r.current === 'zoom') indicator = { kind: 'zoom', value: this.h.views[id].zoom, label: `Zoom ${this.h.views[id].zoom.toFixed(0)} s` };
        else if (r.current === 'fist' && r.fistArmed) indicator = { kind: 'fist', value: 1, label: 'Open to play' };
      }
      const dw = this.dwell[side];
      hands.push({
        side,
        deck: id,
        palm,
        tip,
        radius: Math.max(36, Math.min(110, f.size * H * 0.55)),
        dim: f.quality !== 'good' || !f.settled || this.suppressed,
        dimReason: f.quality === 'partial' ? 'Move into view' : f.quality === 'low' ? 'Hold steady' : '',
        label: `${id} · ${lab.text}`,
        slot,
        value: lab.value,
        bipolar: lab.bipolar,
        value2: lab.value2,
        band: slot === 'eq' ? this.band[id] : null,
        clutched: r.phase === 'clutched' && r.current === 'clutch' && r.clutchLive,
        pinch: f.pinch[0],
        hold: r.phase === 'selecting' ? r.holdProgress : 0,
        holdLabel: r.phase === 'selecting' ? this.holdLabel(r, id) : '',
        indicator,
        dwell: dw.el && dw.progress > 0 ? { x: tip[0], y: tip[1], progress: dw.progress } : null,
      });
    }
    this.hud.hands = hands;

    // Two-hand indicator: a line between the hands with a value.
    const tw = this.two;
    const L = feats.left;
    const R = feats.right;
    this.hud.two = null;
    if (L && R && two && tw.mode !== 'none' && tw.mode !== 'panicLatched') {
      const a = ts(L.palmImg.x, L.palmImg.y);
      const b = ts(R.palmImg.x, R.palmImg.y);
      const x = this.h.engine.crossfader;
      switch (tw.mode) {
        case 'crossfader':
          this.hud.two = { kind: 'crossfader', a, b, value: x, label: `Crossfader ${Math.abs(x - 0.5) < 0.02 ? 'center' : x < 0.5 ? `A ${Math.round((0.5 - x) * 200)}%` : `B ${Math.round((x - 0.5) * 200)}%`}` };
          break;
        case 'filter':
          this.hud.two = { kind: 'filter', a, b, value: tw.filterAmount, label: `Master filter ${Math.round(tw.filterAmount * 100)}%` };
          break;
        case 'filterHold':
          this.hud.two = { kind: 'filterHold', a, b, value: tw.holdProgress, label: 'Master filter' };
          break;
        case 'panicHold':
          this.hud.two = { kind: 'panicHold', a, b, value: tw.holdProgress, label: 'Stop both decks' };
          break;
      }
    }

    const now = performance.now();
    this.hud.toasts = this.hud.toasts.filter((t) => now - t.born < 1100);
  }

  /** Forget all gesture state (camera stopped, settings changed). */
  reset() {
    this.rec.left.abort();
    this.rec.right.abort();
    this.clutch = {};
    this.rollRef = {};
  }

  /** Whether the given side is in the middle of something (for the tutorial). */
  describe(side: Side): string {
    return this.rec[side].describe();
  }
}
