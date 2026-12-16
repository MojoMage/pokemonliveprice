#!/usr/bin/env node
// Builds data/pokemon-index.json — a compact list of every English Pokémon card
// (name, collector number, set, HP) that the scanner matches OCR text against.
// Source: TCGdex (https://tcgdex.dev), a free open-source card database. Runs in CI.
import { mkdir, writeFile } from 'node:fs/promises';

const API = 'https://api.tcgdex.net/v2';
const OUT_DIR = new URL('../data/', import.meta.url);
const SKIP_SERIES = new Set(['tcgp']); // TCG Pocket = digital-only cards, nothing to scan

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, init, tries = 5) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      await sleep(800 * (i + 1) ** 2);
    }
  }
  throw lastErr;
}

async function pool(items, size, worker) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await worker(items[i], i);
      }
    }),
  );
  return out;
}

async function fetchExtras() {
  // One GraphQL call gives HP / rarity / category for every card.
  const query = '{ cards { id hp rarity category } }';
  try {
    const json = await getJson(`${API}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    }, 3);
    const map = new Map();
    for (const c of json?.data?.cards ?? []) map.set(c.id, c);
    console.log(`GraphQL extras: ${map.size} cards`);
    return map;
  } catch (err) {
    console.warn(`GraphQL extras unavailable (${err.message}); continuing without HP/rarity.`);
    return new Map();
  }
}

const CATEGORY_CODE = { Pokemon: 0, Trainer: 1, Energy: 2 };
const IMAGE_HOST = 'https://assets.tcgdex.net/';

// TCGdex has no pictures for some sets (McDonald's promos, Trainer Gallery, Shiny Vault...).
// For those we point at the same card on the Pokémon TCG API image host instead.
// Key = TCGdex set id, value = set folder on images.pokemontcg.io.
const ALT_IMAGE_SETS = {
  'swsh4.5sv': 'swsh45sv', swsh9tg: 'swsh9tg', swsh10tg: 'swsh10tg', swsh11tg: 'swsh11tg', swsh12tg: 'swsh12tg',
  'swsh12.5gg': 'swsh12pt5gg', 'sm3.5': 'sm35', 'sm7.5': 'sm75',
  '2011bw': 'mcd11', '2012bw': 'mcd12', '2014xy': 'mcd14', '2015xy': 'mcd15', '2016xy': 'mcd16', '2017sm': 'mcd17',
  '2018sm': 'mcd18', '2019sm': 'mcd19', '2021swsh': 'mcd21', '2022swsh': 'mcd22',
  smp: 'smp', swshp: 'swshp', svp: 'svp', bwp: 'bwp', xyp: 'xyp', hgssp: 'hsp', sve: 'sve',
  ecard2: 'ecard2', ecard3: 'ecard3', sm6: 'sm6', pop6: 'pop6',
};
const altImagePath = (setId, localId) => {
  const folder = ALT_IMAGE_SETS[setId];
  if (!folder) return null;
  const num = /^\d+$/.test(localId) ? String(Number(localId)) : localId;
  return `ptcg:${folder}/${num}`;
};

async function main() {
  const setList = await getJson(`${API}/en/sets`);
  console.log(`Sets listed: ${setList.length}`);
  const [details, extras] = await Promise.all([
    pool(setList, 6, (s) => getJson(`${API}/en/sets/${encodeURIComponent(s.id)}`)),
    fetchExtras(),
  ]);

  const rarities = [];
  const rarityCode = (r) => {
    if (!r) return -1;
    let i = rarities.indexOf(r);
    if (i < 0) { rarities.push(r); i = rarities.length - 1; }
    return i;
  };

  const sets = [];
  let cardCount = 0;
  let oddImagePaths = 0;
  let altImages = 0;
  for (const set of details) {
    const serie = set.serie?.id ?? '';
    if (SKIP_SERIES.has(serie)) continue;
    // Card pictures live at <prefix>/<localId>/low.webp on the TCGdex image host. Store the
    // prefix once per set; the rare card that breaks the pattern keeps its own path.
    const firstWithImage = (set.cards ?? []).find((c) => c.image);
    const prefix = firstWithImage
      ? firstWithImage.image.slice(IMAGE_HOST.length, firstWithImage.image.length - String(firstWithImage.localId).length - 1)
      : '';
    const cards = (set.cards ?? []).map((c) => {
      const x = extras.get(c.id) ?? {};
      const row = [
        String(c.localId),
        c.name,
        Number(x.hp) || 0,
        rarityCode(x.rarity),
        CATEGORY_CODE[x.category] ?? 0,
        c.image ? 1 : 0,
      ];
      if (c.image && c.image !== `${IMAGE_HOST}${prefix}/${c.localId}`) {
        row.push(c.image.slice(IMAGE_HOST.length));
        oddImagePaths++;
      }
      if (!c.image) {
        const alt = altImagePath(set.id, String(c.localId));
        if (alt) {
          row[5] = 1;
          row.push(alt);
          altImages++;
        }
      }
      return row;
    });
    if (!cards.length) continue;
    cardCount += cards.length;
    sets.push({
      id: set.id,
      n: set.name,
      o: set.cardCount?.official ?? 0,
      t: set.cardCount?.total ?? cards.length,
      d: set.releaseDate ?? '',
      a: set.abbreviation?.official ?? '',
      s: serie,
      p: prefix,
      c: cards,
    });
  }
  sets.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.id.localeCompare(b.id)));

  if (sets.length < 100 || cardCount < 15000) {
    throw new Error(`Index looks too small (sets=${sets.length}, cards=${cardCount}); refusing to write.`);
  }

  const built = new Date().toISOString();
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(new URL('pokemon-index.json', OUT_DIR), JSON.stringify({ v: 1, built, rarities, sets }));
  await writeFile(
    new URL('index-meta.json', OUT_DIR),
    JSON.stringify({ v: 1, built, sets: sets.length, cards: cardCount, source: 'https://tcgdex.dev' }, null, 2) + '\n',
  );
  console.log(`Wrote index: ${sets.length} sets, ${cardCount} cards, newest set ${sets.at(-1).n} (${sets.at(-1).d}); ${oddImagePaths} unusual image paths, ${altImages} pictures from the fallback host`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
