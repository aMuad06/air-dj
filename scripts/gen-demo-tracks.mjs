// Synthesizes the two demo tracks in public/tracks.
//
// Everything here is generated from oscillators, noise and simple filters, so
// the tracks are original and released as CC0 (public domain). Run with
// `npm run tracks`. On macOS the WAVs are encoded to AAC (.m4a) with the
// built-in `afconvert` to keep the repo small; elsewhere the WAVs are kept.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 44100;
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'tracks');
mkdirSync(OUT, { recursive: true });

// Deterministic noise so regenerating gives identical files.
let seed = 0x1a2b3c4d;
const rnd = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 0xffffffff;
};
const noise = () => rnd() * 2 - 1;
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

/** Stereo mix buffer with helpers for adding mono or stereo voices. */
class Mix {
  constructor(seconds) {
    this.n = Math.ceil(seconds * SR);
    this.L = new Float32Array(this.n);
    this.R = new Float32Array(this.n);
  }
  add(start, mono, gain = 1, pan = 0) {
    const s0 = Math.round(start * SR);
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    for (let i = 0; i < mono.length; i++) {
      const j = s0 + i;
      if (j < 0 || j >= this.n) continue;
      this.L[j] += mono[i] * gl;
      this.R[j] += mono[i] * gr;
    }
  }
  addStereo(start, l, r, gain = 1) {
    const s0 = Math.round(start * SR);
    for (let i = 0; i < l.length; i++) {
      const j = s0 + i;
      if (j < 0 || j >= this.n) continue;
      this.L[j] += l[i] * gain;
      this.R[j] += r[i] * gain;
    }
  }
}

/** RBJ biquad, processed in place. */
function biquad(x, type, freq, q = 0.707) {
  const w = (2 * Math.PI * Math.min(freq, SR * 0.45)) / SR;
  const c = Math.cos(w);
  const a = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'lp') [b0, b1, b2] = [(1 - c) / 2, 1 - c, (1 - c) / 2];
  else if (type === 'hp') [b0, b1, b2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  else [b0, b1, b2] = [a, 0, -a];
  const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}

/** Chamberlin state-variable low-pass with per-sample cutoff (for acid lines and sweeps). */
function svfLowpass(x, cutoffAt, res) {
  let low = 0, band = 0;
  const q = 1 - res;
  for (let i = 0; i < x.length; i++) {
    const f = 2 * Math.sin((Math.PI * Math.min(cutoffAt(i), 7000)) / (SR * 2));
    for (let k = 0; k < 2; k++) {
      // 2x oversampled for stability at high cutoffs
      low += f * band;
      const high = x[i] - low - q * band;
      band += f * high;
    }
    x[i] = low;
  }
  return x;
}

// ---------- Instruments ----------

function kick(punch = 1) {
  const len = Math.round(0.42 * SR);
  const out = new Float32Array(len);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const f = 46 + 110 * Math.exp(-t / 0.035);
    ph += (2 * Math.PI * f) / SR;
    const env = Math.exp(-t / 0.22) * Math.min(1, t / 0.0015);
    let s = Math.sin(ph) * env;
    s += noise() * Math.exp(-t / 0.004) * 0.25 * punch; // beater click
    out[i] = Math.tanh(s * 1.6) * 0.95;
  }
  return out;
}

function clap() {
  const len = Math.round(0.3 * SR);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    // Three quick bursts then a tail, like hands slightly out of sync.
    const burst = [0, 0.011, 0.023].reduce((a, o) => a + (t >= o ? Math.exp(-(t - o) / 0.006) : 0), 0);
    out[i] = noise() * (burst * 0.6 + Math.exp(-t / 0.08) * 0.5);
  }
  return biquad(biquad(out, 'bp', 1400, 0.9), 'hp', 600);
}

function hat(open = false) {
  const len = Math.round((open ? 0.32 : 0.06) * SR);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    out[i] = noise() * Math.exp(-t / (open ? 0.11 : 0.018));
  }
  return biquad(biquad(out, 'hp', 7500), 'hp', 6000);
}

function ride() {
  const len = Math.round(0.6 * SR);
  const out = new Float32Array(len);
  const fs = [3110, 4230, 5370, 6950];
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let s = noise() * 0.5;
    for (const f of fs) s += Math.sign(Math.sin(2 * Math.PI * f * t)) * 0.2;
    out[i] = s * Math.exp(-t / 0.25);
  }
  return biquad(out, 'hp', 5000);
}

function crash() {
  const len = Math.round(2.4 * SR);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    out[i] = noise() * Math.exp(-t / 0.7) * Math.min(1, t / 0.002);
  }
  return biquad(biquad(out, 'hp', 4000), 'lp', 12000);
}

