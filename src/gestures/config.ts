// Every gesture threshold lives here. Units:
//   - "hand sizes" (hs): distances divided by the hand's own size (wrist to
//     middle-finger base, measured in 3D), so values hold at any distance.
//   - "frame": fractions of the video frame height.
//   - times in milliseconds unless noted.
// Settings scale some of these at runtime (sensitivity, hold times, per-gesture
// enable flags); see effectiveConfig() at the bottom.

export const GESTURES = {
  tracking: {
    /** Handedness score below which a hand is treated as low-confidence and ignored (dimmed). */
    minScore: 0.6,
    /** Fraction of landmarks that may sit outside the frame before the hand counts as partly out of frame. */
    maxOutOfFrame: 0.12,
    /** Margin (frame) inside the edges that counts as "out of frame". */
    edgeMargin: 0.01,
    /** Frames a hand must be stable before any gesture can fire (avoids firing on entry). */
    settleFrames: 6,
    /** A hand missing for longer than this (ms) loses its identity and state. */
    lostAfter: 400,
  },

  smoothing: {
    /** One Euro filter for landmarks. Lower minCutoff = steadier when still; higher beta = less lag in motion. */
    minCutoff: 1.6,
    beta: 12,
    dCutoff: 1.0,
  },

  orientation: {
    /** |palm-normal z| above which the palm counts as facing (or facing away from) the camera. */
    facingEnter: 0.55,
    facingExit: 0.4,
    /** |palm-normal z| below which the hand counts as side-on. */
    sideEnter: 0.3,
    sideExit: 0.42,
  },

  pinch: {
    /** Thumb-tip to fingertip distance (hs) that counts as fully pinched (strength 1). */
    closed: 0.22,
    /** Distance (hs) that counts as fully open (strength 0). */
    open: 0.75,
    /** Strength to enter / exit a pinch (hysteresis). */
    enter: 0.72,
    exit: 0.5,
    /** The pinching finger must be this much stronger than the next strongest (avoids index/middle confusion). */
    margin: 0.12,
    /** A pinching finger must reach out: fingertip-to-wrist over knuckle-to-wrist above this.
        A finger curled into the palm under the thumb (e.g. holding up a "2") is not a pinch. */
    minReach: 1.05,
    /** A single-hand clutch waits this long before applying changes, so a two-hand crossfader can claim it. */
    armMs: 140,
  },

  fingers: {
    /** Finger counts as extended when tip-to-wrist / pip-to-wrist exceeds this (enter / exit). */
    extendEnter: 1.22,
    extendExit: 1.1,
    /** Thumb counts as extended when thumb tip to middle-finger base (hs) exceeds this (enter / exit). */
    thumbEnter: 0.6,
    thumbExit: 0.5,
    /** Thumbs up/down: thumb direction must be within this many degrees of vertical. */
    thumbVerticalDeg: 40,
  },

  spread: {
    /** Mean gap between middle, ring and pinky tips (hs) that maps to 0 and 1. */
    min: 0.18,
    max: 0.62,
  },

  knob: {
    /** Degrees of wrist roll for a full sweep of a knob (0 to 100%). */
    degreesForFull: 150,
    /** Hand travel (frame) for a full sweep of a fader (volume, EQ value). */
    faderTravel: 0.32,
    /** Roll (degrees from the clutch start) that switches EQ band to low / high. */
    eqBandDeg: 28,
    /** Hysteresis for EQ band switching (degrees). */
    eqBandHysteresis: 8,
    /** Wrist roll per echo/flanger division step is derived from degreesForFull. */
  },

  holds: {
    /** Default hold times (ms) before discrete gestures fire. Users can scale these in settings. */
    count: 250,
    flip: 300,
    fist: 400,
    /** Extra fist hold after the cue fires that arms "open hand to play from cue". */
    fistArm: 600,
    thumbs: 400,
    pinchTap: 120,
    twoHand: 300,
    panic: 600,
    dwell: 600,
  },

  tilt: {
    /** Pitch (degrees, fingers toward camera positive) where the nudge starts and where it reaches full. */
    start: 18,
    full: 45,
    /** Exit threshold (degrees) for hysteresis. */
    exit: 12,
  },

  motion: {
    /** Velocity smoothing time constant (s). */
    velocityTau: 0.06,
    /** Count-select requires the palm to be this still (frame/s). */
    stillSpeed: 0.35,
  },

  swipe: {
    /** Peak horizontal speed (frame/s) a stroke must reach. */
    speed: 1.5,
    /** Minimum stroke length (frame). */
    distance: 0.16,
    /** Speed (frame/s) below which a stroke has ended. */
    endSpeed: 0.4,
    /** Wait this long after a stroke ends to make sure it isn't the start of a wave. */
    settleMs: 140,
    /** No swipe within this long after a direction reversal (a wave in progress). */
    reversalGuardMs: 600,
    cooldownMs: 600,
    /** Vertical swipes (loop length) use the same thresholds on y. */
  },

  wave: {
    /** Direction changes needed within the window. */
    reversals: 3,
    windowMs: 1300,
    /** Minimum horizontal speed (frame/s) for a stroke to count. */
    speed: 0.6,
    /** Minimum stroke amplitude (frame). */
    amplitude: 0.04,
    cooldownMs: 1200,
  },

  circle: {
    /** Degrees of continuous rotation before the jog engages. */
    engageDeg: 180,
    /** Minimum circle radius (frame). */
    minRadius: 0.025,
    /** Time constant (s) of the moving center. */
    centerTau: 0.35,
    /** Rotation is forgotten if the finger pauses this long (ms). */
    idleMs: 350,
    /** Track movement per revolution, in beats. */
    beatsPerRev: 2,
  },

  zoom: {
    /** Rate of change of hand scale (log units per second) needed before zooming starts. */
    rate: 0.6,
    /** Waveform zoom change per unit of log scale change. */
    gain: 2.2,
  },

  dwell: {
    /** Fingertip speed (frame/s) below which it counts as holding still. */
    stillSpeed: 0.25,
    /** Pause before the same element can be dwell-clicked again (ms). */
    cooldownMs: 900,
  },

  twoHand: {
    /** Crossfader travel (frame) of the hands' midpoint for a full sweep. */
    crossfaderTravel: 0.45,
    /** Master filter: hand distance (hs) that is fully filtered / fully open. */
    filterClosed: 1.6,
    filterOpen: 6,
    /** Glide time constant (s) back to open when the pose ends. */
    filterRelease: 0.25,
    /** Drop: both hands' scale must grow at this rate (log/s) for dropHoldMs. */
    dropRate: 1.1,
    dropHoldMs: 150,
    dropCooldownMs: 2500,
    /** Clap: hands must close at this speed (hs/s) and meet within clapDistance (hs). */
    clapSpeed: 9,
    clapDistance: 1.5,
    /** Hands must separate past this (hs) before the next clap counts. */
    clapRearm: 2.6,
    /** Taps further apart than this start a new tempo count (ms). */
    clapResetMs: 2000,
    /** Taps needed for a tempo. */
    clapCount: 4,
  },
} as const;

