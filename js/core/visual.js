// Picture matching: turns a card picture into a tiny fingerprint and finds the
// closest fingerprints among every known card. Pure functions only (no DOM), so the
// same code runs in the browser, in the CI job that builds the fingerprint file,
// and in the unit tests.
//
// How it works
//   1. A card picture is averaged into a 12x16 brightness grid plus two 6x8 colour grids
//      (the 288-byte "pack" stored per card in data/visual-pack.bin).
//   2. From a pack we derive a "descriptor": brightness *differences* between neighbouring
//      cells (so overall lighting does not matter) plus normalised colour.
//   3. A photo is compared against all cards with a dot product. Because nobody holds a
//      card perfectly straight, we try many slightly shifted / scaled / tilted crops and
//      keep the best one - which also tells us exactly where the card is in the photo.

export const SRC_W = 96;
export const SRC_H = 128;
export const YW = 12;
export const YH = 16;
export const CW = 6;
export const CH = 8;
export const Y_BYTES = YW * YH;
export const C_BYTES = CW * CH;
export const PACK_BYTES = Y_BYTES + 2 * C_BYTES;
export const PACK_VERSION = 1;

export const FINE_DIMS = (YW - 1) * YH + YW * (YH - 1) + 2 * C_BYTES; // 452
const QUANT = 480; // descriptors are unit vectors; stored as int8 = value * QUANT
const QUANT_P = 127; // same idea for the compressed (PCA) descriptors
const LEAD_DIMS = 24; // how many compressed numbers the first, whole-database pass uses
const CARD_ASPECT = 63 / 88; // width / height of a standard trading card
const W_GRAD = 0.8;
const W_CHROMA = 0.42;

/**
 * @param {Uint8Array|Uint8ClampedArray} px  SRC_W*SRC_H pixels, `stride` bytes each (RGB first)
 * @param {number} stride 3 (RGB) or 4 (RGBA)
 * @returns {Uint8Array} PACK_BYTES bytes: brightness grid, then Cb grid, then Cr grid
 */
export function packFromPixels(px, stride = 4) {
  if (px.length < SRC_W * SRC_H * stride) throw new Error('packFromPixels: not enough pixels');
  const out = new Uint8Array(PACK_BYTES);
  const yCell = SRC_W / YW; // 8
  const cCell = SRC_W / CW; // 16
  const ySum = new Float64Array(Y_BYTES);
  const cbSum = new Float64Array(C_BYTES);
  const crSum = new Float64Array(C_BYTES);
  for (let y = 0; y < SRC_H; y++) {
    const gy = (y / yCell) | 0;
    const cy = (y / cCell) | 0;
    for (let x = 0; x < SRC_W; x++) {
      const i = (y * SRC_W + x) * stride;
      const r = px[i];
      const g = px[i + 1];
      const b = px[i + 2];
      ySum[gy * YW + ((x / yCell) | 0)] += 0.299 * r + 0.587 * g + 0.114 * b;
      const ci = cy * CW + ((x / cCell) | 0);
      cbSum[ci] += 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      crSum[ci] += 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
  }
  const yN = yCell * yCell;
  const cN = cCell * cCell;
  for (let i = 0; i < Y_BYTES; i++) out[i] = Math.round(ySum[i] / yN);
  for (let i = 0; i < C_BYTES; i++) {
    out[Y_BYTES + i] = Math.round(cbSum[i] / cN);
    out[Y_BYTES + C_BYTES + i] = Math.round(crSum[i] / cN);
  }
  return out;
}

function normalizeInto(vec, start, len, weight, centre) {
  let mean = 0;
  if (centre) {
    for (let i = 0; i < len; i++) mean += vec[start + i];
    mean /= len;
  }
  let ss = 0;
  for (let i = 0; i < len; i++) {
    const v = vec[start + i] - mean;
    vec[start + i] = v;
    ss += v * v;
  }
  const k = ss > 1e-9 ? weight / Math.sqrt(ss) : 0;
  for (let i = 0; i < len; i++) vec[start + i] *= k;
}

function gridDescriptor(yGrid, cb, cr, gw, gh, cw, ch, out) {
  let o = 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x + 1 < gw; x++) out[o++] = yGrid[y * gw + x + 1] - yGrid[y * gw + x];
  for (let y = 0; y + 1 < gh; y++) for (let x = 0; x < gw; x++) out[o++] = yGrid[(y + 1) * gw + x] - yGrid[y * gw + x];
  const gradLen = o;
  const cLen = cw * ch;
  for (let i = 0; i < cLen; i++) out[o++] = cb[i];
  for (let i = 0; i < cLen; i++) out[o++] = cr[i];
  normalizeInto(out, 0, gradLen, W_GRAD, false);
  normalizeInto(out, gradLen, cLen, W_CHROMA, true);
  normalizeInto(out, gradLen + cLen, cLen, W_CHROMA, true);
  normalizeInto(out, 0, o, 1, false); // unit length overall, so a dot product is a cosine similarity
  return out;
}

