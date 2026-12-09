// The AudioContext, both decks, the mixer and the master bus.
//
//   deck A ─┐
//   deck B ─┴→ bus → master filter (LP, two-hand gesture) → drop HP → (+ drop echo) → compressor → limiter → out
//                                                                                                  └→ recorder
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import type { AnalysisResult, WorkerMessage } from './analysis.worker';
import { Deck, type DeckHost, type DeckId, type Track } from './deck';
import { glide } from './effects';

export class DecodeError extends Error {}

export interface LoadProgress {
  stage: 'reading' | 'decoding' | 'analyzing';
  p: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class AudioEngine implements DeckHost {
  readonly ctx: AudioContext;
  readonly decks: Record<DeckId, Deck>;
  quantize = true;
  tempoRange = 0.08;
  nudgeAmount = 0.04;
  keyLockAvailable = false;
  keyLockWanted = false;
  /** 0 = all A, 1 = all B. */
  crossfader = 0.5;
  /** 0 = open, 1 = heavily filtered. */
  masterFilter = 0;

  private bus: GainNode;
  private mLp: BiquadFilterNode;
  private dropHp: BiquadFilterNode;
  private dropSend: GainNode;
  private dropDelay: DelayNode;
  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  recordingSince = 0;
  /** Audio time at which a running drop releases, or 0. */
  dropAt = 0;

  private worker: Worker | null = null;
  private jobs = new Map<number, { resolve(r: AnalysisResult): void; reject(e: Error): void; progress(p: number): void }>();
  private jobId = 0;
  private timer = 0;
  private lastTick = 0;
  onTick: () => void = () => {};

  constructor() {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new Ctx({ latencyHint: 'interactive' }));

    this.bus = ctx.createGain();
    this.mLp = ctx.createBiquadFilter();
    this.mLp.type = 'lowpass';
    this.mLp.frequency.value = 22000;
    this.mLp.Q.value = 0.9;
    this.dropHp = ctx.createBiquadFilter();
    this.dropHp.type = 'highpass';
    this.dropHp.frequency.value = 10;
    this.dropHp.Q.value = 1.2;

    // Drop echo: a send from after the drop filter, ringing into the compressor.
    this.dropSend = ctx.createGain();
    this.dropSend.gain.value = 0;
    this.dropDelay = ctx.createDelay(2);
    const dropFb = ctx.createGain();
    dropFb.gain.value = 0.55;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 8;
    comp.ratio.value = 2.5;
    comp.attack.value = 0.01;
    comp.release.value = 0.2;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.08;
    const out = ctx.createGain();
    out.gain.value = 0.85;

    this.bus.connect(this.mLp).connect(this.dropHp).connect(comp);
    this.dropHp.connect(this.dropSend).connect(this.dropDelay);
    this.dropDelay.connect(dropFb).connect(this.dropDelay);
    this.dropDelay.connect(comp);
    comp.connect(limiter).connect(out).connect(ctx.destination);
    this.out = out;

    this.decks = {
      A: new Deck('A', this, this.bus),
      B: new Deck('B', this, this.bus),
    };
    this.setCrossfader(0.5);
  }

  private out: GainNode;

  other(id: DeckId): Deck {
    return id === 'A' ? this.decks.B : this.decks.A;
  }

  /** Resumes the context and registers the key-lock worklet. Call from a user gesture. */
  async unlock(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
    if (!this.keyLockAvailable && this.ctx.audioWorklet) {
      try {
        await SoundTouchNode.register(this.ctx, processorUrl);
        this.keyLockAvailable = true;
        this.setKeyLock(this.keyLockWanted);
      } catch {
        this.keyLockAvailable = false;
      }
    }
    if (!this.timer) {
      this.lastTick = performance.now();
      this.timer = window.setInterval(() => this.tick(), 16);
    }
  }

