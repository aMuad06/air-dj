// Per-hand features, computed every frame from the tracker's landmarks.
//
// Coordinate spaces used here:
//   image   – MediaPipe's normalized frame coordinates (unmirrored, 0..1).
//   user    – what the user experiences: x grows toward the user's right,
//             y grows downward, both in frame heights (x is scaled by the
//             frame's aspect ratio so distances are isotropic). Independent of
//             the display mirror setting.
//   world   – MediaPipe's metric 3D landmarks (meters around the hand center).
// Distances that must work at any range are divided by the hand's own size
// ("hand sizes", hs): the 3D wrist-to-middle-base length.
import { OneEuroFilter } from '../filter';
import type { P3, RawHand } from '../tracker';
import { GESTURES as G } from './config';

export type Side = 'left' | 'right';
export type Quality = 'good' | 'low' | 'partial';
export type Orientation = 'palm' | 'back' | 'side' | 'between';
export type Shape = 'fist' | 'point' | 'thumbsUp' | 'thumbsDown' | 'open' | 'other';

export interface V2 {
  x: number;
  y: number;
}

export interface Circle {
  /** Accumulated continuous rotation in degrees (positive = clockwise as the user sees it). */
  angle: number;
  /** Rotation this frame, degrees. */
  delta: number;
  /** Smoothed angular speed, degrees per second. */
  omega: number;
  radius: number;
  engaged: boolean;
}

export interface HandFeatures {
  side: Side;
  quality: Quality;
  score: number;
  /** True once the hand has been tracked long enough for gestures to fire. */
  settled: boolean;
  t: number;
  /** Smoothed image landmarks (for drawing). */
  points: P3[];
  /** Palm center in image coordinates (for drawing the HUD). */
  palmImg: V2;
  /** Index fingertip in image coordinates. */
  tipImg: V2;
  /** Palm center in user space. */
  palm: V2;
  /** Index fingertip in user space. */
  tip: V2;
  /** Apparent hand size in frame heights (a stand-in for distance). */
  size: number;
  /** Rate of change of log hand size per second (positive = moving toward the camera). */
  depthRate: number;
  /** Palm velocity in user space, frame heights per second. */
  vel: V2;
  speed: number;
  /** Index fingertip speed, frame heights per second. */
  tipSpeed: number;
  /** Unit palm normal (world axes), pointing out of the palm. */
  normal: P3;
  /** -1 (back of hand to camera) .. 1 (palm to camera). */
  facing: number;
  orientation: Orientation;
  /** In-plane rotation of the hand in degrees, unwrapped (positive = clockwise as the user sees it). */
  roll: number;
  /** Degrees; positive when the fingers tip toward the camera. */
  tilt: number;
  /** Pinch strength 0..1 for index, middle, ring, pinky against the thumb. */
  pinch: [number, number, number, number];
  /** Which finger is pinching (0..3), or -1. Hysteresis applied. */
  pinchFinger: number;
  /** Thumb, index, middle, ring, pinky. */
  extended: [boolean, boolean, boolean, boolean, boolean];
  count: number;
  shape: Shape;
  /** 0..1 fan of the middle, ring and pinky fingers. */
  spread: number;
  /** One-frame events from the motion detectors (ungated; the recognizer decides if they count). */
  swipe: 'in' | 'out' | 'up' | 'down' | null;
  wave: boolean;
  circle: Circle;
}

export interface TwoHandFeatures {
  /** Distance between palm centers, in hand sizes. */
  distance: number;
  /** Positive when the hands are closing, hand sizes per second. */
  closing: number;
  /** Both palms side-on, fingers extended, facing each other. */
  palmsFacing: boolean;
  /** Midpoint of the palms in user space. */
  mid: V2;
}

const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: P3) => Math.hypot(a.x, a.y, a.z);
const dist = (a: P3, b: P3) => len(sub(a, b));
const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const DEG = 180 / Math.PI;

