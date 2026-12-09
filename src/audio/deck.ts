// One deck: its audio graph and its transport.
//
// Graph:
//   main source ─┐
//   roll source ─┴→ input → [key lock] → trim → EQ → DJ filter → echo → reverb → flanger → volume → crossfade → master bus
//
// Transport. Position is never read back from the audio thread; it is computed
// from "anchors": (audio time, track position, moving?) records. Every change
// that affects position (start, stop, seek, rate change, loop change) inserts
// an anchor, possibly in the future when an action is quantized to a beat.
// position(t) takes the latest anchor at or before t and extrapolates with the
// current playback rate, wrapping inside the active loop exactly the way an
// AudioBufferSourceNode does. This keeps the display, the beat-phase meter and
// quantized scheduling consistent with what is actually heard.
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import type { Waveform } from './analysis.worker';
import { DJFilter, Echo, EQ3, Flanger, glide, Reverb, ROLL_BEATS, type Band, type Effect } from './effects';

export type DeckId = 'A' | 'B';

export interface Track {
  title: string;
  artist: string;
  buffer: AudioBuffer;
  duration: number;
  bpm: number;
  /** A downbeat time in seconds, reduced into the first bar. */
  anchor: number;
  detectedBpm: number;
  detectedAnchor: number;
  waveform: Waveform;
  gain: number;
  confidence: number;
}

export interface DeckHost {
  readonly ctx: AudioContext;
  readonly quantize: boolean;
  /** Tempo fader range, e.g. 0.08 for ±8%. */
  readonly tempoRange: number;
  readonly keyLockAvailable: boolean;
  /** Peak temporary bend for the tempo nudge, as a fraction (0.04 = 4%). */
  readonly nudgeAmount: number;
  other(id: DeckId): Deck;
}

interface Anchor {
  time: number;
  pos: number;
  moving: boolean;
}

interface Voice {
  s: AudioBufferSourceNode;
  env: GainNode;
}

export interface Loop {
  start: number;
  end: number;
  beats: number;
}

const FADE = 0.006; // click-free source crossfade, seconds
const LEAD = 0.012; // minimum scheduling lead, seconds
export const LOOP_SIZES = [1, 2, 4, 8, 16];
const LOOP_MIN = 1 / 8;
const LOOP_MAX = 32;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const frac = (x: number) => x - Math.floor(x);
/** Wraps a beat-phase difference into [-0.5, 0.5). */
const wrapPhase = (d: number) => d - Math.round(d);

export class Deck {
  readonly ctx: AudioContext;
  track: Track | null = null;

  // ---- graph ----
  private mainGain: GainNode;
  private rollGain: GainNode;
  private input: GainNode;
  private trim: GainNode;
  readonly eq: EQ3;
  readonly filter: DJFilter;
  readonly echo: Echo;
  readonly reverb: Reverb;
  readonly flanger: Flanger;
  private volumeNode: GainNode;
  readonly xfade: GainNode;
  private keyNode: SoundTouchNode | null = null;
  keyLock = false;

  // ---- transport ----
  private anchors: Anchor[] = [{ time: 0, pos: 0, moving: false }];
  /** Every main source that may still sound, including ones scheduled to start later. */
  private live = new Set<Voice>();
  /** The source that represents the current transport. */
  private current: Voice | null = null;
  private roll: { src: AudioBufferSourceNode; env: GainNode; beats: number } | null = null;
  loop: Loop | null = null;
  /** Loop size in beats; also the beat-jump distance. */
  loopBeats = 4;
  cuePoint = 0;
  hotCues: (number | null)[] = [null, null, null, null];

  // ---- tempo ----
  /** Tempo fader, -1..1 across the tempo range. */
  pitch = 0;
  private nudge = 0;
  private nudgeTarget = 0;
  private jogBend = 0;
  private jogUntil = 0;
  private scrubDir = 0;
  private lastGrain = 0;
  private appliedRate = 1;

  volume = 0.85;
  /** Called when something the UI shows changes outside a direct user action. */
  onChange: () => void = () => {};

