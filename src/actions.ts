// App-level verbs. Keyboard, mouse and gestures all call these, so every
// action behaves the same however it was triggered. Each returns a short
// message suitable for a toast ("Loop 4", "Hot cue 2 set"), or '' for none.
import type { DeckId } from './audio/deck';
import type { AudioEngine } from './audio/engine';
import { beatLabel, filterLabel, type Band } from './audio/effects';
import type { Settings } from './store';

export interface ActionHost {
  readonly engine: AudioEngine;
  readonly settings: Settings;
  update(patch: Partial<Settings>): void;
  openFile(deck: DeckId): void;
  loadDemos(): void;
  toggleRecord(): void;
  /** Shows the tapped tempo with an Apply button. */
  offerTempo(deck: DeckId, bpm: number, apply: () => void): void;
}

const fmtBeats = (b: number) => (b >= 1 ? String(b) : `1/${Math.round(1 / b)}`);

export class Actions {
  /** The deck that last had focus (for tap tempo and the drop). */
  focus: DeckId = 'A';
  private taps: { t: number; audio: number }[] = [];

  constructor(private h: ActionHost) {}

  private deck(id: DeckId) {
    this.focus = id;
    return this.h.engine.decks[id];
  }

  // ---------- Transport ----------

  play(id: DeckId): string {
    const d = this.deck(id);
    if (!d.track) return 'No track';
    d.togglePlay();
    return d.intendsToPlay ? 'Play' : 'Pause';
  }

  cue(id: DeckId): string {
    const d = this.deck(id);
    if (!d.track) return 'No track';
    const wasPlaying = d.intendsToPlay;
    d.cue();
    return wasPlaying ? 'Cue' : 'Cue set';
  }

  playFromCue(id: DeckId): string {
    const d = this.deck(id);
    if (!d.track) return '';
    d.playFromCue();
    return 'Play from cue';
  }

  sync(id: DeckId): string {
    const d = this.deck(id);
    switch (d.sync()) {
      case 'synced':
        return `Synced · ${d.effectiveBpm.toFixed(1)}`;
      case 'tempo':
        return `Tempo matched · ${d.effectiveBpm.toFixed(1)}`;
      case 'range':
        return `Out of tempo range (±${this.h.settings.tempoRange}%)`;
      default:
        return d.track ? 'Load the other deck first' : 'No track';
    }
  }

  // ---------- Loops ----------

  loop(id: DeckId): string {
    const d = this.deck(id);
    if (!d.track) return 'No track';
    d.toggleLoop();
    return d.loop ? `Loop ${fmtBeats(d.loop.beats)}` : 'Loop off';
  }

  resizeLoop(id: DeckId, factor: number): string {
    const d = this.deck(id);
    d.resizeLoop(factor);
    return `${d.loop ? 'Loop' : 'Loop size'} ${fmtBeats(d.loopBeats)}`;
  }

  jump(id: DeckId, dir: 1 | -1): string {
    const d = this.deck(id);
    if (!d.track) return 'No track';
    d.beatJump(dir);
    return `${dir > 0 ? 'Jump +' : 'Jump −'}${fmtBeats(d.loopBeats)}`;
  }

  roll(id: DeckId, beats: number | null): string {
    const d = this.deck(id);
    if (beats === null) {
      d.stopRoll();
      return '';
    }
    if (!d.playing) return '';
    d.startRoll(beats);
    return `Roll ${fmtBeats(beats)}`;
  }

  // ---------- Hot cues ----------

  hotCue(id: DeckId, i: number): string {
    const d = this.deck(id);
    const r = d.hotCue(i);
    if (r === 'set') return `Hot cue ${i + 1} set`;
    if (r === 'jump') return `Hot cue ${i + 1}`;
    return 'No track';
  }

  clearHotCue(id: DeckId, i: number): string {
    this.deck(id).clearHotCue(i);
    return `Hot cue ${i + 1} cleared`;
  }

