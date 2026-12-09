// Per-deck processors: 3-band EQ, the one-knob DJ filter, and the tempo-synced
// effects (echo, reverb, flanger). Loop roll lives in deck.ts because it needs
// the track buffer and the transport.
//
// Every effect is an insert with its own dry/wet so the chain is simply
//   in → EQ → DJ filter → echo → reverb/flanger → out
// and an effect that is off passes audio through untouched. Turning an echo or
// reverb off only closes its input, so tails ring out naturally.

const TC = 0.012; // time constant for parameter smoothing, in seconds

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Smoothly moves an AudioParam to `value`. */
export function glide(param: AudioParam, value: number, ctx: BaseAudioContext, tc = TC) {
  param.cancelScheduledValues(ctx.currentTime);
  param.setTargetAtTime(value, ctx.currentTime, tc);
}

/**
 * DJ-style dry/wet law: the dry signal stays at full level until the knob
 * passes the middle, then falls, while the wet signal rises over the first half.
 */
export function dryWet(mix: number): { dry: number; wet: number } {
  const m = clamp(mix, 0, 1);
  return { dry: Math.min(1, 2 * (1 - m)), wet: Math.min(1, 2 * m) };
}

// ---------- EQ ----------

export type Band = 'low' | 'mid' | 'high';
export const BANDS: Band[] = ['low', 'mid', 'high'];

/** Maps a 0..1 knob (0.5 = flat) to dB: +6 dB at the top, a full kill (-60 dB) at the bottom. */
export function eqDb(v: number): number {
  if (v >= 0.5) return ((v - 0.5) / 0.5) * 6;
  const lin = Math.pow(v / 0.5, 2.2);
  return Math.max(-60, 20 * Math.log10(Math.max(lin, 1e-6)));
}

export class EQ3 {
  readonly input: BiquadFilterNode;
  readonly output: BiquadFilterNode;
  private nodes: Record<Band, BiquadFilterNode>;
  readonly values: Record<Band, number> = { low: 0.5, mid: 0.5, high: 0.5 };

  constructor(private ctx: BaseAudioContext) {
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 220;
    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 1100;
    mid.Q.value = 0.6;
    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 3600;
    low.connect(mid).connect(high);
    this.nodes = { low, mid, high };
    this.input = low;
    this.output = high;
  }

  set(band: Band, v: number) {
    v = clamp(v, 0, 1);
    this.values[band] = v;
    glide(this.nodes[band].gain, eqDb(v), this.ctx);
  }
}

// ---------- DJ filter ----------

/** Below this distance from center the filter is fully off. */
export const FILTER_DEADZONE = 0.04;

/**
 * One knob, -1..1. Center is off; left sweeps a low-pass down from 20 kHz to
 * 80 Hz; right sweeps a high-pass up from 20 Hz to 9 kHz. A little resonance.
 */
export class DJFilter {
  readonly input: BiquadFilterNode;
  readonly output: BiquadFilterNode;
  private lp: BiquadFilterNode;
  private hp: BiquadFilterNode;
  value = 0;

  constructor(private ctx: BaseAudioContext, private resonance = 1.6) {
    this.lp = ctx.createBiquadFilter();
    this.lp.type = 'lowpass';
    this.lp.frequency.value = 22000;
    this.lp.Q.value = 0.707;
    this.hp = ctx.createBiquadFilter();
    this.hp.type = 'highpass';
    this.hp.frequency.value = 10;
    this.hp.Q.value = 0.707;
    this.lp.connect(this.hp);
    this.input = this.lp;
    this.output = this.hp;
  }

