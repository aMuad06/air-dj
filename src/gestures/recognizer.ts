// Per-hand gesture recognizer: turns features into debounced discrete events
// and clean continuous controls.
//
// State machine (one per hand):
//   idle ──candidate appears──▶ selecting ──held long enough──▶ clutched ──pose ends──▶ releasing ──▶ idle
//                 ▲                 │ candidate changes: restart the hold
//                 └─────────────────┘ candidate disappears
// Discrete gestures fire once on entering "clutched" and then stay latched
// until the pose ends, so they can never repeat or chain by accident.
// Continuous gestures (knob clutch, roll, tilt, jog, zoom) report values
// every frame while clutched.
//
// Priority, highest first (only the first matching candidate is considered):
//   fist, back of hand → pinches (index, middle, ring, pinky) → thumbs up/down
//   → finger count → tilt → circle → zoom → swipe → wave
import { GESTURES as G, sensitivityScale, type GestureId, type HoldId } from './config';
import type { HandFeatures } from './features';

export type Phase = 'idle' | 'selecting' | 'clutched' | 'releasing';

export type Candidate =
  | 'fist'
  | 'flip'
  | 'clutch'
  | 'roll'
  | 'loop'
  | 'sync'
  | 'thumbsUp'
  | 'thumbsDown'
  | 'select'
  | 'tilt'
  | 'circle'
  | 'zoom';

export type HandEvent =
  | { type: 'select'; count: number }
  | { type: 'clutchStart' }
  | { type: 'clutchEnd' }
  | { type: 'rollStart' }
  | { type: 'rollEnd' }
  | { type: 'loop' }
  | { type: 'sync' }
  | { type: 'flip' }
  | { type: 'fist' }
  | { type: 'fistArmed' }
  | { type: 'fistRelease'; armed: boolean }
  | { type: 'thumbsUp' }
  | { type: 'thumbsDown' }
  | { type: 'tiltEnd' }
  | { type: 'jogStart' }
  | { type: 'jogEnd' }
  | { type: 'swipe'; dir: 'in' | 'out' | 'up' | 'down' }
  | { type: 'wave' }
  /** Emitted by the mapper (not the recognizer) when a dwell click lands. */
  | { type: 'dwell' };

export interface RecognizerSettings {
  sensitivity: number;
  holds: Record<HoldId, number>;
  enabled: Record<GestureId, boolean>;
}

/** Context the recognizer can't know by itself. */
export interface RecognizerContext {
  /** The index fingertip is over a dwell-clickable element (suppresses count select while pointing). */
  overTarget: boolean;
  /** A two-hand gesture is active: single-hand gestures pause. */
  suppressed: boolean;
}

const RELEASE_MS = 120;

export class Recognizer {
  phase: Phase = 'idle';
  /** The gesture being selected or held. */
  current: Candidate | null = null;
  /** 0..1 progress of the current hold (for the HUD). */
  holdProgress = 0;
  /** Finger count being selected (for the HUD). */
  pendingCount = 0;
  /** True while a clutch is past its arming delay and may change values. */
  clutchLive = false;
  /** Fist held past the arm time: opening the hand plays from cue. */
  fistArmed = false;
  /** Tempo nudge amount -1..1 while tilting. */
  tiltAmount = 0;
  /** Last features seen (for the HUD and readouts). */
  last: HandFeatures | null = null;

  private since = 0;
  private releaseAt = 0;
  private selectBaseline: number | null = 5;
  private countSince = 0;
  private lastCount = -1;
  private zoomQuietSince = 0;

