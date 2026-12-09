// Simple animated line drawings of each gesture, and the gesture catalog the
// tutorial and the guide share. Drawings are built from a tiny hand model so
// they stay consistent: a palm, four fingers and a thumb, each extended,
// curled, or bent into a pinch. Motion is plain CSS (see .hand-art in app.css)
// and stops under prefers-reduced-motion.
import type { GestureId } from '../gestures/config';
import type { ActionId } from './shortcuts';

type Ext = [boolean, boolean, boolean, boolean, boolean];

interface HandOpts {
  ext?: Ext;
  /** 0..3 = index..pinky pinching the thumb. */
  pinch?: number;
  fist?: boolean;
  thumb?: 'up' | 'down';
  back?: boolean;
  side?: boolean;
  /** Spread the middle, ring and pinky. */
  spread?: boolean;
  dx?: number;
  scale?: number;
  mirror?: boolean;
  anim?: string;
}

const BASES = [25, 31, 37, 42.5];
const LENS = [17, 19, 17, 13];
const OPEN: Ext = [true, true, true, true, true];

function handPaths(o: HandOpts): string {
  const ext = o.ext ?? OPEN;
  const p: string[] = [];
  const line = (d: string, cls = 'ha-line') => p.push(`<path class="${cls}" d="${d}"/>`);

  if (o.side) {
    // Side-on: a narrow profile.
    line('M30 58 C28 50 28 42 29 34 L30 12 M34 58 C36 50 36 42 35 34 L34 14');
    line('M29 40 C24 38 22 34 22 30');
    return p.join('');
  }

  // Palm outline (open at the top where the fingers start).
  line('M21 36 C20 44 20 52 24 58 L42 58 C45 52 46 44 45 36');

  if (o.fist || o.thumb) {
    // Knuckles: four rounded bumps across the top of the palm.
    line('M21 36 C22 31 27 31 28 35 C29 31 34 31 35 35 C36 31 41 31 42 35 C43 31 47 32 45 37');
    line('M23 42 L43 42', 'ha-line ha-faint');
    // Thumbs: an outlined thumb with a rounded tip, pointing up or down.
    if (o.thumb === 'up') line('M21 44 C16 41 14 34 14 20 C14 14 22 14 22 20 L22 33');
    else if (o.thumb === 'down') line('M21 42 C16 46 14 52 14 62 C14 68 22 68 22 62 L23 54');
    else line('M21 44 C24 41 30 40 34 41');
    return p.join('');
  }

  // Thumb: from the lower left of the palm.
  const pinch = o.pinch ?? -1;
  const meet = pinch >= 0 ? { x: BASES[pinch] - 4, y: 24 } : null;
  if (meet) line(`M21 46 C14 40 14 30 ${meet.x} ${meet.y}`);
  else if (ext[0]) line('M21 46 C15 42 11 36 9 30');
  else line('M21 46 C25 44 29 43 32 44');

  BASES.forEach((x, i) => {
    const spreadX = o.spread ? (i - 1.5) * 3 : 0;
    if (i === pinch && meet) {
      line(`M${x} 36 C${x} 26 ${meet.x + 4} 18 ${meet.x + 1} ${meet.y}`);
    } else if (ext[i + 1]) {
      const top = 36 - LENS[i];
      line(`M${x} 36 L${x + spreadX} ${top}`);
      if (o.back) line(`M${x + spreadX - 1.5} ${top + 3} L${x + spreadX + 1.5} ${top + 3}`, 'ha-line ha-faint');
    } else {
      line(`M${x} 36 L${x} 31 C${x} 28 ${x + 3} 28 ${x + 3} 31`);
    }
  });
  if (meet) p.push(`<circle class="ha-dot" cx="${meet.x}" cy="${meet.y}" r="2.2"/>`);
  if (o.back) line('M27 46 L39 46 M28 51 L38 51', 'ha-line ha-faint');
  return p.join('');
}