  set(v: number, tc = TC) {
    v = clamp(v, -1, 1);
    this.value = v;
    const amt = Math.max(0, (Math.abs(v) - FILTER_DEADZONE) / (1 - FILTER_DEADZONE));
    const q = 0.707 + (this.resonance - 0.707) * Math.min(1, amt * 3);
    if (v < -FILTER_DEADZONE) {
      glide(this.lp.frequency, 20000 * Math.pow(80 / 20000, amt), this.ctx, tc);
      glide(this.lp.Q, q, this.ctx, tc);
      glide(this.hp.frequency, 10, this.ctx, tc);
      glide(this.hp.Q, 0.707, this.ctx, tc);
    } else if (v > FILTER_DEADZONE) {
      glide(this.hp.frequency, 20 * Math.pow(9000 / 20, amt), this.ctx, tc);
      glide(this.hp.Q, q, this.ctx, tc);
      glide(this.lp.frequency, 22000, this.ctx, tc);
      glide(this.lp.Q, 0.707, this.ctx, tc);
    } else {
      glide(this.lp.frequency, 22000, this.ctx, tc);
      glide(this.hp.frequency, 10, this.ctx, tc);
      glide(this.lp.Q, 0.707, this.ctx, tc);
      glide(this.hp.Q, 0.707, this.ctx, tc);
    }
  }
}

/** Human-readable filter state, e.g. "HP 42%", "LP 10%" or "Off". */
export function filterLabel(v: number): string {
  if (Math.abs(v) <= FILTER_DEADZONE) return 'Off';
  const amt = Math.round(((Math.abs(v) - FILTER_DEADZONE) / (1 - FILTER_DEADZONE)) * 100);
  return `${v < 0 ? 'LP' : 'HP'} ${amt}%`;
}

// ---------- Shared effect shape ----------

export interface Effect {
  readonly input: AudioNode;
  readonly output: AudioNode;
  on: boolean;
  /** 0..1 wet/dry */
  mix: number;
  /** 0..1 main parameter */
  param: number;
  setOn(on: boolean): void;
  setMix(mix: number): void;
  setParam(p: number): void;
  /** Called whenever the deck's effective tempo changes. */
  setBeat(secondsPerBeat: number): void;
  /** Label for the main parameter's current value. */
  paramLabel(): string;
}

abstract class Insert implements Effect {
  readonly input: GainNode;
  readonly output: GainNode;
  protected dry: GainNode;
  protected wet: GainNode;
  on = false;
  mix = 0.5;
  param = 0.5;
  protected spb = 0.5;

  constructor(protected ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
  }

  setOn(on: boolean) {
    this.on = on;
    this.applyMix();
  }

  setMix(mix: number) {
    this.mix = clamp(mix, 0, 1);
    this.applyMix();
  }

  protected applyMix() {
    const { dry, wet } = dryWet(this.mix);
    glide(this.dry.gain, this.on ? dry : 1, this.ctx, 0.02);
    glide(this.wet.gain, this.on ? wet : this.keepsTail() ? wet : 0, this.ctx, 0.02);
    this.onToggle();
  }

  /** Effects with tails keep the wet path open and close their input instead. */
  protected keepsTail() {
    return false;
  }

  protected onToggle() {}

  abstract setParam(p: number): void;
  abstract paramLabel(): string;

  setBeat(spb: number) {
    this.spb = spb;
    this.setParam(this.param);
  }
}

// ---------- Echo ----------

export const ECHO_BEATS = [0.25, 0.5, 1, 2];
export const beatLabel = (b: number) => (b >= 1 ? `${b} beat${b > 1 ? 's' : ''}` : `1/${Math.round(1 / b)}`);

export class Echo extends Insert {
  private send: GainNode;
  private delay: DelayNode;
  private fb: GainNode;
  private tone: BiquadFilterNode;
  feedback = 0.45;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.send = ctx.createGain();
    this.send.gain.value = 0;
    this.delay = ctx.createDelay(4);
    this.fb = ctx.createGain();
    this.fb.gain.value = this.feedback;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'bandpass';
    this.tone.frequency.value = 1800;
    this.tone.Q.value = 0.35;
    this.input.connect(this.send).connect(this.delay);
    this.delay.connect(this.tone).connect(this.fb).connect(this.delay);
    this.delay.connect(this.wet);
    this.param = 0.4;
    this.setParam(this.param);
  }

  protected keepsTail() {
    return true;
  }

  protected onToggle() {
    glide(this.send.gain, this.on ? 1 : 0, this.ctx, 0.01);
  }

  get beats() {
    return ECHO_BEATS[Math.min(ECHO_BEATS.length - 1, Math.floor(this.param * ECHO_BEATS.length))];
  }

  setParam(p: number) {
    this.param = clamp(p, 0, 1);
    glide(this.delay.delayTime, Math.min(3.9, this.beats * this.spb), this.ctx, 0.03);
  }

  setFeedback(f: number) {
    this.feedback = clamp(f, 0, 0.92);
    glide(this.fb.gain, this.feedback, this.ctx);
  }

  paramLabel() {
    return beatLabel(this.beats);
  }
}