/** Detuned saw stack with an amplitude envelope and a fixed low-pass. */
function sawVoice(notes, dur, { cutoff = 2000, attack = 0.005, release = 0.1, detune = 0.008, voices = 3 } = {}) {
  const len = Math.round((dur + release) * SR);
  const out = new Float32Array(len);
  for (const n of notes) {
    for (let v = 0; v < voices; v++) {
      const f = mtof(n) * (1 + (v - (voices - 1) / 2) * detune);
      let ph = rnd();
      for (let i = 0; i < len; i++) {
        ph += f / SR;
        ph -= Math.floor(ph);
        out[i] += (2 * ph - 1) / (voices * notes.length);
      }
    }
  }
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const a = Math.min(1, t / attack);
    const r = t > dur ? Math.exp(-(t - dur) / (release / 4)) : 1;
    out[i] *= a * r;
  }
  return biquad(biquad(out, 'lp', cutoff, 0.8), 'lp', cutoff * 1.4);
}

function bassNote(note, dur, { cutoff = 420, wave = 'saw' } = {}) {
  const len = Math.round((dur + 0.03) * SR);
  const out = new Float32Array(len);
  const f = mtof(note);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    ph += f / SR;
    ph -= Math.floor(ph);
    const s = wave === 'saw' ? 2 * ph - 1 : Math.sin(2 * Math.PI * ph) + 0.3 * Math.sin(4 * Math.PI * ph);
    const env = Math.min(1, t / 0.003) * (t > dur ? Math.exp(-(t - dur) / 0.008) : Math.exp(-t / (dur * 2.5)));
    out[i] = s * env;
  }
  return biquad(out, 'lp', cutoff, 1.1);
}

function acid(note, dur, cutoff, accent) {
  const len = Math.round((dur + 0.02) * SR);
  const out = new Float32Array(len);
  const f = mtof(note);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    ph += f / SR;
    ph -= Math.floor(ph);
    const t = i / SR;
    out[i] = (2 * ph - 1) * Math.min(1, t / 0.002) * (t > dur ? Math.exp(-(t - dur) / 0.006) : 1);
  }
  svfLowpass(out, (i) => cutoff * (1 + (accent ? 4 : 2) * Math.exp(-i / SR / 0.09)), 0.86);
  for (let i = 0; i < len; i++) out[i] = Math.tanh(out[i] * 2.2) * 0.5;
  return out;
}

// ---------- Effects ----------

/** Feedback delay, stereo ping-pong. Returns new stereo buffers (wet only). */
function pingPong(L, R, delaySec, feedback, mix) {
  const d = Math.round(delaySec * SR);
  const wl = new Float32Array(L.length);
  const wr = new Float32Array(R.length);
  for (let i = 0; i < L.length; i++) {
    const fl = i >= d ? wr[i - d] * feedback : 0;
    const fr = i >= d ? wl[i - d] * feedback : 0;
    wl[i] = (i >= d ? (L[i - d] + R[i - d]) * 0.5 : 0) + fr;
    wr[i] = fl;
  }
  for (let i = 0; i < L.length; i++) {
    L[i] += wl[i] * mix;
    R[i] += wr[i] * mix;
  }
}

/** Cheap stereo reverb: a handful of comb filters plus all-passes (Schroeder). */
function reverb(L, R, mix) {
  const combs = [1557, 1617, 1491, 1422, 1277, 1356];
  const aps = [225, 556, 441];
  const process = (x, spread) => {
    const out = new Float32Array(x.length);
    for (const c of combs) {
      const len = c + spread;
      const buf = new Float32Array(len);
      let idx = 0, lp = 0;
      for (let i = 0; i < x.length; i++) {
        const y = buf[idx];
        lp = y * 0.7 + lp * 0.3;
        buf[idx] = x[i] + lp * 0.8;
        out[i] += y / combs.length;
        if (++idx >= len) idx = 0;
      }
    }
    for (const a of aps) {
      const len = a + spread;
      const buf = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < out.length; i++) {
        const b = buf[idx];
        const y = -out[i] + b;
        buf[idx] = out[i] + b * 0.5;
        out[i] = y;
        if (++idx >= len) idx = 0;
      }
    }
    return out;
  };
  const mono = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) mono[i] = (L[i] + R[i]) * 0.5;
  biquad(mono, 'hp', 300);
  const wl = process(mono, 0);
  const wr = process(mono, 23);
  for (let i = 0; i < L.length; i++) {
    L[i] += wl[i] * mix;
    R[i] += wr[i] * mix;
  }
}