  constructor(
    readonly id: DeckId,
    private host: DeckHost,
    destination: AudioNode,
  ) {
    const ctx = (this.ctx = host.ctx);
    this.mainGain = ctx.createGain();
    this.rollGain = ctx.createGain();
    this.rollGain.gain.value = 0;
    this.input = ctx.createGain();
    this.trim = ctx.createGain();
    this.eq = new EQ3(ctx);
    this.filter = new DJFilter(ctx);
    this.echo = new Echo(ctx);
    this.reverb = new Reverb(ctx);
    this.flanger = new Flanger(ctx);
    this.volumeNode = ctx.createGain();
    this.volumeNode.gain.value = this.volumeGain(this.volume);
    this.xfade = ctx.createGain();

    this.mainGain.connect(this.input);
    this.rollGain.connect(this.input);
    this.input.connect(this.trim);
    this.trim.connect(this.eq.input);
    this.eq.output.connect(this.filter.input);
    this.filter.output.connect(this.echo.input);
    this.echo.output.connect(this.reverb.input);
    this.reverb.output.connect(this.flanger.input);
    this.flanger.output.connect(this.volumeNode);
    this.volumeNode.connect(this.xfade).connect(destination);
  }

  // ---------- Loading ----------

  load(track: Track) {
    this.stopNow();
    this.stopRoll();
    this.track = track;
    this.loop = null;
    this.loopBeats = 4;
    this.hotCues = [null, null, null, null];
    this.nudge = this.nudgeTarget = this.jogBend = 0;
    glide(this.trim.gain, track.gain, this.ctx, 0.02);
    // Cue on the first beat of the grid.
    this.cuePoint = this.firstBeat();
    this.anchors = [{ time: this.ctx.currentTime, pos: this.cuePoint, moving: false }];
    this.applyBeat();
    this.onChange();
  }

  /** Changes the beat grid (from the settings panel). */
  setGrid(bpm: number, anchor: number) {
    const t = this.track;
    if (!t) return;
    const pos = this.position();
    t.bpm = clamp(bpm, 40, 250);
    const bar = (4 * 60) / t.bpm;
    t.anchor = ((anchor % bar) + bar) % bar;
    this.reanchor(pos);
    this.applyRate();
    this.applyBeat();
    this.onChange();
  }

  private firstBeat(): number {
    const t = this.track;
    if (!t) return 0;
    const spb = 60 / t.bpm;
    return frac(t.anchor / spb) * spb;
  }

  // ---------- Tempo ----------

  get bpm(): number {
    return this.track?.bpm ?? 0;
  }

  /** Rate from the tempo fader alone. */
  get baseRate(): number {
    return 1 + this.pitch * this.host.tempoRange;
  }

  /** Current playback rate, including temporary nudges and jog bends. */
  get rate(): number {
    return this.baseRate * (1 + this.nudge + this.jogBend);
  }

  /** Tempo the audience hears, without temporary bends. */
  get effectiveBpm(): number {
    return this.bpm * this.baseRate;
  }

  get spb(): number {
    return 60 / (this.bpm || 120);
  }

  setPitch(p: number) {
    this.pitch = clamp(p, -1, 1);
    this.applyRate();
    this.applyBeat();
  }

  /** Re-derives the fader position after the tempo range changes, keeping the tempo where possible. */
  rangeChanged(oldRange: number) {
    const rate = 1 + this.pitch * oldRange;
    this.pitch = clamp((rate - 1) / this.host.tempoRange, -1, 1);
    this.applyRate();
    this.applyBeat();
  }

  /** Temporary tempo bend for the tilt gesture: -1..1 of the nudge amount. Glides back when set to 0. */
  setNudge(amount: number) {
    this.nudgeTarget = clamp(amount, -1, 1) * this.host.nudgeAmount;
  }

  get nudging(): number {
    return this.nudge / (this.host.nudgeAmount || 1);
  }

  private applyRate() {
    const rate = this.rate;
    if (Math.abs(rate - this.appliedRate) < 1e-6) return;
    const now = this.ctx.currentTime;
    this.mark(now);
    this.appliedRate = rate;
    for (const v of this.live) v.s.playbackRate.setValueAtTime(rate, now);
    this.roll?.src.playbackRate.setValueAtTime(rate, now);
    this.keyNode?.playbackRate.setValueAtTime(rate, now);
  }

