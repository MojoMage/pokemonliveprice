import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as V from '../../js/core/visual.js';

// Deterministic pseudo-random "card pictures": blocky colour layouts, different per seed.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function cardPixels(seed, w = V.SRC_W, h = V.SRC_H) {
  const r = rng(seed);
  const blocks = Array.from({ length: 14 }, () => ({ x: r() * w, y: r() * h, bw: 8 + r() * w * 0.5, bh: 8 + r() * h * 0.4, c: [r() * 255, r() * 255, r() * 255] }));
  const base = [r() * 255, r() * 255, r() * 255];
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = base;
      for (const b of blocks) if (x >= b.x && x < b.x + b.bw && y >= b.y && y < b.y + b.bh) c = b.c;
      const i = (y * w + x) * 4;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
  }
  return px;
}
/** Paste a card picture into a bigger "photo" at a given spot and size, with brightness change. */
function photoWith(seed, { W = 300, H = 400, x = 60, y = 70, w = 150, h = 200, gain = 1, bg = [90, 110, 70] } = {}) {
  const card = cardPixels(seed, 96, 128);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let py = 0; py < H; py++) {
    for (let pxl = 0; pxl < W; pxl++) {
      const i = (py * W + pxl) * 4;
      let c = bg;
      if (pxl >= x && pxl < x + w && py >= y && py < y + h) {
        const sx = Math.min(95, Math.floor(((pxl - x) / w) * 96));
        const sy = Math.min(127, Math.floor(((py - y) / h) * 128));
        const j = (sy * 96 + sx) * 4;
        c = [card[j], card[j + 1], card[j + 2]];
      }
      out[i] = c[0] * gain; out[i + 1] = c[1] * gain; out[i + 2] = c[2] * gain; out[i + 3] = 255;
    }
  }
  return { data: out, W, H };
}

const N = 40;
const ids = Array.from({ length: N }, (_, i) => `test-${i}`);
const packs = new Uint8Array(N * V.PACK_BYTES);
for (let i = 0; i < N; i++) packs.set(V.packFromPixels(cardPixels(1000 + i)), i * V.PACK_BYTES);
const pcaFile = await readFile(new URL('../../data/visual-pca.bin', import.meta.url));
const pca = V.readPca(new Float32Array(pcaFile.buffer, pcaFile.byteOffset, pcaFile.byteLength / 4), 24);
const db = V.buildVisualDb(packs, ids, pca);

test('pack: 288 bytes, brightness grid then two colour grids', () => {
  const grey = new Uint8Array(V.SRC_W * V.SRC_H * 3).fill(200);
  const p = V.packFromPixels(grey, 3);
  assert.equal(p.length, 288);
  assert.equal(p[0], 200);
  assert.equal(p[200], 128, 'grey has neutral colour');
  assert.throws(() => V.packFromPixels(new Uint8Array(10), 3));
});

test('descriptors are unit length and ignore overall brightness', () => {
  const a = V.fineDescriptor(Float32Array.from(V.packFromPixels(cardPixels(7))));
  const norm = Math.hypot(...a);
  assert.ok(Math.abs(norm - 1) < 1e-4);
  const brighter = cardPixels(7).map((v, i) => (i % 4 === 3 ? v : Math.min(255, v * 0.7 + 20)));
  const b = V.fineDescriptor(Float32Array.from(V.packFromPixels(brighter)));
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  assert.ok(dot > 0.97, `same picture, different exposure should still match (got ${dot.toFixed(3)})`);
});

test('summed-area table averages rectangles correctly', () => {
  const { data, W, H } = photoWith(3, { gain: 1 });
  const sat = V.makeSat(data, W, H);
  const whole = V.packFromSat(sat, 60, 70, 150, 200);
  const direct = V.packFromPixels(cardPixels(3));
  let diff = 0;
  for (let i = 0; i < 192; i++) diff += Math.abs(whole[i] - direct[i]);
  assert.ok(diff / 192 < 6, `mean brightness difference ${(diff / 192).toFixed(2)}`);
  assert.doesNotThrow(() => V.packFromSat(sat, -40, -40, 500, 700), 'rectangles hanging off the photo are clamped');
});

test('finds the right card when it fills the guide', () => {
  const { data, W, H } = photoWith(1017, { x: 60, y: 70, w: 150, h: 200 });
  const res = V.locateAndMatch(db, [{ angle: 0, sat: V.makeSat(data, W, H) }], { x: 60, y: 70, w: 150, h: 200 });
  assert.equal(res.matches[0].id, 'test-17');
  assert.ok(res.matches[0].sim > 0.9);
  assert.ok(res.matches[0].sim - res.matches[1].sim > 0.2, 'clear lead over the runner-up');
});

test('still finds it when the card is off-centre, smaller and darker - and reports where it is', () => {
  const truth = { x: 78, y: 92, w: 138, h: 184 };
  const { data, W, H } = photoWith(1005, { ...truth, gain: 0.7 });
  const res = V.locateAndMatch(db, [{ angle: 0, sat: V.makeSat(data, W, H) }], { x: 60, y: 70, w: 150, h: 200 });
  assert.equal(res.matches[0].id, 'test-5');
  for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(res.rect[k] - truth[k]) < 9, `${k}: ${res.rect[k].toFixed(1)} vs ${truth[k]}`);
});

test('finds a card anywhere in a photo ("loose" mode)', () => {
  const truth = { x: 150, y: 40, w: 120, h: 167 };
  const { data, W, H } = photoWith(1031, { ...truth });
  const res = V.locateAndMatch(db, [{ angle: 0, sat: V.makeSat(data, W, H) }], { x: 0, y: 0, w: W, h: H }, { mode: 'loose' });
  assert.equal(res.matches[0].id, 'test-31');
  assert.ok(Math.abs(res.rect.x - truth.x) < 10 && Math.abs(res.rect.y - truth.y) < 10);
});

test('a card that is not in the database does not get a confident match', () => {
  const { data, W, H } = photoWith(999999, {});
  const res = V.locateAndMatch(db, [{ angle: 0, sat: V.makeSat(data, W, H) }], { x: 60, y: 70, w: 150, h: 200 });
  assert.ok(res.matches[0].sim < 0.6, `unknown card scored ${res.matches[0].sim.toFixed(2)}`);
});

test('edge proposals put a rectangle on the card border', () => {
  const truth = { x: 90, y: 60, w: 143, h: 200 };
  const { data, W, H } = photoWith(1002, truth);
  const props = V.edgeProposals(V.makeSat(data, W, H), { limit: 8, minFrac: 0.36 }); // 8 = what a free-form photo scan uses
  assert.ok(props.length > 0);
  assert.ok(props.some((p) => Math.abs(p.x - truth.x) < 8 && Math.abs(p.y - truth.y) < 8 && Math.abs(p.w - truth.w) < 12));
});

test('database rejects mismatched inputs', () => {
  assert.throws(() => V.buildVisualDb(new Uint8Array(10), ids, pca));
  assert.throws(() => V.readPca(new Float32Array(100), 24));
});