/** Sidechain-style ducking keyed to each beat. */
function duck(buf, bpm, offset, depth = 0.6, release = 0.18) {
  const spb = 60 / bpm;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SR - offset;
    if (t < 0) continue;
    const p = (t % spb) / release;
    buf[i] *= 1 - depth * Math.exp(-p * 3);
  }
}

// ---------- Arrangement ----------

/**
 * @param bars which bars a part plays in, as [from, to) ranges
 */
const inRanges = (bar, ranges) => ranges.some(([a, b]) => bar >= a && bar < b);

function renderTrack({ bpm, bars, lead, build }) {
  const spb = 60 / bpm;
  const lead0 = lead; // a little silence before the first downbeat, like a real file
  const mix = new Mix(lead0 + bars * 4 * spb + 3);
  const drums = new Mix(mix.n / SR);
  const music = new Mix(mix.n / SR);
  build({ spb, t: (bar, beat = 0) => lead0 + (bar * 4 + beat) * spb, drums, music, bars });

  duck(music.L, bpm, lead0);
  duck(music.R, bpm, lead0);
  reverb(music.L, music.R, 0.22);
  pingPong(music.L, music.R, spb * 0.75, 0.35, 0.18);

  for (let i = 0; i < mix.n; i++) {
    mix.L[i] = drums.L[i] + music.L[i];
    mix.R[i] = drums.R[i] + music.R[i];
  }
  // Normalize to -1 dBFS with a soft clip so nothing hard-clips.
  let peak = 0;
  for (let i = 0; i < mix.n; i++) peak = Math.max(peak, Math.abs(mix.L[i]), Math.abs(mix.R[i]));
  const g = 0.89 / Math.max(peak, 1e-6);
  for (let i = 0; i < mix.n; i++) {
    mix.L[i] = Math.tanh(mix.L[i] * g * 1.1) / Math.tanh(1.1);
    mix.R[i] = Math.tanh(mix.R[i] * g * 1.1) / Math.tanh(1.1);
  }
  // 2 s fade out at the very end.
  const fade = 2 * SR;
  for (let i = 0; i < fade; i++) {
    const k = i / fade;
    mix.L[mix.n - 1 - i] *= k;
    mix.R[mix.n - 1 - i] *= k;
  }
  return mix;
}

// Track 1: deep house, A minor, 122 BPM, 64 bars (~2:06).
function glassHours() {
  const K = kick(), C = clap(), H = hat(false), OH = hat(true), X = crash();
  const chords = [
    [57, 60, 64, 67], // Am7
    [53, 57, 60, 64], // Fmaj7
    [55, 59, 62, 65], // G7-ish
    [52, 55, 59, 62], // Em7
  ];
  const roots = [33, 29, 31, 28];
  return renderTrack({
    bpm: 122,
    bars: 64,
    lead: 0.25,
    build: ({ spb, t, drums, music, bars }) => {
      for (let bar = 0; bar < bars; bar++) {
        const kickOn = !inRanges(bar, [[32, 40]]);
        const full = inRanges(bar, [[16, 32], [40, 56]]);
        const ch = chords[Math.floor(bar / 2) % 4];
        const root = roots[Math.floor(bar / 2) % 4];
        if (bar % 8 === 0 && bar > 0) drums.add(t(bar), X, 0.32, -0.2);
        for (let b = 0; b < 4; b++) {
          if (kickOn) drums.add(t(bar, b), K, 0.95);
          if (inRanges(bar, [[4, 32], [40, 60]])) drums.add(t(bar, b + 0.5), OH, 0.28, 0.25);
          if (inRanges(bar, [[8, 32], [36, 60]]) && (b === 1 || b === 3)) drums.add(t(bar, b), C, 0.5, -0.05);
          for (let s = 0; s < 4; s++) {
            if (inRanges(bar, [[0, 64]]) && s % 2 === 1 && kickOn) drums.add(t(bar, b + s / 4), H, s === 3 ? 0.2 : 0.13, 0.35);
          }
          // Off-beat bass.
          if (inRanges(bar, [[8, 32], [40, 60]])) {
            music.add(t(bar, b + 0.5), bassNote(root + (b === 3 && bar % 2 ? 12 : 0), spb * 0.42, { cutoff: 380 }), 0.55);
          }
        }
        // Chord stabs on a syncopated pattern.
        if (full) {
          for (const p of [0.75, 1.5, 2.75, 3.5]) {
            music.add(t(bar, p), sawVoice(ch, spb * 0.22, { cutoff: 2600, release: 0.12 }), 0.32, (p % 2) - 0.5);
          }
        }
        // Pad through intro and the breakdown.
        if (bar % 2 === 0 && inRanges(bar, [[0, 8], [32, 40], [56, 64]])) {
          const pad = sawVoice(ch, spb * 8, { cutoff: 1100, attack: spb * 2, release: spb * 1.5, voices: 4, detune: 0.012 });
          music.add(t(bar), pad, 0.28);
        }
      }
    },
  });
}

