// The glass control bar (load, record, quantize, guide, settings) and the crossfader.
import type { Actions } from '../actions';
import type { DeckId } from '../audio/deck';
import type { AudioEngine } from '../audio/engine';
import type { Settings } from '../store';
import { $, fmtTime, setAttr, setLabel, setText } from './dom';

export interface ControlBarHost {
  actions: Actions;
  engine: AudioEngine;
  settings: Settings;
  loadDemos(): void;
  /** Opens a picker for two files: the first goes to Deck A, the second to Deck B. */
  loadPair(): void;
  toggleGuide(): void;
  toggleSettings(): void;
}

export class ControlBar {
  private menu = $('load-menu');
  private btnLoad = $<HTMLButtonElement>('btn-load');
  private btnRecord = $<HTMLButtonElement>('btn-record');
  private recTime = $('rec-time');
  private btnQuantize = $<HTMLButtonElement>('btn-quantize');
  private xfader = $('xfader');
  private keyHeld = 0;

  constructor(private h: ControlBarHost) {
    this.bind();
  }

  get menuOpen() {
    return !this.menu.hidden;
  }

  closeMenu() {
    this.toggleMenu(false);
  }

  private bind() {
    const a = this.h.actions;
    this.btnLoad.dataset.dwell = '';
    this.btnLoad.addEventListener('click', () => this.toggleMenu());
    this.menu.querySelectorAll<HTMLButtonElement>('[data-load]').forEach((b) => {
      b.dataset.dwell = '';
      b.addEventListener('click', () => {
        this.toggleMenu(false);
        const v = b.dataset.load!;
        if (v === 'demo') this.h.loadDemos();
        else if (v === 'pair') this.h.loadPair();
        else a.load(v as DeckId);
      });
    });
    this.menu.addEventListener('keydown', (e) => {
      const items = [...this.menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        this.toggleMenu(false);
        this.btnLoad.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.menu.hidden && !this.menu.contains(e.target as Node) && e.target !== this.btnLoad && !this.btnLoad.contains(e.target as Node)) this.toggleMenu(false);
    });

    this.btnRecord.dataset.dwell = '';
    this.btnRecord.addEventListener('click', () => a.record());
    this.btnQuantize.dataset.dwell = '';
    this.btnQuantize.addEventListener('click', () => a.quantize());
    const guide = $('btn-guide');
    guide.dataset.dwell = '';
    guide.addEventListener('click', () => this.h.toggleGuide());
    const settings = $('btn-settings');
    settings.dataset.dwell = '';
    settings.addEventListener('click', () => this.h.toggleSettings());

    // Crossfader: drag, click, arrows, double-click to center.
    const x = this.xfader;
    const setFrom = (e: PointerEvent) => {
      const r = x.getBoundingClientRect();
      a.crossfader((e.clientX - r.left) / r.width);
    };
    x.addEventListener('pointerdown', (e) => {
      x.setPointerCapture(e.pointerId);
      setFrom(e);
    });
    x.addEventListener('pointermove', (e) => {
      if (x.hasPointerCapture(e.pointerId)) setFrom(e);
    });
    x.addEventListener('dblclick', () => a.crossfader(0.5));
    x.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.02 : 0.1;
      let v = this.h.engine.crossfader;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v -= step;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v += step;
      else if (e.key === 'Home') v = 0;
      else if (e.key === 'End') v = 1;
      else if (e.key === 'Enter' || e.key === ' ') v = 0.5;
      else return;
      e.preventDefault();
      e.stopPropagation();
      a.crossfader(v);
    });
  }

  toggleMenu(open = this.menu.hidden) {
    this.menu.hidden = !open;
    this.btnLoad.setAttribute('aria-expanded', String(open));
    if (open) this.menu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }

  /** Keyboard crossfader: held arrows sweep it smoothly. dir 0 stops. */
  holdCrossfader(dir: -1 | 0 | 1) {
    this.keyHeld = dir;
  }

  update(dt: number) {
    if (this.keyHeld) this.h.actions.crossfader(this.h.engine.crossfader + this.keyHeld * dt * 1.2);

    const e = this.h.engine;
    const x = e.crossfader;
    this.xfader.style.setProperty('--x', x.toFixed(4));
    const v = Math.round((x - 0.5) * 200);
    this.xfader.setAttribute('aria-valuenow', String(v));
    this.xfader.setAttribute('aria-valuetext', Math.abs(v) < 2 ? 'Center' : v < 0 ? `${-v}% toward A` : `${v}% toward B`);

    const rec = e.recording;
    $('app').dataset.rec = rec ? 'on' : 'off';
    this.recTime.hidden = !rec;
    if (rec) setText(this.recTime, fmtTime((performance.now() - e.recordingSince) / 1000));
    this.btnRecord.setAttribute('aria-pressed', String(rec));
    setLabel(this.btnRecord, rec ? 'Stop recording and download' : e.recordingSupported ? 'Record the mix' : 'Recording isn’t supported in this browser', rec ? 'Stop and download' : 'Record the mix');
    this.btnRecord.disabled = !e.recordingSupported;

    setAttr(this.btnQuantize, 'aria-pressed', String(this.h.settings.quantize));
    setLabel(this.btnQuantize, `Quantize ${this.h.settings.quantize ? 'on' : 'off'}`, this.h.settings.quantize ? 'Quantize on: actions snap to the beat' : 'Quantize off: actions happen at once');
  }
}
