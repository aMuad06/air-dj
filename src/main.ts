// Entry point: start flow, keyboard, file loading and the per-frame loop.
import '@fontsource-variable/inter';
import './styles/tokens.css';
import './styles/app.css';

import { Actions } from './actions';
import type { DeckId } from './audio/deck';
import { AudioEngine, DecodeError } from './audio/engine';
import { CameraError, cameraSupported, startCamera, type CameraErrorKind } from './camera';
import { Renderer } from './render';
import { loadSettings, saveSettings, type Settings } from './store';
import { FeatureExtractor, type HandFeatures, type Side, type TwoHandFeatures } from './gestures/features';
import { sensitivityScale } from './gestures/config';
import { Tracker, type RawHand } from './tracker';
import { handLines, practiceText, twoLines, type HandStatus } from './ui/readout';
import { GestureMapper } from './mapping';
import { ControlBar } from './ui/controlBar';
import { DeckView } from './ui/decks';
import { $, hydrate } from './ui/dom';
import { Guide } from './ui/guide';
import { SettingsPanel } from './ui/settings';
import { SHORTCUTS } from './ui/shortcuts';
import { States, type Notice } from './ui/states';
import { Tutorial } from './ui/tutorial';

interface DemoTrack {
  file: string;
  title: string;
  artist: string;
}

const BASE = import.meta.env.BASE_URL;
const video = $<HTMLVideoElement>('video');
const canvas = $<HTMLCanvasElement>('stage');
const fileInput = $<HTMLInputElement>('file-input');

const settings: Settings = loadSettings();
const states = new States();
const tracker = new Tracker();
let reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => (reducedMotion = e.matches));

hydrate(document);

// Fetch the demo list and the hand model early so Start feels instant.
const demos: Promise<DemoTrack[]> = fetch(`${BASE}tracks/demo.json`)
  .then((r) => (r.ok ? r.json() : []))
  .catch(() => []);

let trackerProgress = 0;
let trackerLoading: Promise<void> | null = null;
function preloadTracker(): Promise<void> {
  if (tracker.ready) return Promise.resolve();
  trackerLoading ??= tracker
    .load((p) => {
      trackerProgress = p;
      if (app?.mode === 'camera') states.setProgress(p);
    })
    .finally(() => (trackerLoading = null));
  return trackerLoading;
}
// Only the downloads happen up front; the GPU graph starts with the camera.
if (cameraSupported() && typeof WebAssembly !== 'undefined') {
  tracker
    .prefetch((p) => {
      trackerProgress = p;
      if (app?.mode === 'camera' && !tracker.ready) states.setProgress(p);
    })
    .catch(() => {});
}

const UNSUPPORTED =
  'Your browser can’t use the camera here. Open the site in a recent Chrome, Edge, Safari or Firefox over HTTPS, or use the keyboard and mouse.';
const NO_AUDIO = 'Your browser doesn’t support Web Audio, which Air DJ needs. Try a recent Chrome, Edge, Safari or Firefox.';

if (!('AudioContext' in window) && !('webkitAudioContext' in window)) {
  states.showUnsupportedStart(NO_AUDIO);
  $('btn-keys').hidden = true;
} else if (!cameraSupported() || typeof WebAssembly === 'undefined') {
  states.showUnsupportedStart(UNSUPPORTED);
}

// ---------- The running app (created on Start, inside the user gesture) ----------

class App {
  readonly engine = new AudioEngine();
  readonly actions: Actions;
  readonly views: Record<DeckId, DeckView>;
  readonly bar: ControlBar;
  readonly panel: SettingsPanel;
  readonly renderer: Renderer;
  readonly guide: Guide;
  readonly tutorial: Tutorial;
  mode: 'camera' | 'keys' = 'keys';
  raw: RawHand[] = [];
  readonly features = new FeatureExtractor();
  feats: Partial<Record<Side, HandFeatures>> = {};
  two: TwoHandFeatures | null = null;
  readonly mapper: GestureMapper;
  private detecting = false;
  private stats = { fps: 0, lastFrame: 0 };
  private lastDebug = 0;
  private loadTarget: DeckId | 'pair' = 'A';
  private masterHeld = false;
  private lastFrame = performance.now();