/** Full-detail descriptor (452 numbers) from a pack (bytes or floats). */
export function fineDescriptor(pack, out = new Float32Array(FINE_DIMS), offset = 0) {
  const y = pack.subarray(offset, offset + Y_BYTES);
  const cb = pack.subarray(offset + Y_BYTES, offset + Y_BYTES + C_BYTES);
  const cr = pack.subarray(offset + Y_BYTES + C_BYTES, offset + PACK_BYTES);
  return gridDescriptor(y, cb, cr, YW, YH, CW, CH, out);
}

function quantize(src, dst, offset, scale) {
  for (let i = 0; i < src.length; i++) {
    const v = Math.round(src[i] * scale);
    dst[offset + i] = v > 127 ? 127 : v < -127 ? -127 : v;
  }
}

/** Project a detailed descriptor onto the PCA basis: 452 numbers -> `dims` numbers, unit length. */
export function projectDescriptor(pca, fine, out = new Float32Array(pca.dims)) {
  const { mean, basis, dims } = pca;
  let ss = 0;
  for (let d = 0; d < dims; d++) {
    const o = d * FINE_DIMS;
    let s = 0;
    for (let k = 0; k < FINE_DIMS; k++) s += basis[o + k] * (fine[k] - mean[k]);
    out[d] = s;
    ss += s * s;
  }
  const k = ss > 1e-12 ? 1 / Math.sqrt(ss) : 0;
  for (let d = 0; d < dims; d++) out[d] *= k;
  return out;
}

/** @param {Float32Array} floats  mean (FINE_DIMS) followed by `dims` basis rows (FINE_DIMS each) */
export function readPca(floats, dims) {
  if (floats.length < FINE_DIMS * (dims + 1)) throw new Error('PCA file too short');
  dims = Math.min(dims, LEAD_DIMS); // only the leading components are used
  return { dims, mean: floats.subarray(0, FINE_DIMS), basis: floats.subarray(FINE_DIMS, FINE_DIMS * (dims + 1)) };
}

/**
 * @param {Uint8Array} packBytes count*PACK_BYTES bytes (data/visual-pack.bin)
 * @param {string[]} ids card id for each fingerprint, same order
 * @param pca from readPca() - compresses descriptors for the fast first pass
 */
export function buildVisualDb(packBytes, ids, pca) {
  const n = ids.length;
  if (packBytes.length < n * PACK_BYTES) throw new Error('visual pack is shorter than its id list');
  const fine = new Int8Array(n * FINE_DIMS);
  const P = pca.dims;
  const A = Math.min(LEAD_DIMS, P);
  const proj = new Int8Array(n * A);
  const f = new Float32Array(FINE_DIMS);
  const p = new Float32Array(P);
  const a = new Float32Array(A);
  for (let i = 0; i < n; i++) {
    fineDescriptor(packBytes, f, i * PACK_BYTES);
    quantize(f, fine, i * FINE_DIMS, QUANT);
    quantize(lead(projectDescriptor(pca, f, p), A, a), proj, i * A, QUANT_P);
  }
  return { n, ids, fine, proj, pca, leadDims: A };
}