// ---------- Reverb ----------

/** A synthetic room: decaying stereo noise that darkens as it fades. */
export function impulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.max(1, Math.round(seconds * ctx.sampleRate));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  const pre = Math.round(0.015 * ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / ctx.sampleRate;
      const cutoff = 0.55 * Math.exp((-t * 3) / seconds) + 0.04;
      lp += cutoff * (Math.random() * 2 - 1 - lp);
      d[i] = lp * Math.exp((-t * 6.9) / seconds);
    }
  }
  return buf;
}

export class Reverb extends Insert {
  private send: GainNode;
  private convs: [ConvolverNode, ConvolverNode];
  private convGains: [GainNode, GainNode];
  private active = 0;
  private timer = 0;
  private builtSize = -1;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.send = ctx.createGain();
    this.send.gain.value = 0;
    const pre = ctx.createBiquadFilter();
    pre.type = 'highpass';
    pre.frequency.value = 250;
    this.input.connect(this.send).connect(pre);
    this.convs = [ctx.createConvolver(), ctx.createConvolver()];
    this.convGains = [ctx.createGain(), ctx.createGain()];
    this.convs.forEach((c, i) => {
      pre.connect(c).connect(this.convGains[i]).connect(this.wet);
      this.convGains[i].gain.value = i === 0 ? 1 : 0;
    });
    this.param = 0.45;
    this.rebuild();
  }

  protected keepsTail() {
    return true;
  }

  protected onToggle() {
    glide(this.send.gain, this.on ? 0.8 : 0, this.ctx, 0.01);
  }

  get seconds() {
    return 0.6 + this.param * 5.4;
  }

  setParam(p: number) {
    this.param = clamp(p, 0, 1);
    // Building an impulse response is expensive: wait until the knob settles.
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.rebuild(), 120);
  }

  /** Crossfades to a freshly built impulse so a size change never clicks. */
  private rebuild() {
    if (Math.abs(this.builtSize - this.param) < 0.02) return;
    this.builtSize = this.param;
    const next = 1 - this.active;
    this.convs[next].buffer = impulse(this.ctx, this.seconds);
    glide(this.convGains[next].gain, 1, this.ctx, 0.08);
    glide(this.convGains[this.active].gain, 0, this.ctx, 0.08);
    this.active = next;
  }

  paramLabel() {
    return `${this.seconds.toFixed(1)} s`;
  }
}

// ---------- Flanger ----------

/** LFO period options in beats. */
export const FLANGER_BEATS = [1, 2, 4, 8, 16];

export class Flanger extends Insert {
  private delay: DelayNode;
  private lfo: OscillatorNode;
  private depth: GainNode;
  private fb: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.delay = ctx.createDelay(0.02);
    this.delay.delayTime.value = 0.003;
    this.lfo = ctx.createOscillator();
    this.lfo.type = 'triangle';
    this.depth = ctx.createGain();
    this.depth.gain.value = 0.0022;
    this.fb = ctx.createGain();
    this.fb.gain.value = 0.62;
    this.lfo.connect(this.depth).connect(this.delay.delayTime);
    this.input.connect(this.delay);
    this.delay.connect(this.fb).connect(this.delay);
    this.delay.connect(this.wet);
    this.lfo.start();
    this.param = 0.4;
    this.setParam(this.param);
  }

  get beats() {
    return FLANGER_BEATS[Math.min(FLANGER_BEATS.length - 1, Math.floor(this.param * FLANGER_BEATS.length))];
  }

  setParam(p: number) {
    this.param = clamp(p, 0, 1);
    glide(this.lfo.frequency, 1 / (this.beats * this.spb), this.ctx, 0.05);
  }

  paramLabel() {
    return `${this.beats} beat${this.beats > 1 ? 's' : ''}`;
  }
}

/** Loop roll lengths in beats, short to long. */
export const ROLL_BEATS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1];