  /** Tells the effects the current beat length, so they stay in time. */
  private applyBeat() {
    const spb = this.spb / this.baseRate;
    for (const fx of [this.echo, this.reverb, this.flanger]) fx.setBeat(spb);
  }

  // ---------- Key lock ----------

  setKeyLock(on: boolean) {
    on = on && this.host.keyLockAvailable;
    if (on === this.keyLock) return;
    this.keyLock = on;
    this.input.disconnect();
    if (on) {
      try {
        this.keyNode ??= new SoundTouchNode({ context: this.ctx });
        this.keyNode.playbackRate.value = this.rate;
        this.keyNode.pitch.value = 1;
        this.keyNode.disconnect();
        this.input.connect(this.keyNode).connect(this.trim);
      } catch {
        this.keyLock = false;
        this.input.connect(this.trim);
      }
    } else {
      this.input.connect(this.trim);
    }
  }

  /** Extra delay the key-lock processor adds, in seconds of audio time. */
  get outputDelay(): number {
    if (!this.keyLock || !this.keyNode) return 0;
    const m = this.keyNode.metrics;
    return m ? m.framesBuffered / this.ctx.sampleRate : 0.05;
  }

  // ---------- Position ----------

  private anchorAt(t: number): Anchor {
    let a = this.anchors[0];
    for (const x of this.anchors) {
      if (x.time <= t) a = x;
      else break;
    }
    return a;
  }

  /** Track position in seconds at audio time `t` (default now). */
  position(t = this.ctx.currentTime): number {
    const a = this.anchorAt(t);
    if (!a.moving) return a.pos;
    let p = a.pos + Math.max(0, t - a.time) * this.rate;
    const l = this.loop;
    if (l && p >= l.end) p = l.start + ((p - l.start) % (l.end - l.start));
    return p;
  }

  /** Position the listener hears now, accounting for key-lock latency. */
  audiblePosition(t = this.ctx.currentTime): number {
    return this.position(t - this.outputDelay);
  }

  /** True when the deck is (or is scheduled to be, right now) moving. */
  get playing(): boolean {
    return this.anchorAt(this.ctx.currentTime).moving;
  }

  /** The transport the user asked for: the last anchor's state, even if it is scheduled on a beat. */
  get intendsToPlay(): boolean {
    return this.anchors[this.anchors.length - 1].moving;
  }

  /** True while a start or stop is waiting for its beat. */
  get pending(): boolean {
    return this.playing !== this.intendsToPlay;
  }

  /** Records the current state at `t` without touching anchors scheduled later (rate and loop changes). */
  private mark(t = this.ctx.currentTime) {
    const a = { time: t, pos: this.position(t), moving: this.anchorAt(t).moving };
    const i = this.anchors.findIndex((x) => x.time > t);
    if (i < 0) this.anchors.push(a);
    else this.anchors.splice(i, 0, a);
  }

  /** Inserts an anchor at `t`, dropping any anchors scheduled after it. */
  private reanchor(pos: number, t = this.ctx.currentTime, moving = this.anchorAt(t).moving) {
    const keep = this.anchors.filter((a) => a.time < t);
    keep.push({ time: t, pos, moving });
    this.anchors = keep;
  }

  /** Beat number (fractional) at a track position. Beat 0 is a downbeat. */
  beatAt(pos: number): number {
    const t = this.track;
    if (!t) return 0;
    return (pos - t.anchor) / (60 / t.bpm);
  }

  posOfBeat(beat: number): number {
    const t = this.track;
    if (!t) return 0;
    return t.anchor + beat * (60 / t.bpm);
  }

  nearestBeatPos(pos: number): number {
    return this.posOfBeat(Math.round(this.beatAt(pos)));
  }

  /** Audio time of the next grid line (every `division` beats) at least LEAD from now. */
  nextBeatTime(division = 1, from = this.ctx.currentTime + LEAD): number {
    if (!this.track || !this.playing) return from;
    const pos = this.position(from);
    const b = this.beatAt(pos) / division;
    const next = Math.ceil(b + 1e-4);
    return from + ((next - b) * division * this.spb) / this.rate;
  }

