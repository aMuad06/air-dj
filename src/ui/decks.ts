// Deck panels (lower corners) and waveform lanes (top center).
// Builds the markup for both decks from one template, binds clicks, drags and
// keys, and updates only what changed once per frame.
import type { Actions } from '../actions';
import type { Deck, DeckId } from '../audio/deck';
import { BANDS, filterLabel, type Band } from '../audio/effects';
import type { AudioEngine } from '../audio/engine';
import type { Settings } from '../store';
import { ACTION_LABELS, keyFor } from './shortcuts';
import { el, fmtTime, hydrate, pct, setAttr, setIcon, setLabel, setText } from './dom';

export type ControlSlot = 'volume' | 'filter' | 'eq' | 'echo' | 'fx2' | null;

export interface DeckViewHost {
  actions: Actions;
  engine: AudioEngine;
  settings: Settings;
  loadFile(file: File, deck: DeckId): void;
  loadFiles(files: File[]): void;
}

interface MiniSpec {
  key: 'volume' | 'filter' | Band | 'tempo';
  label: string;
  bipolar: boolean;
  def: number;
}

const MINIS: MiniSpec[] = [
  { key: 'volume', label: 'Vol', bipolar: false, def: 0.85 },
  { key: 'filter', label: 'Filter', bipolar: true, def: 0 },
  { key: 'low', label: 'Low', bipolar: true, def: 0.5 },
  { key: 'mid', label: 'Mid', bipolar: true, def: 0.5 },
  { key: 'high', label: 'High', bipolar: true, def: 0.5 },
  { key: 'tempo', label: 'Tempo', bipolar: true, def: 0 },
];

/** A vertical mini fader: drag, arrow keys, double-click to reset. Values are normalized 0..1. */
class Mini {
  readonly root: HTMLElement;
  private fill: HTMLElement;
  private v = -1;

  constructor(
    readonly spec: MiniSpec,
    deck: DeckId,
    private get: () => number,
    private set: (v01: number) => void,
    private text: () => string,
  ) {
    this.fill = el('div', { class: 'mini__fill' });
    const track = el('div', { class: 'mini__track' }, [this.fill]);
    if (spec.bipolar) track.append(el('div', { class: 'mini__center' }));
    this.root = el(
      'div',
      {
        class: 'mini',
        role: 'slider',
        tabindex: '0',
        'aria-label': `Deck ${deck} ${spec.key === 'tempo' ? 'tempo' : spec.label.toLowerCase()}`,
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'data-control': spec.key,
      },
      [track, el('span', { class: 'mini__label', text: spec.label })],
    );
    if (spec.bipolar) this.root.dataset.bipolar = '';
    this.bind();
  }

  private bind() {
    const r = this.root;
    let startY = 0;
    let startV = 0;
    r.addEventListener('pointerdown', (e) => {
      r.setPointerCapture(e.pointerId);
      startY = e.clientY;
      startV = this.get();
      r.focus({ preventScroll: true });
    });
    r.addEventListener('pointermove', (e) => {
      if (!r.hasPointerCapture(e.pointerId)) return;
      const scale = e.shiftKey ? 600 : 160;
      this.set(Math.min(1, Math.max(0, startV - (e.clientY - startY) / scale)));
    });
    r.addEventListener('dblclick', () => this.set(this.norm(this.spec.def)));
    r.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.01 : 0.05;
      let v = this.get();
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') v += step;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') v -= step;
      else if (e.key === 'Home') v = 0;
      else if (e.key === 'End') v = 1;
      else if (e.key === 'Delete' || e.key === 'Backspace' || e.key === 'Enter') v = this.norm(this.spec.def);
      else return;
      e.preventDefault();
      e.stopPropagation();
      this.set(Math.min(1, Math.max(0, v)));
    });
  }

  /** Bipolar controls store -1..1 for filter/tempo; convert defaults to 0..1. */
  private norm(def: number) {
    return this.spec.key === 'filter' || this.spec.key === 'tempo' ? (def + 1) / 2 : def;
  }

  update() {
    const v = this.get();
    if (Math.abs(v - this.v) < 1e-4) return;
    this.v = v;
    if (this.spec.bipolar) {
      const d = (v - 0.5) * 2;
      this.fill.style.transform = `scaleY(${Math.abs(d).toFixed(3)})`;
      setAttr(this.root, 'data-neg', d < 0 ? '' : null);
    } else {
      this.fill.style.transform = `scaleY(${v.toFixed(3)})`;
    }
    setAttr(this.root, 'data-kill', BANDS.includes(this.spec.key as Band) && v < 0.02 ? '' : null);
    this.root.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    this.root.setAttribute('aria-valuetext', this.text());
  }
}