// Track 2: driving techno, F minor, 124 BPM, 64 bars (~2:04).
function lowOrbit() {
  const K = kick(1.3), H = hat(false), OH = hat(true), RD = ride(), C = clap(), X = crash();
  const acidNotes = [41, 41, 53, 41, 44, 41, 48, 41, 41, 51, 41, 46, 41, 53, 44, 48];
  return renderTrack({
    bpm: 124,
    bars: 64,
    lead: 0.12,
    build: ({ spb, t, drums, music, bars }) => {
      for (let bar = 0; bar < bars; bar++) {
        const kickOn = !inRanges(bar, [[24, 32]]);
        if (bar % 16 === 0 && bar > 0) drums.add(t(bar), X, 0.3, 0.2);
        for (let b = 0; b < 4; b++) {
          if (kickOn) drums.add(t(bar, b), K, 1);
          // Rumble: low sine bursts after each kick.
          if (kickOn && inRanges(bar, [[8, 56]])) {
            music.add(t(bar, b + 0.25), bassNote(29, spb * 0.6, { cutoff: 160, wave: 'sine' }), 0.45);
          }
          if (inRanges(bar, [[0, 60]])) {
            for (let s = 0; s < 4; s++) drums.add(t(bar, b + s / 4), H, s === 2 ? 0.2 : 0.1, -0.3);
          }
          if (inRanges(bar, [[16, 24], [32, 56]])) drums.add(t(bar, b + 0.5), RD, 0.18, 0.3);
          if (inRanges(bar, [[4, 24], [32, 60]])) drums.add(t(bar, b + 0.5), OH, 0.16, 0.2);
          if (inRanges(bar, [[16, 56]]) && b === 1 && bar % 2 === 1) drums.add(t(bar, b), C, 0.38);
        }
        // Acid line with a cutoff that opens over each 16-bar phrase.
        if (inRanges(bar, [[12, 60]])) {
          const phrase = (bar % 16) / 16;
          const cutoff = 260 + 1400 * phrase * phrase + (inRanges(bar, [[24, 32]]) ? 600 : 0);
          for (let s = 0; s < 16; s++) {
            const n = acidNotes[s];
            music.add(t(bar, s / 4), acid(n, spb / 4 * 0.85, cutoff, s % 4 === 2), 0.3, Math.sin(s) * 0.2);
          }
        }
        // Breakdown pad.
        if (bar % 4 === 0 && inRanges(bar, [[24, 32]])) {
          music.add(t(bar), sawVoice([53, 56, 60, 63], spb * 16, { cutoff: 900, attack: spb * 4, release: spb * 2, voices: 4 }), 0.3);
        }
      }
    },
  });
}

// ---------- Output ----------

function wav(mix) {
  const data = Buffer.alloc(44 + mix.n * 4);
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + mix.n * 4, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(SR, 24);
  data.writeUInt32LE(SR * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(mix.n * 4, 40);
  for (let i = 0; i < mix.n; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, mix.L[i])) * 32767), 44 + i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, mix.R[i])) * 32767), 46 + i * 4);
  }
  return data;
}

const hasAfconvert = (() => {
  try {
    execFileSync('afconvert', ['-h'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return e.status !== undefined && e.status !== null; // exists but -h exits non-zero
  }
})();

const tracks = [
  { id: 'glass-hours', title: 'Glass Hours', artist: 'Air DJ demo', bpm: 122, render: glassHours },
  { id: 'low-orbit', title: 'Low Orbit', artist: 'Air DJ demo', bpm: 124, render: lowOrbit },
];

const manifest = [];
for (const tr of tracks) {
  const t0 = Date.now();
  const mix = tr.render();
  const wavPath = join(OUT, `${tr.id}.wav`);
  writeFileSync(wavPath, wav(mix));
  let file = `${tr.id}.wav`;
  if (hasAfconvert) {
    const m4a = join(OUT, `${tr.id}.m4a`);
    execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '192000', '-q', '127', wavPath, m4a]);
    if (existsSync(m4a)) {
      rmSync(wavPath);
      file = `${tr.id}.m4a`;
    }
  }
  manifest.push({ file, title: tr.title, artist: tr.artist, bpm: tr.bpm, license: 'CC0-1.0' });
  console.log(`${file}  ${(mix.n / SR).toFixed(1)} s  ${Date.now() - t0} ms`);
}
writeFileSync(join(OUT, 'demo.json'), JSON.stringify(manifest, null, 2) + '\n');
