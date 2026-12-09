// Entry point (step 1): camera feed and tracked hands on screen.
import '@fontsource-variable/inter';
import './styles/tokens.css';
import './styles/app.css';

import { startCamera } from './camera';
import { HAND_CONNECTIONS, Tracker, type RawHand } from './tracker';

const video = document.getElementById('video') as HTMLVideoElement;
const canvas = document.getElementById('stage') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const app = document.getElementById('app')!;
const tracker = new Tracker();
let hands: RawHand[] = [];

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);
resize();

function toScreen(nx: number, ny: number): [number, number] {
  const W = innerWidth, H = innerHeight;
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
  const s = Math.max(W / vw, H / vh);
  const x = (W - vw * s) / 2 + nx * vw * s;
  return [W - x, (H - vh * s) / 2 + ny * vh * s];
}

function draw() {
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  ctx.strokeStyle = 'rgb(255 255 255 / 0.6)';
  ctx.lineWidth = 1.5;
  for (const h of hands) {
    for (const c of HAND_CONNECTIONS) {
      const [ax, ay] = toScreen(h.points[c.start].x, h.points[c.start].y);
      const [bx, by] = toScreen(h.points[c.end].x, h.points[c.end].y);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
  }
  requestAnimationFrame(draw);
}

function onFrame(now: number) {
  hands = tracker.detect(video, now);
  video.requestVideoFrameCallback(onFrame);
}

document.getElementById('btn-start')!.addEventListener('click', async () => {
  await Promise.all([startCamera(video), tracker.load(() => {})]);
  app.dataset.screen = 'play';
  app.dataset.camera = 'on';
  app.dataset.mirror = 'on';
  video.requestVideoFrameCallback(onFrame);
  requestAnimationFrame(draw);
});