export class DeckView {
  readonly root: HTMLElement;
  readonly lane: HTMLElement;
  readonly mainCanvas: HTMLCanvasElement;
  readonly overviewCanvas: HTMLCanvasElement;
  private q: Record<string, HTMLElement> = {};
  private minis: Mini[] = [];
  private cues: HTMLButtonElement[] = [];
  private beats: HTMLElement[] = [];
  /** Waveform zoom: seconds visible in the main lane. */
  zoom = 8;
  /** Control slot the gesture hand has selected, highlighted in the panel. */
  activeSlot: ControlSlot = null;
  activeBand: Band | null = null;
  private loading = false;

  constructor(
    readonly id: DeckId,
    private h: DeckViewHost,
  ) {
    this.root = document.getElementById(`deck-${id.toLowerCase()}`)!;
    this.lane = el('div', { class: 'lane', 'data-deck': id, role: 'group', 'aria-label': `Deck ${id} waveform` });
    this.mainCanvas = el('canvas', { 'aria-hidden': 'true' });
    this.overviewCanvas = el('canvas', { 'aria-hidden': 'true' });
    this.build();
    hydrate(this.root);
    hydrate(this.lane);
    this.bind();
  }

  private get deck(): Deck {
    return this.h.engine.decks[this.id];
  }

  // ---------- Markup ----------

  private btn(act: string, cls: string, content: { icon?: string; text?: string }, tipAction?: Parameters<typeof keyFor>[0]) {
    const b = el('button', { class: `btn ${cls}`, 'data-act': act, type: 'button' });
    if (content.icon) b.dataset.icon = content.icon;
    if (content.text) b.append(el('span', { text: content.text }));
    if (tipAction) {
      b.dataset.tip = ACTION_LABELS[tipAction];
      const k = keyFor(tipAction, this.id);
      if (k) {
        b.dataset.kbd = k;
        b.setAttribute('aria-keyshortcuts', k);
      }
      b.setAttribute('aria-label', `${ACTION_LABELS[tipAction]}, deck ${this.id}`);
    }
    b.dataset.dwell = '';
    return b;
  }

