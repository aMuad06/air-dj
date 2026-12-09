// Persisted settings and tutorial progress. Every change applies at once and
// is saved; storage failures (private mode, blocked) are ignored.
import { DEFAULT_HOLDS, GESTURE_IDS, type GestureId, type GestureSettings, type HoldId } from './gestures/config';

export interface Settings extends GestureSettings {
  tempoRange: 8 | 16;
  keyLock: boolean;
  quantize: boolean;
  swapHands: boolean;
  slot5: 'reverb' | 'flanger';
  showVideo: boolean;
  showSkeleton: boolean;
  mirror: boolean;
  practice: boolean;
}

const KEY = 'air-dj:settings';
const TUTORIAL_KEY = 'air-dj:tutorial';

export const DEFAULTS: Settings = {
  tempoRange: 8,
  keyLock: false,
  quantize: true,
  swapHands: false,
  slot5: 'reverb',
  showVideo: true,
  showSkeleton: false,
  mirror: true,
  practice: false,
  sensitivity: 6,
  holds: { ...DEFAULT_HOLDS },
  enabled: Object.fromEntries(GESTURE_IDS.map((id) => [id, true])) as Record<GestureId, boolean>,
};

export function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: settings just won't persist */
  }
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function loadSettings(): Settings {
  const s: Settings = structuredClone(DEFAULTS);
  try {
    const p = JSON.parse(read(KEY) ?? '{}') as Partial<Settings>;
    if (p.tempoRange === 8 || p.tempoRange === 16) s.tempoRange = p.tempoRange;
    for (const k of ['keyLock', 'quantize', 'swapHands', 'showVideo', 'showSkeleton', 'mirror', 'practice'] as const) {
      if (typeof p[k] === 'boolean') s[k] = p[k];
    }
    if (p.slot5 === 'reverb' || p.slot5 === 'flanger') s.slot5 = p.slot5;
    if (typeof p.sensitivity === 'number') s.sensitivity = clamp(Math.round(p.sensitivity), 1, 10);
    if (p.holds && typeof p.holds === 'object') {
      for (const k of Object.keys(DEFAULT_HOLDS) as HoldId[]) {
        const v = p.holds[k];
        if (typeof v === 'number') s.holds[k] = clamp(Math.round(v), 80, 1500);
      }
    }
    if (p.enabled && typeof p.enabled === 'object') {
      for (const id of GESTURE_IDS) if (typeof p.enabled[id] === 'boolean') s.enabled[id] = p.enabled[id];
    }
  } catch {
    /* corrupt JSON: defaults */
  }
  return s;
}

export function saveSettings(s: Settings) {
  write(KEY, JSON.stringify(s));
}

// ---------- Tutorial progress ----------

export interface TutorialProgress {
  /** Ids of completed steps. */
  done: string[];
  /** True once the user finished or skipped the basics. */
  basicsSeen: boolean;
}

export function loadTutorial(): TutorialProgress {
  try {
    const p = JSON.parse(read(TUTORIAL_KEY) ?? '{}') as Partial<TutorialProgress>;
    return {
      done: Array.isArray(p.done) ? p.done.filter((x): x is string => typeof x === 'string') : [],
      basicsSeen: p.basicsSeen === true,
    };
  } catch {
    return { done: [], basicsSeen: false };
  }
}

export function saveTutorial(t: TutorialProgress) {
  write(TUTORIAL_KEY, JSON.stringify(t));
}