function lead(src, dims, out) {
  // First `dims` numbers of a projected descriptor, rescaled to unit length.
  let ss = 0;
  for (let k = 0; k < dims; k++) ss += src[k] * src[k];
  const f = ss > 1e-12 ? 1 / Math.sqrt(ss) : 0;
  for (let k = 0; k < dims; k++) out[k] = src[k] * f;
  return out;
}

// ---------------------------------------------------------------------------------
// Summed-area tables: let us average any rectangle of a photo in constant time,
// which makes trying hundreds of candidate crops cheap.

/** @param {Uint8Array|Uint8ClampedArray} rgba w*h*4 bytes */
export function makeSat(rgba, w, h) {
  const W1 = w + 1;
  const y = new Float64Array(W1 * (h + 1));
  const cb = new Float64Array(W1 * (h + 1));
  const cr = new Float64Array(W1 * (h + 1));
  for (let row = 0; row < h; row++) {
    let ry = 0;
    let rcb = 0;
    let rcr = 0;
    const o = (row + 1) * W1;
    const up = row * W1;
    for (let col = 0; col < w; col++) {
      const i = (row * w + col) * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      ry += 0.299 * r + 0.587 * g + 0.114 * b;
      rcb += 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      rcr += 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      y[o + col + 1] = y[up + col + 1] + ry;
      cb[o + col + 1] = cb[up + col + 1] + rcb;
      cr[o + col + 1] = cr[up + col + 1] + rcr;
    }
  }
  // Edge strength tables (how sharply brightness changes left-right / up-down),
  // used to spot the card's straight outer border.
  const gx = new Float64Array(W1 * (h + 1));
  const gy = new Float64Array(W1 * (h + 1));
  const lum = (row, col) => {
    const i = (row * w + col) * 4;
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  };
  for (let row = 0; row < h; row++) {
    let rx = 0;
    let ry = 0;
    const o = (row + 1) * W1;
    const up = row * W1;
    for (let col = 0; col < w; col++) {
      const dx = col > 0 && col < w - 1 ? Math.abs(lum(row, col + 1) - lum(row, col - 1)) : 0;
      const dy = row > 0 && row < h - 1 ? Math.abs(lum(row + 1, col) - lum(row - 1, col)) : 0;
      rx += Math.min(dx, 80);
      ry += Math.min(dy, 80);
      gx[o + col + 1] = gx[up + col + 1] + rx;
      gy[o + col + 1] = gy[up + col + 1] + ry;
    }
  }
  return { w, h, y, cb, cr, gx, gy };
}

/**
 * Card-shaped rectangles whose four sides sit on strong straight edges - i.e. places
 * where a card's border probably is. Cheap way to find a card anywhere in a photo.
 * @returns {{x,y,w,h,score}[]} best first, overlapping duplicates removed
 */