  private build() {
    const id = this.id;
    const q = this.q;
    const r = this.root;

    q.pulse = el('div', { class: 'deck__pulse', 'aria-hidden': 'true' });
    q.analyzing = el('div', { class: 'deck__analyzing', role: 'progressbar', 'aria-label': `Analyzing track for deck ${id}`, hidden: '' }, [el('div')]);

    q.title = el('p', { class: 'deck__title', text: 'No track loaded' });
    q.artist = el('p', { class: 'deck__artist', text: `Drop a file here or press ${keyFor('load', id)}` });
    const head = el('div', { class: 'deck__head' }, [
      el('span', { class: 'deck__badge', text: id, 'aria-hidden': 'true' }),
      el('div', { class: 'deck__track' }, [q.title, q.artist]),
      this.btn('load', 'btn--icon', { icon: 'folder' }, 'load'),
    ]);

    q.bpm = el('b', { text: '—' });
    q.tempo = el('span', { class: 'stat stat--tempo', text: '+0.0%' });
    q.keylock = el('button', { class: 'chip', type: 'button', 'data-act': 'keyLock', 'aria-pressed': 'false', 'data-dwell': '', text: 'Key' });
    q.elapsed = el('span', { text: '0:00' });
    q.remain = el('span', { text: '-0:00' });
    const stats = el('div', { class: 'deck__stats' }, [
      el('span', { class: 'stat stat--bpm' }, [q.bpm, el('small', { text: 'BPM' })]),
      q.tempo,
      q.keylock,
      el('span', { class: 'stat stat--time', 'aria-label': 'Elapsed and remaining time' }, [q.elapsed, q.remain]),
    ]);

    const beats = el('div', { class: 'phase__beats', 'aria-hidden': 'true' });
    for (let i = 0; i < 4; i++) {
      const b = el('i');
      this.beats.push(b);
      beats.append(b);
    }
    q.offset = el('div', { class: 'phase__offset', title: 'Beat offset to the other deck' }, [el('div', { class: 'phase__center' }), el('div', { class: 'phase__marker' })]);
    q.marker = q.offset.lastElementChild as HTMLElement;
    q.phase = el('div', { class: 'phase', role: 'img', 'aria-label': 'Beat phase' }, [beats, q.offset]);

    q.play = this.btn('play', 'btn--deck btn--icon', { icon: 'play' }, 'play');
    q.cue = this.btn('cue', 'btn--deck', { text: 'Cue' }, 'cue');
    q.sync = this.btn('sync', 'btn--deck', { text: 'Sync' }, 'sync');
    q.loop = this.btn('loop', 'btn--deck', { icon: 'repeat', text: '4' }, 'loop');
    q.loopSize = q.loop.querySelector('span')!;
    const loopctl = el('div', { class: 'loopctl', role: 'group', 'aria-label': 'Loop' }, [
      this.btn('loopHalf', 'btn--icon', { icon: 'minus' }, 'loopHalf'),
      q.loop,
      this.btn('loopDouble', 'btn--icon', { icon: 'plus' }, 'loopDouble'),
    ]);
    const transport = el('div', { class: 'deck__row' }, [q.play, q.cue, q.sync, el('span', { class: 'deck__spacer' }), loopctl]);

    const cues = el('div', { class: 'deck__cues', role: 'group', 'aria-label': 'Hot cues' });
    for (let i = 0; i < 4; i++) {
      const action = `hot${i + 1}` as 'hot1';
      const k = keyFor(action, id);
      const b = el('button', {
        class: 'cue',
        type: 'button',
        'data-act': 'hot',
        'data-i': String(i),
        'data-dwell': '',
        'data-tip': `Hot cue ${i + 1} · Shift-click to clear`,
        'data-kbd': k,
        'aria-keyshortcuts': k,
        'aria-label': `Hot cue ${i + 1}, empty`,
      });
      b.append(el('span', { text: String(i + 1) }));
      this.cues.push(b);
      cues.append(b);
    }
    cues.append(el('span', { class: 'deck__sep', 'aria-hidden': 'true' }));
    cues.append(this.btn('jumpBack', 'btn--icon', { icon: 'chevrons-left' }, 'jumpBack'));
    cues.append(this.btn('jumpFwd', 'btn--icon', { icon: 'chevrons-right' }, 'jumpFwd'));

    const mixer = el('div', { class: 'deck__mixer', role: 'group', 'aria-label': 'Mixer' });
    for (const spec of MINIS) {
      const m = this.makeMini(spec);
      this.minis.push(m);
      mixer.append(m.root);
    }

    q.echo = el('button', { class: 'fx', type: 'button', 'data-act': 'echo', 'aria-pressed': 'false', 'data-dwell': '' }, [
      el('span', { class: 'fx__name', text: 'Echo' }),
      el('span', { class: 'fx__val', text: '1/2' }),
      el('span', { class: 'fx__mix', 'aria-hidden': 'true' }),
    ]);
    q.fx2 = el('button', { class: 'fx', type: 'button', 'data-act': 'fx2', 'aria-pressed': 'false', 'data-dwell': '' }, [
      el('span', { class: 'fx__name', text: 'Reverb' }),
      el('span', { class: 'fx__val', text: '3.0 s' }),
      el('span', { class: 'fx__mix', 'aria-hidden': 'true' }),
    ]);
    for (const [b, a] of [[q.echo, 'echo'], [q.fx2, 'fx2']] as const) {
      b.dataset.tip = ACTION_LABELS[a];
      b.dataset.kbd = keyFor(a, id);
      b.setAttribute('aria-keyshortcuts', keyFor(a, id));
    }
    const fx = el('div', { class: 'deck__fx', role: 'group', 'aria-label': 'Effects' }, [q.echo, q.fx2]);

    r.append(q.pulse, q.analyzing, head, stats, q.phase, transport, cues, mixer, fx);
    r.dataset.empty = '';

    // Waveform lane
    q.laneMain = el('div', { class: 'lane__main' }, [this.mainCanvas]);
    q.laneOverview = el('div', { class: 'lane__overview', role: 'slider', tabindex: '-1', 'aria-label': `Deck ${id} track position` }, [this.overviewCanvas]);
    q.laneEmpty = el('div', { class: 'lane__empty' }, [
      el('span', { text: `No track on Deck ${id}` }),
      this.btn('load', 'btn--secondary btn--sm', { text: 'Load' }),
    ]);
    q.laneProgress = el('div', { class: 'lane__progress', hidden: '' }, [el('div')]);
    q.laneMain.append(q.laneEmpty, q.laneProgress);
    this.lane.append(el('span', { class: 'lane__badge', text: id, 'aria-hidden': 'true' }), q.laneMain, q.laneOverview);
  }