  private tick() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    this.decks.A.tick(dt);
    this.decks.B.tick(dt);
    if (this.dropAt && this.ctx.currentTime > this.dropAt + 0.05) this.dropAt = 0;
    this.onTick();
  }

  get outputLatencyMs(): number {
    return ((this.ctx.baseLatency ?? 0) + (this.ctx.outputLatency ?? 0)) * 1000;
  }

  // ---------- Settings ----------

  setTempoRange(range: number) {
    const old = this.tempoRange;
    this.tempoRange = range;
    this.decks.A.rangeChanged(old);
    this.decks.B.rangeChanged(old);
  }

  setKeyLock(on: boolean) {
    this.keyLockWanted = on;
    this.decks.A.setKeyLock(on);
    this.decks.B.setKeyLock(on);
  }

  // ---------- Mixer ----------

  /** Equal-power crossfader. */
  setCrossfader(x: number) {
    this.crossfader = clamp(x, 0, 1);
    const a = Math.cos((this.crossfader * Math.PI) / 2);
    const b = Math.sin((this.crossfader * Math.PI) / 2);
    glide(this.decks.A.xfade.gain, a, this.ctx, 0.008);
    glide(this.decks.B.xfade.gain, b, this.ctx, 0.008);
  }

  /** Master low-pass for the two-hand filter: 0 open, 1 heavily filtered. `tc` sets the glide. */
  setMasterFilter(v: number, tc = 0.015) {
    this.masterFilter = clamp(v, 0, 1);
    const f = 22000 * Math.pow(160 / 22000, this.masterFilter);
    glide(this.mLp.frequency, f, this.ctx, tc);
    glide(this.mLp.Q, 0.9 + this.masterFilter * 2.6, this.ctx, tc);
  }

  // ---------- Drop ----------

  /**
   * Builds a high-pass sweep and an echo until the next downbeat of the
   * reference deck, then releases both at once. Returns the release time, or 0
   * if nothing is playing.
   */
  drop(ref: DeckId): number {
    const deck = this.decks[ref].playing ? this.decks[ref] : this.other(ref);
    if (!deck.playing || !deck.track) return 0;
    const now = this.ctx.currentTime;
    // Next bar start at least two beats away.
    const pos = deck.position(now);
    const beat = deck.beatAt(pos);
    let bar = Math.ceil(beat / 4) * 4;
    if (bar - beat < 2) bar += 4;
    const at = now + ((bar - beat) * deck.spb) / deck.rate;
    const spb = deck.spb / deck.rate;

    const hp = this.dropHp.frequency;
    hp.cancelScheduledValues(now);
    hp.setValueAtTime(Math.max(10, hp.value), now);
    hp.exponentialRampToValueAtTime(1400, at - 0.01);
    hp.setValueAtTime(10, at);
    this.dropDelay.delayTime.setValueAtTime(Math.min(1.9, spb / 2), now);
    const send = this.dropSend.gain;
    send.cancelScheduledValues(now);
    send.setValueAtTime(send.value, now);
    send.linearRampToValueAtTime(0.85, at - 0.01);
    send.setValueAtTime(0, at);
    this.dropAt = at;
    return at;
  }

  /** 0..1 progress of the running drop build, or null. */
  dropProgress(startedAt: number): number | null {
    if (!this.dropAt) return null;
    const now = this.ctx.currentTime;
    return clamp((now - startedAt) / Math.max(0.01, this.dropAt - startedAt), 0, 1);
  }

  cancelDrop() {
    const now = this.ctx.currentTime;
    this.dropHp.frequency.cancelScheduledValues(now);
    this.dropHp.frequency.setTargetAtTime(10, now, 0.05);
    this.dropSend.gain.cancelScheduledValues(now);
    this.dropSend.gain.setTargetAtTime(0, now, 0.02);
    this.dropAt = 0;
  }

  /** Both fists: stop both decks, reset effects and master filters. */
  panic() {
    this.decks.A.panic();
    this.decks.B.panic();
    this.cancelDrop();
    this.setMasterFilter(0, 0.05);
  }

  // ---------- Recording ----------

  get recordingSupported(): boolean {
    return typeof MediaRecorder !== 'undefined' && 'createMediaStreamDestination' in this.ctx;
  }

  get recording(): boolean {
    return this.recorder?.state === 'recording';
  }

  startRecording() {
    if (!this.recordingSupported || this.recording) return;
    this.recordDest ??= this.ctx.createMediaStreamDestination();
    this.out.connect(this.recordDest);
    const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t));
    this.recorder = new MediaRecorder(this.recordDest.stream, mimeType ? { mimeType, audioBitsPerSecond: 256000 } : undefined);
    this.chunks = [];
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.recorder.start(1000);
    this.recordingSince = performance.now();
  }

  /** Stops recording and resolves with the finished file. */
  stopRecording(): Promise<{ blob: Blob; ext: string } | null> {
    const rec = this.recorder;
    if (!rec || rec.state !== 'recording') return Promise.resolve(null);
    return new Promise((resolve) => {
      rec.onstop = () => {
        if (this.recordDest) this.out.disconnect(this.recordDest);
        const type = rec.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        resolve({ blob: new Blob(this.chunks, { type }), ext });
        this.recorder = null;
      };
      rec.stop();
    });
  }

  // ---------- Loading ----------

  /** Decodes and analyzes a file or URL into a Track. Throws DecodeError if the browser can't decode it. */
  async loadTrack(
    source: File | { url: string; title: string; artist: string },
    onProgress: (p: LoadProgress) => void,
  ): Promise<Track> {
    onProgress({ stage: 'reading', p: 0 });
    let bytes: ArrayBuffer;
    let title: string;
    let artist = '';
    if (source instanceof File) {
      bytes = await source.arrayBuffer();
      title = source.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s*[([](official )?(music )?(video|audio|lyrics?|hd|4k)[)\]]\s*/gi, ' ').trim() || source.name;
      const m = /^(.+?)\s+-\s+(.+)$/.exec(title);
      if (m) [artist, title] = [m[1], m[2]];
    } else {
      const res = await fetch(source.url);
      if (!res.ok) throw new Error(`Track request failed: ${res.status}`);
      bytes = await res.arrayBuffer();
      title = source.title;
      artist = source.artist;
    }
    onProgress({ stage: 'decoding', p: 0.1 });
    let buffer: AudioBuffer;
    try {
      buffer = await this.ctx.decodeAudioData(bytes);
    } catch {
      throw new DecodeError('decode');
    }
    if (buffer.duration < 1) throw new DecodeError('too short');
    onProgress({ stage: 'analyzing', p: 0.2 });

    // Mono mixdown for analysis.
    const n = buffer.length;
    const mono = new Float32Array(n);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += d[i] / buffer.numberOfChannels;
    }
    const result = await this.analyze(mono, buffer.sampleRate, (p) => onProgress({ stage: 'analyzing', p: 0.2 + p * 0.8 }));
    return {
      title,
      artist,
      buffer,
      duration: buffer.duration,
      bpm: result.bpm,
      anchor: result.anchor,
      detectedBpm: result.bpm,
      detectedAnchor: result.anchor,
      waveform: result.waveform,
      gain: result.gain,
      confidence: result.confidence,
    };
  }

  private analyze(samples: Float32Array, sampleRate: number, progress: (p: number) => void): Promise<AnalysisResult> {
    if (!this.worker) {
      this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
        const m = e.data;
        const job = this.jobs.get(m.id);
        if (!job) return;
        if (m.type === 'progress') job.progress(m.p);
        else {
          this.jobs.delete(m.id);
          if (m.type === 'done') job.resolve(m.result);
          else job.reject(new Error(m.message));
        }
      };
    }
    const id = ++this.jobId;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, progress });
      this.worker!.postMessage({ id, samples, sampleRate }, [samples.buffer]);
    });
  }
}