export function edgeProposals(sat, opts = {}) {
  const W1 = sat.w + 1;
  const minFrac = opts.minFrac ?? 0.38;
  const maxH = Math.min(sat.h * 1.04, (sat.w * 1.04) / CARD_ASPECT);
  const all = [];
  const strip = (table, x0, y0, x1, y1) => rectMean(table, W1, sat.w, sat.h, x0, y0, x1, y1);
  for (let f = 1.0; f >= minFrac; f *= 0.955) {
    const h = maxH * f;
    const w = h * CARD_ASPECT;
    const t = Math.max(1, w * 0.025); // half-thickness of the strip that should contain the border
    const m = w * 0.07; // skip the rounded corners
    const step = Math.max(1, w * 0.025);
    for (let y = -h * 0.04; y + h <= sat.h + h * 0.04; y += step) {
      for (let x = -w * 0.04; x + w <= sat.w + w * 0.04; x += step) {
        // A card border is a line that (1) is calm just outside and (2) STOPS at the card's
        // corners. Lines inside the artwork usually keep going, so they score lower.
        const e = h * 0.1; // how far past each corner to look
        const left = strip(sat.gx, x - t, y + m, x + t, y + h - m) - strip(sat.gx, x - 4 * t, y + m, x - t, y + h - m)
          - 0.5 * (strip(sat.gx, x - t, y - e, x + t, y - m) + strip(sat.gx, x - t, y + h + m, x + t, y + h + e));
        const right = strip(sat.gx, x + w - t, y + m, x + w + t, y + h - m) - strip(sat.gx, x + w + t, y + m, x + w + 4 * t, y + h - m)
          - 0.5 * (strip(sat.gx, x + w - t, y - e, x + w + t, y - m) + strip(sat.gx, x + w - t, y + h + m, x + w + t, y + h + e));
        const top = strip(sat.gy, x + m, y - t, x + w - m, y + t) - strip(sat.gy, x + m, y - 4 * t, x + w - m, y - t)
          - 0.5 * (strip(sat.gy, x - e, y - t, x - m, y + t) + strip(sat.gy, x + w + m, y - t, x + w + e, y + t));
        const bottom = strip(sat.gy, x + m, y + h - t, x + w - m, y + h + t) - strip(sat.gy, x + m, y + h + t, x + w - m, y + h + 4 * t)
          - 0.5 * (strip(sat.gy, x - e, y + h - t, x - m, y + h + t) + strip(sat.gy, x + w + m, y + h - t, x + w + e, y + h + t));
        const sides = [left, right, top, bottom].sort((p, q) => p - q);
        // All four sides should be strong; tolerate one weak side (a thumb over the edge).
        const score = sides[1] + sides[2] + sides[3] + sides[0] + sides[0];
        all.push({ x, y, w, h, score });
      }
    }
  }
  all.sort((p, q) => q.score - p.score);
  const keep = [];
  const limit = opts.limit ?? 8;
  for (const r of all) {
    if (keep.length >= limit) break;
    const clash = keep.some((k) => {
      const ix = Math.max(0, Math.min(k.x + k.w, r.x + r.w) - Math.max(k.x, r.x));
      const iy = Math.max(0, Math.min(k.y + k.h, r.y + r.h) - Math.max(k.y, r.y));
      const inter = ix * iy;
      return inter / (k.w * k.h + r.w * r.h - inter) > 0.72;
    });
    if (!clash) keep.push(r);
  }
  return keep;
}

function rectMean(table, W1, w, h, x0, y0, x1, y1) {
  // Clamp to the image; a rectangle hanging off the edge reuses the nearest pixels.
  let ax = Math.round(x0);
  let bx = Math.round(x1);
  let ay = Math.round(y0);
  let by = Math.round(y1);
  if (ax < 0) ax = 0; else if (ax > w - 1) ax = w - 1;
  if (ay < 0) ay = 0; else if (ay > h - 1) ay = h - 1;
  if (bx <= ax) bx = ax + 1; else if (bx > w) bx = w;
  if (by <= ay) by = ay + 1; else if (by > h) by = h;
  const sum = table[by * W1 + bx] - table[ay * W1 + bx] - table[by * W1 + ax] + table[ay * W1 + ax];
  return sum / ((bx - ax) * (by - ay));
}

