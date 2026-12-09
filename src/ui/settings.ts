// Settings panel. Built from data so every option, gesture switch and shortcut
// stays in sync with the code that uses it. Changes apply instantly and persist.
import type { DeckId } from '../audio/deck';
import type { AudioEngine } from '../audio/engine';
import { GESTURE_IDS, GESTURE_NAMES, HOLD_NAMES, type HoldId } from '../gestures/config';
import type { Settings } from '../store';
import { $, el, hydrate, setAttr, setText } from './dom';
import { ACTION_LABELS, SHORTCUTS, type ActionId } from './shortcuts';

export interface SettingsHost {
  settings: Settings;
  engine: AudioEngine;
  update(patch: Partial<Settings>): void;
  replayTutorial(part: 'basics' | 'advanced'): void;
}

type SwitchKey = 'keyLock' | 'quantize' | 'swapHands' | 'showVideo' | 'showSkeleton' | 'mirror' | 'practice';

let uid = 0;
const nextId = (p: string) => `${p}-${++uid}`;

export class SettingsPanel {
  private panel = $('settings');
  private body = $('settings-body');
  private btn = $('btn-settings');
  private lastFocus: HTMLElement | null = null;
  private grid: Record<DeckId, { input: HTMLInputElement; detected: HTMLElement; tools: HTMLElement }> = {} as never;

  constructor(private h: SettingsHost) {
    this.build();
    hydrate(this.body);
    $('btn-close-settings').addEventListener('click', () => this.toggle(false));
  }

  get isOpen() {
    return this.panel.classList.contains('is-open');
  }

  toggle(open = !this.isOpen) {
    this.panel.classList.toggle('is-open', open);
    this.panel.inert = !open;
    this.panel.setAttribute('aria-hidden', String(!open));
    this.btn.setAttribute('aria-expanded', String(open));
    this.btn.setAttribute('aria-pressed', String(open));
    if (open) {
      this.lastFocus = document.activeElement as HTMLElement | null;
      this.syncGrid();
      $('btn-close-settings').focus({ preventScroll: true });
    } else if (this.panel.contains(document.activeElement) || document.activeElement === document.body) {
      (this.lastFocus && document.contains(this.lastFocus) ? this.lastFocus : this.btn).focus({ preventScroll: true });
    }
  }

  // ---------- Building blocks ----------

  private section(title: string, ...children: Node[]) {
    const id = nextId('sec');
    return el('section', { class: 'panel__section', 'aria-labelledby': id }, [el('h3', { class: 'panel__heading', id, text: title }), ...children]);
  }

  private switchRow(label: string, key: SwitchKey, help?: string) {
    const lid = nextId('lbl');
    const sw = el('button', { class: 'switch', role: 'switch', 'aria-checked': 'false', 'aria-labelledby': lid, 'data-setting': key, type: 'button' });
    sw.addEventListener('click', () => this.h.update({ [key]: !this.h.settings[key] } as Partial<Settings>));
    const row = el('div', { class: 'field field--row' }, [el('span', { class: 'field__label', id: lid, text: label }), sw]);
    if (!help) return row;
    const hid = nextId('help');
    sw.setAttribute('aria-describedby', hid);
    const frag = document.createDocumentFragment();
    frag.append(row, el('p', { class: 'field__help', id: hid, 'data-help': key, text: help }));
    return frag;
  }

  private segmented<T extends string | number>(label: string, key: 'tempoRange' | 'slot5', options: [T, string][], wide = false) {
    const lid = nextId('lbl');
    const group = el('div', { class: `segmented${wide ? ' segmented--wide' : ''}`, role: 'radiogroup', 'aria-labelledby': lid, 'data-setting': key });
    const radios = options.map(([v, text]) => {
      const b = el('button', { role: 'radio', type: 'button', 'data-value': String(v), 'aria-checked': 'false', text });
      b.addEventListener('click', () => this.h.update({ [key]: v } as Partial<Settings>));
      group.append(b);
      return b;
    });
    group.addEventListener('keydown', (e) => {
      const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      const i = radios.findIndex((r) => r.getAttribute('aria-checked') === 'true');
      const next = radios[(i + dir + radios.length) % radios.length];
      next.click();
      next.focus();
    });
    return el('div', { class: wide ? 'field' : 'field field--row' }, [el('span', { class: 'field__label', id: lid, text: label }), group]);
  }

