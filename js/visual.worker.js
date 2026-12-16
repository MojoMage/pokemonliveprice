// Runs picture matching off the main thread so the camera preview never stutters.
import { buildVisualDb, readPca, makeSat, locateAndMatch } from './core/visual.js';

let db = null;

self.onmessage = (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      const t0 = performance.now();
      db = buildVisualDb(new Uint8Array(msg.pack), msg.ids, readPca(new Float32Array(msg.pca), msg.pcaDims));
      self.postMessage({ type: 'ready', count: db.n, ms: Math.round(performance.now() - t0) });
    } else if (msg.type === 'match') {
      if (!db) throw new Error('picture matcher not ready');
      const t0 = performance.now();
      const sats = msg.frames.map((f) => ({ angle: f.angle, sat: makeSat(new Uint8ClampedArray(f.data), f.w, f.h) }));
      const res = locateAndMatch(db, sats, msg.guide, { mode: msg.mode, k: 30 });
      self.postMessage({
        type: 'result',
        id: msg.id,
        matches: res.matches.map((m) => ({ id: m.id, sim: m.sim })),
        rect: res.rect,
        angle: res.angle,
        ms: Math.round(performance.now() - t0),
      });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String(err?.message ?? err) });
  }
};
