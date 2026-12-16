// Live prices. Every lookup hits the network so the number shown is today's.
//   Pokémon      -> TCGdex (free, open source): TCGplayer market price (US) + Cardmarket (Europe)
//   Magic        -> Scryfall: TCGplayer-based USD price + Cardmarket EUR
//   Yu-Gi-Oh!    -> YGOPRODeck: TCGplayer, eBay and Cardmarket prices
import { normalizePokemonPricing, buildLinks, round2 } from './core/price.js';
import { cardImage } from './core/match.js';

const TCGDEX = 'https://api.tcgdex.net/v2/en';
const TTL = 15 * 60 * 1000;
const cache = new Map();

async function getJson(url, { timeout = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function cached(key, loader, { fresh = false } = {}) {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await loader();
  cache.set(key, { t: Date.now(), v });
  return v;
}

/** Dollars per euro (European Central Bank rate), refreshed twice a day. */
export async function getFx() {
  const KEY = 'pricedex.fx.v1';
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (saved && Date.now() - saved.t < 12 * 3600 * 1000 && saved.rate > 0.5) return saved.rate;
  } catch { /* ignore */ }
  try {
    const u = new URL('https://api.frankfurter.dev/v1/latest');
    u.searchParams.set('base', 'EUR');
    u.searchParams.set('symbols', 'USD');
    const rate = (await getJson(u, { timeout: 6000 }))?.rates?.USD;
    if (rate > 0.5 && rate < 2) {
      try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), rate })); } catch { /* ignore */ }
      return rate;
    }
  } catch { /* fall through */ }
  return 1.07; // typical recent rate; only used when the live rate cannot be fetched
}

function displayNumber(localId, official) {
  return official > 0 && /^\d+$/.test(String(localId)) ? `${localId}/${official}` : String(localId);
}

/** Card details we already know from the bundled index (no network needed). */
export function pokemonFromIndex(card, set) {
  return {
    game: 'pokemon',
    id: card.id,
    name: card.name,
    setName: set.name,
    number: displayNumber(card.lid, set.official),
    rarity: card.rarity,
    image: cardImage(card, 'low'),
    imageLarge: cardImage(card, 'high'),
    pricing: null,
    links: buildLinks({ name: card.name, number: displayNumber(card.lid, set.official), setName: set.name }),
  };
}

/** Today's prices for one Pokémon card. */
export async function fetchPokemonCard(card, set, opts = {}) {
  return cached(`pk:${card.id}`, async () => {
    const [json, fx] = await Promise.all([getJson(`${TCGDEX}/cards/${encodeURIComponent(card.id)}`), getFx()]);
    const base = pokemonFromIndex(card, set);
    const pricing = normalizePokemonPricing(json, fx);
    return {
      ...base,
      rarity: json.rarity ?? base.rarity,
      image: json.image ? `${json.image}/low.webp` : base.image,
      imageLarge: json.image ? `${json.image}/high.webp` : base.imageLarge,
      pricing,
      links: buildLinks({ name: base.name, number: base.number, setName: base.setName, tcgplayerProductId: pricing.tcgplayerProductId, cardmarketProductId: pricing.cardmarket?.productId }),
    };
  }, opts);
}

// ---- Magic: The Gathering (Scryfall) ----------------------------------------------

function fromScryfall(c, fx) {
  const face = c.image_uris ?? c.card_faces?.[0]?.image_uris ?? {};
  const variants = [];
  const add = (key, label, v, shiny) => {
    const n = parseFloat(v);
    if (Number.isFinite(n) && n > 0) variants.push({ key, label, market: n, low: null, mid: null, high: null, shiny, source: 'TCGplayer' });
  };
  add('normal', 'Normal', c.prices?.usd, false);
  add('foil', 'Foil', c.prices?.usd_foil, true);
  add('etched', 'Etched foil', c.prices?.usd_etched, true);
  const eur = parseFloat(c.prices?.eur);
  if (!variants.length && Number.isFinite(eur) && eur > 0) variants.push({ key: 'cardmarket', label: 'Europe price', market: round2(eur * fx), low: null, mid: null, high: null, shiny: false, source: 'Cardmarket' });
  const number = c.collector_number ?? '';
  return {
    game: 'mtg',
    id: c.id,
    name: c.name,
    setName: c.set_name ?? '',
    number,
    rarity: c.rarity ?? '',
    image: face.small ?? face.normal ?? null,
    imageLarge: face.normal ?? face.large ?? null,
    pricing: {
      variants,
      defaultKey: variants[0]?.key ?? null,
      updated: null,
      updatedNote: 'updated daily',
      cardmarket: Number.isFinite(eur) && eur > 0 ? { eur, usd: round2(eur * fx), eurHolo: null, usdHolo: null } : null,
    },
    links: { ...buildLinks({ name: c.name, number, setName: c.set_name, game: 'mtg' }), tcgplayer: c.purchase_uris?.tcgplayer ?? `https://www.tcgplayer.com/search/magic/product?q=${encodeURIComponent(c.name)}` },
  };
}

