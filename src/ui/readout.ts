// Text readouts for tuning: the D debug overlay and the practice-mode panel.
import type { HandFeatures, Side, TwoHandFeatures } from '../gestures/features';

const f = (v: number, d = 2, w = 6) => v.toFixed(d).padStart(w);
const deg = (v: number) => `${v.toFixed(0).padStart(4)}°`;
const bar = (v: number, n = 8) => '█'.repeat(Math.round(v * n)).padEnd(n, '·');

export interface HandStatus {
  /** Recognizer state machine: idle / selecting / clutched / releasing. */
  state: string;
  /** What the recognizer currently thinks the hand is doing. */
  gesture: string;
  /** Deck this hand controls. */
  deck: string;
}

export function handLines(h: HandFeatures | undefined, side: Side, status?: HandStatus): string[] {
  const name = side === 'left' ? 'Left hand ' : 'Right hand';
  if (!h) return [`${name}  not in view`];
  const ext = h.extended.map((e) => (e ? '|' : '.')).join('');
  return [
    `${name}  ${status ? `→ Deck ${status.deck}` : ''}  ${h.quality}${h.settled ? '' : ' (settling)'}  score ${h.score.toFixed(2)}`,
    `  palm ${h.orientation.padEnd(7)} facing ${f(h.facing)}   roll ${deg(h.roll)}  tilt ${deg(h.tilt)}`,
    `  pinch i ${f(h.pinch[0], 2, 4)} m ${f(h.pinch[1], 2, 4)} r ${f(h.pinch[2], 2, 4)} p ${f(h.pinch[3], 2, 4)}  → ${h.pinchFinger < 0 ? 'none' : 'imrp'[h.pinchFinger]}`,
    `  fingers ${ext} count ${h.count}  shape ${h.shape.padEnd(10)} spread ${f(h.spread, 2, 4)}`,
    `  pos ${f(h.palm.x, 2, 5)},${f(h.palm.y, 2, 5)}  size ${f(h.size, 3, 5)}  depth ${f(h.depthRate, 2, 5)}/s  speed ${f(h.speed, 2, 5)}`,
    `  circle ${deg(h.circle.angle)} ${h.circle.engaged ? 'jog' : '   '} ω ${f(h.circle.omega, 0, 5)}°/s  r ${f(h.circle.radius, 3, 5)}`,
    status ? `  state ${status.state.padEnd(9)} gesture ${status.gesture}` : '',
  ].filter(Boolean);
}

export function twoLines(two: TwoHandFeatures | null, pose: string): string[] {
  if (!two) return ['Two hands  —'];
  return [`Two hands  distance ${f(two.distance, 2, 5)} hs  closing ${f(two.closing, 1, 5)} hs/s  ${two.palmsFacing ? 'palms facing' : ''}  pose ${pose || 'none'}`];
}

/** Compact visual readout for practice mode (HTML-free, monospace). */
export function practiceText(h: HandFeatures | undefined, side: Side, status?: HandStatus): string {
  const title = side === 'left' ? 'LEFT' : 'RIGHT';
  if (!h) return `${title}\nnot in view`;
  return [
    `${title} → ${status?.deck ?? ''}   ${status?.gesture ?? ''}`,
    `state    ${status?.state ?? ''}`,
    `palm     ${h.orientation}`,
    `shape    ${h.shape}  (${h.count} fingers)`,
    `pinch i  ${bar(h.pinch[0])}`,
    `pinch m  ${bar(h.pinch[1])}`,
    `pinch r  ${bar(h.pinch[2])}`,
    `pinch p  ${bar(h.pinch[3])}`,
    `spread   ${bar(h.spread)}`,
    `roll     ${h.roll.toFixed(0)}°   tilt ${h.tilt.toFixed(0)}°`,
    `circle   ${h.circle.angle.toFixed(0)}°${h.circle.engaged ? '  jog' : ''}`,
    `quality  ${h.quality}`,
  ].join('\n');
}
