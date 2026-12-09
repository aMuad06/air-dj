// Gesture guide (G): every gesture with its drawing, what it does, and its keyboard equivalent.
import type { Settings } from '../store';
import { artFor, CATALOG, type GestureInfo } from './gestureArt';
import { $, el, hydrate } from './dom';
import { keyFor } from './shortcuts';

const GROUPS: [GestureInfo['group'], string][] = [
  ['basics', 'Basics · left hand runs Deck A, right hand runs Deck B'],
  ['hand', 'One hand'],
  ['two', 'Both hands · these take priority over one-hand gestures'],
];

export class Guide {
  private sheet = $('guide');
  private body = $('guide-body');
  private btn = $('btn-guide');
  private lastFocus: HTMLElement | null = null;
  private cards = new Map<string, HTMLElement>();

  constructor(private settings: Settings) {
    for (const [group, title] of GROUPS) {
      this.body.append(el('h3', { class: 'sheet__section', text: title }));
      const grid = el('div', { class: 'guide-grid' });
      for (const g of CATALOG.filter((c) => c.group === group)) grid.append(this.card(g));
      this.body.append(grid);
    }
    this.body.append(el('p', { class: 'field__help', style: 'margin-top: 16px', text: 'Turn off any gesture that misfires in Settings. Every action also has a button and a key.' }));
    hydrate(this.sheet);
    $('btn-close-guide').addEventListener('click', () => this.toggle(false));
  }

  private card(g: GestureInfo): HTMLElement {
    const art = el('div', { class: 'guide-card__art', 'aria-hidden': 'true' });
    art.innerHTML = artFor(g.id);
    const keys = el('div', { class: 'guide-card__keys' });
    for (const k of g.keys) {
      if (k.deck) {
        const a = keyFor(k.action, 'A');
        const b = keyFor(k.action, 'B');
        keys.append(el('kbd', { text: a, title: 'Deck A' }), el('kbd', { text: b, title: 'Deck B' }));
      } else keys.append(el('kbd', { text: keyFor(k.action) }));
    }
    const text = el('div', {}, [el('p', { class: 'guide-card__name', text: g.name }), el('p', { class: 'guide-card__what', text: g.what })]);
    if (g.keys.length) text.append(keys);
    const card = el('article', { class: 'guide-card' }, [art, text]);
    this.cards.set(g.id, card);
    return card;
  }

  get isOpen() {
    return this.sheet.classList.contains('is-open');
  }

  toggle(open = !this.isOpen) {
    this.sheet.classList.toggle('is-open', open);
    this.sheet.inert = !open;
    this.sheet.setAttribute('aria-hidden', String(!open));
    this.btn.setAttribute('aria-expanded', String(open));
    this.btn.setAttribute('aria-pressed', String(open));
    if (open) {
      this.sync();
      this.lastFocus = document.activeElement as HTMLElement | null;
      $('btn-close-guide').focus({ preventScroll: true });
    } else if (this.sheet.contains(document.activeElement) || document.activeElement === document.body) {
      (this.lastFocus && document.contains(this.lastFocus) ? this.lastFocus : this.btn).focus({ preventScroll: true });
    }
  }

  /** Dims gestures that are turned off in settings. */
  sync() {
    for (const g of CATALOG) {
      const card = this.cards.get(g.id);
      if (card) card.toggleAttribute('data-off', !!g.gesture && !this.settings.enabled[g.gesture]);
    }
  }
}
