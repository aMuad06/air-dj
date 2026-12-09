// Small DOM helpers shared by the UI modules: icons, tooltips, labels.
import {
  Check,
  ChevronsLeft,
  ChevronsRight,
  Circle,
  createElement,
  Download,
  FolderOpen,
  Hand,
  Magnet,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  Settings2,
  Square,
  X,
  type IconNode,
} from 'lucide';

const ICONS: Record<string, IconNode> = {
  check: Check,
  'chevrons-left': ChevronsLeft,
  'chevrons-right': ChevronsRight,
  circle: Circle,
  download: Download,
  folder: FolderOpen,
  hand: Hand,
  magnet: Magnet,
  minus: Minus,
  pause: Pause,
  play: Play,
  plus: Plus,
  repeat: Repeat,
  settings: Settings2,
  square: Square,
  x: X,
};

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function icon(name: string): SVGElement {
  const svg = createElement(ICONS[name], { 'aria-hidden': 'true', focusable: 'false' });
  svg.dataset.iconName = name;
  return svg;
}

export function setIcon(el: HTMLElement, name: string) {
  const cur = el.querySelector<SVGElement>('svg[data-icon-name]');
  if (cur?.dataset.iconName === name) return;
  if (cur) cur.replaceWith(icon(name));
  else el.prepend(icon(name));
}

/** Adds icons and tooltips to every element under `root` with data-icon / data-tip. */
export function hydrate(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    if (!el.querySelector('svg[data-icon-name]')) el.prepend(icon(el.dataset.icon!));
  });
  root.querySelectorAll<HTMLElement>('[data-tip]').forEach((el) => {
    if (el.querySelector(':scope > .tip')) return;
    const tip = document.createElement('span');
    tip.className = 'tip';
    tip.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'tip-label';
    label.textContent = el.dataset.tip!;
    tip.append(label);
    if (el.dataset.kbd) {
      const k = document.createElement('kbd');
      k.textContent = el.dataset.kbd;
      tip.append(k);
    }
    el.append(tip);
  });
}

/** Updates a control's accessible name and tooltip text together. */
export function setLabel(el: HTMLElement, label: string, tip = label) {
  if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
  const t = el.querySelector('.tip-label');
  if (t && t.textContent !== tip) t.textContent = tip;
}

/** Sets text only when it changed (avoids needless layout work in per-frame updates). */
export function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

export function setAttr(el: Element, name: string, value: string | null) {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

export const fmtTime = (s: number) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
};

export const pct = (v: number) => `${Math.round(v * 100)}%`;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}
