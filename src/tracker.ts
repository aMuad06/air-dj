// MediaPipe HandLandmarker setup and per-frame landmark extraction.
// Adapted from Air Drums: same loading and delegate fallback, but it now keeps
// depth (z), the metric world landmarks and the handedness score, which the
// gesture features need for palm orientation, roll, tilt and pinch ratios.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

export const HAND_CONNECTIONS = HandLandmarker.HAND_CONNECTIONS;

export interface P3 {
  x: number;
  y: number;
  z: number;
}

export interface RawHand {
  /** 21 landmarks normalized to the video frame (0..1, unmirrored). z is depth relative to the wrist. */
  points: P3[];
  /** 21 landmarks in meters around the hand's center (same axes as `points`). */
  world: P3[];
  /** MediaPipe's handedness label, as reported (it assumes a mirrored image). */
  label: 'Left' | 'Right';
  /** Handedness classifier confidence, 0..1. Used as a tracking-quality signal. */
  score: number;
}

const BASE = import.meta.env.BASE_URL;

/** Downloads the model with byte-level progress so the UI can show a real bar. */
async function fetchModel(onProgress: (p: number) => void): Promise<Uint8Array> {
  const res = await fetch(`${BASE}models/hand_landmarker.task`);
  if (!res.ok || !res.body) throw new Error(`Model request failed: ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 7_800_000;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress(Math.min(received / total, 1));
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export class Tracker {
  private landmarker: HandLandmarker | null = null;
  private lastTs = -1;
  /** Inference time of the most recent frame, in ms. */
  inferenceMs = 0;
  delegate: 'GPU' | 'CPU' = 'GPU';

  private assets: Promise<[Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>, Uint8Array]> | null = null;

  /** Downloads the WASM runtime and the model (0..0.9 of the progress bar) without starting the GPU graph. */
  prefetch(onProgress: (p: number) => void = () => {}) {
    onProgress(0.02);
    this.assets ??= Promise.all([
      FilesetResolver.forVisionTasks(`${BASE}mediapipe`).then((f) => {
        onProgress(0.2);
        return f;
      }),
      fetchModel((p) => onProgress(0.2 + p * 0.7)),
    ]);
    this.assets.catch(() => (this.assets = null));
    return this.assets;
  }

  /** Prefetches (if needed) and creates the landmarker: GPU delegate, CPU fallback. */
  async load(onProgress: (p: number) => void): Promise<void> {
    const [fileset, model] = await this.prefetch(onProgress);
    const create = (delegate: 'GPU' | 'CPU') =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.6,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      this.landmarker = await create('GPU');
    } catch {
      this.delegate = 'CPU';
      this.landmarker = await create('CPU');
    }
    onProgress(1);
  }

  get ready() {
    return this.landmarker !== null;
  }

  /** Runs detection on the current video frame. `ts` must increase monotonically (ms). */
  detect(video: HTMLVideoElement, ts: number): RawHand[] {
    if (!this.landmarker || video.readyState < 2) return [];
    if (ts <= this.lastTs) ts = this.lastTs + 0.01;
    this.lastTs = ts;
    const t0 = performance.now();
    const result = this.landmarker.detectForVideo(video, ts);
    this.inferenceMs = performance.now() - t0;

    return result.landmarks.map((lm, i) => {
      const cat = result.handedness[i]?.[0];
      return {
        points: lm.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        world: (result.worldLandmarks[i] ?? lm).map((p) => ({ x: p.x, y: p.y, z: p.z })),
        label: cat?.categoryName === 'Left' ? 'Left' : 'Right',
        score: cat?.score ?? 0,
      };
    });
  }
}