const FINGERS = [
  { mcp: 5, pip: 6, tip: 8 },
  { mcp: 9, pip: 10, tip: 12 },
  { mcp: 13, pip: 14, tip: 16 },
  { mcp: 17, pip: 18, tip: 20 },
];
const PALM = [0, 5, 9, 13, 17];

/** Exponential smoothing factor for a time constant. */
const ema = (dt: number, tau: number) => 1 - Math.exp(-dt / Math.max(tau, 1e-4));

// ---------- Motion detectors ----------

/** Tracks strokes on one axis. Fires swipes after a stroke ends cleanly and counts reversals for waves. */
class StrokeTracker {
  private dir = 0;
  private start = 0;
  private peak = 0;
  private lastReversal = -Infinity;
  private pending: { dir: number; at: number } | null = null;
  private lastFire = -Infinity;
  private reversals: number[] = [];
  private lastWave = -Infinity;

  /** Returns [swipe direction or 0, wave fired]. */
  update(t: number, pos: number, v: number, sens: number, wantWave: boolean): [number, boolean] {
    const S = G.swipe;
    const W = G.wave;
    let fired = 0;
    let wave = false;
    const startSpeed = Math.min(S.speed, W.speed) * 0.6 / sens;
    if (this.dir === 0) {
      if (Math.abs(v) > startSpeed) {
        this.dir = Math.sign(v);
        this.start = pos;
        this.peak = Math.abs(v);
        // A new stroke against a pending swipe means it was the start of a wave.
        if (this.pending && this.pending.dir !== this.dir) this.pending = null;
      }
    } else {
      const along = v * this.dir;
      if (along > this.peak) this.peak = along;
      const amp = Math.abs(pos - this.start);
      if (along < -S.endSpeed) {
        // Direction reversal.
        if (amp >= W.amplitude / sens && this.peak >= W.speed / sens) {
          this.reversals.push(t);
          this.lastReversal = t;
        }
        this.dir = Math.sign(v);
        this.start = pos;
        this.peak = Math.abs(v);
        this.pending = null;
      } else if (Math.abs(v) < S.endSpeed) {
        if (this.peak >= S.speed / sens && amp >= S.distance / sens && t - this.lastReversal > S.reversalGuardMs / 1000) {
          this.pending = { dir: this.dir, at: t + S.settleMs / 1000 };
        }
        this.dir = 0;
      }
    }
    if (this.pending && t >= this.pending.at) {
      if (t - this.lastFire > S.cooldownMs / 1000 && t - this.lastReversal > S.reversalGuardMs / 1000) {
        fired = this.pending.dir;
        this.lastFire = t;
      }
      this.pending = null;
    }
    this.reversals = this.reversals.filter((r) => t - r < W.windowMs / 1000);
    if (wantWave && this.reversals.length >= W.reversals && t - this.lastWave > W.cooldownMs / 1000) {
      wave = true;
      this.lastWave = t;
      this.reversals = [];
      this.lastFire = t; // no swipe right after a wave
    }
    return [fired, wave];
  }

  reset() {
    this.dir = 0;
    this.pending = null;
    this.reversals = [];
  }
}

/** Accumulates rotation of a point around a moving center. */
class CircleTracker {
  private c: V2 | null = null;
  private lastAngle = 0;
  private accum = 0;
  private omega = 0;
  private lastMove = 0;
  readonly state: Circle = { angle: 0, delta: 0, omega: 0, radius: 0, engaged: false };