  private makeMini(spec: MiniSpec): Mini {
    const a = this.h.actions;
    const id = this.id;
    const d = () => this.deck;
    const get = (): number => {
      switch (spec.key) {
        case 'volume':
          return d().volume;
        case 'filter':
          return (d().filter.value + 1) / 2;
        case 'tempo':
          return (d().pitch + 1) / 2;
        default:
          return d().eq.values[spec.key];
      }
    };
    const set = (v: number) => {
      switch (spec.key) {
        case 'volume':
          return a.setVolume(id, v);
        case 'filter':
          return a.setFilter(id, Math.abs(v - 0.5) < 0.02 ? 0 : v * 2 - 1);
        case 'tempo':
          return a.setPitch(id, Math.abs(v - 0.5) < 0.01 ? 0 : v * 2 - 1);
        default:
          return a.setEq(id, spec.key, Math.abs(v - 0.5) < 0.02 ? 0.5 : v);
      }
    };
    const text = (): string => {
      switch (spec.key) {
        case 'volume':
          return pct(d().volume);
        case 'filter':
          return filterLabel(d().filter.value);
        case 'tempo':
          return `${d().pitch >= 0 ? '+' : ''}${(d().pitch * this.h.settings.tempoRange).toFixed(1)}%`;
        default: {
          const v = d().eq.values[spec.key];
          return v < 0.02 ? 'Kill' : `${v >= 0.5 ? '+' : ''}${Math.round((v - 0.5) * 200)}%`;
        }
      }
    };
    return new Mini(spec, id, get, set, text);
  }

  // ---------- Events ----------

