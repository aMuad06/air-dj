// Interactive tutorial: one gesture at a time. Shows the drawing, waits for
// the user to do it (detected from the live recognizer), confirms with a
// check, then moves on. Basics first; the advanced part is optional.
// Progress is remembered (store.ts wraps localStorage in try/catch).
import type { DeckId } from '../audio/deck';
import type { HandFeatures, Side } from '../gestures/features';
import type { HandEvent } from '../gestures/recognizer';
import type { TwoEvent } from '../gestures/twoHand';
import type { GestureMapper } from '../mapping';
import { loadTutorial, saveTutorial, type Settings } from '../store';
import { artFor, CATALOG, type GestureInfo } from './gestureArt';
import { $, el, icon, setText } from './dom';

const BASICS = ['open', 'select', 'knob', 'fader', 'flip'];
const ADVANCED = CATALOG.map((c) => c.id).filter((id) => !BASICS.includes(id));

interface Step {
  id: string;
  info?: GestureInfo;
  title: string;
  body: string;
  next: string;
  skip: string;
}

export interface TutorialHost {
  settings: Settings;
  mapper: GestureMapper;
  feats(): Partial<Record<Side, HandFeatures>>;
  deckHasTrack(id: DeckId): boolean;
}

export class Tutorial {
  private root = $('tutorial');
  private art = $('tutorial-art');
  private steps: Step[] = [];
  private i = 0;
  private part: 'basics' | 'advanced' = 'basics';
  private progress = loadTutorial();
  private doneAt = 0;
  private openSince = 0;
  private clutchStart: { side: Side; roll: number; y: number; spread: number } | null = null;
  private zoomSince = 0;
  private claps = 0;
  private lastFocus: HTMLElement | null = null;

  constructor(private h: TutorialHost) {
    $('tutorial-next').addEventListener('click', () => this.next());
    $('tutorial-skip').addEventListener('click', () => this.skip());
  }

  get open() {
    return !this.root.hidden;
  }

  get basicsSeen() {
    return this.progress.basicsSeen;
  }

  /** Starts a part, resuming at the first step not yet done (or from the top when replaying). */
  start(part: 'basics' | 'advanced', resume = true) {
    this.part = part;
    const ids = part === 'basics' ? BASICS : ADVANCED;
    this.steps = ids.map((id) => {
      const info = CATALOG.find((c) => c.id === id)!;
      return { id, info, title: info.name, body: info.how, next: 'Next', skip: part === 'basics' ? 'Skip tutorial' : 'Close' };
    });
    if (part === 'basics') {
      this.steps.push({ id: 'basicsDone', title: 'You have the basics', body: 'Choose a control with your fingers, pinch to grab it, and flip your hand to play. There are more gestures for loops, cues, effects and both hands.', next: 'More gestures', skip: 'Start mixing' });
    } else {
      this.steps.push({ id: 'allDone', title: 'That’s every gesture', body: 'Press G any time for the gesture guide. If one misfires, turn it off in Settings.', next: 'Done', skip: 'Close' });
    }
    this.i = resume ? Math.max(0, this.steps.findIndex((s) => !this.progress.done.includes(s.id))) : 0;
    this.lastFocus = document.activeElement as HTMLElement | null;
    this.root.hidden = false;
    this.render();
  }

  private get step(): Step | undefined {
    return this.steps[this.i];
  }

  private render() {
    const s = this.step;
    if (!s) return this.close();
    this.doneAt = 0;
    this.clutchStart = null;
    this.openSince = 0;
    this.zoomSince = 0;
    this.claps = 0;
    delete this.root.dataset.done;
    this.art.innerHTML = s.info ? artFor(s.id) : artFor(s.id === 'allDone' ? 'wave' : 'open');
    const check = el('div', { class: 'tutorial__check' }, [icon('check')]);
    this.art.append(check);
    const n = this.steps.length - 1;
    setText($('tutorial-eyebrow'), s.info ? `${this.part === 'basics' ? 'Basics' : 'Advanced'} · ${this.i + 1} of ${n}` : this.part === 'basics' ? 'Basics' : 'Advanced');
    setText($('tutorial-title'), s.title);
    setText($('tutorial-body'), s.info ? `${s.body} ${s.info.what}` : s.body);
    setText($('tutorial-status'), s.info ? 'Waiting for you…' : '');
    setText($('tutorial-next'), s.next);
    setText($('tutorial-skip'), s.skip);
    const dots = $('tutorial-dots');
    dots.textContent = '';
    this.steps.slice(0, n).forEach((st, j) => {
      const d = el('i');
      if (this.progress.done.includes(st.id)) d.dataset.done = '';
      if (j === this.i) d.dataset.current = '';
      dots.append(d);
    });
    // Disabled gestures can't be practiced: say so and let the user move on.
    if (s.info?.gesture && !this.h.settings.enabled[s.info.gesture]) setText($('tutorial-status'), 'This gesture is turned off in Settings.');
  }

  private complete() {
    const s = this.step;
    if (!s || this.doneAt) return;
    this.doneAt = performance.now();
    this.root.dataset.done = '';
    setText($('tutorial-status'), 'Got it');
    if (!this.progress.done.includes(s.id)) this.progress.done.push(s.id);
    saveTutorial(this.progress);
  }

  next() {
    const s = this.step;
    if (!s) return;
    if (s.id === 'basicsDone') {
      this.markBasics();
      this.start('advanced');
      return;
    }
    if (s.id === 'allDone') return this.close();
    this.i++;
    this.render();
  }