  update(t: number, dt: number, p: V2, active: boolean, sens: number): Circle {
    const C = G.circle;
    const s = this.state;
    s.delta = 0;
    if (!active) {
      this.reset();
      return s;
    }
    if (!this.c) {
      this.c = { ...p };
      this.lastAngle = 0;
      this.lastMove = t;
    }
    const k = ema(dt, C.centerTau);
    this.c.x += (p.x - this.c.x) * k;
    this.c.y += (p.y - this.c.y) * k;
    const dx = p.x - this.c.x;
    const dy = p.y - this.c.y;
    const r = Math.hypot(dx, dy);
    s.radius = r;
    // In user space y points down, so increasing atan2 is clockwise as seen by the user.
    const a = Math.atan2(dy, dx) * DEG;
    if (r > (C.minRadius * 0.45) / sens) {
      const d = wrapDeg(a - this.lastAngle);
      if (Math.abs(d) > 0.5) this.lastMove = t;
      if (this.accum !== 0 && Math.sign(d) !== Math.sign(this.accum) && Math.abs(d) > 3) this.accum = d;
      else this.accum += d;
      this.omega += (d / Math.max(dt, 1e-3) - this.omega) * ema(dt, 0.12);
      s.delta = d;
    }
    this.lastAngle = a;
    if (t - this.lastMove > C.idleMs / 1000) {
      this.accum = 0;
      this.omega = 0;
    }
    s.angle = this.accum;
    s.omega = this.omega;
    if (!s.engaged && Math.abs(this.accum) >= C.engageDeg && r > (C.minRadius * 0.45) / sens) s.engaged = true;
    if (s.engaged && this.accum === 0) s.engaged = false;
    if (!s.engaged) s.delta = 0;
    return s;
  }

  reset() {
    this.c = null;
    this.accum = 0;
    this.omega = 0;
    Object.assign(this.state, { angle: 0, delta: 0, omega: 0, radius: 0, engaged: false });
  }
}

// ---------- Per-hand state ----------

class HandState {
  private filters: OneEuroFilter[] = [];
  private wFilters: OneEuroFilter[] = [];
  frames = 0;
  lastSeen = 0;
  lastPalmImg: V2 = { x: 0, y: 0 };
  private prevT = 0;
  private prevPalm: V2 | null = null;
  private prevTip: V2 | null = null;
  private vel: V2 = { x: 0, y: 0 };
  private tipSpeed = 0;
  private prevLogSize = 0;
  private depthRate = 0;
  private rollRaw = 0;
  private roll = 0;
  private hasRoll = false;
  private ext: boolean[] = [false, false, false, false, false];
  private pinchFinger = -1;
  private orientation: Orientation = 'palm';
  private strokesX = new StrokeTracker();
  private strokesY = new StrokeTracker();
  private circle = new CircleTracker();

  constructor(readonly side: Side) {
    const p = G.smoothing;
    for (let i = 0; i < 63; i++) {
      this.filters.push(new OneEuroFilter(p));
      this.wFilters.push(new OneEuroFilter({ ...p, beta: p.beta * 40 })); // world units are ~40x smaller
    }
  }

  reset() {
    this.frames = 0;
    this.filters.forEach((f) => f.reset());
    this.wFilters.forEach((f) => f.reset());
    this.prevPalm = null;
    this.prevTip = null;
    this.hasRoll = false;
    this.strokesX.reset();
    this.strokesY.reset();
    this.circle.reset();
    this.pinchFinger = -1;
  }