  constructor() {
    const self = this;
    this.actions = new Actions({
      engine: this.engine,
      settings,
      update: (p) => this.update(p),
      openFile: (d) => this.openFile(d),
      loadDemos: () => void this.loadDemos(),
      toggleRecord: () => void this.toggleRecord(),
      offerTempo: (d, bpm, apply) => states.showToast(`Tapped ${bpm.toFixed(1)} BPM for Deck ${d}`, { label: 'Apply', run: apply }),
    });
    const viewHost = {
      actions: this.actions,
      engine: this.engine,
      settings,
      loadFile: (f: File, d: DeckId) => void self.loadFile(f, d),
      loadFiles: (fs: File[]) => self.loadFiles(fs),
    };
    this.views = { A: new DeckView('A', viewHost), B: new DeckView('B', viewHost) };
    $('waves').append(this.views.A.lane, this.views.B.lane);
    this.bar = new ControlBar({
      actions: this.actions,
      engine: this.engine,
      settings,
      loadDemos: () => void this.loadDemos(),
      loadPair: () => this.openPair(),
      toggleGuide: () => this.toggleGuide(),
      toggleSettings: () => {
        if (!this.panel.isOpen) this.guide.toggle(false);
        this.panel.toggle();
      },
    });
    this.panel = new SettingsPanel({
      settings,
      engine: this.engine,
      update: (p) => this.update(p),
      replayTutorial: (part) => this.replayTutorial(part),
    });
    this.renderer = new Renderer(canvas, this.engine, this.views);
    this.mapper = new GestureMapper({
      actions: this.actions,
      engine: this.engine,
      settings,
      views: this.views,
      toScreen: (x, y) => this.toScreen(x, y),
      dismiss: () => this.dismiss(),
      onEvent: (side, e) => this.tutorial.onEvent(side, e),
    });
    this.guide = new Guide(settings);
    this.tutorial = new Tutorial({
      settings,
      mapper: this.mapper,
      feats: () => this.feats,
      deckHasTrack: (d) => !!this.engine.decks[d].track,
    });
    this.engine.decks.A.onChange = () => this.panel.syncGrid();
    this.engine.decks.B.onChange = () => this.panel.syncGrid();
    this.applySettings();
    this.bindGlobal();
    window.addEventListener('resize', () => this.onResize());
    this.onResize();
    requestAnimationFrame((t) => this.frame(t));
  }

  update(patch: Partial<Settings>) {
    Object.assign(settings, patch);
    saveSettings(settings);
    this.applySettings(patch);
  }

  private applySettings(patch: Partial<Settings> = settings) {
    const e = this.engine;
    e.quantize = settings.quantize;
    this.features.sensitivity = sensitivityScale(settings.sensitivity);
    if (patch.tempoRange !== undefined) e.setTempoRange(settings.tempoRange / 100);
    if (patch.keyLock !== undefined) e.setKeyLock(settings.keyLock);
    states.app.dataset.video = settings.showVideo ? 'on' : 'off';
    states.app.dataset.mirror = settings.mirror ? 'on' : 'off';
    this.panel.sync(settings);
    this.guide?.sync();
  }

  toggleGuide(open?: boolean) {
    if (open !== false && this.panel.isOpen) this.panel.toggle(false);
    this.guide.toggle(open);
  }

  replayTutorial(part: 'basics' | 'advanced') {
    this.panel.toggle(false);
    this.guide.toggle(false);
    if (this.mode !== 'camera') {
      states.showToast('The tutorial needs the camera. Reload and choose Start to turn it on.');
      return;
    }
    this.tutorial.start(part, false);
  }