  private bind() {
    const a = this.h.actions;
    const id = this.id;
    const onClick = (e: MouseEvent) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!t || (t as HTMLButtonElement).disabled) return;
      a.focus = id;
      switch (t.dataset.act) {
        case 'load':
          return a.load(id);
        case 'play':
          return void a.play(id);
        case 'cue':
          return void a.cue(id);
        case 'sync':
          return void a.sync(id);
        case 'loop':
          return void a.loop(id);
        case 'loopHalf':
          return void a.resizeLoop(id, 0.5);
        case 'loopDouble':
          return void a.resizeLoop(id, 2);
        case 'jumpBack':
          return void a.jump(id, -1);
        case 'jumpFwd':
          return void a.jump(id, 1);
        case 'echo':
          return void a.toggleEcho(id);
        case 'fx2':
          return void a.toggleFx2(id);
        case 'keyLock':
          return void a.keyLock();
        case 'hot': {
          const i = Number(t.dataset.i);
          if (e.shiftKey || e.altKey) a.clearHotCue(id, i);
          else a.hotCue(id, i);
          return;
        }
      }
    };
    this.root.addEventListener('click', onClick);
    this.lane.addEventListener('click', onClick);

    // Click or drag on the overview to seek.
    const ov = this.q.laneOverview;
    const seekTo = (e: PointerEvent) => {
      const t = this.deck.track;
      if (!t) return;
      const r = ov.getBoundingClientRect();
      this.deck.seek(((e.clientX - r.left) / r.width) * t.duration, undefined);
    };
    ov.addEventListener('pointerdown', (e) => {
      ov.setPointerCapture(e.pointerId);
      seekTo(e);
    });
    ov.addEventListener('pointermove', (e) => {
      if (ov.hasPointerCapture(e.pointerId)) seekTo(e);
    });

    // Scroll on the main waveform zooms.
    this.q.laneMain.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.setZoom(this.zoom * Math.exp(e.deltaY * 0.002));
      },
      { passive: false },
    );

    // Drag and drop onto this deck or its lane.
    for (const target of [this.root, this.lane]) {
      target.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        target.dataset.drop = 'on';
      });
      target.addEventListener('dragleave', () => delete target.dataset.drop);
      target.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        delete target.dataset.drop;
        const files = [...(e.dataTransfer?.files ?? [])];
        if (files.length > 1) this.h.loadFiles(files);
        else if (files[0]) this.h.loadFile(files[0], id);
      });
    }
  }

  setZoom(seconds: number) {
    this.zoom = Math.min(32, Math.max(2, seconds));
  }

  // ---------- State ----------

  /** Shows analysis progress (0..1), or hides it with null. */
  setLoading(p: number | null) {
    this.loading = p !== null;
    for (const [wrap, bar] of [
      [this.q.analyzing, this.q.analyzing.firstElementChild as HTMLElement],
      [this.q.laneProgress, this.q.laneProgress.firstElementChild as HTMLElement],
    ]) {
      wrap.hidden = p === null;
      if (p !== null) {
        bar.style.transform = `scaleX(${p.toFixed(3)})`;
        wrap.setAttribute('aria-valuenow', String(Math.round(p * 100)));
      }
    }
    if (p !== null) {
      setText(this.q.title, 'Analyzing…');
      setText(this.q.artist, 'Finding the tempo and beat grid');
      const empty = this.q.laneEmpty.firstElementChild as HTMLElement;
      setText(empty, 'Analyzing…');
    }
  }

  /** Reflects deck state in the panel. Cheap: only touches what changed. */
  update(reducedMotion: boolean) {
    const d = this.deck;
    const t = d.track;
    const q = this.q;
    const s = this.h.settings;

    setAttr(this.root, 'data-empty', t ? null : '');
    q.laneEmpty.hidden = !!t || this.loading;
    if (!this.loading) {
      setText(q.title, t ? t.title : 'No track loaded');
      setText(q.artist, t ? t.artist || 'Unknown artist' : `Drop a file here or press ${keyFor('load', this.id)}`);
      setText(q.laneEmpty.firstElementChild!, `No track on Deck ${this.id}`);
    }

    setText(q.bpm, t ? d.effectiveBpm.toFixed(1) : '—');
    const offset = (d.rate - 1) * 100;
    setText(q.tempo, `${offset >= 0 ? '+' : '−'}${Math.abs(offset).toFixed(1)}%`);
    q.keylock.toggleAttribute('disabled', !this.h.engine.keyLockAvailable);
    setAttr(q.keylock, 'aria-pressed', String(d.keyLock));
    setAttr(q.keylock, 'aria-label', this.h.engine.keyLockAvailable ? `Key lock ${d.keyLock ? 'on' : 'off'}` : 'Key lock unavailable in this browser');

    const pos = t ? d.audiblePosition() : 0;
    setText(q.elapsed, fmtTime(pos));
    setText(q.remain, `-${fmtTime(t ? t.duration - pos : 0)}`);

    // Beat phase: current beat in the bar, and offset to the other deck.
    const beat = t ? d.beatAt(pos) : 0;
    const inBar = ((Math.floor(beat) % 4) + 4) % 4;
    this.beats.forEach((b, i) => setAttr(b, 'data-on', t && i === inBar ? '' : null));
    const off = d.phaseOffset();
    if (off === null) {
      setAttr(q.offset, 'data-state', null);
    } else {
      setAttr(q.offset, 'data-state', Math.abs(off) < 0.03 ? 'aligned' : 'off');
      q.marker.style.transform = `translateX(${(off * 2 * (q.offset.clientWidth / 2 - 3)).toFixed(1)}px)`;
    }
    const phaseText = off === null ? `Beat ${inBar + 1} of 4` : `Beat ${inBar + 1} of 4, ${Math.abs(off) < 0.03 ? 'in phase' : `${off > 0 ? 'ahead' : 'behind'} by ${Math.round(Math.abs(off) * 100)}% of a beat`}`;
    setAttr(q.phase, 'aria-label', phaseText);

    // Beat pulse (opacity only).
    if (!reducedMotion && t && d.playing) {
      const ph = beat - Math.floor(beat);
      const strength = inBar === 0 ? 0.9 : 0.45;
      q.pulse.style.opacity = (Math.pow(1 - ph, 4) * strength).toFixed(3);
    } else if (q.pulse.style.opacity !== '0') q.pulse.style.opacity = '0';

    // Transport
    const intends = d.intendsToPlay;
    setIcon(q.play, intends ? 'pause' : 'play');
    setLabel(q.play, `${intends ? 'Pause' : 'Play'}, deck ${this.id}`, intends ? 'Pause' : 'Play');
    setAttr(q.play, 'data-state', d.pending ? 'pending' : intends ? 'on' : null);
    q.play.toggleAttribute('disabled', !t);
    for (const b of [q.cue, q.sync]) (b as HTMLButtonElement).disabled = !t;
    const other = this.h.engine.other(this.id);
    (q.sync as HTMLButtonElement).disabled = !t || !other.track;
    setAttr(q.sync, 'data-state', off !== null && Math.abs(off) < 0.03 && Math.abs(d.effectiveBpm - other.effectiveBpm) < 0.05 ? 'on' : null);

    const fmt = (b: number) => (b >= 1 ? String(b) : `1/${Math.round(1 / b)}`);
    setText(q.loopSize, d.rollBeats ? fmt(d.rollBeats) : fmt(d.loopBeats));
    setAttr(q.loop, 'aria-pressed', String(!!d.loop || !!d.rollBeats));
    setLabel(q.loop, d.loop ? `Exit ${fmt(d.loop.beats)}-beat loop, deck ${this.id}` : `Loop ${fmt(d.loopBeats)} beats, deck ${this.id}`, d.loop ? 'Exit loop' : 'Loop on');

    this.cues.forEach((b, i) => {
      const c = d.hotCues[i];
      setAttr(b, 'data-set', c !== null ? '' : null);
      b.disabled = !t;
      setAttr(b, 'aria-label', c !== null ? `Hot cue ${i + 1} at ${fmtTime(c)}. Shift-click to clear` : `Set hot cue ${i + 1}`);
    });

    for (const m of this.minis) {
      m.update();
      const k = m.spec.key;
      const active =
        (this.activeSlot === 'volume' && k === 'volume') ||
        (this.activeSlot === 'filter' && k === 'filter') ||
        (this.activeSlot === 'eq' && (this.activeBand ? k === this.activeBand : BANDS.includes(k as Band)));
      setAttr(m.root, 'data-active', active ? '' : null);
    }

    // Effects
    const fx2 = d.fx2(s.slot5);
    this.fxButton(q.echo, 'Echo', d.echo.on, d.echo.paramLabel(), d.echo.mix, this.activeSlot === 'echo');
    this.fxButton(q.fx2, s.slot5 === 'reverb' ? 'Reverb' : 'Flanger', fx2.on, fx2.paramLabel(), fx2.mix, this.activeSlot === 'fx2');
  }

  private fxButton(b: HTMLElement, name: string, on: boolean, val: string, mix: number, active: boolean) {
    setText(b.children[0], name);
    setText(b.children[1], on ? `${val} · ${pct(mix)}` : val);
    (b.children[2] as HTMLElement).style.transform = `scaleX(${mix.toFixed(3)})`;
    setAttr(b, 'aria-pressed', String(on));
    setAttr(b, 'aria-label', `${name} ${on ? 'on' : 'off'}, ${val}, mix ${pct(mix)}, deck ${this.id}`);
    setAttr(b, 'data-active', active ? '' : null);
  }
}