function hand(o: HandOpts = {}): string {
  const s = o.scale ?? 1;
  const dx = o.dx ?? 0;
  const t = `translate(${dx} 0) translate(32 36) scale(${o.mirror ? -s : s} ${s}) translate(-32 -36)`;
  return `<g transform="${t}"><g ${o.anim ? `data-anim="${o.anim}"` : ''}>${handPaths(o)}</g></g>`;
}

const arrow = (d: string, head: string) => `<path class="ha-accent" d="${d}"/><path class="ha-accent" d="${head}"/>`;

function svg(inner: string) {
  return `<svg class="hand-art" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${inner}</svg>`;
}

const FIST: HandOpts = { fist: true };
const POINT: Ext = [false, true, false, false, false];

export const ART: Record<string, () => string> = {
  open: () => svg(hand({ anim: 'pulse' })),
  select: () => svg(hand({ ext: [false, true, true, false, false], anim: 'pulse' }) + `<text x="52" y="14" fill="currentColor" font-size="10" font-weight="600" font-family="Inter Variable, Inter, sans-serif">2</text>`),
  knob: () => svg(hand({ pinch: 0, anim: 'twist' }) + arrow('M10 12 A 24 24 0 0 1 54 12', 'M50 8 L54 12 L49 15')),
  fader: () => svg(hand({ pinch: 0, anim: 'updown' }) + arrow('M56 18 L56 46', 'M53 21 L56 17 L59 21 M53 43 L56 47 L59 43')),
  flip: () => svg(hand({ back: true, anim: 'flip' })),
  spread: () => svg(hand({ pinch: 0, spread: true, anim: 'spread' })),
  roll: () => svg(hand({ pinch: 1, ext: [true, true, true, false, false], anim: 'updown' }) + arrow('M56 18 L56 46', 'M53 21 L56 17 L59 21')),
  loop: () => svg(hand({ pinch: 2 })),
  sync: () => svg(hand({ pinch: 3 })),
  fist: () => svg(hand({ ...FIST, anim: 'pulse' })),
  thumbsUp: () => svg(hand({ thumb: 'up' })),
  thumbsDown: () => svg(hand({ thumb: 'down' })),
  tilt: () => svg(hand({ anim: 'tilt' }) + arrow('M56 40 L56 16', 'M53 19 L56 15 L59 19')),
  swipe: () => svg(hand({ anim: 'swipe', scale: 0.85 }) + arrow('M8 60 L56 60', 'M52 57 L56 60 L52 63')),
  circle: () => svg(`<circle class="ha-accent" cx="32" cy="26" r="16" stroke-dasharray="80 21"/>` + `<path class="ha-accent" d="M44 13 L48 15 L45 19"/>` + hand({ ext: POINT, anim: 'circle', scale: 0.9 })),
  zoom: () => svg(hand({ ext: POINT, anim: 'push' }) + arrow('M6 50 L14 42', 'M10 42 L14 42 L14 46') + arrow('M58 50 L50 42', 'M54 42 L50 42 L50 46')),
  dwell: () => svg(`<rect class="ha-line ha-faint" x="38" y="4" width="22" height="14" rx="4"/>` + `<circle class="ha-accent" cx="49" cy="11" r="10" stroke-dasharray="63" data-anim="fill"/>` + hand({ ext: POINT, scale: 0.9, dx: -4 })),
  wave: () => svg(hand({ anim: 'wave' }) + `<path class="ha-accent" d="M8 20 C5 24 5 30 8 34 M56 20 C59 24 59 30 56 34"/>`),
  crossfader: () => svg(`<path class="ha-line ha-faint" d="M8 60 L56 60"/><rect class="ha-accent" x="29" y="56" width="6" height="8" rx="2"/>` + `<g data-anim="slide">${hand({ pinch: 0, scale: 0.55, dx: -14 })}${hand({ pinch: 0, scale: 0.55, dx: 14, mirror: true })}</g>`),
  masterFilter: () => svg(`<g data-anim="apartL">${hand({ side: true, scale: 0.8, dx: -12 })}</g><g data-anim="apartR">${hand({ side: true, scale: 0.8, dx: 12, mirror: true })}</g>`),
  drop: () => svg(`<g data-anim="push">${hand({ scale: 0.55, dx: -13 })}${hand({ scale: 0.55, dx: 13, mirror: true })}</g>`),
  clap: () => svg(`<g data-anim="clapL">${hand({ side: true, scale: 0.8, dx: -8 })}</g><g data-anim="clapR">${hand({ side: true, scale: 0.8, dx: 8, mirror: true })}</g>`),
  panic: () => svg(`<g data-anim="pulse">${hand({ ...FIST, scale: 0.6, dx: -13 })}${hand({ ...FIST, scale: 0.6, dx: 13, mirror: true })}</g>`),
};

