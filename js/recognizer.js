// Scan pipeline: photo -> picture match -> (if needed) read the printed text -> decision.
import { buildIndex, decide, searchCards } from './core/match.js';
import { parseOcr } from './core/parse.js';
import { PASSES, readStrip, warmUpOcr } from './ocr.js';

const DATA = new URL('../data/', import.meta.url);
const ANGLES = [-8, -4, 0, 4, 8];
const GREY = '#808080';

async function fetchOk(name) {
  const res = await fetch(new URL(name, DATA));
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res;
}

function scaledCopy(source, region, k) {
  const c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(region.w * k));
  c.height = Math.max(8, Math.round(region.h * k));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = GREY;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Shrinking a big photo in one step skips pixels on some browsers; halve first.
  let src = source;
  let sx = region.x;
  let sy = region.y;
  let sw = region.w;
  let sh = region.h;
  while (sw * 0.5 > c.width * 1.5) {
    const half = document.createElement('canvas');
    half.width = Math.round(sw / 2);
    half.height = Math.round(sh / 2);
    const hctx = half.getContext('2d');
    hctx.imageSmoothingQuality = 'high';
    hctx.fillStyle = GREY;
    hctx.fillRect(0, 0, half.width, half.height);
    hctx.drawImage(src, sx, sy, sw, sh, 0, 0, half.width, half.height);
    src = half;
    sx = 0;
    sy = 0;
    sw = half.width;
    sh = half.height;
  }
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

function rotatedFrames(work) {
  const frames = [];
  for (const angle of ANGLES) {
    let canvas = work;
    if (angle !== 0) {
      canvas = document.createElement('canvas');
      canvas.width = work.width;
      canvas.height = work.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = GREY;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.drawImage(work, -work.width / 2, -work.height / 2);
    }
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    frames.push({ angle, w: canvas.width, h: canvas.height, data: data.buffer });
  }
  return frames;
}

/** Cut the card out of the photo, upright, at a size the text reader likes. */
export function cardCanvasFrom(source, rect, angle = 0) {
  const outH = Math.round(Math.max(560, Math.min(1150, rect.h)));
  const s = outH / rect.h;
  const c = document.createElement('canvas');
  c.width = Math.round(rect.w * s);
  c.height = outH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = GREY;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.scale(s, s);
  ctx.drawImage(source, -(rect.x + rect.w / 2), -(rect.y + rect.h / 2));
  return c;
}

export async function createRecognizer(onStatus = () => {}) {
  onStatus('index');
  const index = buildIndex(await (await fetchOk('pokemon-index.json')).json());

  // Picture matcher (optional: the app still works from printed text if it cannot load).
  let worker = null;
  let nextId = 1;
  const pending = new Map();
  const visualReady = (async () => {
    try {
      const [meta, pack, pca] = await Promise.all([
        fetchOk('visual-pack.json').then((r) => r.json()),
        fetchOk('visual-pack.bin').then((r) => r.arrayBuffer()),
        fetchOk('visual-pca.bin').then((r) => r.arrayBuffer()),
      ]);
      if (pack.byteLength !== meta.count * meta.bytes) throw new Error('picture fingerprints are out of step with their card list');
      worker = new Worker(new URL('./visual.worker.js', import.meta.url), { type: 'module' });
      const ready = new Promise((resolve, reject) => {
        worker.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'ready') resolve(m);
          else if (m.type === 'result') pending.get(m.id)?.resolve(m);
          else if (m.type === 'error') {
            if (pending.has(m.id)) pending.get(m.id).reject(new Error(m.message));
            else reject(new Error(m.message));
          }
          if (m.id) pending.delete(m.id);
        };
        worker.onerror = (e) => reject(new Error(e.message || 'picture matcher crashed'));
      });
      worker.postMessage({ type: 'init', pack, ids: meta.ids, pca, pcaDims: Math.floor(pca.byteLength / 4 / 452) - 1 }, [pack, pca]);
      const info = await ready;
      onStatus('ready', info);
      return true;
    } catch (err) {
      console.warn('[pricedex] picture matching unavailable:', err);
      worker = null;
      onStatus('no-visual');
      return false;
    }
  })();

  function matchVisual(frames, guide, mode) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ type: 'match', id, frames, guide, mode }, frames.map((f) => f.data));
    });
  }

  /**
   * @param source canvas holding the photo / camera frame
   * @param opts {guide?: {x,y,w,h} in source pixels, mode: 'framed'|'wide'|'loose', quick?: boolean, onStage?: fn}
   */
  async function recognize(source, opts = {}) {
    const t0 = performance.now();
    const mode = opts.mode ?? (opts.guide ? 'framed' : 'loose');
    const stage = opts.onStage ?? (() => {});
    const timing = {};
    let visual = null;
    let located = null; // {rect, angle} in source pixels

    if (await visualReady) {
      stage('looking');
      let region;
      let k;
      if (mode === 'loose' || !opts.guide) {
        region = { x: 0, y: 0, w: source.width, h: source.height };
        k = 320 / Math.max(source.width, source.height);
      } else {
        const g = opts.guide;
        const padX = g.w * (mode === 'wide' ? 0.3 : 0.18);
        const padY = g.h * (mode === 'wide' ? 0.3 : 0.18);
        const x0 = Math.max(0, g.x - padX);
        const y0 = Math.max(0, g.y - padY);
        const x1 = Math.min(source.width, g.x + g.w + padX);
        const y1 = Math.min(source.height, g.y + g.h + padY);
        region = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        k = 224 / g.h;
      }
      const work = scaledCopy(source, region, k);
      const guide = opts.guide && mode !== 'loose'
        ? { x: (opts.guide.x - region.x) * k, y: (opts.guide.y - region.y) * k, w: opts.guide.w * k, h: opts.guide.h * k }
        : { x: 0, y: 0, w: work.width, h: work.height };
      try {
        const res = await matchVisual(rotatedFrames(work), guide, mode === 'loose' ? 'loose' : mode);
        timing.visual = res.ms;
        visual = res.matches;
        if (visual[0]?.sim >= 0.5) {
          located = {
            rect: { x: region.x + res.rect.x / k, y: region.y + res.rect.y / k, w: res.rect.w / k, h: res.rect.h / k },
            angle: res.angle,
          };
        }
      } catch (err) {
        console.warn('[pricedex] picture match failed:', err);
      }
    }

    let decision = decide(index, visual ?? [], null);
    let signals = null;
    const passes = [];
    if (decision.status !== 'match') {
      stage('reading');
      const fallbackRect = opts.guide ?? { x: 0, y: 0, w: source.width, h: source.height };
      const card = cardCanvasFrom(source, located?.rect ?? fallbackRect, located?.angle ?? 0);
      const numberOnly = decision.reason === 'same picture in several sets';
      const tOcr = performance.now();
      try {
        for (const pass of PASSES) {
          if (numberOnly && pass.region === 'top') continue;
          passes.push(await readStrip(card, pass));
          if (passes.length < 2) continue;
          signals = parseOcr(passes);
          decision = decide(index, visual ?? [], signals);
          if (decision.status === 'match') break;
          if (opts.quick && passes.length >= 3) break;
        }
      } catch (err) {
        console.warn('[pricedex] text reading failed:', err);
      }
      timing.ocr = Math.round(performance.now() - tOcr);
    }
    timing.total = Math.round(performance.now() - t0);
    return { decision, visual: (visual ?? []).slice(0, 5), located, passes, signals, timing, mode };
  }

  return {
    index,
    visualReady,
    recognize,
    search: (q, limit) => searchCards(index, q, limit),
    warmUp: () => warmUpOcr().catch(() => {}),
  };
}