  /** When a quantized action on this deck should happen. */
  private actionTime(division = 1): number {
    const now = this.ctx.currentTime + LEAD;
    return this.host.quantize && this.playing ? this.nextBeatTime(division, now) : now;
  }

  // ---------- Sources ----------

  private startSource(when: number, offset: number) {
    const t = this.track;
    this.fadeOutAll(when);
    if (!t || offset >= t.duration) return;
    const s = this.ctx.createBufferSource();
    s.buffer = t.buffer;
    s.playbackRate.value = this.rate;
    this.applyLoopTo(s);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(1, when + FADE);
    s.connect(env).connect(this.mainGain);
    s.start(when, Math.max(0, offset));
    const v: Voice = { s, env };
    this.live.add(v);
    this.current = v;
    s.onended = () => {
      this.live.delete(v);
      env.disconnect();
      if (this.current !== v) return;
      // Reached the end of the track.
      this.current = null;
      this.reanchor(t.duration, this.ctx.currentTime, false);
      this.onChange();
    };
  }

  /** Fades out every live main source at `when` (sources not yet started simply never play). */
  private fadeOutAll(when: number) {
    for (const v of this.live) {
      v.env.gain.cancelScheduledValues(when);
      v.env.gain.setValueAtTime(v === this.current ? 1 : v.env.gain.value, when);
      v.env.gain.linearRampToValueAtTime(0, when + FADE);
      try {
        v.s.stop(when + FADE + 0.005);
      } catch {
        /* already stopped */
      }
    }
    this.current = null;
  }

  private applyLoopTo(s: AudioBufferSourceNode) {
    const l = this.loop;
    if (l) {
      s.loopStart = l.start;
      s.loopEnd = l.end;
      s.loop = true;
    } else {
      s.loop = false;
    }
  }

  // ---------- Transport ----------

  togglePlay() {
    if (this.intendsToPlay) this.pause();
    else this.play();
  }

  /** Starts playback. With quantize on and the other deck playing, starts on the other deck's next beat. */
  play(at?: number) {
    if (!this.track || this.intendsToPlay) return;
    const now = this.ctx.currentTime + LEAD;
    // A stop is still waiting for its beat: cancel it and keep going seamlessly.
    if (this.playing) {
      const pos = this.position(now);
      this.reanchor(pos, now, true);
      this.startSource(now, pos);
      this.onChange();
      return;
    }
    const other = this.host.other(this.id);
    let when = at ?? now;
    if (at === undefined && this.host.quantize && other.playing && other.track) when = other.nextBeatTime(1, now);
    const pos = this.position();
    if (pos >= this.track.duration - 0.05) return;
    this.reanchor(pos, when, true);
    this.startSource(when, pos);
    this.onChange();
  }

  /** Stops playback on this deck's next beat (or at once with quantize off). */
  pause() {
    if (!this.intendsToPlay) return;
    // If a start is still waiting for its beat, cancel it outright.
    if (!this.playing) {
      this.stopNow();
      return;
    }
    const when = this.actionTime();
    this.reanchor(this.position(when), when, false);
    this.fadeOutAll(when);
    this.onChange();
  }

  /** Stops at once, keeping the position. */
  stopNow() {
    const now = this.ctx.currentTime;
    const pos = this.position(now);
    this.fadeOutAll(now);
    this.anchors = [{ time: now, pos, moving: false }];
    this.onChange();
  }

  /** Moves the playhead. Quantized seeks pass a future `when`. */
  seek(pos: number, when = this.ctx.currentTime + LEAD, keepLoop = false) {
    const t = this.track;
    if (!t) return;
    pos = clamp(pos, 0, t.duration - 0.01);
    if (this.loop && !keepLoop && (pos < this.loop.start - 1e-3 || pos >= this.loop.end)) this.loop = null;
    const moving = this.anchorAt(when).moving && this.intendsToPlay;
    this.reanchor(pos, when, moving);
    if (moving) this.startSource(when, pos);
    else this.fadeOutAll(when);
    this.onChange();
  }

