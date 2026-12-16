// Builds a short video file that Chrome plays as "the camera" during tests. The picture
// is a card redrawn from its stored fingerprint (a blurry mosaic - no card scans are
// kept in this repository), placed where the on-screen guide frame will be.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = fileURLToPath(new URL('../../data/', import.meta.url));
export const CAMERA = { width: 640, height: 480, fps: 10, frames: 12 };
export const CAMERA_CARD = 'sv03.5-006';
// Guide frame in camera pixels for the test viewport (390x844); the test double-checks this.
export const CARD_RECT = { x: 229, y: 46, w: 183, h: 255 };

export function loadPack(cardId) {
  const meta = JSON.parse(readFileSync(DATA + 'visual-pack.json', 'utf8'));
  const i = meta.ids.indexOf(cardId);
  if (i < 0) throw new Error(`${cardId} has no fingerprint`);
  const bin = readFileSync(DATA + 'visual-pack.bin');
  return bin.subarray(i * meta.bytes, (i + 1) * meta.bytes);
}

/** Colour of the mosaic at (u, v) in 0..1 across the card. */
export function mosaicRgb(pack, u, v) {
  const y = pack[Math.min(15, Math.floor(v * 16)) * 12 + Math.min(11, Math.floor(u * 12))];
  const ci = Math.min(7, Math.floor(v * 8)) * 6 + Math.min(5, Math.floor(u * 6));
  const cb = pack[192 + ci] - 128;
  const cr = pack[240 + ci] - 128;
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return [clamp(y + 1.402 * cr), clamp(y - 0.344136 * cb - 0.714136 * cr), clamp(y + 1.772 * cb)];
}

export function writeFakeCameraVideo(file, cardId = CAMERA_CARD, rect = CARD_RECT) {
  const { width: W, height: H, fps, frames } = CAMERA;
  const pack = loadPack(cardId);
  const Y = Buffer.alloc(W * H);
  const U = Buffer.alloc((W / 2) * (H / 2));
  const V = Buffer.alloc((W / 2) * (H / 2));
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      let rgb = [58, 52, 46]; // a dark table
      if (px >= rect.x && px < rect.x + rect.w && py >= rect.y && py < rect.y + rect.h) rgb = mosaicRgb(pack, (px - rect.x) / rect.w, (py - rect.y) / rect.h);
      const [r, g, b] = rgb;
      Y[py * W + px] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      if (px % 2 === 0 && py % 2 === 0) {
        const i = (py / 2) * (W / 2) + px / 2;
        U[i] = Math.round(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
        V[i] = Math.round(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
      }
    }
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F${fps}:1 Ip A1:1 C420jpeg\n`), ...Array.from({ length: frames }, () => frame)]));
  return file;
}