export async function searchMagic(text) {
  const fx = await getFx();
  const u = new URL('https://api.scryfall.com/cards/search');
  u.searchParams.set('q', text);
  u.searchParams.set('unique', 'prints');
  u.searchParams.set('order', 'released');
  try {
    const json = await getJson(u);
    return (json.data ?? []).filter((c) => c.lang === 'en' && !c.digital).slice(0, 40).map((c) => fromScryfall(c, fx));
  } catch (err) {
    if (err.status === 404) return [];
    throw err;
  }
}

/** Best guess for a card title read by OCR (Scryfall's fuzzy matcher forgives typos). */
export async function magicByTitle(title) {
  const u = new URL('https://api.scryfall.com/cards/named');
  u.searchParams.set('fuzzy', title);
  try {
    const c = await getJson(u);
    return searchMagic(`!"${c.name}"`);
  } catch (err) {
    if (err.status === 404) return [];
    throw err;
  }
}

// ---- Yu-Gi-Oh! (YGOPRODeck) -------------------------------------------------------

function fromYgo(c, fx) {
  const p = c.card_prices?.[0] ?? {};
  const tcg = parseFloat(p.tcgplayer_price);
  const ebay = parseFloat(p.ebay_price);
  const eur = parseFloat(p.cardmarket_price);
  const variants = [];
  if (tcg > 0) variants.push({ key: 'normal', label: 'Lowest version', market: tcg, low: null, mid: null, high: null, shiny: false, source: 'TCGplayer' });
  else if (ebay > 0) variants.push({ key: 'ebay', label: 'eBay price', market: ebay, low: null, mid: null, high: null, shiny: false, source: 'eBay' });
  // Each printing (set + rarity) has its own price.
  const seen = new Set();
  for (const s of c.card_sets ?? []) {
    const price = parseFloat(s.set_price);
    const key = `${s.set_code}|${s.set_rarity}`;
    if (!(price > 0) || seen.has(key)) continue;
    seen.add(key);
    variants.push({ key, label: `${s.set_code} ${s.set_rarity_code || s.set_rarity}`.trim(), market: price, low: null, mid: null, high: null, shiny: /rare|secret|ultra|ghost|starlight/i.test(s.set_rarity) && !/^common$/i.test(s.set_rarity), source: 'TCGplayer', setCode: s.set_code });
    if (variants.length >= 14) break;
  }
  return {
    game: 'ygo',
    id: String(c.id),
    name: c.name,
    setName: c.type ?? 'Yu-Gi-Oh!',
    number: '',
    rarity: c.race ?? '',
    image: null, // the data provider asks apps not to hot-link its pictures
    imageLarge: null,
    pricing: {
      variants,
      defaultKey: variants[0]?.key ?? null,
      updated: null,
      updatedNote: 'updated daily',
      cardmarket: eur > 0 ? { eur, usd: round2(eur * fx), eurHolo: null, usdHolo: null } : null,
      ebay: ebay > 0 ? ebay : null,
    },
    links: buildLinks({ name: c.name, game: 'ygo' }),
  };
}

export async function searchYugioh(text) {
  const fx = await getFx();
  const u = new URL('https://db.ygoprodeck.com/api/v7/cardinfo.php');
  u.searchParams.set('fname', text);
  u.searchParams.set('num', '30');
  u.searchParams.set('offset', '0');
  try {
    const json = await getJson(u);
    return (json.data ?? []).map((c) => fromYgo(c, fx));
  } catch (err) {
    if (err.status === 400 || err.status === 404) return [];
    throw err;
  }
}

/** Re-fetch one Magic or Yu-Gi-Oh! card (for "Update prices" and for opening a saved deck row). */
export async function fetchOtherById(game, id) {
  const fx = await getFx();
  if (game === 'mtg') return fromScryfall(await getJson(`https://api.scryfall.com/cards/${encodeURIComponent(id)}`), fx);
  const u = new URL('https://db.ygoprodeck.com/api/v7/cardinfo.php');
  u.searchParams.set('id', id);
  const json = await getJson(u);
  if (!json.data?.[0]) throw new Error('card not found');
  return fromYgo(json.data[0], fx);
}