  /** CDJ-style cue: while playing, return to the cue point and stop; while stopped, set the cue here. */
  cue() {
    if (!this.track) return;
    if (this.intendsToPlay) {
      this.stopNow();
      this.seek(this.cuePoint);
      return;
    }
    const pos = this.position();
    if (Math.abs(pos - this.cuePoint) < 0.01) return;
    this.cuePoint = this.host.quantize ? Math.max(0, this.nearestBeatPos(pos)) : pos;
    this.seek(this.cuePoint);
  }

  /** Starts playing from the cue point (the end of a fist-hold). */
  playFromCue() {
    if (!this.track) return;
    if (this.intendsToPlay) this.stopNow();
    this.anchors = [{ time: this.ctx.currentTime, pos: this.cuePoint, moving: false }];
    this.play();
  }

  // ---------- Hot cues ----------

  private snapped(pos: number) {
    return this.host.quantize ? Math.max(0, this.nearestBeatPos(pos)) : pos;
  }

  setHotCue(i: number) {
    if (!this.track) return;
    this.hotCues[i] = this.snapped(this.audiblePosition());
    this.onChange();
  }

  /** Sets the first empty hot cue at the current beat. Returns its index, or -1 if all four are set. */
  setNextHotCue(): number {
    const i = this.hotCues.findIndex((c) => c === null);
    if (i >= 0) this.setHotCue(i);
    return i;
  }

  clearHotCue(i: number) {
    this.hotCues[i] = null;
    this.onChange();
  }

  /** Jumps to a hot cue on the next beat, or sets it if empty. Returns 'set' or 'jump'. */
  hotCue(i: number): 'set' | 'jump' | null {
    if (!this.track) return null;
    const c = this.hotCues[i];
    if (c === null) {
      this.setHotCue(i);
      return 'set';
    }
    this.seek(c, this.actionTime());
    return 'jump';
  }

  // ---------- Loops ----------

  toggleLoop() {
    if (this.loop) this.exitLoop();
    else this.setLoop(this.loopBeats);
  }

  /** Sets a loop of `beats` starting on the nearest beat. */
  setLoop(beats = this.loopBeats) {
    const t = this.track;
    if (!t) return;
    this.loopBeats = clamp(beats, LOOP_MIN, LOOP_MAX);
    const now = this.ctx.currentTime;
    const pos = this.position(now);
    const start = Math.max(0, this.host.quantize ? this.nearestBeatPos(pos) : pos);
    const end = Math.min(t.duration, start + this.loopBeats * this.spb);
    this.mark(now);
    this.loop = { start, end, beats: this.loopBeats };
    for (const v of this.live) this.applyLoopTo(v.s);
    this.onChange();
  }

  exitLoop() {
    if (!this.loop) return;
    this.mark(this.ctx.currentTime);
    this.loop = null;
    for (const v of this.live) v.s.loop = false;
    this.onChange();
  }

  /** Halves (0.5) or doubles (2) the loop, or the loop size when no loop is active. */
  resizeLoop(factor: number) {
    const beats = clamp(this.loopBeats * factor, LOOP_MIN, LOOP_MAX);
    this.loopBeats = beats;
    const l = this.loop;
    const t = this.track;
    if (l && t) {
      this.mark(this.ctx.currentTime);
      l.beats = beats;
      l.end = Math.min(t.duration, l.start + beats * this.spb);
      // position() now wraps inside the new loop the same way the audio thread will.
      for (const v of this.live) this.applyLoopTo(v.s);
    }
    this.onChange();
  }

  /** Beat jump by the loop size. A running loop moves with it. */
  beatJump(dir: 1 | -1) {
    const t = this.track;
    if (!t) return;
    const delta = dir * this.loopBeats * this.spb;
    const when = this.ctx.currentTime + LEAD;
    const target = this.position(when) + delta;
    if (target < 0 || target >= t.duration - 0.05) return;
    if (this.loop) {
      this.loop = { ...this.loop, start: this.loop.start + delta, end: this.loop.end + delta };
    }
    this.seek(target, when, true);
  }

  // ---------- Loop roll ----------