/** Pack (as floats) for the rectangle x,y,w,h of a summed-area table. */
export function packFromSat(sat, x, y, w, h, out = new Float32Array(PACK_BYTES)) {
  const W1 = sat.w + 1;
  const cw = w / YW;
  const ch = h / YH;
  for (let gy = 0; gy < YH; gy++) {
    for (let gx = 0; gx < YW; gx++) {
      out[gy * YW + gx] = rectMean(sat.y, W1, sat.w, sat.h, x + gx * cw, y + gy * ch, x + (gx + 1) * cw, y + (gy + 1) * ch);
    }
  }
  const cw2 = w / CW;
  const ch2 = h / CH;
  for (let gy = 0; gy < CH; gy++) {
    for (let gx = 0; gx < CW; gx++) {
      const x0 = x + gx * cw2;
      const y0 = y + gy * ch2;
      out[Y_BYTES + gy * CW + gx] = rectMean(sat.cb, W1, sat.w, sat.h, x0, y0, x0 + cw2, y0 + ch2);
      out[Y_BYTES + C_BYTES + gy * CW + gx] = rectMean(sat.cr, W1, sat.w, sat.h, x0, y0, x0 + cw2, y0 + ch2);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------
// Search

function gridAround(centre, scales, shifts) {
  const out = [];
  for (const s of scales) {
    for (const dx of shifts) {
      for (const dy of shifts) {
        const w = centre.w * s;
        const h = centre.h * s;
        out.push({ x: centre.x + centre.w / 2 - w / 2 + dx * centre.w, y: centre.y + centre.h / 2 - h / 2 + dy * centre.h, w, h });
      }
    }
  }
  return out;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const QSCALE = 1024; // query descriptors are scaled to integers so the hot loops stay in integer maths
function toInt(desc) {
  const out = new Int16Array(desc.length);
  for (let i = 0; i < desc.length; i++) out[i] = Math.round(desc[i] * QSCALE);
  return out;
}
function dotFine(fine, o, q) {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  for (let k = 0; k < FINE_DIMS; k += 4) {
    s0 = (s0 + fine[o + k] * q[k]) | 0;
    s1 = (s1 + fine[o + k + 1] * q[k + 1]) | 0;
    s2 = (s2 + fine[o + k + 2] * q[k + 2]) | 0;
    s3 = (s3 + fine[o + k + 3] * q[k + 3]) | 0;
  }
  return s0 + s1 + s2 + s3;
}

/** Every plausible card position when the card could be anywhere in the picture. */
export function slidingWindows(sat) {
  const crops = [];
  const maxH = Math.min(sat.h, sat.w / CARD_ASPECT);
  for (const f of [1.0, 0.88, 0.77, 0.67, 0.58, 0.5]) {
    const h = maxH * f;
    const w = h * CARD_ASPECT;
    const nx = Math.max(1, Math.round((sat.w - w) / (w * 0.1)) + 1);
    const ny = Math.max(1, Math.round((sat.h - h) / (h * 0.1)) + 1);
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        crops.push({
          x: nx === 1 ? (sat.w - w) / 2 : (ix * (sat.w - w)) / (nx - 1),
          y: ny === 1 ? (sat.h - h) / 2 : (iy * (sat.h - h)) / (ny - 1),
          w,
          h,
        });
      }
    }
  }
  return crops;
}

function topIndices(scores, k) {
  const idx = Array.from({ length: scores.length }, (_, i) => i);
  idx.sort((a, b) => scores[b] - scores[a]);
  return idx.slice(0, k);
}

/**
 * Find which known card a photo shows, and where the card is in the photo.
 *
 * @param db     from buildVisualDb()
 * @param sats   [{angle, sat}] - summed-area tables of the photo, rotated by `angle` degrees
 *               (clockwise) about its centre. Must include angle 0.
 * @param guide  expected card rectangle in photo pixels
 * @param opts   {mode: 'framed'|'wide'|'loose', shortlist, k}
 *               framed = card is roughly inside the guide; wide = it may be well off;
 *               loose = it could be anywhere in the picture.
 * @returns {{matches: {idx:number,id:string,sim:number}[], rect, angle}}
 */
export function locateAndMatch(db, sats, guide, opts = {}) {
  const t0 = now();
  const mode = opts.mode ?? 'framed';
  const entry0 = sats.find((s) => s.angle === 0) ?? sats[0];
  const sat0 = entry0.sat;
  const { n, fine, proj, pca, leadDims: A } = db;
  const pack = new Float32Array(PACK_BYTES);
  const pq = new Float32Array(pca.dims);
  const aq = new Float32Array(A);
  const ai = new Int32Array(A);

  // A crop in the un-rotated photo maps to the same-size crop in a rotated copy,
  // with its centre rotated about the photo centre.
  const place = (rect, entry) => {
    if (entry.angle === 0) return rect;
    const rad = (entry.angle * Math.PI) / 180;
    const cx = rect.x + rect.w / 2 - sat0.w / 2;
    const cy = rect.y + rect.h / 2 - sat0.h / 2;
    return {
      x: cx * Math.cos(rad) - cy * Math.sin(rad) + entry.sat.w / 2 - rect.w / 2,
      y: cx * Math.sin(rad) + cy * Math.cos(rad) + entry.sat.h / 2 - rect.h / 2,
      w: rect.w,
      h: rect.h,
    };
  };
  const describe = (rect, entry) => {
    const c = place(rect, entry);
    return fineDescriptor(packFromSat(entry.sat, c.x, c.y, c.w, c.h, pack), new Float32Array(FINE_DIMS));
  };

  // ---- Which crops are worth looking at?
  const tilted = sats.filter((s) => Math.abs(Math.abs(s.angle) - 6) < 2.01);
  const crops = [];
  const add = (rects, entries) => {
    for (const entry of entries) for (const rect of rects) crops.push({ rect, entry });
  };
  const proposals = opts.noProposals ? [] : edgeProposals(sat0, { limit: mode === 'loose' ? 8 : 4, minFrac: mode === 'loose' ? 0.36 : 0.6 });
  if (mode === 'loose') {
    add(slidingWindows(sat0), [entry0]);
    const before = crops.length;
    for (const p of proposals) add(gridAround(p, [0.97, 1.0, 1.03], [0]), [entry0]);
    for (let i = before; i < crops.length; i++) crops[i].keep = true;
  } else {
    add(gridAround(guide, [0.86, 0.92, 0.98, 1.04, 1.1], [-0.045, -0.015, 0.015, 0.045]), [entry0]);
    if (tilted.length) add(gridAround(guide, [0.9, 1.0, 1.08], [-0.035, 0.035]), tilted);
    for (const p of proposals) add(gridAround(p, [0.97, 1.0, 1.03], [0]), [entry0]);
    if (mode === 'wide') add(gridAround(guide, [0.7, 0.78, 1.18], [-0.1, 0, 0.1]), [entry0]);
  }

  const tA = now();
  // ---- Stage A: every crop against EVERY card, using only the leading compressed numbers.
  const cardBest = new Float32Array(n).fill(-1e9);
  for (const crop of crops) {
    const desc = describe(crop.rect, crop.entry);
    crop.fine = toInt(desc);
    lead(projectDescriptor(pca, desc, pq), A, aq);
    for (let k = 0; k < A; k++) ai[k] = Math.round(aq[k] * 1024);
    let peak = -1e9;
    for (let i = 0, o = 0; i < n; i++, o += A) {
      let s0 = 0;
      let s1 = 0;
      for (let k = 0; k + 1 < A; k += 2) {
        s0 = (s0 + proj[o + k] * ai[k]) | 0;
        s1 = (s1 + proj[o + k + 1] * ai[k + 1]) | 0;
      }
      const s = s0 + s1;
      if (s > cardBest[i]) cardBest[i] = s;
      if (s > peak) peak = s;
    }
    crop.peak = peak;
  }
  const tB = now();
  const pool = topIndices(cardBest, Math.min(opts.pool ?? 2000, n));

  // ---- Stage B: the same crops against the surviving cards, with the detailed descriptor.
  // (With hundreds of crops, only the most promising ones go through.)
  const maxB = opts.maxCropsB ?? 130;
  if (crops.length > maxB) {
    crops.sort((x, y) => (y.keep ? 1e12 : y.peak) - (x.keep ? 1e12 : x.peak));
    crops.length = maxB;
  }
  const poolBest = new Float32Array(pool.length).fill(-1e9);
  for (const crop of crops) {
    const fq = crop.fine;
    let top = -1e9;
    for (let j = 0; j < pool.length; j++) {
      const s = dotFine(fine, pool[j] * FINE_DIMS, fq);
      if (s > poolBest[j]) poolBest[j] = s;
      if (s > top) top = s;
    }
    crop.score = top;
  }
  crops.sort((x, y) => y.score - x.score);
  const seeds = crops.slice(0, 5);
  const order0 = topIndices(poolBest, Math.min(opts.shortlist ?? 120, pool.length));
  const shortlist = order0.map((j) => pool[j]);
  const fineBest = Float32Array.from(order0, (j) => poolBest[j]);

  // ---- Stage C: nudge position / size / tilt around the best crops, against the shortlist.
  let bestSim = seeds[0].score;
  const tC = now();
  let bestRect = seeds[0].rect;
  let bestAngle = seeds[0].entry.angle;
  const evalCrop = (rect, entry) => {
    const fq = toInt(describe(rect, entry));
    let top = -1e9;
    for (let j = 0; j < shortlist.length; j++) {
      const s = dotFine(fine, shortlist[j] * FINE_DIMS, fq);
      if (s > fineBest[j]) fineBest[j] = s;
      if (s > top) top = s;
    }
    if (top > bestSim) {
      bestSim = top;
      bestRect = rect;
      bestAngle = entry.angle;
    }
    return top;
  };
  const refine = (centre, scales, shifts, entries) => {
    let local = { rect: centre, entry: entries[0], sim: -1e9 };
    for (const entry of entries) {
      for (const rect of gridAround(centre, scales, shifts)) {
        const sim = evalCrop(rect, entry);
        if (sim > local.sim) local = { rect, entry, sim };
      }
    }
    return local;
  };
  const stage = seeds.map((seed) => refine(seed.rect, [0.97, 1.0, 1.03], [-0.02, 0, 0.02], sats.filter((e) => Math.abs(e.angle - seed.entry.angle) <= 4.01)));
  stage.sort((a, b) => b.sim - a.sim);
  for (const s of stage.slice(0, 2)) {
    const near = sats.filter((e) => Math.abs(e.angle - s.entry.angle) <= 4.01);
    const r2 = refine(s.rect, [0.985, 1.0, 1.015], [-0.01, 0, 0.01], near.length ? near : [s.entry]);
    refine(r2.rect, [0.992, 1.0, 1.008], [-0.005, 0, 0.005], [r2.entry]);
  }

  const order = topIndices(fineBest, Math.min(opts.k ?? 30, shortlist.length));
  const matches = order.map((j) => ({ idx: shortlist[j], id: db.ids[shortlist[j]], sim: fineBest[j] / (QUANT * QSCALE) }));
  const tEnd = now();
  return { matches, rect: bestRect, angle: bestAngle, crops: crops.length, proposals, timing: { prep: tA - t0, a: tB - tA, b: tC - tB, c: tEnd - tC } };
}

/** Similarity of one specific card to a located crop (used to double-check OCR candidates). */
export function similarityTo(db, idx, sat, rect) {
  const fq = fineDescriptor(packFromSat(sat, rect.x, rect.y, rect.w, rect.h));
  const o = idx * FINE_DIMS;
  let s = 0;
  for (let k = 0; k < FINE_DIMS; k++) s += db.fine[o + k] * fq[k];
  return s / QUANT;
}