  update(raw: RawHand, t: number, aspect: number, sens: number): HandFeatures {
    const dt = this.prevT ? Math.min(0.1, Math.max(1e-3, t - this.prevT)) : 1 / 30;
    this.prevT = t;
    this.frames++;
    this.lastSeen = t;

    // Smooth landmarks with One Euro filters.
    const points = raw.points.map((p, i) => ({
      x: this.filters[i * 3].filter(p.x, t),
      y: this.filters[i * 3 + 1].filter(p.y, t),
      z: this.filters[i * 3 + 2].filter(p.z, t),
    }));
    const world = raw.world.map((p, i) => ({
      x: this.wFilters[i * 3].filter(p.x, t),
      y: this.wFilters[i * 3 + 1].filter(p.y, t),
      z: this.wFilters[i * 3 + 2].filter(p.z, t),
    }));
    const toUser = (p: { x: number; y: number }): V2 => ({ x: (1 - p.x) * aspect, y: p.y });

    // ---- Quality ----
    const m = G.tracking.edgeMargin;
    const out = raw.points.filter((p) => p.x < m || p.x > 1 - m || p.y < m || p.y > 1 - m).length / raw.points.length;
    const quality: Quality = out > G.tracking.maxOutOfFrame ? 'partial' : raw.score < G.tracking.minScore ? 'low' : 'good';

    // ---- Position, size, velocity (velocity from raw points: no filter lag) ----
    const avg = (pts: P3[], idx: number[]) => ({ x: idx.reduce((a, i) => a + pts[i].x, 0) / idx.length, y: idx.reduce((a, i) => a + pts[i].y, 0) / idx.length });
    const palmImg = avg(points, PALM);
    this.lastPalmImg = palmImg;
    const palm = toUser(palmImg);
    const rawPalm = toUser(avg(raw.points, PALM));
    const tip = toUser(points[8]);
    const rawTip = toUser(raw.points[8]);
    if (this.prevPalm) {
      const k = ema(dt, G.motion.velocityTau);
      this.vel.x += ((rawPalm.x - this.prevPalm.x) / dt - this.vel.x) * k;
      this.vel.y += ((rawPalm.y - this.prevPalm.y) / dt - this.vel.y) * k;
    }
    if (this.prevTip) this.tipSpeed += (Math.hypot(rawTip.x - this.prevTip.x, rawTip.y - this.prevTip.y) / dt - this.tipSpeed) * ema(dt, 0.08);
    this.prevPalm = rawPalm;
    this.prevTip = rawTip;

    // Projection scale: image length over world length (xy only cancels foreshortening).
    const segs: [number, number][] = [[0, 5], [0, 17], [5, 17], [0, 9]];
    let imgLen = 0;
    let worldLen = 0;
    for (const [a, b] of segs) {
      imgLen += Math.hypot((raw.points[a].x - raw.points[b].x) * aspect, raw.points[a].y - raw.points[b].y);
      worldLen += Math.hypot(raw.world[a].x - raw.world[b].x, raw.world[a].y - raw.world[b].y);
    }
    const handSize = dist(world[0], world[9]) || 0.085;
    const scale = imgLen / Math.max(worldLen, 1e-4);
    const size = scale * handSize;
    const logSize = Math.log(Math.max(size, 1e-4));
    if (this.frames > 1) this.depthRate += ((logSize - this.prevLogSize) / dt - this.depthRate) * ema(dt, 0.08);
    this.prevLogSize = logSize;

    // ---- Orientation: palm normal from wrist, index base, pinky base ----
    const handSign = this.side === 'right' ? 1 : -1;
    let n = cross(sub(world[5], world[0]), sub(world[17], world[0]));
    const nl = len(n) || 1;
    n = { x: (n.x / nl) * handSign, y: (n.y / nl) * handSign, z: (n.z / nl) * handSign };
    const facing = -n.z;
    const O = G.orientation;
    const af = Math.abs(facing);
    const facingSide: Orientation = facing > 0 ? 'palm' : 'back';
    let orientation = this.orientation;
    if (orientation === 'palm' || orientation === 'back') {
      if (af < O.facingExit) orientation = af <= O.sideEnter ? 'side' : 'between';
      else orientation = facingSide;
    } else if (orientation === 'side') {
      if (af > O.sideExit) orientation = af >= O.facingEnter ? facingSide : 'between';
    } else if (af >= O.facingEnter) orientation = facingSide;
    else if (af <= O.sideEnter) orientation = 'side';
    this.orientation = orientation;

    // ---- Roll: in-plane angle of wrist → middle base, unwrapped ----
    const w = toUser(points[0]);
    const mb = toUser(points[9]);
    const rawRoll = Math.atan2(mb.x - w.x, -(mb.y - w.y)) * DEG;
    if (!this.hasRoll) {
      this.roll = rawRoll;
      this.hasRoll = true;
    } else this.roll += wrapDeg(rawRoll - this.rollRaw);
    this.rollRaw = rawRoll;

    // ---- Tilt: fingers toward (+) or away from (-) the camera ----
    const axis = sub(world[9], world[0]);
    const tilt = Math.atan2(-axis.z, Math.hypot(axis.x, axis.y)) * DEG;

    // ---- Pinches ----
    const P = G.pinch;
    const pinch = FINGERS.map((f) => {
      const reach = dist(world[0], world[f.tip]) / Math.max(1e-4, dist(world[0], world[f.mcp]));
      const s = clamp01((P.open - dist(world[4], world[f.tip]) / handSize) / (P.open - P.closed));
      // A finger curled into the palm can't be pinching, however close the thumb is.
      return reach < P.minReach ? Math.min(s, P.exit - 0.01) : s;
    }) as HandFeatures['pinch'];
    const enter = Math.min(0.95, P.enter / Math.sqrt(sens));
    let pf = this.pinchFinger;
    if (pf >= 0 && pinch[pf] < P.exit) pf = -1;
    if (pf < 0) {
      let best = -1;
      let bestV = 0;
      let second = 0;
      pinch.forEach((v, i) => {
        if (v > bestV) {
          second = bestV;
          bestV = v;
          best = i;
        } else if (v > second) second = v;
      });
      if (best >= 0 && bestV >= enter && bestV - second >= P.margin) pf = best;
    }

    // ---- Fingers ----
    const F = G.fingers;
    const ext = this.ext;
    const thumbD = dist(world[4], world[9]) / handSize;
    ext[0] = thumbD > (ext[0] ? F.thumbExit : F.thumbEnter);
    FINGERS.forEach((f, i) => {
      const ratio = dist(world[0], world[f.tip]) / Math.max(1e-4, dist(world[0], world[f.pip]));
      ext[i + 1] = ratio > (ext[i + 1] ? F.extendExit : F.extendEnter);
    });
    const count = ext.filter(Boolean).length;
    const curled4 = !ext[1] && !ext[2] && !ext[3] && !ext[4];
    let shape: Shape = 'other';
    if (curled4 && !ext[0]) shape = 'fist';
    else if (curled4 && ext[0]) {
      const td = { x: (points[4].x - points[2].x) * aspect, y: points[4].y - points[2].y };
      const tl = Math.hypot(td.x, td.y) || 1;
      const cosV = Math.cos((F.thumbVerticalDeg * Math.PI) / 180);
      if (-td.y / tl > cosV) shape = 'thumbsUp';
      else if (td.y / tl > cosV) shape = 'thumbsDown';
    } else if (ext[1] && !ext[2] && !ext[3] && !ext[4]) shape = 'point';
    else if (ext[1] && ext[2] && ext[3] && ext[4]) shape = 'open';
    this.pinchFinger = shape === 'fist' ? -1 : pf;

    // ---- Spread of middle, ring, pinky ----
    const gap = (dist(world[12], world[16]) + dist(world[16], world[20])) / 2 / handSize;
    const spread = clamp01((gap - G.spread.min) / (G.spread.max - G.spread.min));

    // ---- Motion detectors ----
    const [sx, waved] = this.strokesX.update(t, palm.x, this.vel.x, sens, shape === 'open');
    const [sy] = this.strokesY.update(t, palm.y, this.vel.y, sens, false);
    // "Out" is away from the body: the user's left for the left hand, right for the right hand.
    const outward = this.side === 'left' ? -1 : 1;
    let swipe: HandFeatures['swipe'] = null;
    if (sx) swipe = sx === outward ? 'out' : 'in';
    else if (sy) swipe = sy < 0 ? 'up' : 'down';
    const circle = this.circle.update(t, dt, tip, shape === 'point', sens);

    return {
      side: this.side,
      quality,
      score: raw.score,
      settled: this.frames >= G.tracking.settleFrames,
      t,
      points,
      palmImg,
      tipImg: { x: points[8].x, y: points[8].y },
      palm,
      tip,
      size,
      depthRate: this.depthRate,
      vel: { ...this.vel },
      speed: Math.hypot(this.vel.x, this.vel.y),
      tipSpeed: this.tipSpeed,
      normal: n,
      facing,
      orientation,
      roll: this.roll,
      tilt,
      pinch,
      pinchFinger: this.pinchFinger,
      extended: [...ext] as HandFeatures['extended'],
      count,
      shape,
      spread,
      swipe,
      wave: waved,
      circle: { ...circle },
    };
  }
}