  skip() {
    this.markBasics();
    this.close();
  }

  private markBasics() {
    this.progress.basicsSeen = true;
    saveTutorial(this.progress);
  }

  close() {
    if (this.part === 'basics') this.markBasics();
    const hadFocus = this.root.contains(document.activeElement);
    this.root.hidden = true;
    if (hadFocus) (this.lastFocus && document.contains(this.lastFocus) ? this.lastFocus : $('btn-guide')).focus({ preventScroll: true });
  }

  /** Wave: dismisses the current step. Ignored while the wave step itself is being learned. */
  dismiss(): string {
    if (!this.open) return '';
    if (this.step?.id === 'wave' || this.doneAt) return '';
    if (this.step?.id === 'basicsDone' || this.step?.id === 'allDone') {
      this.skip();
      return 'Closed tutorial';
    }
    this.next();
    return 'Skipped';
  }

  // ---------- Detection ----------

  onEvent(side: Side | 'both', e: HandEvent | TwoEvent) {
    const s = this.step;
    if (!this.open || !s?.info || this.doneAt) return;
    const id = s.id;
    const t = e.type;
    const f = side !== 'both' ? this.h.feats()[side] : undefined;
    if (t === 'clutchStart' && f) this.clutchStart = { side: side as Side, roll: f.roll, y: f.palm.y, spread: f.spread };
    if (t === 'clutchEnd') this.clutchStart = null;
    const hit =
      (id === 'select' && t === 'select') ||
      (id === 'flip' && t === 'flip') ||
      (id === 'roll' && t === 'rollStart') ||
      (id === 'loop' && t === 'loop') ||
      (id === 'sync' && t === 'sync') ||
      (id === 'fist' && t === 'fist') ||
      (id === 'thumbsUp' && t === 'thumbsUp') ||
      (id === 'thumbsDown' && t === 'thumbsDown') ||
      (id === 'swipe' && t === 'swipe' && (e as { dir: string }).dir !== 'up' && (e as { dir: string }).dir !== 'down') ||
      (id === 'circle' && t === 'jogStart') ||
      (id === 'dwell' && t === 'dwell') ||
      (id === 'wave' && t === 'wave') ||
      (id === 'crossfader' && t === 'crossfaderStart') ||
      (id === 'masterFilter' && t === 'filterStart') ||
      (id === 'drop' && t === 'drop') ||
      (id === 'panic' && t === 'panic');
    if (id === 'clap' && t === 'clap' && ++this.claps >= 2) this.complete();
    if (hit) this.complete();
  }

  /** Per-frame checks for continuous gestures, auto-advance after the check, and live status. */
  tick(now: number) {
    if (!this.open) return;
    const s = this.step;
    if (!s) return;
    if (this.doneAt) {
      if (now - this.doneAt > 900) this.next();
      return;
    }
    if (!s.info) return;
    const feats = this.h.feats();
    const m = this.h.mapper;
    const sides = (['left', 'right'] as Side[]).filter((x) => feats[x]);
    const good = sides.filter((x) => feats[x]!.quality === 'good');

    switch (s.id) {
      case 'open': {
        const ok = good.some((x) => feats[x]!.shape === 'open' && feats[x]!.orientation === 'palm');
        if (ok) {
          this.openSince ||= now;
          if (now - this.openSince > 700) this.complete();
        } else this.openSince = 0;
        break;
      }
      case 'knob':
      case 'fader':
      case 'spread': {
        const c = this.clutchStart;
        const f = c && feats[c.side];
        if (!c || !f) break;
        const deck = m.deckFor(c.side);
        const slot = m.slot[deck];
        if (s.id === 'knob' && Math.abs(f.roll - c.roll) > 20) this.complete();
        if (s.id === 'fader' && (slot === 'volume' || slot === 'eq') && Math.abs(f.palm.y - c.y) > 0.05) this.complete();
        if (s.id === 'spread' && (slot === 'echo' || slot === 'fx2') && Math.abs(f.spread - c.spread) > 0.25) this.complete();
        break;
      }
      case 'tilt':
        if (sides.some((x) => m.rec[x].current === 'tilt' && Math.abs(m.rec[x].tiltAmount) > 0.4)) this.complete();
        break;
      case 'zoom':
        if (sides.some((x) => m.rec[x].current === 'zoom')) {
          this.zoomSince ||= now;
          if (now - this.zoomSince > 300) this.complete();
        } else this.zoomSince = 0;
        break;
    }
    if (this.doneAt) return;

    // Live status: what the system sees right now.
    let status: string;
    if (s.info.gesture && !this.h.settings.enabled[s.info.gesture]) status = 'This gesture is turned off in Settings.';
    else if (!sides.length) status = s.info.group === 'two' ? 'Raise both hands in front of the camera.' : 'Raise a hand in front of the camera.';
    else if (!good.length) status = 'Hold steady, and keep your whole hand in view.';
    else if (s.info.group === 'two' && good.length < 2) status = 'Now raise your other hand too.';
    else if ((s.id === 'flip' || s.id === 'roll' || s.id === 'drop') && !this.h.deckHasTrack('A') && !this.h.deckHasTrack('B')) status = 'Load a track to hear it. The gesture still counts.';
    else {
      const busy = good.map((x) => m.describe(x)).find((d) => d !== 'idle' && d !== 'releasing');
      status = busy ? `Seeing: ${busy.replace(/(\d+)%/, '· holding $1%')}` : 'Hand found. Your turn.';
    }
    setText($('tutorial-status'), status);
  }
}
