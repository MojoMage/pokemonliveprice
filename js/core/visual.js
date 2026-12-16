// Picture matching: turns a card picture into a tiny fingerprint and finds the
// closest fingerprints among every known card. Pure functions only (no DOM), so the
// same code runs in the browser, in the CI job that builds the fingerprint file,
// and in the unit tests.

// A card picture is first squashed to SRC_W x SRC_H pixels, then averaged into a
// YW x YH brightness grid plus two CW x CH colour grids.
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