  /** Starts (or retunes) a loop roll of `beats`. The track keeps running underneath. */
  startRoll(beats: number) {
    const t = this.track;
    if (!t || !this.playing) return;
    if (this.roll && Math.abs(this.roll.beats - beats) < 1e-6) return;
    const when = this.ctx.currentTime + LEAD;
    const pos = this.position(when);
    const len = beats * this.spb;
    // The slice starts on the roll-length grid at or before the playhead,
    // so the roll begins seamlessly and repeats in time.
    const gridStart = this.host.quantize ? this.posOfBeat(Math.floor(this.beatAt(pos) / beats + 1e-6) * beats) : pos;
    const start = Math.max(0, gridStart);
    const s = this.ctx.createBufferSource();
    s.buffer = t.buffer;
    s.playbackRate.value = this.rate;
    s.loop = true;
    s.loopStart = start;
    s.loopEnd = Math.min(t.duration, start + len);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(1, when + FADE);
    s.connect(env).connect(this.rollGain);
    const offset = this.roll ? start + (((pos - start) % len) + len) % len : clamp(pos, start, start + len - 0.001);
    s.start(when, offset);
    if (this.roll) this.endRollSource(when);
    this.roll = { src: s, env, beats };
    this.rollGain.gain.setValueAtTime(1, when);
    this.mainGain.gain.setValueAtTime(this.mainGain.gain.value, when);
    this.mainGain.gain.linearRampToValueAtTime(0, when + FADE);
    this.onChange();
  }

  stopRoll() {
    if (!this.roll) return;
    const when = this.ctx.currentTime + LEAD;
    this.endRollSource(when);
    this.roll = null;
    this.mainGain.gain.cancelScheduledValues(when);
    this.mainGain.gain.setValueAtTime(0, when);
    this.mainGain.gain.linearRampToValueAtTime(1, when + FADE);
    this.onChange();
  }

  private endRollSource(when: number) {
    const r = this.roll;
    if (!r) return;
    r.env.gain.setValueAtTime(1, when);
    r.env.gain.linearRampToValueAtTime(0, when + FADE);
    try {
      r.src.stop(when + FADE + 0.005);
    } catch {
      /* already stopped */
    }
  }

  get rollBeats(): number | null {
    return this.roll?.beats ?? null;
  }

  /** Roll length for a 0..1 value (0 = longest, 1 = shortest). */
  static rollFor(v: number): number {
    const i = clamp(Math.round((1 - v) * (ROLL_BEATS.length - 1)), 0, ROLL_BEATS.length - 1);
    return ROLL_BEATS[i];
  }

  // ---------- Sync ----------

  /**
   * Matches tempo to the other deck and, if both are playing, aligns this
   * deck's beats to the other's nearest beat. Returns a short status.
   */
  sync(): 'synced' | 'tempo' | 'range' | 'none' {
    const o = this.host.other(this.id);
    if (!this.track || !o.track) return 'none';
    const raw = o.effectiveBpm / this.bpm;
    // Allow half/double time matches.
    const target = [raw, raw * 2, raw / 2].reduce((a, b) => (Math.abs(b - 1) < Math.abs(a - 1) ? b : a));
    const p = (target - 1) / this.host.tempoRange;
    const inRange = Math.abs(p) <= 1;
    this.setPitch(p);
    if (!inRange) {
      this.onChange();
      return 'range';
    }
    if (this.playing && o.playing) {
      const when = this.ctx.currentTime + 0.03;
      const mine = this.beatAt(this.audiblePosition(when));
      const theirs = o.beatAt(o.audiblePosition(when)) * (target / raw);
      const d = wrapPhase(frac(theirs) - frac(mine));
      if (Math.abs(d) > 0.005) this.seek(this.position(when) + d * this.spb, when, true);
      this.onChange();
      return 'synced';
    }
    this.onChange();
    return 'tempo';
  }

  /** Beat-phase difference to the other deck in beats (-0.5..0.5), or null if not both playing. */
  phaseOffset(): number | null {
    const o = this.host.other(this.id);
    if (!this.track || !o.track || !this.playing || !o.playing) return null;
    const mine = this.beatAt(this.audiblePosition());
    const theirs = o.beatAt(o.audiblePosition());
    return wrapPhase(frac(mine) - frac(theirs));
  }

  // ---------- Jog ----------