  /** Processes one frame. Returns the events that fired. */
  update(h: HandFeatures | undefined, t: number, s: RecognizerSettings, ctx: RecognizerContext): HandEvent[] {
    const ev: HandEvent[] = [];
    this.last = h ?? null;
    const usable = !!h && h.quality === 'good' && h.settled;

    if (!usable || ctx.suppressed) {
      this.abort(ev);
      if (!h) this.selectBaseline = 5;
      this.holdProgress = 0;
      return ev;
    }

    // One-frame motion events are only meaningful from idle with an open palm.
    const idleish = this.phase === 'idle' || (this.phase === 'selecting' && this.current === 'select');
    if (h.wave && s.enabled.wave && idleish) ev.push({ type: 'wave' });
    if (h.swipe && s.enabled.swipe && idleish && h.shape === 'open') ev.push({ type: 'swipe', dir: h.swipe });

    // Track count stability for the select baseline (see candidateFor).
    if (h.count !== this.lastCount) {
      this.lastCount = h.count;
      this.countSince = t;
    }
    if (this.selectBaseline !== null && h.count !== this.selectBaseline && t - this.countSince > 0.08 && h.pinchFinger < 0) this.selectBaseline = null;

    const cand = this.candidateFor(h, s, ctx, t);

    if (this.phase === 'releasing' && t >= this.releaseAt) this.phase = 'idle';
    switch (this.phase) {
      case 'idle':
        if (cand) this.begin(cand, t);
        break;
      case 'selecting':
        if (cand !== this.current) {
          if (cand) this.begin(cand, t);
          else this.toIdle();
        }
        break;
      case 'clutched':
        if (!this.stillHolding(h, s)) this.release(ev, t, h);
        break;
    }

    if (this.phase === 'selecting' && this.current) {
      const hold = this.holdFor(this.current, s);
      this.holdProgress = Math.min(1, (t - this.since) / (hold / 1000));
      if (this.current === 'select') this.pendingCount = h.count;
      if (this.holdProgress >= 1) this.fire(ev, h, t);
    } else if (this.phase !== 'clutched') this.holdProgress = 0;

    // Continuous updates while clutched.
    if (this.phase === 'clutched') {
      switch (this.current) {
        case 'clutch':
          if (!this.clutchLive && t - this.since >= G.pinch.armMs / 1000) {
            this.clutchLive = true;
            ev.push({ type: 'clutchStart' });
          }
          break;
        case 'fist':
          if (!this.fistArmed && t - this.since >= G.holds.fistArm / 1000) {
            this.fistArmed = true;
            ev.push({ type: 'fistArmed' });
          }
          break;
        case 'tilt':
          this.tiltAmount = this.tiltValue(h, s);
          break;
      }
    }
    return ev;
  }

  // ---------- Candidates ----------

  private candidateFor(h: HandFeatures, s: RecognizerSettings, ctx: RecognizerContext, t: number): Candidate | null {
    const on = s.enabled;
    const sens = sensitivityScale(s.sensitivity);
    if (h.shape === 'fist' && on.fist) return 'fist';
    if (h.orientation === 'back' && on.flip && h.pinchFinger < 0) return 'flip';
    switch (h.pinchFinger) {
      case 0:
        if (on.knob) return 'clutch';
        break;
      case 1:
        if (on.roll) return 'roll';
        break;
      case 2:
        if (on.loop) return 'loop';
        break;
      case 3:
        if (on.sync) return 'sync';
        break;
    }
    if (h.pinchFinger >= 0) return null;
    if (h.shape === 'thumbsUp' && on.thumbsUp) return 'thumbsUp';
    if (h.shape === 'thumbsDown' && on.thumbsDown) return 'thumbsDown';
    // Finger count: palm to camera, hand still, and the count must differ from the
    // "baseline" (the relaxed open hand on entry or after a pinch), so an open palm
    // stays idle until the user deliberately shows a count.
    if (
      on.select &&
      h.orientation === 'palm' &&
      h.count >= 1 &&
      (h.shape !== 'point' || !ctx.overTarget) &&
      h.speed < G.motion.stillSpeed * sens &&
      (this.selectBaseline === null || h.count !== this.selectBaseline) &&
      !(this.phase === 'clutched' && this.current === 'select')
    ) {
      // Thumb-only is a thumbs gesture, not "one".
      if (!(h.count === 1 && h.extended[0])) return 'select';
    }
    if (on.tilt && h.shape === 'open' && h.orientation === 'palm' && Math.abs(h.tilt) > G.tilt.start / sens) return 'tilt';
    if (on.circle && h.shape === 'point' && h.circle.engaged) return 'circle';
    if (on.zoom && h.shape === 'point' && !ctx.overTarget) {
      if (Math.abs(h.depthRate) > G.zoom.rate / sens) {
        this.zoomQuietSince = t;
        return 'zoom';
      }
      if (this.current === 'zoom' && t - this.zoomQuietSince < 0.2) return 'zoom';
    }
    return null;
  }

  /** Whether the pose that started a clutched gesture is still held (exit thresholds apply). */
  private stillHolding(h: HandFeatures, s: RecognizerSettings): boolean {
    switch (this.current) {
      case 'fist':
        return h.shape === 'fist';
      case 'flip':
        return h.orientation === 'back';
      case 'clutch':
        return h.pinchFinger === 0;
      case 'roll':
        return h.pinchFinger === 1;
      case 'loop':
        return h.pinchFinger === 2;
      case 'sync':
        return h.pinchFinger === 3;
      case 'thumbsUp':
        return h.shape === 'thumbsUp';
      case 'thumbsDown':
        return h.shape === 'thumbsDown';
      case 'select':
        return h.count === this.pendingCount && h.pinchFinger < 0;
      case 'tilt':
        return h.pinchFinger < 0 && h.shape !== 'fist' && Math.abs(h.tilt) > G.tilt.exit / sensitivityScale(s.sensitivity);
      case 'circle':
        return h.shape === 'point' && h.circle.engaged;
      case 'zoom':
        return h.shape === 'point';
      default:
        return false;
    }
  }