export interface GestureInfo {
  id: string;
  /** Settings switch that turns this gesture off (if any). */
  gesture?: GestureId;
  name: string;
  /** What it does, one or two sentences. */
  what: string;
  /** How to do it, for the tutorial. */
  how: string;
  /** Keyboard equivalents: per-deck actions show both decks' keys. */
  keys: { action: ActionId; deck?: boolean }[];
  group: 'basics' | 'hand' | 'two';
}

export const CATALOG: GestureInfo[] = [
  { id: 'open', name: 'Open palm', what: 'Resting pose. The ring around your hand shows the deck’s current control.', how: 'Raise a hand with the palm facing the camera. Your left hand runs Deck A, your right hand Deck B.', keys: [], group: 'basics' },
  { id: 'select', gesture: 'select', name: 'Finger count', what: 'Chooses the control: 1 volume, 2 filter, 3 EQ, 4 echo, 5 reverb or flanger.', how: 'Palm to the camera, hold up two fingers and keep still for a moment.', keys: [], group: 'basics' },
  { id: 'knob', gesture: 'knob', name: 'Pinch and twist', what: 'Pinching thumb and index grabs the control; twisting turns it like a knob. Let go to leave it there.', how: 'With the filter chosen, pinch thumb and index, then twist your wrist.', keys: [], group: 'basics' },
  { id: 'fader', gesture: 'knob', name: 'Pinch fader', what: 'For volume (1 finger) and the EQ band’s level, pinch and move your hand up or down.', how: 'Hold up one finger to choose volume, then pinch and move your hand up or down.', keys: [], group: 'basics' },
  { id: 'flip', gesture: 'flip', name: 'Flip to play', what: 'Showing the back of your hand plays or pauses that deck, on the beat.', how: 'Turn your hand so the back faces the camera, and hold it briefly.', keys: [{ action: 'play', deck: true }], group: 'basics' },
  { id: 'spread', gesture: 'spread', name: 'Spread for effect mix', what: 'On echo (4) or reverb (5): while pinching, spread your other fingers to raise the wet mix; twist to change the effect’s time or size.', how: 'Hold up four fingers, then pinch and fan your other fingers apart.', keys: [{ action: 'echo', deck: true }, { action: 'fx2', deck: true }], group: 'hand' },
  { id: 'roll', gesture: 'roll', name: 'Loop roll', what: 'Thumb and middle finger: repeats a short slice while held. Raise your hand for shorter rolls. Letting go returns in time.', how: 'While a track plays, pinch thumb and middle finger and hold.', keys: [{ action: 'roll', deck: true }], group: 'hand' },
  { id: 'loop', gesture: 'loop', name: 'Loop', what: 'Thumb and ring finger sets a loop on the beat; again exits. While looping, swipe up to double or down to halve.', how: 'Pinch thumb and ring finger.', keys: [{ action: 'loop', deck: true }, { action: 'loopHalf', deck: true }, { action: 'loopDouble', deck: true }], group: 'hand' },
  { id: 'sync', gesture: 'sync', name: 'Sync', what: 'Thumb and pinky matches this deck’s tempo and beats to the other deck.', how: 'Pinch thumb and pinky.', keys: [{ action: 'sync', deck: true }], group: 'hand' },
  { id: 'fist', gesture: 'fist', name: 'Fist cue', what: 'Jumps to the cue point and stops. Keep the fist a moment longer, then open your hand to play from the cue.', how: 'Make a fist and hold it.', keys: [{ action: 'cue', deck: true }], group: 'hand' },
  { id: 'thumbsUp', gesture: 'thumbsUp', name: 'Thumbs up', what: 'Sets the next empty hot cue on the current beat.', how: 'Give a thumbs up and hold it.', keys: [{ action: 'hot1', deck: true }], group: 'hand' },
  { id: 'thumbsDown', gesture: 'thumbsDown', name: 'Thumbs down', what: 'Exits any loop and turns off every effect on that deck.', how: 'Give a thumbs down and hold it.', keys: [], group: 'hand' },
  { id: 'tilt', gesture: 'tilt', name: 'Tilt to nudge', what: 'Tip your fingers toward the camera to speed the deck up a touch, away to slow it, like pushing a record. It glides back when you stop.', how: 'Open palm, then tip your fingers toward the camera.', keys: [{ action: 'nudgeDown', deck: true }, { action: 'nudgeUp', deck: true }], group: 'hand' },
  { id: 'swipe', gesture: 'swipe', name: 'Swipe to jump', what: 'A quick sideways swipe jumps back (toward your body) or forward (away) by the loop size.', how: 'Open palm, swipe quickly sideways and stop.', keys: [{ action: 'jumpBack', deck: true }, { action: 'jumpFwd', deck: true }], group: 'hand' },
  { id: 'circle', gesture: 'circle', name: 'Circle to jog', what: 'Draw circles with your index finger: clockwise moves forward, counter-clockwise back. Scrubs when stopped, nudges when playing.', how: 'Point with your index finger and draw a few circles.', keys: [{ action: 'nudgeDown', deck: true }, { action: 'nudgeUp', deck: true }], group: 'hand' },
  { id: 'zoom', gesture: 'zoom', name: 'Point to zoom', what: 'Pointing and moving toward or away from the camera zooms that deck’s waveform.', how: 'Point with your index finger and move your hand toward the camera.', keys: [], group: 'hand' },
  { id: 'dwell', gesture: 'dwell', name: 'Point and hold to click', what: 'Point at any button and hold still: the ring fills and the button is pressed.', how: 'Point at the Next button below and hold still.', keys: [], group: 'hand' },
  { id: 'wave', gesture: 'wave', name: 'Wave to dismiss', what: 'Closes the open panel, message or tutorial step.', how: 'Wave an open hand side to side.', keys: [], group: 'hand' },
  { id: 'crossfader', gesture: 'crossfader', name: 'Two-hand crossfader', what: 'Pinch with both hands and move them sideways together to slide the crossfader.', how: 'Pinch thumb and index on both hands, then move both hands sideways.', keys: [{ action: 'xfadeLeft' }, { action: 'xfadeRight' }], group: 'two' },
  { id: 'masterFilter', gesture: 'masterFilter', name: 'Palms facing: master filter', what: 'Hold your palms toward each other: the closer your hands, the more the whole mix is filtered. It opens again when you let go.', how: 'Turn both hands side-on, palms facing each other, and bring them closer.', keys: [{ action: 'masterFilter' }], group: 'two' },
  { id: 'drop', gesture: 'drop', name: 'Push for a drop', what: 'Push both open palms toward the camera: a filter and echo build that releases on the next downbeat.', how: 'While a track plays, push both open palms quickly toward the camera.', keys: [{ action: 'drop' }], group: 'two' },
  { id: 'clap', gesture: 'clap', name: 'Clap for tempo', what: 'Clap four or more times in time to set the tempo of the deck you last used.', how: 'Clap a few times.', keys: [{ action: 'tap' }], group: 'two' },
  { id: 'panic', gesture: 'panic', name: 'Both fists: stop', what: 'Hold two fists to stop both decks and reset the effects.', how: 'Make two fists and hold them.', keys: [{ action: 'panic' }], group: 'two' },
];

export function artFor(id: string): string {
  return (ART[id] ?? ART.open)();
}
