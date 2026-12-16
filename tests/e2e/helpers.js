import { expect } from '@playwright/test';

// Prices the fake price service hands out (shape copied from real TCGdex responses).
const now = () => new Date().toISOString();
const tcg = (variants) => ({ unit: 'USD', updated: now(), ...Object.fromEntries(Object.entries(variants).map(([k, m]) => [k, { productId: 4242, lowPrice: +(m * 0.7).toFixed(2), midPrice: +(m * 1.1).toFixed(2), highPrice: m * 4, marketPrice: m, directLowPrice: null }])) });
export const PRICES = {
  'sv03.5-006': { tcgplayer: tcg({ holofoil: 8.72 }), cardmarket: { unit: 'EUR', updated: now(), idProduct: 7, trend: 8.46, avg30: 8.14 } },
  'swsh3-136': { tcgplayer: tcg({ normal: 0.24, 'reverse-holofoil': 0.39 }), cardmarket: { unit: 'EUR', updated: now(), trend: 0.1, 'trend-holo': 0.34 } },
  'sv02-185': { tcgplayer: tcg({ normal: 0.55, 'reverse-holofoil': 1.1 }) },
  'sv04.5-080': { tcgplayer: tcg({ normal: 0.48 }) },
  'base1-4': { tcgplayer: tcg({ holofoil: 991.32 }), cardmarket: { unit: 'EUR', updated: now(), trend: 185.89 } },
  'sv03-125': { tcgplayer: tcg({ holofoil: 31.5 }) },
};
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** Replace every outside service with a predictable stand-in. Returns the list of price requests made. */
export async function mockNetwork(page, { pricesDown = false } = {}) {
  const calls = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const url = route.request().url();
    const card = /api\.tcgdex\.net\/v2\/en\/cards\/([^/?]+)/.exec(url);
    if (card) {
      const id = decodeURIComponent(card[1]);
      calls.push(id);
      if (pricesDown) return route.abort();
      return route.fulfill({ json: { id, rarity: 'Rare', pricing: PRICES[id] ?? { tcgplayer: tcg({ normal: 1.23 }) } } });
    }
    if (url.includes('frankfurter')) return route.fulfill({ json: { rates: { USD: 1.07 } } });
    if (/assets\.tcgdex\.net|images\.pokemontcg\.io/.test(url)) return route.fulfill({ body: PIXEL, contentType: 'image/png' });
    return route.abort(); // fonts etc.
  });
  return calls;
}

export async function openApp(page, opts) {
  const calls = await mockNetwork(page, opts);
  await page.goto('./');
  await expect.poll(() => page.evaluate(() => window.__pricedex?.ready), { timeout: 60_000 }).toBe(true);
  return calls;
}

/**
 * "Take a photo" of a card: draws the card from its stored fingerprint into a photo-sized
 * picture (somewhere on a table, not centred) and hands it to the app's photo button.
 */
export async function pickPhotoOf(page, cardId, { input = '#file2' } = {}) {
  await page.evaluate(async ({ cardId, input }) => {
    const meta = await (await fetch('data/visual-pack.json')).json();
    const i = meta.ids.indexOf(cardId);
    if (i < 0) throw new Error(`${cardId} has no fingerprint`);
    const bin = new Uint8Array(await (await fetch('data/visual-pack.bin')).arrayBuffer());
    const pack = bin.subarray(i * meta.bytes, (i + 1) * meta.bytes);
    const W = 900;
    const H = 1200;
    const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#4a5a3c';
    ctx.fillRect(0, 0, W, H);
    const rect = { x: 210, y: 170, w: 520, h: 726 };
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    for (let gy = 0; gy < 16; gy++) {
      for (let gx = 0; gx < 12; gx++) {
        const y = pack[gy * 12 + gx];
        const ci = Math.floor(gy / 2) * 6 + Math.floor(gx / 2);
        const cb = pack[192 + ci] - 128;
        const cr = pack[240 + ci] - 128;
        ctx.fillStyle = `rgb(${clamp(y + 1.402 * cr)},${clamp(y - 0.344136 * cb - 0.714136 * cr)},${clamp(y + 1.772 * cb)})`;
        ctx.fillRect(rect.x + (gx * rect.w) / 12, rect.y + (gy * rect.h) / 16, rect.w / 12 + 1, rect.h / 16 + 1);
      }
    }
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], `${cardId}.jpg`, { type: 'image/jpeg' }));
    const el = document.querySelector(input);
    el.files = dt.files;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { cardId, input });
}

export const deckState = (page) => page.evaluate(() => ({ totals: window.__pricedex.deck.totals(), items: window.__pricedex.deck.items.map((e) => ({ id: e.id, qty: e.qty, market: e.market, variant: e.variantKey, condition: e.condition })) }));
