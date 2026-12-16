// Reads printed text off a card photo with Tesseract.js (bundled in /vendor, no CDN).
// Card text sits on busy, colourful artwork, so each strip is cleaned up in several
// different ways and read more than once; the matcher pools everything that was read.

const VENDOR = new URL('../vendor/tesseract/', import.meta.url);
let workerPromise = null;
let queue = Promise.resolve();

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.appendChild(el);
  });
}

/** Start (or reuse) the OCR engine. Safe to call early to warm it up. */
export function warmUpOcr() {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (!window.Tesseract) await loadScript(new URL('tesseract.min.js', VENDOR).href);
      return window.Tesseract.createWorker('eng', 1, {
        workerPath: new URL('worker.min.js', VENDOR).href,
        corePath: VENDOR.href.replace(/\/$/, ''),
        langPath: new URL('lang', VENDOR).href,
        gzip: true,
      });
    })();
    workerPromise.catch(() => {
      workerPromise = null; // allow a retry later (e.g. the connection dropped)
    });
  }
  return workerPromise;
}

// ---- image clean-up -------------------------------------------------------------

function stretch(values) {
  // Spread the darkest 1% .. brightest 1% over the full range.
  const hist = new Uint32Array(256);
  for (let i = 0; i < values.length; i++) hist[values[i]]++;
  const lowCount = values.length * 0.01;
  let lo = 0;
  let hi = 255;
  for (let acc = 0; lo < 255 && (acc += hist[lo]) < lowCount; lo++);
  for (let acc = 0; hi > 0 && (acc += hist[hi]) < lowCount; hi--);
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < values.length; i++) {
    const v = ((values[i] - lo) * 255) / span;
    values[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return values;
}

function adaptiveThreshold(values, w, h, win = 51, c = 10) {
  // Pixel is "ink" when darker than the average of its neighbourhood by more than c.
  const W1 = w + 1;
  const sat = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += values[y * w + x];
      sat[(y + 1) * W1 + x + 1] = sat[y * W1 + x + 1] + row;
    }
  }
  const r = win >> 1;
  const out = new Uint8ClampedArray(values.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const mean = (sat[y1 * W1 + x1] - sat[y0 * W1 + x1] - sat[y1 * W1 + x0] + sat[y0 * W1 + x0]) / ((x1 - x0) * (y1 - y0));
      out[y * w + x] = values[y * w + x] > mean - c ? 255 : 0;
    }
  }
  return out;
}

/**
 * Cut a strip out of the card picture, enlarge it and clean it up.
 * mode: gray | adapt | maxc | maxc_adapt   ("maxc" = brightest colour channel, which turns
 * coloured backgrounds white while black text stays black)
 */
export function prepareStrip(cardCanvas, frac, mode, scale = 3) {
  const sx = Math.round(frac.x * cardCanvas.width);
  const sy = Math.round(frac.y * cardCanvas.height);
  const sw = Math.round(frac.w * cardCanvas.width);
  const sh = Math.round(frac.h * cardCanvas.height);
  // Aim for text big enough to read, without building huge images on slow phones.
  const k = Math.min(scale, Math.max(1, 1900 / sw));
  const out = document.createElement('canvas');
  out.width = Math.round(sw * k);
  out.height = Math.round(sh * k);
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cardCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  const n = out.width * out.height;
  let v = new Uint8ClampedArray(n);
  const useMax = mode.startsWith('maxc');
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    v[i] = useMax ? Math.max(d[p], d[p + 1], d[p + 2]) : 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  }
  stretch(v);
  if (mode.endsWith('adapt')) v = adaptiveThreshold(v, out.width, out.height);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    d[p] = d[p + 1] = d[p + 2] = v[i];
    d[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

// Where the useful text is on a card, as fractions of the card picture.
export const STRIPS = {
  top: { x: 0, y: 0, w: 0.82, h: 0.17 }, // name (and HP)
  bottom: { x: 0, y: 0.895, w: 1, h: 0.095 }, // collector number, set code
};

// Ordered by how often each one produced the right answer on real cards.
export const PASSES = [
  { region: 'top', mode: 'maxc_adapt', psm: '11' },
  { region: 'bottom', mode: 'maxc', psm: '6' },
  { region: 'bottom', mode: 'maxc_adapt', psm: '11' },
  { region: 'top', mode: 'adapt', psm: '6' },
  { region: 'bottom', mode: 'adapt', psm: '6' },
  { region: 'bottom', mode: 'gray', psm: '11' },
];

/** Read one strip. Calls are queued: the engine handles one image at a time. */
export function readStrip(cardCanvas, pass) {
  const job = queue.then(async () => {
    const worker = await warmUpOcr();
    const strip = prepareStrip(cardCanvas, STRIPS[pass.region], pass.mode);
    await worker.setParameters({ tessedit_pageseg_mode: pass.psm });
    const { data } = await worker.recognize(strip, {}, { text: true, blocks: false, hocr: false, tsv: false });
    return { region: pass.region, text: data.text ?? '' };
  });
  queue = job.catch(() => {});
  return job;
}

/** Read free text from a whole picture (used for non-Pokémon cards: just the title line). */
export function readRegion(canvas, frac, mode = 'maxc', psm = '6') {
  const job = queue.then(async () => {
    const worker = await warmUpOcr();
    const strip = prepareStrip(canvas, frac, mode);
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await worker.recognize(strip, {}, { text: true, blocks: false, hocr: false, tsv: false });
    return data.text ?? '';
  });
  queue = job.catch(() => {});
  return job;
}
