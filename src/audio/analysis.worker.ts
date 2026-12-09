// Offline track analysis, run in a Web Worker so decoding a long file never
// blocks the UI. Input is a mono mixdown; output is the tempo, the beat grid
// and a three-band waveform for display.
//
// Tempo: a band-weighted onset envelope (positive spectral-ish flux of three
// filtered bands), autocorrelated over the lags for 70..180 BPM, with a
// half/double correction toward the 87..175 BPM "DJ range", then refined to
// 0.01 BPM with a comb search over the whole track. The comb search also gives
// the beat phase. The downbeat is the beat offset (0..3) whose beats carry the
// most low-band onset energy.

export interface AnalysisRequest {
  id: number;
  samples: Float32Array;
  sampleRate: number;
}

export interface Waveform {
  binsPerSec: number;
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export interface AnalysisResult {
  bpm: number;
  /** Time in seconds of a downbeat, reduced into [0, one bar). */
  anchor: number;
  waveform: Waveform;
  /** Linear gain that brings the track to a common loudness. */
  gain: number;
  /** 0..1, how clearly the tempo stood out. */
  confidence: number;
}

export type WorkerMessage =
  | { id: number; type: 'progress'; p: number }
  | { id: number; type: 'done'; result: AnalysisResult }
  | { id: number; type: 'error'; message: string };

const BINS_PER_SEC = 150;
const BPM_MIN = 70;
const BPM_MAX = 180;

const post = (m: WorkerMessage, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(m, transfer);

/** RBJ biquad into a new array. */
function biquad(x: Float32Array, type: 'lp' | 'hp', freq: number, sr: number, q = 0.707): Float32Array {
  const w = (2 * Math.PI * freq) / sr;
  const c = Math.cos(w);
  const a = Math.sin(w) / (2 * q);
  const [b0, b1, b2] = type === 'lp' ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

function analyze(req: AnalysisRequest): AnalysisResult {
  const { samples, sampleRate: sr } = req;
  const progress = (p: number) => post({ id: req.id, type: 'progress', p });

  // ---- Band split (each band is two cascaded biquads: 24 dB/oct) ----
  const low = biquad(biquad(samples, 'lp', 200, sr), 'lp', 200, sr);
  progress(0.15);
  const high = biquad(biquad(samples, 'hp', 3000, sr), 'hp', 3000, sr);
  progress(0.3);
  const mid = biquad(biquad(samples, 'hp', 200, sr), 'lp', 3000, sr);
  progress(0.45);

  // ---- Waveform: RMS per display bin, per band ----
  const binLen = sr / BINS_PER_SEC;
  const nBins = Math.ceil(samples.length / binLen);
  const rmsBins = (x: Float32Array) => {
    const out = new Float32Array(nBins);
    for (let b = 0; b < nBins; b++) {
      const s = Math.floor(b * binLen);
      const e = Math.min(x.length, Math.floor((b + 1) * binLen));
      let acc = 0;
      for (let i = s; i < e; i++) acc += x[i] * x[i];
      out[b] = Math.sqrt(acc / Math.max(1, e - s));
    }
    return out;
  };
  const toBytes = (v: Float32Array) => {
    // Scale each band to its 99.5th percentile so quiet highs still read.
    const sorted = Float32Array.from(v).sort();
    const ref = sorted[Math.floor(sorted.length * 0.995)] || 1e-6;
    const out = new Uint8Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = Math.min(255, Math.round((v[i] / ref) * 255));
    return out;
  };
  const wLow = rmsBins(low), wMid = rmsBins(mid), wHigh = rmsBins(high);
  const waveform: Waveform = { binsPerSec: BINS_PER_SEC, low: toBytes(wLow), mid: toBytes(wMid), high: toBytes(wHigh) };
  progress(0.55);

  // ---- Loudness: overall RMS of the loud parts ----
  const full = rmsBins(samples);
  const loud = Float32Array.from(full).sort();
  const level = loud[Math.floor(loud.length * 0.7)] || 0.1;
  const gain = Math.min(4, Math.max(0.25, 0.2 / level));

  // ---- Onset envelope at ~200 frames/s ----
  const hop = Math.round(sr / 200);
  const hopSec = hop / sr;
  const nFrames = Math.floor(samples.length / hop);
  const bandEnv = (x: Float32Array) => {
    const e = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      let acc = 0;
      const s = f * hop;
      for (let i = s; i < s + hop; i++) acc += x[i] * x[i];
      e[f] = Math.log1p(1000 * Math.sqrt(acc / hop));
    }
    return e;
  };
  const eLow = bandEnv(low), eMid = bandEnv(mid), eHigh = bandEnv(high);
  const onset = new Float32Array(nFrames);
  const lowOnset = new Float32Array(nFrames);
  for (let f = 1; f < nFrames; f++) {
    const dl = Math.max(0, eLow[f] - eLow[f - 1]);
    const dm = Math.max(0, eMid[f] - eMid[f - 1]);
    const dh = Math.max(0, eHigh[f] - eHigh[f - 1]);
    lowOnset[f] = dl;
    onset[f] = 1.5 * dl + dm + 0.6 * dh;
  }
  // Remove the local mean (0.5 s) and half-wave rectify, so loud sections don't dominate.
  const win = Math.round(0.25 / hopSec);
  const env = new Float32Array(nFrames);
  let run = 0;
  for (let f = 0; f < nFrames; f++) {
    run += onset[f];
    if (f - 2 * win - 1 >= 0) run -= onset[f - 2 * win - 1];
    const center = f - win;
    if (center >= 0) env[center] = Math.max(0, onset[center] - run / (2 * win + 1));
  }
  progress(0.65);

  // ---- Autocorrelation over the tempo range ----
  const lagFor = (bpm: number) => 60 / bpm / hopSec;
  const minLag = Math.floor(lagFor(BPM_MAX)) - 1;
  const maxLag = Math.ceil(lagFor(BPM_MIN)) + 1;
  const acf = new Float32Array(maxLag * 2 + 2);
  const acfAt = (lag: number) => {
    let acc = 0;
    for (let f = lag; f < nFrames; f++) acc += env[f] * env[f - lag];
    return acc / (nFrames - lag);
  };
  for (let lag = Math.floor(minLag / 2); lag <= Math.min(maxLag * 2, nFrames - 1); lag++) acf[lag] = acfAt(lag);
  const interp = (lag: number) => {
    const i = Math.floor(lag);
    const t = lag - i;
    return acf[i] * (1 - t) + (acf[i + 1] ?? 0) * t;
  };
  let best = 120, bestScore = -Infinity, total = 0, count = 0;
  for (let bpm = BPM_MIN; bpm <= BPM_MAX; bpm += 0.25) {
    const lag = lagFor(bpm);
    // Harmonics reinforce the true beat period over its multiples.
    const s = interp(lag) + 0.5 * interp(lag * 2) + 0.25 * interp(lag / 2);
    total += s;
    count++;
    if (s > bestScore) {
      bestScore = s;
      best = bpm;
    }
  }
  const confidence = Math.max(0, Math.min(1, (bestScore / (total / count) - 1) / 2));

  // Half/double correction toward 87..175 BPM.
  if (best < 87 && best * 2 <= BPM_MAX) best *= 2;
  else if (best > 175 && best / 2 >= BPM_MIN) best /= 2;
  progress(0.75);

  // ---- Comb refinement: fine tempo and beat phase together ----
  const comb = (bpm: number) => {
    const period = lagFor(bpm);
    const steps = Math.ceil(period);
    let bestPhase = 0, bestSum = -Infinity;
    for (let p = 0; p < steps; p += 0.5) {
      let sum = 0;
      for (let t = p; t < nFrames - 1; t += period) {
        const i = Math.floor(t);
        const k = t - i;
        // Tolerate one frame of slop either side.
        sum += Math.max(env[i] * (1 - k) + env[i + 1] * k, env[i - 1] ?? 0, env[i + 2] ?? 0) * 0.5 + (env[i] * (1 - k) + env[i + 1] * k) * 0.5;
      }
      if (sum > bestSum) {
        bestSum = sum;
        bestPhase = p;
      }
    }
    return { phase: bestPhase, sum: bestSum };
  };
  let fineBpm = best, finePhase = 0, fineSum = -Infinity;
  for (let bpm = best - 1.5; bpm <= best + 1.5; bpm += 0.05) {
    const { phase, sum } = comb(bpm);
    if (sum > fineSum) {
      fineSum = sum;
      fineBpm = bpm;
      finePhase = phase;
    }
  }
  for (let bpm = fineBpm - 0.06; bpm <= fineBpm + 0.06; bpm += 0.01) {
    const { phase, sum } = comb(bpm);
    if (sum > fineSum) {
      fineSum = sum;
      fineBpm = bpm;
      finePhase = phase;
    }
  }
  // Most electronic music sits on whole BPMs: snap if we're within a hair.
  const rounded = Math.round(fineBpm);
  if (Math.abs(fineBpm - rounded) < 0.12) {
    fineBpm = rounded;
    finePhase = comb(fineBpm).phase;
  }
  fineBpm = Math.round(fineBpm * 100) / 100;
  progress(0.9);

  // ---- Downbeat: which of the 4 beat offsets carries the most low-end onset ----
  const period = lagFor(fineBpm);
  const strength = [0, 0, 0, 0];
  let k = 0;
  for (let t = finePhase; t < nFrames - 2; t += period, k++) {
    const i = Math.round(t);
    strength[k % 4] += Math.max(lowOnset[i - 1] ?? 0, lowOnset[i], lowOnset[i + 1]) + 0.3 * env[i];
  }
  const offset = strength.indexOf(Math.max(...strength));
  const spb = 60 / fineBpm;
  const firstBeat = finePhase * hopSec;
  const anchor = (((firstBeat + offset * spb) % (4 * spb)) + 4 * spb) % (4 * spb);
  progress(1);

  return { bpm: fineBpm, anchor, waveform, gain, confidence };
}

self.onmessage = (e: MessageEvent<AnalysisRequest>) => {
  const req = e.data;
  try {
    const result = analyze(req);
    post({ id: req.id, type: 'done', result }, [result.waveform.low.buffer, result.waveform.mid.buffer, result.waveform.high.buffer]);
  } catch (err) {
    post({ id: req.id, type: 'error', message: String(err) });
  }
};