// ---------- Extractor: identity + features for both hands ----------

export class FeatureExtractor {
  private states: Record<Side, HandState> = { left: new HandState('left'), right: new HandState('right') };
  private prevTwo: { t: number; distance: number } | null = null;
  private closing = 0;
  sensitivity = 1;

  /**
   * Assigns each detected hand to the user's left or right hand, then computes features.
   * Two hands: by position (the user's left hand sits at larger image x).
   * One hand: by continuity with a recently seen hand, else by MediaPipe's label,
   * which assumes a mirrored image, so its "Right" is the user's left hand here.
   */
  update(raw: RawHand[], tMs: number, aspect: number): { hands: Partial<Record<Side, HandFeatures>>; two: TwoHandFeatures | null } {
    const t = tMs / 1000;
    const assigned: Partial<Record<Side, RawHand>> = {};
    const wristX = (h: RawHand) => h.points[0].x;
    if (raw.length >= 2) {
      const [a, b] = raw[0].points[0].x > raw[1].points[0].x ? [raw[0], raw[1]] : [raw[1], raw[0]];
      assigned.left = a;
      assigned.right = b;
    } else if (raw.length === 1) {
      const h = raw[0];
      const recent = (['left', 'right'] as Side[])
        .map((s) => ({ s, st: this.states[s] }))
        .filter(({ st }) => st.frames > 0 && t - st.lastSeen < G.tracking.lostAfter / 1000)
        .map(({ s, st }) => ({ s, d: Math.hypot(st.lastPalmImg.x - wristX(h), st.lastPalmImg.y - h.points[0].y) }))
        .sort((x, y) => x.d - y.d);
      const side: Side = recent.length && recent[0].d < 0.2 ? recent[0].s : h.label === 'Right' ? 'left' : 'right';
      assigned[side] = h;
    }

    const hands: Partial<Record<Side, HandFeatures>> = {};
    for (const side of ['left', 'right'] as Side[]) {
      const st = this.states[side];
      const r = assigned[side];
      if (!r) {
        if (st.frames > 0 && t - st.lastSeen > G.tracking.lostAfter / 1000) st.reset();
        continue;
      }
      hands[side] = st.update(r, t, aspect, this.sensitivity);
    }

    // ---- Two-hand features ----
    let two: TwoHandFeatures | null = null;
    const L = hands.left;
    const R = hands.right;
    if (L && R) {
      const hs = (L.size + R.size) / 2 || 0.1;
      const distance = Math.hypot(L.palm.x - R.palm.x, L.palm.y - R.palm.y) / hs;
      if (this.prevTwo) {
        const dt = Math.max(1e-3, t - this.prevTwo.t);
        this.closing += ((this.prevTwo.distance - distance) / dt - this.closing) * ema(dt, 0.05);
      }
      this.prevTwo = { t, distance };
      // Palms face each other: side-on, and each palm normal points toward the other hand.
      // In world/image axes x grows toward the user's left, so the user's left hand has larger x.
      const towardR = R.palmImg.x - L.palmImg.x; // image-x direction from left hand to right hand
      const palmsFacing =
        L.orientation === 'side' && R.orientation === 'side' && L.count >= 4 && R.count >= 4 && L.normal.x * towardR > 0.3 * Math.abs(towardR) && R.normal.x * -towardR > 0.3 * Math.abs(towardR);
      two = { distance, closing: this.closing, palmsFacing, mid: { x: (L.palm.x + R.palm.x) / 2, y: (L.palm.y + R.palm.y) / 2 } };
    } else {
      this.prevTwo = null;
      this.closing = 0;
    }
    return { hands, two };
  }
}
