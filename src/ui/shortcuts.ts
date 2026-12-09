// The keyboard map: one table drives the key handler, the tooltips, the
// settings list, the gesture guide and the README.
import type { DeckId } from '../audio/deck';

export type ActionId =
  | 'play' | 'cue' | 'sync' | 'loop' | 'loopHalf' | 'loopDouble' | 'jumpBack' | 'jumpFwd'
  | 'echo' | 'fx2' | 'roll' | 'nudgeDown' | 'nudgeUp' | 'load'
  | 'hot1' | 'hot2' | 'hot3' | 'hot4'
  | 'xfadeLeft' | 'xfadeRight' | 'masterFilter' | 'drop' | 'tap' | 'panic'
  | 'record' | 'quantize' | 'keyLock' | 'guide' | 'settings' | 'debug';

export interface Shortcut {
  action: ActionId;
  deck?: DeckId;
  /** KeyboardEvent.code */
  code: string;
  /** What the key cap shows. */
  key: string;
  /** Fires on key up too (hold actions). */
  hold?: boolean;
}

const deckKeys = (deck: DeckId, map: [ActionId, string, string, boolean?][]): Shortcut[] =>
  map.map(([action, code, key, hold]) => ({ action, deck, code, key, hold }));

export const SHORTCUTS: Shortcut[] = [
  ...deckKeys('A', [
    ['play', 'KeyQ', 'Q'], ['cue', 'KeyW', 'W'], ['sync', 'KeyE', 'E'],
    ['loop', 'KeyA', 'A'], ['loopHalf', 'KeyS', 'S'], ['loopDouble', 'KeyF', 'F'],
    ['jumpBack', 'KeyZ', 'Z'], ['jumpFwd', 'KeyX', 'X'],
    ['echo', 'KeyC', 'C'], ['fx2', 'KeyV', 'V'], ['roll', 'Digit5', '5', true],
    ['nudgeDown', 'Minus', '-', true], ['nudgeUp', 'Equal', '=', true],
    ['hot1', 'Digit1', '1'], ['hot2', 'Digit2', '2'], ['hot3', 'Digit3', '3'], ['hot4', 'Digit4', '4'],
    ['load', 'BracketLeft', '['],
  ]),
  ...deckKeys('B', [
    ['play', 'KeyP', 'P'], ['cue', 'KeyO', 'O'], ['sync', 'KeyI', 'I'],
    ['loop', 'KeyL', 'L'], ['loopHalf', 'KeyK', 'K'], ['loopDouble', 'KeyJ', 'J'],
    ['jumpBack', 'KeyN', 'N'], ['jumpFwd', 'KeyM', 'M'],
    ['echo', 'Period', '.'], ['fx2', 'Slash', '/'], ['roll', 'Digit6', '6', true],
    ['nudgeDown', 'Semicolon', ';', true], ['nudgeUp', 'Quote', "'", true],
    ['hot1', 'Digit7', '7'], ['hot2', 'Digit8', '8'], ['hot3', 'Digit9', '9'], ['hot4', 'Digit0', '0'],
    ['load', 'BracketRight', ']'],
  ]),
  { action: 'xfadeLeft', code: 'ArrowLeft', key: '←', hold: true },
  { action: 'xfadeRight', code: 'ArrowRight', key: '→', hold: true },
  { action: 'masterFilter', code: 'ArrowDown', key: '↓', hold: true },
  { action: 'drop', code: 'KeyB', key: 'B' },
  { action: 'tap', code: 'KeyT', key: 'T' },
  { action: 'panic', code: 'Backspace', key: '⌫' },
  { action: 'record', code: 'KeyR', key: 'R' },
  { action: 'quantize', code: 'KeyU', key: 'U' },
  { action: 'keyLock', code: 'KeyY', key: 'Y' },
  { action: 'guide', code: 'KeyG', key: 'G' },
  { action: 'settings', code: 'Comma', key: ',' },
  { action: 'debug', code: 'KeyD', key: 'D' },
];

export const ACTION_LABELS: Record<ActionId, string> = {
  play: 'Play / pause',
  cue: 'Cue',
  sync: 'Sync',
  loop: 'Loop on / off',
  loopHalf: 'Halve loop',
  loopDouble: 'Double loop',
  jumpBack: 'Beat jump back',
  jumpFwd: 'Beat jump forward',
  echo: 'Echo on / off',
  fx2: 'Reverb or flanger on / off',
  roll: 'Loop roll (hold)',
  nudgeDown: 'Nudge slower / jog back (hold)',
  nudgeUp: 'Nudge faster / jog forward (hold)',
  hot1: 'Hot cue 1',
  hot2: 'Hot cue 2',
  hot3: 'Hot cue 3',
  hot4: 'Hot cue 4',
  load: 'Load a track',
  xfadeLeft: 'Crossfader toward A (hold)',
  xfadeRight: 'Crossfader toward B (hold)',
  masterFilter: 'Master filter (hold)',
  drop: 'Drop',
  tap: 'Tap tempo',
  panic: 'Panic: stop both decks',
  record: 'Record the mix',
  quantize: 'Quantize',
  keyLock: 'Key lock',
  guide: 'Gesture guide',
  settings: 'Settings',
  debug: 'Debug readout',
};

/** Key cap for an action, e.g. keyFor('play', 'A') === 'Q'. */
export function keyFor(action: ActionId, deck?: DeckId): string {
  return SHORTCUTS.find((s) => s.action === action && s.deck === deck)?.key ?? '';
}