  nextHotCue(id: DeckId): string {
    const d = this.deck(id);
    if (!d.track) return 'No track';
    const i = d.setNextHotCue();
    return i < 0 ? 'All hot cues are set' : `Hot cue ${i + 1} set`;
  }

  // ---------- Effects and mixer ----------

  toggleEcho(id: DeckId): string {
    const fx = this.deck(id).echo;
    fx.setOn(!fx.on);
    return fx.on ? `Echo ${fx.paramLabel()}` : 'Echo off';
  }

  toggleFx2(id: DeckId): string {
    const kind = this.h.settings.slot5;
    const fx = this.deck(id).fx2(kind);
    fx.setOn(!fx.on);
    const name = kind === 'reverb' ? 'Reverb' : 'Flanger';
    return fx.on ? `${name} ${fx.paramLabel()}` : `${name} off`;
  }

  resetFx(id: DeckId): string {
    this.deck(id).resetFx();
    return 'Loop and effects off';
  }

  setVolume(id: DeckId, v: number) {
    this.deck(id).setVolume(v);
  }

  setFilter(id: DeckId, v: number) {
    this.deck(id).setFilter(v);
    return filterLabel(v);
  }

  setEq(id: DeckId, band: Band, v: number) {
    this.deck(id).setEq(band, v);
  }

  setPitch(id: DeckId, v: number) {
    this.deck(id).setPitch(v);
  }

  echoLabel(id: DeckId) {
    return beatLabel(this.h.engine.decks[id].echo.beats);
  }

  // ---------- Global ----------

  crossfader(x: number) {
    this.h.engine.setCrossfader(x);
  }

  drop(): string {
    const at = this.h.engine.drop(this.focus);
    return at ? 'Drop' : 'Play a track first';
  }

  panic(): string {
    this.h.engine.panic();
    return 'Stopped';
  }

  quantize(): string {
    this.h.update({ quantize: !this.h.settings.quantize });
    return this.h.settings.quantize ? 'Quantize on' : 'Quantize off';
  }

  keyLock(): string {
    if (!this.h.engine.keyLockAvailable) return 'Key lock isn’t available in this browser';
    this.h.update({ keyLock: !this.h.settings.keyLock });
    return this.h.settings.keyLock ? 'Key lock on' : 'Key lock off';
  }

  record(): string {
    this.h.toggleRecord();
    return '';
  }

  load(id: DeckId) {
    this.focus = id;
    this.h.openFile(id);
  }

  /**
   * One tap of tap tempo. After four or more evenly spaced taps, offers the
   * tempo for the focused deck. Returns the running estimate for display.
   */
  tap(): string {
    const now = performance.now();
    const engine = this.h.engine;
    const last = this.taps[this.taps.length - 1];
    if (last && now - last.t > 2000) this.taps = [];
    this.taps.push({ t: now, audio: engine.ctx.currentTime });
    if (this.taps.length > 12) this.taps.shift();
    const n = this.taps.length;
    if (n < 4) return `Tap ${n}`;
    const gaps = this.taps.slice(1).map((x, i) => x.t - this.taps[i].t).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    let bpm = 60000 / median;
    while (bpm < 70) bpm *= 2;
    while (bpm > 180) bpm /= 2;
    bpm = Math.round(bpm * 10) / 10;
    const id = this.focus;
    const lastTap = this.taps[n - 1].audio;
    this.h.offerTempo(id, bpm, () => this.applyTempo(id, bpm, lastTap));
    return `${bpm.toFixed(1)} BPM`;
  }

  /** Sets a deck's grid tempo, moving the nearest beat onto the last tap if it is playing. */
  applyTempo(id: DeckId, bpm: number, tapAudioTime: number) {
    const d = this.h.engine.decks[id];
    const t = d.track;
    if (!t) return;
    let anchor = t.anchor;
    if (d.playing) {
      const pos = d.position(tapAudioTime - d.outputDelay);
      const spb = 60 / bpm;
      const beat = Math.round((pos - t.anchor) / (60 / t.bpm));
      anchor = pos - beat * spb;
    }
    d.setGrid(bpm, anchor);
    this.taps = [];
  }
}