export type GestureId =
  | 'select'
  | 'knob'
  | 'spread'
  | 'roll'
  | 'loop'
  | 'sync'
  | 'flip'
  | 'fist'
  | 'thumbsUp'
  | 'thumbsDown'
  | 'tilt'
  | 'swipe'
  | 'circle'
  | 'zoom'
  | 'dwell'
  | 'wave'
  | 'crossfader'
  | 'masterFilter'
  | 'drop'
  | 'clap'
  | 'panic';

/** Display names, in the order the settings panel lists them. */
export const GESTURE_NAMES: Record<GestureId, string> = {
  select: 'Finger count select',
  knob: 'Pinch and twist',
  spread: 'Finger spread (effect mix)',
  roll: 'Loop roll (thumb + middle)',
  loop: 'Loop (thumb + ring)',
  sync: 'Sync (thumb + pinky)',
  flip: 'Flip to play / pause',
  fist: 'Fist cue',
  thumbsUp: 'Thumbs up hot cue',
  thumbsDown: 'Thumbs down reset',
  tilt: 'Tilt tempo nudge',
  swipe: 'Swipe beat jump',
  circle: 'Circle jog',
  zoom: 'Point and push zoom',
  dwell: 'Dwell click',
  wave: 'Wave to dismiss',
  crossfader: 'Two-hand crossfader',
  masterFilter: 'Palms-facing master filter',
  drop: 'Push for drop',
  clap: 'Clap tap tempo',
  panic: 'Both fists panic',
};

export const GESTURE_IDS = Object.keys(GESTURE_NAMES) as GestureId[];

export type HoldId = 'count' | 'flip' | 'fist' | 'thumbs' | 'twoHand';
export const HOLD_NAMES: Record<HoldId, string> = {
  count: 'Finger count',
  flip: 'Flip',
  fist: 'Fist',
  thumbs: 'Thumbs up / down',
  twoHand: 'Two-hand poses',
};

export interface GestureSettings {
  /** 1..10; higher means smaller movements count. */
  sensitivity: number;
  holds: Record<HoldId, number>;
  enabled: Record<GestureId, boolean>;
}

export const DEFAULT_HOLDS: Record<HoldId, number> = {
  count: GESTURES.holds.count,
  flip: GESTURES.holds.flip,
  fist: GESTURES.holds.fist,
  thumbs: GESTURES.holds.thumbs,
  twoHand: GESTURES.holds.twoHand,
};

/** Multiplier derived from sensitivity: 1 at the default (6), up to ~1.5 at 10, down to ~0.6 at 1. */
export const sensitivityScale = (s: number) => Math.pow(1.1, s - 6);