  /** First run: teach the basics once hand tracking is ready. */
  maybeStartTutorial() {
    if (this.mode === 'camera' && !this.tutorial.basicsSeen && !this.tutorial.open) this.tutorial.start('basics');
  }

  // ---------- Loading ----------

  /** One picker, two songs: the first file goes to Deck A, the second to Deck B. */
  openPair() {
    this.loadTarget = 'pair';
    fileInput.value = '';
    fileInput.click();
  }

  /** Loads several files at once: A then B. Extra files are ignored. */
  loadFiles(files: File[]) {
    const list = files.filter(isMediaFile);
    if (!list.length) {
      states.showToast('Choose audio or video files (MP3, WAV, M4A, MP4…)');
      return;
    }
    if (list.length === 1) {
      states.showToast('Pick two songs to fill both decks. Loaded one on Deck A.');
      void this.loadFile(list[0], 'A');
      return;
    }
    void this.loadFile(list[0], 'A');
    void this.loadFile(list[1], 'B');
    if (list.length > 2) states.showToast(`Loaded the first two of ${list.length} files`);
  }

  openFile(deck: DeckId) {
    this.loadTarget = deck;
    fileInput.value = '';
    fileInput.click();
  }

  onFileChosen() {
    const files = [...(fileInput.files ?? [])];
    if (!files.length) return;
    if (this.loadTarget === 'pair' || files.length > 1) this.loadFiles(files);
    else void this.loadFile(files[0], this.loadTarget);
  }

  async loadFile(file: File, deck: DeckId, force = false) {
    const d = this.engine.decks[deck];
    if (!force && d.playing) {
      states.showToast(`Deck ${deck} is playing`, { label: 'Load anyway', run: () => void this.loadFile(file, deck, true) });
      return;
    }
    await this.load(deck, file, file.name);
  }

  private async load(deck: DeckId, source: File | { url: string; title: string; artist: string }, name: string) {
    const view = this.views[deck];
    view.setLoading(0);
    try {
      const track = await this.engine.loadTrack(source, (p) => view.setLoading(p.p));
      this.engine.decks[deck].load(track);
      if (track.confidence < 0.15) states.showToast(`Deck ${deck}: tempo is a guess (${track.bpm.toFixed(1)}). Check it in Settings.`);
    } catch (err) {
      const again = { label: 'Choose another file', run: () => this.openFile(deck) };
      const cancel = { label: 'Cancel', run: () => {} };
      if (err instanceof DecodeError) {
        const video = /\.(mp4|m4v|mov|webm)$/i.test(name);
        states.showNotice({
          title: 'That file couldn’t be decoded',
          body: video
            ? `Your browser can’t read the audio in “${name}”. It may have no sound track or use an unsupported codec. Try another file or an MP3 or M4A.`
            : `Your browser can’t read “${name}”. Try an MP3, WAV, M4A or MP4 file.`,
          primary: again,
          secondary: cancel,
        });
      } else {
        states.showNotice({ title: 'The track didn’t load', body: 'Something went wrong reading it. Check your connection or try another file.', primary: again, secondary: cancel });
      }
    } finally {
      view.setLoading(null);
    }
  }

  async loadDemos() {
    const list = await demos;
    if (list.length < 2) {
      states.showNotice({
        title: 'Demo tracks aren’t available',
        body: 'They couldn’t be downloaded. Load your own files instead.',
        primary: { label: 'Load a file', run: () => this.openFile('A') },
        secondary: { label: 'Close', run: () => {} },
      });
      return;
    }
    await Promise.all(
      (['A', 'B'] as DeckId[]).map((d, i) => {
        if (this.engine.decks[d].playing) return Promise.resolve();
        const t = list[i];
        return this.load(d, { url: `${BASE}tracks/${t.file}`, title: t.title, artist: t.artist }, t.title);
      }),
    );
  }

  // ---------- Recording ----------

