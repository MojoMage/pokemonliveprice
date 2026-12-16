#!/usr/bin/env node
// Builds data/visual-pack.bin — one tiny picture fingerprint per card, used by the
// scanner to recognise a card from how it looks (not only from its printed text).
// Each card picture is fetched once; later runs only fetch cards that are new.
import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { SRC_W, SRC_H, PACK_BYTES, PACK_VERSION, packFromPixels } from '../js/core/visual.js';

const IMAGE_HOST = 'https://assets.tcgdex.net/';
const DATA = new URL('../data/', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const index = JSON.parse(await readFile(new URL('pokemon-index.json', DATA), 'utf8'));
const cards = [];
for (const set of index.sets) {
  for (const c of set.c) {
    if (!c[5]) continue;
    const path = c[6] ?? `${set.p}/${c[0]}`;
    const url = path.startsWith('ptcg:') ? `https://images.pokemontcg.io/${path.slice(5)}.png` : `${IMAGE_HOST}${path}/low.webp`;
    cards.push({ id: `${set.id}-${c[0]}`, url });
  }
}

const known = new Map();
try {
  const meta = JSON.parse(await readFile(new URL('visual-pack.json', DATA), 'utf8'));
  const bin = await readFile(new URL('visual-pack.bin', DATA));
  if (meta.v === PACK_VERSION && meta.bytes === PACK_BYTES) {
    meta.ids.forEach((id, i) => known.set(id, bin.subarray(i * PACK_BYTES, (i + 1) * PACK_BYTES)));
  }
} catch { /* first run */ }

const todo = cards.filter((c) => !known.has(c.id));
console.log(`Cards with pictures: ${cards.length}; already fingerprinted: ${cards.length - todo.length}; to fetch: ${todo.length}`);

async function fingerprint(url) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await sharp(Buffer.from(await res.arrayBuffer()))
        .removeAlpha()
        .resize(SRC_W, SRC_H, { fit: 'fill' })
        .raw()
        .toBuffer();
      return packFromPixels(raw, 3);
    } catch (err) {
      lastErr = err;
      await sleep(600 * (attempt + 1) ** 2);
    }
  }
  throw lastErr;
}

let next = 0;
let failed = 0;
let missing = 0;
const started = Date.now();
await Promise.all(Array.from({ length: 12 }, async () => {
  while (next < todo.length) {
    const card = todo[next++];
    try {
      const pack = await fingerprint(card.url);
      if (pack) known.set(card.id, pack);
      else missing++;
    } catch (err) {
      failed++;
      if (failed <= 10) console.warn(`failed ${card.id}: ${err.message}`);
    }
    if (next % 2000 === 0) console.log(`${next}/${todo.length} (${Math.round((Date.now() - started) / 1000)}s)`);
  }
}));

const ids = cards.map((c) => c.id).filter((id) => known.has(id));
if (ids.length < cards.length * 0.85) {
  throw new Error(`Only ${ids.length}/${cards.length} fingerprints (failed=${failed}, missing=${missing}); refusing to write.`);
}
const out = Buffer.alloc(ids.length * PACK_BYTES);
ids.forEach((id, i) => out.set(known.get(id), i * PACK_BYTES));
await writeFile(new URL('visual-pack.bin', DATA), out);
await writeFile(new URL('visual-pack.json', DATA), JSON.stringify({ v: PACK_VERSION, bytes: PACK_BYTES, count: ids.length, ids }));
console.log(`Wrote ${ids.length} fingerprints (${(out.length / 1e6).toFixed(1)} MB); failed=${failed}, missing=${missing}, ${Math.round((Date.now() - started) / 1000)}s`);