  private holdFor(c: Candidate, s: RecognizerSettings): number {
    switch (c) {
      case 'fist':
        return s.holds.fist;
      case 'flip':
        return s.holds.flip;
      case 'thumbsUp':
      case 'thumbsDown':
        return s.holds.thumbs;
      case 'select':
        return s.holds.count;
      case 'clutch':
        return 0;
      case 'roll':
      case 'loop':
      case 'sync':
        return G.holds.pinchTap;
      case 'tilt':
        return 80;
      default:
        return 0;
    }
  }

  private tiltValue(h: HandFeatures, s: RecognizerSettings): number {
    const sens = sensitivityScale(s.sensitivity);
    const start = G.tilt.start / sens;
    const full = G.tilt.full / sens;
    const a = Math.min(1, Math.max(0, (Math.abs(h.tilt) - start) / Math.max(1, full - start)));
    return Math.sign(h.tilt) * a;
  }

  // ---------- Transitions ----------

  private begin(c: Candidate, t: number) {
    this.phase = 'selecting';
    this.current = c;
    this.since = t;
    this.holdProgress = 0;
  }

  private fire(ev: HandEvent[], h: HandFeatures, t: number) {
    const c = this.current!;
    this.phase = 'clutched';
    this.since = t;
    this.holdProgress = 1;
    switch (c) {
      case 'select':
        this.pendingCount = h.count;
        this.selectBaseline = h.count;
        ev.push({ type: 'select', count: h.count });
        break;
      case 'clutch':
        this.clutchLive = false;
        break;
      case 'roll':
        ev.push({ type: 'rollStart' });
        break;
      case 'circle':
        ev.push({ type: 'jogStart' });
        break;
      case 'tilt':
      case 'zoom':
        break;
      default:
        ev.push({ type: c } as HandEvent);
    }
  }

  private release(ev: HandEvent[], t: number, h?: HandFeatures) {
    const c = this.current;
    switch (c) {
      case 'clutch':
        if (this.clutchLive) ev.push({ type: 'clutchEnd' });
        this.clutchLive = false;
        break;
      case 'roll':
        ev.push({ type: 'rollEnd' });
        break;
      case 'fist':
        ev.push({ type: 'fistRelease', armed: this.fistArmed && !!h && h.shape !== 'fist' && h.count >= 3 });
        this.fistArmed = false;
        break;
      case 'tilt':
        this.tiltAmount = 0;
        ev.push({ type: 'tiltEnd' });
        break;
      case 'circle':
        ev.push({ type: 'jogEnd' });
        break;
    }
    // After any pinch or pose, the relaxed open hand must not count as "five".
    if (c !== 'select' && h) this.selectBaseline = h.count;
    this.phase = 'releasing';
    this.releaseAt = t + RELEASE_MS / 1000;
    this.current = null;
    this.holdProgress = 0;
  }

  private toIdle() {
    this.phase = 'idle';
    this.current = null;
    this.holdProgress = 0;
  }

  /** Ends whatever is going on (hand lost, low confidence, or a two-hand gesture took over). */
  abort(ev: HandEvent[] = []) {
    if (this.phase === 'clutched') {
      const c = this.current;
      if (c === 'clutch' && this.clutchLive) ev.push({ type: 'clutchEnd' });
      if (c === 'roll') ev.push({ type: 'rollEnd' });
      if (c === 'tilt') ev.push({ type: 'tiltEnd' });
      if (c === 'circle') ev.push({ type: 'jogEnd' });
      if (c === 'fist') ev.push({ type: 'fistRelease', armed: false });
    }
    this.clutchLive = false;
    this.fistArmed = false;
    this.tiltAmount = 0;
    this.toIdle();
    return ev;
  }

  /** Short label of what the hand is doing, for readouts. */
  describe(): string {
    if (!this.current) return this.phase === 'releasing' ? 'releasing' : 'idle';
    const p = this.phase === 'selecting' ? ` ${Math.round(this.holdProgress * 100)}%` : '';
    return `${this.current}${this.current === 'select' ? ` ${this.pendingCount}` : ''}${p}`;
  }
}