  async toggleRecord() {
    const e = this.engine;
    if (!e.recordingSupported) {
      states.showToast('Recording isn’t supported in this browser');
      return;
    }
    if (!e.recording) {
      e.startRecording();
      states.showToast('Recording the mix');
      return;
    }
    const out = await e.stopRecording();
    if (!out) return;
    const url = URL.createObjectURL(out.blob);
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
    const a = document.createElement('a');
    a.href = url;
    a.download = `air-dj-mix-${stamp}.${out.ext}`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    states.showToast('Mix saved to your downloads');
  }

  // ---------- Keyboard and global events ----------

  private bindGlobal() {
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.releaseHolds());

    // Drag and drop anywhere: left half loads A, right half loads B.
    const target = $('drop-target');
    const halves = [...target.querySelectorAll<HTMLElement>('.drop-target__half')];
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      depth++;
      target.hidden = false;
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) target.hidden = true;
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      const right = e.clientX > window.innerWidth / 2;
      halves[0].toggleAttribute('data-over', !right);
      halves[1].toggleAttribute('data-over', right);
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      target.hidden = true;
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length > 1) this.loadFiles(files);
      else if (files[0]) void this.loadFile(files[0], e.clientX > window.innerWidth / 2 ? 'B' : 'A');
    });
    // Deck-specific drops stop propagation, so hide the overlay for those too.
    document.addEventListener('drop', () => (target.hidden = true), true);
  }

  private releaseHolds() {
    for (const d of ['A', 'B'] as DeckId[]) {
      this.engine.decks[d].setScrub(0);
      this.engine.decks[d].setNudge(0);
      this.actions.roll(d, null);
    }
    this.bar.holdCrossfader(0);
    this.masterHeld = false;
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'range')) return;

    if (down && e.key === 'Escape') {
      if (this.guide.isOpen) this.guide.toggle(false);
      else if (this.panel.isOpen) this.panel.toggle(false);
      else if (states.noticeOpen) states.hideNotice();
      else states.hideToast();
      return;
    }
    if (states.noticeOpen) return;

    const sc = SHORTCUTS.find((s) => s.code === e.code);
    if (!sc) return;
    // Let focused sliders keep their arrow keys.
    if (sc.code.startsWith('Arrow') && target?.getAttribute('role') === 'slider') return;
    if (sc.action === 'panic' && target?.closest('input')) return;
    e.preventDefault();
    if (down && e.repeat) return;
    if (!down && !sc.hold) return;

    const a = this.actions;
    const d = sc.deck!;
    let msg = '';
    switch (sc.action) {
      case 'play': msg = a.play(d); break;
      case 'cue': msg = a.cue(d); break;
      case 'sync': msg = a.sync(d); break;
      case 'loop': a.loop(d); break;
      case 'loopHalf': a.resizeLoop(d, 0.5); break;
      case 'loopDouble': a.resizeLoop(d, 2); break;
      case 'jumpBack': a.jump(d, -1); break;
      case 'jumpFwd': a.jump(d, 1); break;
      case 'echo': a.toggleEcho(d); break;
      case 'fx2': a.toggleFx2(d); break;
      case 'roll': a.roll(d, down ? 0.25 : null); break;
      case 'nudgeDown':
      case 'nudgeUp': {
        const dir = sc.action === 'nudgeUp' ? 1 : -1;
        this.engine.decks[d].setScrub(down ? dir : 0);
        if (!down) this.engine.decks[d].setNudge(0);
        a.focus = d;
        break;
      }
      case 'hot1': case 'hot2': case 'hot3': case 'hot4': {
        const i = Number(sc.action.slice(3)) - 1;
        msg = e.shiftKey ? a.clearHotCue(d, i) : a.hotCue(d, i);
        if (!msg.endsWith('set') && !msg.endsWith('cleared')) msg = '';
        break;
      }
      case 'load': a.load(d); break;
      case 'xfadeLeft': this.bar.holdCrossfader(down ? -1 : 0); break;
      case 'xfadeRight': this.bar.holdCrossfader(down ? 1 : 0); break;
      case 'masterFilter':
        this.masterHeld = down;
        if (!down) this.engine.setMasterFilter(0, 0.25);
        break;
      case 'drop': msg = a.drop(); break;
      case 'tap': msg = a.tap(); break;
      case 'panic': msg = a.panic(); break;
      case 'record': a.record(); break;
      case 'quantize': msg = a.quantize(); break;
      case 'keyLock': msg = a.keyLock(); break;
      case 'guide': this.toggleGuide(); break;
      case 'settings':
        if (!this.panel.isOpen) this.guide.toggle(false);
        this.panel.toggle();
        break;
      case 'debug': this.toggleDebug(); break;
    }
    // Keyboard actions show a toast only when the result isn't visible elsewhere.
    if (msg && /range|first|No track|set|cleared|BPM|Tap|Quantize|Key lock|Stopped|Synced|matched|Drop/.test(msg)) states.showToast(msg);
  }

  // ---------- Detection (once per camera frame) ----------

  startDetection() {
    if (this.detecting) return;
    this.detecting = true;
    const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    if (hasRVFC) {
      const onFrame = (now: number) => {
        this.processFrame(now);
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
    } else {
      let last = -1;
      const poll = (now: number) => {
        if (video.currentTime !== last) {
          last = video.currentTime;
          this.processFrame(now);
        }
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    }
  }

  private processFrame(now: number) {
    if (this.mode !== 'camera' || !tracker.ready) return;
    this.raw = tracker.detect(video, now);
    const aspect = (video.videoWidth || 16) / (video.videoHeight || 9);
    const out = this.features.update(this.raw, performance.now(), aspect);
    this.feats = out.hands;
    this.two = out.two;
    this.mapper.update(out.hands, out.two, performance.now());
    const t = performance.now();
    if (this.stats.lastFrame) this.stats.fps += (1000 / Math.max(1, t - this.stats.lastFrame) - this.stats.fps) * 0.1;
    this.stats.lastFrame = t;
  }

  /** Maps image coordinates to screen pixels, matching object-fit: cover and the mirror setting. */
  toScreen = (nx: number, ny: number): [number, number] => {
    const W = this.renderer.width;
    const H = this.renderer.height;
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const scale = Math.max(W / vw, H / vh);
    let x = (W - vw * scale) / 2 + nx * vw * scale;
    if (settings.mirror) x = W - x;
    return [x, (H - vh * scale) / 2 + ny * vh * scale];
  };

  /** Wave: closes the topmost thing. Returns a label for the toast, or ''. */
  dismiss(): string {
    if (this.guide.isOpen) {
      this.guide.toggle(false);
      return 'Closed guide';
    }
    if (this.panel.isOpen) {
      this.panel.toggle(false);
      return 'Closed settings';
    }
    if (states.toastOpen) {
      states.hideToast();
      return 'Dismissed';
    }
    const t = this.tutorial.dismiss();
    if (t) return t;
    if (this.bar.menuOpen) {
      this.bar.closeMenu();
      return 'Closed menu';
    }
    return '';
  }

  private status(side: Side): HandStatus {
    const r = this.mapper.rec[side];
    return { state: r.phase, gesture: r.describe(), deck: this.mapper.deckFor(side) };
  }

  // ---------- Debug ----------

  private debug = $('debug');
  toggleDebug() {
    this.debug.hidden = !this.debug.hidden;
  }

  // ---------- Frame ----------

  private frame(now: number) {
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.masterHeld) this.engine.setMasterFilter(Math.min(0.9, this.engine.masterFilter + dt * 0.6), 0.03);

    this.tutorial.tick(now);
    this.views.A.update(reducedMotion);
    this.views.B.update(reducedMotion);
    this.bar.update(dt);
    this.renderer.drawWaveforms();
    this.renderer.clearStage();
    if (this.mode === 'camera' && settings.showSkeleton) {
      const hands = (['left', 'right'] as Side[]).flatMap((s) => {
        const h = this.feats[s];
        return h ? [{ points: h.points, dim: h.quality !== 'good' }] : [];
      });
      this.renderer.drawSkeleton(hands, this.toScreen);
    }
    if (this.mode === 'camera') {
      this.renderer.drawHud(this.mapper.hud, reducedMotion);
      // Keep the panels' highlighted control in step with the hands.
      for (const d of ['A', 'B'] as DeckId[]) this.views[d].activeSlot = this.mapper.slot[d];
      this.handHints(now);
    }
    if (!this.debug.hidden && now - this.lastDebug > 100) {
      this.lastDebug = now;
      const head = [
        `${this.stats.fps.toFixed(0).padStart(3)} fps  tracking (${tracker.delegate})   ${tracker.inferenceMs.toFixed(1)} ms inference   ${this.engine.outputLatencyMs.toFixed(1)} ms audio output`,
      ];
      const lines =
        this.mode === 'camera'
          ? [...head, ...handLines(this.feats.left, 'left', this.status('left')), ...handLines(this.feats.right, 'right', this.status('right')), ...twoLines(this.two, this.mapper.two.describe())]
          : [`${this.engine.outputLatencyMs.toFixed(1)} ms audio output`];
      this.debug.textContent = lines.join('\n');
    }
    const practice = $('practice');
    const showPractice = settings.practice && this.mode === 'camera';
    if (practice.hidden === showPractice) practice.hidden = !showPractice;
    if (showPractice && now - this.lastPractice > 100) {
      this.lastPractice = now;
      practice.textContent = '';
      for (const side of ['left', 'right'] as Side[]) {
        const col = document.createElement('div');
        col.textContent = practiceText(this.feats[side], side, this.status(side));
        practice.append(col);
      }
    }
    requestAnimationFrame((t) => this.frame(t));
  }

  private lastPractice = 0;
  private lastHandsAt = 0;
  private trackingSince = 0;

  /** Quiet status line when tracking runs but no hands (or only poor ones) are visible. */
  private handHints(now: number) {
    if (!this.detecting) return;
    if (!this.trackingSince) this.trackingSince = now;
    const hands = Object.values(this.feats);
    if (hands.length) this.lastHandsAt = now;
    if (states.noticeOpen) return;
    // The tutorial shows its own live status.
    if (this.tutorial.open) return states.setHint(null);
    if (now - this.lastHandsAt > 1500 && now - this.trackingSince > 1500) {
      states.setHint('No hands detected. Raise both hands in front of the camera.', { tone: 'warn' });
    } else if (hands.length && hands.every((h) => h!.quality !== 'good')) {
      states.setHint(hands.some((h) => h!.quality === 'partial') ? 'Part of your hand is out of frame. Step back a little.' : 'Tracking is unsure. Try more light or a plainer background.', { tone: 'warn' });
    } else if (hands.length) {
      states.setHint(null);
    }
  }

  private onResize() {
    this.renderer.resize(window.innerWidth, window.innerHeight);
    const root = document.documentElement.style;
    root.setProperty('--deck-stack-h', `${$('deck-b').offsetHeight}px`);
    const waves = $('waves');
    root.setProperty('--waves-h', waves.hidden ? '0px' : `${waves.offsetHeight + 8}px`);
  }
}

