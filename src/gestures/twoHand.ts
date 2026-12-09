// Two-hand gestures: crossfader, master filter, drop, clap tap tempo, panic.
// While any of these is active (or being held toward firing), the per-hand
// recognizers are suppressed: two-hand gestures take priority.
import { GESTURES as G, sensitivityScale } from './config';
import type { HandFeatures, TwoHandFeatures } from './features';
import type { RecognizerSettings } from './recognizer';

export type TwoMode = 'none' | 'crossfader' | 'filter' | 'filterHold' | 'panicHold' | 'panicLatched';

export type TwoEvent =
  | { type: 'crossfaderStart' }
  | { type: 'crossfaderEnd' }
  | { type: 'filterStart' }
  | { type: 'filterEnd' }
  | { type: 'drop' }
  | { type: 'clap' }
  | { type: 'panic' };

export class TwoHandRecognizer {
  mode: TwoMode = 'none';
  /** Crossfader: hands' midpoint x (user space) this frame, and at the start of the gesture. */
  midX = 0;
  startMidX = 0;
  /** Master filter amount 0 (open) .. 1 (closed) while active. */
  filterAmount = 0;
  /** 0..1 progress of a hold (palms facing, both fists). */
  holdProgress = 0;
  private since = 0;
  private lostSince = 0;
  private dropSince = 0;
  private lastDrop = -Infinity;
  private clapArmed = true;
  private lastClap = -Infinity;

  /** Returns events, and whether single-hand gestures should be suppressed this frame. */
  update(L: HandFeatures | undefined, R: HandFeatures | undefined, two: TwoHandFeatures | null, t: number, s: RecognizerSettings): { events: TwoEvent[]; suppress: boolean } {
    const ev: TwoEvent[] = [];
    const on = s.enabled;
    const T = G.twoHand;
    const sens = sensitivityScale(s.sensitivity);
    const ok = !!L && !!R && !!two && L.quality === 'good' && R.quality === 'good' && L.settled && R.settled;

    if (!ok) {
      this.end(ev);
      return { events: ev, suppress: false };
    }

    // ---- Clap: hands meeting fast. One-shot; doesn't suppress. ----
    if (on.clap) {
      if (two.distance > T.clapRearm) this.clapArmed = true;
      if (this.clapArmed && two.closing > T.clapSpeed / sens && two.distance < T.clapDistance && t - this.lastClap > 0.18) {
        this.clapArmed = false;
        this.lastClap = t;
        ev.push({ type: 'clap' });
      }
    }

    // ---- Drop: both open palms pushed toward the camera. ----
    if (on.drop && this.mode === 'none') {
      const pushing = L.shape === 'open' && R.shape === 'open' && L.orientation === 'palm' && R.orientation === 'palm' && L.depthRate > T.dropRate / sens && R.depthRate > T.dropRate / sens;
      if (pushing) {
        if (!this.dropSince) this.dropSince = t;
        if (t - this.dropSince >= T.dropHoldMs / 1000 && t - this.lastDrop > T.dropCooldownMs / 1000) {
          this.lastDrop = t;
          ev.push({ type: 'drop' });
        }
      } else this.dropSince = 0;
    }

    const bothPinch = L.pinchFinger === 0 && R.pinchFinger === 0;
    const bothFists = L.shape === 'fist' && R.shape === 'fist';
    const facing = two.palmsFacing;

    switch (this.mode) {
      case 'none':
        if (on.crossfader && bothPinch) {
          this.mode = 'crossfader';
          this.startMidX = this.midX = two.mid.x;
          ev.push({ type: 'crossfaderStart' });
        } else if (on.panic && bothFists) {
          this.mode = 'panicHold';
          this.since = t;
        } else if (on.masterFilter && facing) {
          this.mode = 'filterHold';
          this.since = t;
        }
        break;
      case 'crossfader':
        this.midX = two.mid.x;
        if (!bothPinch) this.end(ev);
        break;
      case 'panicHold':
        this.holdProgress = Math.min(1, (t - this.since) / (G.holds.panic / 1000));
        if (!bothFists) this.end(ev);
        else if (this.holdProgress >= 1) {
          this.mode = 'panicLatched';
          ev.push({ type: 'panic' });
        }
        break;
      case 'panicLatched':
        if (!bothFists) this.end(ev);
        break;
      case 'filterHold':
        this.holdProgress = Math.min(1, (t - this.since) / (s.holds.twoHand / 1000));
        if (!facing) this.end(ev);
        else if (this.holdProgress >= 1) {
          this.mode = 'filter';
          this.lostSince = 0;
          ev.push({ type: 'filterStart' });
        }
        break;
      case 'filter':
        if (facing) {
          this.lostSince = 0;
          const k = (two.distance - T.filterClosed) / (T.filterOpen - T.filterClosed);
          this.filterAmount = 1 - Math.min(1, Math.max(0, k));
        } else {
          // Brief dropouts of the side-on pose don't end the gesture.
          if (!this.lostSince) this.lostSince = t;
          if (t - this.lostSince > 0.15) this.end(ev);
        }
        break;
    }

    const suppress = this.mode !== 'none' || bothFists || bothPinch || (facing && on.masterFilter) || !!this.dropSince;
    return { events: ev, suppress };
  }

  private end(ev: TwoEvent[]) {
    if (this.mode === 'crossfader') ev.push({ type: 'crossfaderEnd' });
    if (this.mode === 'filter') ev.push({ type: 'filterEnd' });
    this.mode = 'none';
    this.holdProgress = 0;
    this.filterAmount = 0;
    this.dropSince = 0;
  }

  describe(): string {
    return this.mode === 'none' ? '' : this.mode;
  }
}