  private range(label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, fmt: (v: number) => string, help?: string) {
    const id = nextId('rng');
    const input = el('input', { class: 'range', type: 'range', id, min: String(min), max: String(max), step: String(step) });
    const out = el('output', { class: 'field__value', for: id });
    const sync = () => {
      const v = get();
      input.value = String(v);
      input.style.setProperty('--fill', `${((v - min) / (max - min)) * 100}%`);
      out.textContent = fmt(v);
    };
    input.addEventListener('input', () => {
      set(Number(input.value));
      sync();
    });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    (input as HTMLInputElement & { sync?: () => void }).sync = sync;
    input.dataset.range = '';
    const field = el('div', { class: 'field' }, [el('div', { class: 'field__top' }, [el('label', { class: 'field__label', for: id, text: label }), out]), input]);
    if (help) field.append(el('p', { class: 'field__help', text: help }));
    return field;
  }

  private build() {
    const s = this.h.settings;
    const b = this.body;

    b.append(
      this.section(
        'Mixing',
        this.segmented('Tempo range', 'tempoRange', [
          [8, '±8%'],
          [16, '±16%'],
        ]),
        this.switchRow('Key lock', 'keyLock', 'Keeps the pitch steady when you change the tempo.'),
        this.switchRow('Quantize', 'quantize', 'Snaps play, cues, loops, jumps and rolls to the beat grid.'),
        this.segmented('Finger 5 effect', 'slot5', [
          ['reverb', 'Reverb'],
          ['flanger', 'Flanger'],
        ]),
      ),
    );

    // Beat grid per deck
    const gridWrap = el('div', { class: 'deck-grid' });
    for (const id of ['A', 'B'] as DeckId[]) {
      const input = el('input', { type: 'text', inputmode: 'decimal', class: 'bpm-input', 'aria-label': `Deck ${id} tempo in BPM` });
      const step = (d: number) => el('button', { class: 'stepper__btn', type: 'button', 'data-icon': d < 0 ? 'minus' : 'plus', 'aria-label': `${d < 0 ? 'Lower' : 'Raise'} deck ${id} BPM by 0.1 (Shift: 1)`, 'data-step': String(d) });
      const stepper = el('div', { class: 'stepper stepper--sm' }, [step(-1), el('label', { class: 'stepper__value' }, [input, el('span', { class: 'stepper__unit', 'aria-hidden': 'true', text: 'BPM' })]), step(1)]);
      const tool = (text: string, label: string, run: () => void) => {
        const t = el('button', { class: 'btn btn--secondary btn--sm', type: 'button', 'aria-label': label, text });
        t.addEventListener('click', run);
        return t;
      };
      const tools = el('div', { class: 'deck-grid__tools deck-grid__tools--grid' }, [
        tool('÷2', `Halve deck ${id} BPM`, () => this.setGrid(id, (bpm) => bpm / 2)),
        tool('×2', `Double deck ${id} BPM`, () => this.setGrid(id, (bpm) => bpm * 2)),
        tool('Grid ‹', `Shift deck ${id} grid 10 ms earlier`, () => this.shiftGrid(id, -0.01)),
        tool('Grid ›', `Shift deck ${id} grid 10 ms later`, () => this.shiftGrid(id, 0.01)),
        tool('Downbeat', `Move deck ${id} downbeat by one beat`, () => this.shiftGrid(id, 'beat')),
        tool('Reset', `Reset deck ${id} to the detected tempo and grid`, () => {
          const t = this.h.engine.decks[id].track;
          if (t) this.h.engine.decks[id].setGrid(t.detectedBpm, t.detectedAnchor);
          this.syncGrid();
        }),
      ]);
      stepper.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((btn) =>
        btn.addEventListener('click', (e) => this.setGrid(id, (bpm) => bpm + Number(btn.dataset.step) * (e.shiftKey ? 1 : 0.1))),
      );
      const commit = () => {
        const n = parseFloat(input.value);
        if (!Number.isNaN(n)) this.setGrid(id, () => n);
        else this.syncGrid();
      };
      input.addEventListener('change', commit);
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          commit();
          input.blur();
        }
      });
      input.addEventListener('focus', () => input.select());
      const detected = el('p', { class: 'field__help' });
      const label = el('span', { class: 'field__label deck-grid__label' }, [el('span', { class: `dot dot--${id.toLowerCase()}`, 'aria-hidden': 'true' }), `Deck ${id}`]);
      gridWrap.append(el('div', { class: 'field' }, [el('div', { class: 'field__top deck-grid__top' }, [label, stepper]), tools, detected]));
      this.grid[id] = { input, detected, tools };
    }
    b.append(this.section('Beat grid', gridWrap, el('p', { class: 'field__help', text: 'If the beat markers drift from the kicks, fix the tempo here, or clap four times (or press T) in time with the track.' })));

    // Gestures
    const holds = Object.keys(HOLD_NAMES) as HoldId[];
    const gestureList = el('div', { class: 'gesture-list' });
    for (const gid of GESTURE_IDS) {
      const lid = nextId('lbl');
      const sw = el('button', { class: 'switch', role: 'switch', type: 'button', 'aria-labelledby': lid, 'data-gesture': gid });
      sw.addEventListener('click', () => this.h.update({ enabled: { ...this.h.settings.enabled, [gid]: !this.h.settings.enabled[gid] } }));
      gestureList.append(el('div', { class: 'field field--row' }, [el('span', { class: 'field__label', id: lid, text: GESTURE_NAMES[gid] }), sw]));
    }
    b.append(
      this.section(
        'Gestures',
        this.range('Sensitivity', 1, 10, 1, () => s.sensitivity, (v) => this.h.update({ sensitivity: v }), String, 'Higher means smaller movements count.'),
        this.switchRow('Swap hands', 'swapHands', 'Your left hand controls Deck B and your right hand Deck A.'),
        ...holds.map((k) =>
          this.range(`Hold time · ${HOLD_NAMES[k]}`, 80, 1200, 10, () => this.h.settings.holds[k], (v) => this.h.update({ holds: { ...this.h.settings.holds, [k]: v } }), (v) => `${v} ms`),
        ),
        el('p', { class: 'panel__heading', text: 'Turn off any gesture that misfires', style: 'margin-top: 16px' }),
        gestureList,
      ),
    );

    b.append(
      this.section(
        'Display',
        this.switchRow('Show video', 'showVideo'),
        this.switchRow('Show hand skeleton', 'showSkeleton'),
        this.switchRow('Mirror video', 'mirror'),
        this.switchRow('Practice mode', 'practice', 'Shows every recognized gesture and feature value live, for tuning.'),
      ),
    );

    const replay = (text: string, part: 'basics' | 'advanced') => {
      const t = el('button', { class: 'btn btn--secondary btn--sm', type: 'button', text, 'data-dwell': '' });
      t.addEventListener('click', () => {
        this.toggle(false);
        this.h.replayTutorial(part);
      });
      return t;
    };
    b.append(this.section('Tutorial', el('div', { class: 'deck-grid__tools' }, [replay('Replay the basics', 'basics'), replay('Advanced gestures', 'advanced')])));

    // Shortcuts, generated from the table.
    const dl = el('dl', { class: 'shortcuts' });
    const perDeck = [...new Set(SHORTCUTS.filter((x) => x.deck).map((x) => x.action))];
    for (const action of perDeck) {
      const a = SHORTCUTS.find((x) => x.action === action && x.deck === 'A')!;
      const bk = SHORTCUTS.find((x) => x.action === action && x.deck === 'B')!;
      dl.append(el('div', {}, [el('dt', {}, [el('kbd', { text: a.key }), el('kbd', { text: bk.key })]), el('dd', { text: ACTION_LABELS[action as ActionId] })]));
    }
    for (const x of SHORTCUTS.filter((x) => !x.deck)) {
      dl.append(el('div', {}, [el('dt', {}, [el('kbd', { text: x.key })]), el('dd', { text: ACTION_LABELS[x.action] })]));
    }
    dl.append(el('div', {}, [el('dt', {}, [el('kbd', { text: 'Shift' }), '+', el('kbd', { text: '1' })]), el('dd', { text: 'Clear a hot cue' })]));
    dl.append(el('div', {}, [el('dt', {}, [el('kbd', { text: 'Esc' })]), el('dd', { text: 'Close panel or tutorial' })]));
    b.append(this.section('Keyboard shortcuts · Deck A, Deck B', dl));
  }

  // ---------- Grid edits ----------

  private setGrid(id: DeckId, f: (bpm: number) => number) {
    const d = this.h.engine.decks[id];
    const t = d.track;
    if (!t) return;
    const bpm = Math.round(Math.min(250, Math.max(40, f(t.bpm))) * 100) / 100;
    d.setGrid(bpm, t.anchor);
    this.syncGrid();
  }

  private shiftGrid(id: DeckId, by: number | 'beat') {
    const d = this.h.engine.decks[id];
    const t = d.track;
    if (!t) return;
    d.setGrid(t.bpm, t.anchor + (by === 'beat' ? 60 / t.bpm : by));
    this.syncGrid();
  }

  syncGrid() {
    for (const id of ['A', 'B'] as DeckId[]) {
      const t = this.h.engine.decks[id].track;
      const g = this.grid[id];
      if (document.activeElement !== g.input) g.input.value = t ? t.bpm.toFixed(2) : '—';
      g.input.disabled = !t;
      g.tools.querySelectorAll('button').forEach((b) => (b.disabled = !t));
      setText(g.detected, t ? `Detected ${t.detectedBpm.toFixed(2)} BPM${t.confidence < 0.25 ? ' · low confidence, check it' : ''}` : 'No track loaded');
    }
  }

  /** Reflects settings in every control. */
  sync(s: Settings) {
    this.body.querySelectorAll<HTMLButtonElement>('.switch[data-setting]').forEach((sw) => {
      const key = sw.dataset.setting as SwitchKey;
      sw.setAttribute('aria-checked', String(s[key]));
    });
    const keyOk = this.h.engine.keyLockAvailable;
    const keySw = this.body.querySelector<HTMLButtonElement>('.switch[data-setting="keyLock"]');
    if (keySw) {
      keySw.disabled = !keyOk;
      setAttr(keySw, 'aria-checked', String(keyOk && s.keyLock));
    }
    const keyHelp = this.body.querySelector('[data-help="keyLock"]');
    if (keyHelp) setText(keyHelp, keyOk ? 'Keeps the pitch steady when you change the tempo.' : 'Key lock isn’t available in this browser (it needs AudioWorklet). Tempo changes shift the pitch.');
    this.body.querySelectorAll<HTMLElement>('.segmented[data-setting]').forEach((g) => {
      const v = String(s[g.dataset.setting as 'tempoRange' | 'slot5']);
      g.querySelectorAll<HTMLButtonElement>('[role="radio"]').forEach((r) => {
        const on = r.dataset.value === v;
        r.setAttribute('aria-checked', String(on));
        r.tabIndex = on ? 0 : -1;
      });
    });
    this.body.querySelectorAll<HTMLButtonElement>('.switch[data-gesture]').forEach((sw) => {
      sw.setAttribute('aria-checked', String(s.enabled[sw.dataset.gesture as keyof Settings['enabled']]));
    });
    this.body.querySelectorAll<HTMLInputElement & { sync?: () => void }>('input[data-range]').forEach((i) => i.sync?.());
  }
}