/** Audio files, plus video containers whose sound track we can decode (MP4, MOV, WebM). */
function isMediaFile(f: File): boolean {
  return f.type.startsWith('audio/') || f.type.startsWith('video/') || /\.(mp3|wav|m4a|mp4|m4v|mov|aac|ogg|oga|opus|flac|webm)$/i.test(f.name);
}

let app: App | null = null;
fileInput.addEventListener('change', () => app?.onFileChosen());

// ---------- Start flow ----------

let starting = false;

function boot(): App | null {
  try {
    app ??= new App();
    return app;
  } catch {
    states.showNotice({
      title: 'Audio couldn’t start',
      body: NO_AUDIO,
      primary: { label: 'Reload', run: () => location.reload() },
    });
    return null;
  }
}

async function unlock(a: App): Promise<boolean> {
  try {
    await a.engine.unlock();
    a.update({});
    return true;
  } catch {
    states.showNotice({
      title: 'Audio couldn’t start',
      body: 'Your browser blocked audio. Click to try again.',
      primary: { label: 'Try again', run: () => void unlock(a) },
    });
    return false;
  }
}

async function startWithCamera() {
  if (starting) return;
  starting = true;
  states.setStartBusy(true);
  const a = boot();
  if (!a) return;
  const audioOk = unlock(a);
  const camera = startCamera(video).then(
    () => null,
    (err: unknown) => (err instanceof CameraError ? err.kind : ('unknown' as CameraErrorKind)),
  );
  const [ok, cameraErr] = await Promise.all([audioOk, camera]);
  starting = false;
  states.setStartBusy(false);
  if (!ok) return;
  if (cameraErr) {
    states.showNotice(cameraNotice(cameraErr));
    return;
  }
  a.mode = 'camera';
  enterPlay(a);
  states.setCamera(true);
  void loadTracker(a);
}