  /**
   * Jog wheel input. `beats` is how far the wheel moved, in beats (positive is
   * forward). Playing: bends the tempo briefly to nudge the phase. Stopped: scrubs.
   */
  jog(beats: number, dt: number) {
    if (!this.track) return;
    if (this.playing) {
      const speed = beats / Math.max(dt, 1 / 120); // beats per second of wheel travel
      this.jogBend = clamp(speed * 0.05, -0.15, 0.15);
      this.jogUntil = this.ctx.currentTime + 0.12;
      this.applyRate();
    } else {
      this.scrubBy(beats * this.spb);
    }
  }

  /** Keyboard jog: hold to scrub (stopped) or nudge (playing). dir 0 releases. */
  setScrub(dir: -1 | 0 | 1) {
    this.scrubDir = dir;
    if (this.playing) this.setNudge(dir);
  }

  private scrubBy(seconds: number) {
    const t = this.track;
    if (!t) return;
    const pos = clamp(this.position() + seconds, 0, t.duration - 0.01);
    this.anchors = [{ time: this.ctx.currentTime, pos, moving: false }];
    // Short audio grains make scrubbing audible.
    const now = this.ctx.currentTime;
    if (now - this.lastGrain > 0.045) {
      this.lastGrain = now;
      const s = this.ctx.createBufferSource();
      s.buffer = t.buffer;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0, now);
      env.gain.linearRampToValueAtTime(0.9, now + 0.004);
      env.gain.setValueAtTime(0.9, now + 0.05);
      env.gain.linearRampToValueAtTime(0, now + 0.06);
      s.connect(env).connect(this.mainGain);
      s.start(now, pos, 0.07);
    }
  }

  // ---------- Mixer ----------

  private volumeGain(v: number) {
    return v * v * 1.15; // a little above unity at the top, dB-ish taper
  }

  setVolume(v: number) {
    this.volume = clamp(v, 0, 1);
    glide(this.volumeNode.gain, this.volumeGain(this.volume), this.ctx);
  }

  setEq(band: Band, v: number) {
    this.eq.set(band, v);
  }

  setFilter(v: number) {
    this.filter.set(v);
  }

  fx2(kind: 'reverb' | 'flanger'): Effect {
    return kind === 'reverb' ? this.reverb : this.flanger;
  }

  /** Thumbs down: exits any loop or roll and turns every effect off. */
  resetFx() {
    this.exitLoop();
    this.stopRoll();
    for (const fx of [this.echo, this.reverb, this.flanger]) fx.setOn(false);
    this.onChange();
  }

  /** Panic: stop, reset effects and filter. */
  panic() {
    this.stopRoll();
    this.stopNow();
    this.resetFx();
    this.setFilter(0);
    this.nudgeTarget = this.nudge = this.jogBend = 0;
    this.applyRate();
  }

  // ---------- Per-frame update ----------

  /** Runs nudge glides, end-of-loop bookkeeping and keyboard scrubbing. Call ~60 times a second. */
  tick(dt: number) {
    const now = this.ctx.currentTime;
    // Drop anchors that are fully in the past.
    while (this.anchors.length > 1 && this.anchors[1].time <= now) this.anchors.shift();
    // Keep loop math bounded.
    const a = this.anchors[0];
    if (a.moving && this.loop && this.anchors.length === 1) {
      const p = a.pos + (now - a.time) * this.rate;
      if (p >= this.loop.end + 1) this.anchors[0] = { time: now, pos: this.position(now), moving: true };
    }

    // Tempo nudge: quick in, gentle glide back.
    const tau = this.nudgeTarget === 0 ? 0.25 : 0.08;
    this.nudge += (this.nudgeTarget - this.nudge) * (1 - Math.exp(-dt / tau));
    if (Math.abs(this.nudge - this.nudgeTarget) < 1e-4) this.nudge = this.nudgeTarget;
    if (this.jogBend !== 0 && now > this.jogUntil) {
      this.jogBend *= Math.exp(-dt / 0.08);
      if (Math.abs(this.jogBend) < 1e-4) this.jogBend = 0;
    }
    this.applyRate();

    if (this.scrubDir !== 0 && !this.playing) this.scrubBy(this.scrubDir * dt * this.spb * 2);
  }
}