async function startKeysOnly() {
  const a = boot();
  if (!a || !(await unlock(a))) return;
  a.mode = 'keys';
  enterPlay(a);
  states.setCamera(false);
  states.setHint('Keyboard and mouse mode', cameraSupported() ? { action: { label: 'Use camera', run: () => void retryCamera(a) } } : {});
}

async function retryCamera(a: App) {
  states.setHint(null);
  try {
    await startCamera(video);
  } catch (err) {
    states.showNotice(cameraNotice(err instanceof CameraError ? err.kind : 'unknown'));
    return;
  }
  a.mode = 'camera';
  states.setCamera(true);
  void loadTracker(a);
}

function enterPlay(a: App) {
  states.showPlay();
  window.dispatchEvent(new Event('resize'));
  if (($('opt-demo') as HTMLInputElement).checked) void a.loadDemos();
}

function cameraNotice(kind: CameraErrorKind): Notice {
  const keys = { label: 'Use keyboard and mouse', run: () => void startKeysOnly() };
  const retry = { label: 'Try again', run: () => void (app?.mode === 'keys' && app ? retryCamera(app) : startWithCamera()) };
  switch (kind) {
    case 'denied':
      return { title: 'Camera access is blocked', body: 'Allow camera access for this site in your browser’s settings, then try again.', primary: retry, secondary: keys };
    case 'not-found':
      return { title: 'No camera found', body: 'Connect a camera and try again, or mix with the keyboard and mouse.', primary: retry, secondary: keys };
    case 'in-use':
      return { title: 'Your camera is busy', body: 'Close other apps that are using the camera, then try again.', primary: retry, secondary: keys };
    case 'unsupported':
      return { title: 'Camera isn’t available', body: UNSUPPORTED, primary: keys };
    default:
      return { title: 'The camera didn’t start', body: 'Something went wrong starting the camera. Try again, or mix with the keyboard and mouse.', primary: retry, secondary: keys };
  }
}

function loadTracker(a: App): Promise<void> {
  const ready = () => {
    states.setProgress(null);
    states.setHint(null);
    a.startDetection();
    a.maybeStartTutorial();
  };
  if (tracker.ready) {
    ready();
    return Promise.resolve();
  }
  states.setProgress(trackerProgress);
  states.setHint('Loading hand tracking…');
  return preloadTracker().then(ready, () => {
    states.setProgress(null);
    states.setHint(null);
    states.showNotice({
      title: 'Hand tracking couldn’t load',
      body: 'Check your connection and try again. The keyboard and mouse still work.',
      primary: { label: 'Try again', run: () => void loadTracker(a) },
      secondary: { label: 'Use keyboard and mouse', run: () => states.setHint('Keyboard and mouse mode') },
    });
  });
}

$('btn-start').addEventListener('click', () => void startWithCamera());
$('btn-keys').addEventListener('click', () => void startKeysOnly());
