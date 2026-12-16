// Play-tests against the REAL services: real card pictures from the web, real prices.
// Needs internet, so it only runs when LIVE=1 (the GitHub "Tests" workflow sets it).
//   LIVE=1 npx playwright test tests/e2e/live.spec.js
import { test, expect } from '@playwright/test';

test.skip(!process.env.LIVE, 'set LIVE=1 to run against the real card and price services');
test.describe.configure({ mode: 'serial' });

const TCGDEX = 'https://assets.tcgdex.net/en';
const PTCG = 'https://images.pokemontcg.io';
// [card id, picture URL]. A spread of eras, layouts and rarities, plus the sets whose pictures
// come from the fallback host and several cards that share artwork with another printing.
const CARDS = [
  ['base1-4', `${TCGDEX}/base/base1/4/high.webp`], ['base1-58', `${TCGDEX}/base/base1/58/high.webp`], ['base1-2', `${TCGDEX}/base/base1/2/high.webp`],
  ['neo1-9', `${TCGDEX}/neo/neo1/9/high.webp`], ['ex12-33', `${TCGDEX}/ex/ex12/33/high.webp`], ['dp3-27', `${TCGDEX}/dp/dp3/27/high.webp`],
  ['bw1-1', `${TCGDEX}/bw/bw1/1/high.webp`], ['xy7-54', `${TCGDEX}/xy/xy7/54/high.webp`], ['xy12-11', `${TCGDEX}/xy/xy12/11/high.webp`],
  ['sm1-9', `${TCGDEX}/sm/sm1/9/high.webp`], ['sm115-7', `${TCGDEX}/sm/sm115/7/high.webp`], ['swsh1-1', `${TCGDEX}/swsh/swsh1/1/high.webp`],
  ['swsh3-136', `${TCGDEX}/swsh/swsh3/136/high.webp`], ['swsh7-215', `${TCGDEX}/swsh/swsh7/215/high.webp`], ['swsh7-95', `${TCGDEX}/swsh/swsh7/95/high.webp`],
  ['swsh9-154', `${TCGDEX}/swsh/swsh9/154/high.webp`], ['swsh12-186', `${TCGDEX}/swsh/swsh12/186/high.webp`], ['swshp-SWSH020', `${TCGDEX}/swsh/swshp/SWSH020/high.webp`],
  ['sv01-001', `${TCGDEX}/sv/sv01/001/high.webp`], ['sv01-198', `${TCGDEX}/sv/sv01/198/high.webp`], ['sv02-185', `${TCGDEX}/sv/sv02/185/high.webp`],
  ['sv04.5-080', `${TCGDEX}/sv/sv04.5/080/high.webp`], ['sv03-125', `${TCGDEX}/sv/sv03/125/high.webp`], ['sv03-223', `${TCGDEX}/sv/sv03/223/high.webp`],
  ['sv03.5-006', `${TCGDEX}/sv/sv03.5/006/high.webp`], ['sv03.5-025', `${TCGDEX}/sv/sv03.5/025/high.webp`], ['sv03.5-151', `${TCGDEX}/sv/sv03.5/151/high.webp`],
  ['sv03.5-199', `${TCGDEX}/sv/sv03.5/199/high.webp`], ['sv06-025', `${TCGDEX}/sv/sv06/025/high.webp`], ['sv08-238', `${TCGDEX}/sv/sv08/238/high.webp`],
  ['sv08.5-161', `${TCGDEX}/sv/sv08.5/161/high.webp`], ['svp-027', `${TCGDEX}/sv/svp/027/high.webp`], ['sv10-100', `${TCGDEX}/sv/sv10/100/high.webp`],
  ['me01-010', `${TCGDEX}/me/me01/010/high.webp`], ['me02-020', `${TCGDEX}/me/me02/020/high.webp`], ['me06-020', `${TCGDEX}/me/me06/020/high.webp`],
  ['30th-005', `${TCGDEX}/me/30th/005/high.webp`],
  ['swsh9tg-TG05', `${PTCG}/swsh9tg/TG05_hires.png`], ['swsh12.5gg-GG44', `${PTCG}/swsh12pt5gg/GG44_hires.png`],
  ['swsh4.5sv-SV107', `${PTCG}/swsh45sv/SV107_hires.png`], ['2021swsh-25', `${PTCG}/mcd21/25_hires.png`], ['sm3.5-56', `${PTCG}/sm35/56_hires.png`],
];

async function ready(page) {
  await page.goto('./');
  await expect.poll(() => page.evaluate(() => window.__pricedex?.ready), { timeout: 90_000 }).toBe(true);
}

/** Runs the recogniser on each picture (optionally roughed up like a phone photo) and returns one line per card. */
async function recogniseAll(page, cards, rough) {
  return page.evaluate(async ({ cards, rough }) => {
    const rec = window.__pricedex.recognizer;
    const rows = [];
    let seed = 12345;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (const [id, url] of cards) {
      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('picture did not load')); img.src = url; });
        let canvas = document.createElement('canvas');
        if (!rough) {
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
        } else {
          // A phone photo: card lying on a table, a bit small, off-centre, tilted, dim and soft.
          canvas.width = 1080;
          canvas.height = 1440;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = `rgb(${90 + rnd() * 80},${80 + rnd() * 70},${60 + rnd() * 70})`;
          ctx.fillRect(0, 0, 1080, 1440);
          for (let i = 0; i < 60; i++) {
            ctx.fillStyle = `rgba(${rnd() * 255},${rnd() * 255},${rnd() * 255},0.06)`;
            ctx.fillRect(rnd() * 1080, rnd() * 1440, 40 + rnd() * 300, 6 + rnd() * 40);
          }
          const h = 1440 * (0.55 + rnd() * 0.3);
          const w = (h * img.naturalWidth) / img.naturalHeight;
          ctx.save();
          ctx.translate(540 + (rnd() - 0.5) * 180, 720 + (rnd() - 0.5) * 220);
          ctx.rotate(((rnd() - 0.5) * 12 * Math.PI) / 180);
          ctx.filter = `brightness(${0.62 + rnd() * 0.5}) contrast(${0.8 + rnd() * 0.3}) saturate(${0.75 + rnd() * 0.4}) blur(${(rnd() * 2.2).toFixed(1)}px)`;
          ctx.drawImage(img, -w / 2, -h / 2, w, h);
          ctx.restore();
          // glare from a lamp
          const g = ctx.createRadialGradient(540 + (rnd() - 0.5) * 400, 720 + (rnd() - 0.5) * 600, 10, 540, 720, 260 + rnd() * 200);
          g.addColorStop(0, `rgba(255,255,255,${0.25 + rnd() * 0.3})`);
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, 1080, 1440);
        }
        const t0 = performance.now();
        const res = await rec.recognize(canvas, { mode: 'loose' });
        const d = res.decision;
        const got = d.status === 'match' ? d.best.card.id : null;
        const offered = d.candidates.map((c) => c.card.id);
        rows.push({ id, got, status: d.status, reason: d.reason, offered: offered.includes(id), top: res.visual[0] ? `${res.visual[0].id} ${res.visual[0].sim.toFixed(2)}` : '-', ms: Math.round(performance.now() - t0) });
      } catch (err) {
        rows.push({ id, got: null, status: 'error', reason: String(err.message), offered: false, top: '-', ms: 0 });
      }
    }
    return rows;
  }, { cards, rough });
}

function report(title, rows) {
  const right = rows.filter((r) => r.got === r.id).length;
  const wrong = rows.filter((r) => r.got && r.got !== r.id);
  const asked = rows.filter((r) => !r.got && r.offered).length;
  const lost = rows.filter((r) => !r.got && !r.offered);
  const avg = Math.round(rows.reduce((a, r) => a + r.ms, 0) / rows.length);
  console.log(`\n${title}: ${right}/${rows.length} named correctly, ${asked} asked "which one?" with the right card offered, ${wrong.length} WRONG, ${lost.length} not found; ${avg} ms each`);
  for (const r of [...wrong, ...lost]) console.log(`   ${r.got ? 'WRONG' : 'lost '} ${r.id} -> ${r.got ?? r.status} (${r.reason}; best picture ${r.top})`);
  return { right, wrong: wrong.length, asked, lost: lost.length };
}

test('recognises real card pictures from the web', async ({ page }) => {
  test.setTimeout(600_000);
  await ready(page);
  const rows = await recogniseAll(page, CARDS, false);
  const r = report('Clean pictures', rows);
  expect(rows.filter((x) => x.status === 'error').length, 'pictures that failed to download').toBeLessThanOrEqual(2);
  expect(r.wrong, 'a wrong card must never be named with confidence').toBe(0);
  expect(r.right / rows.length).toBeGreaterThanOrEqual(0.93);
});

test('still recognises them as rough phone photos (tilted, dim, blurry, glare, off-centre)', async ({ page }) => {
  test.setTimeout(900_000);
  await ready(page);
  const rows = await recogniseAll(page, CARDS, true);
  const r = report('Rough photos', rows);
  expect(r.wrong, 'a wrong card must never be named with confidence').toBeLessThanOrEqual(1);
  expect((r.right + r.asked) / rows.length).toBeGreaterThanOrEqual(0.8);
});

test('live prices make sense for well-known cards', async ({ page }) => {
  await ready(page);
  const out = await page.evaluate(async () => {
    const api = await import('./js/api.js');
    const { estimateSell } = await import('./js/core/price.js');
    const idx = window.__pricedex.recognizer.index;
    const rows = [];
    for (const id of ['base1-4', 'swsh3-136', 'sv03.5-006', 'swsh7-215', 'sv08-238', 'sv02-185', 'sv03.5-025']) {
      const card = idx.cards[idx.byId.get(id)];
      const c = await api.fetchPokemonCard(card, idx.sets[card.si], { fresh: true });
      const v = c.pricing.variants[0];
      rows.push({ id, name: c.name, variants: c.pricing.variants.map((x) => `${x.label} $${x.market}`), market: v?.market ?? null, sell: v ? estimateSell(v.market, { shiny: v.shiny }).quick : null, ageDays: c.pricing.updated ? (Date.now() - Date.parse(c.pricing.updated)) / 864e5 : null, eur: c.pricing.cardmarket?.eur ?? null, tcgplayer: c.links.tcgplayer });
    }
    return rows;
  });
  console.log('\nLive prices:');
  for (const r of out) console.log(`   ${r.id.padEnd(12)} ${r.name.padEnd(14)} ${r.variants.join(', ')} | sell about $${r.sell} | Cardmarket €${r.eur} | checked ${r.ageDays?.toFixed(1)} days ago`);
  const by = Object.fromEntries(out.map((r) => [r.id, r]));
  for (const r of out) {
    expect(r.market, `${r.id} has a TCGplayer price`).toBeGreaterThan(0);
    expect(r.sell, `${r.id}: sell price is below the shop price`).toBeLessThan(r.market);
    expect(r.ageDays, `${r.id}: price is recent`).toBeLessThan(8);
    expect(r.tcgplayer).toMatch(/^https:\/\/www\.tcgplayer\.com\/product\/\d+$/);
  }
  expect(by['base1-4'].market, 'Base Set Charizard is an expensive card').toBeGreaterThan(150);
  expect(by['swsh7-215'].market, 'Umbreon VMAX alt art is an expensive card').toBeGreaterThan(300);
  expect(by['swsh3-136'].market, 'a common Furret is a cheap card').toBeLessThan(3);
});

test('scanning a real picture end to end puts a priced card in the deck', async ({ page }) => {
  await ready(page);
  const res = await page.evaluate(() => window.__pricedex.scanUrl('https://assets.tcgdex.net/en/sv/sv03.5/006/high.webp'));
  expect(res.id).toBe('sv03.5-006');
  await expect.poll(() => page.evaluate(() => window.__pricedex.deck.items[0]?.market ?? 0), { timeout: 30_000 }).toBeGreaterThan(1);
  await expect(page.locator('#last-name')).toHaveText('Charizard ex');
  await expect(page.locator('#last-sell')).toHaveText(/^\$\d+\.\d\d$/);
});

test('Magic and Yu-Gi-Oh! lookups return priced cards', async ({ page }) => {
  await ready(page);
  const out = await page.evaluate(async () => {
    const api = await import('./js/api.js');
    const bolt = await api.magicByTitle('Lightnig Bolt'); // typo on purpose, like OCR would make
    const dm = await api.searchYugioh('Dark Magician');
    return { bolt: bolt.slice(0, 2).map((c) => [c.name, c.setName, c.pricing.variants[0]?.market]), boltCount: bolt.length, dm: dm.slice(0, 2).map((c) => [c.name, c.pricing.variants[0]?.market, c.pricing.ebay]) };
  });
  console.log('\nOther games:', JSON.stringify(out));
  expect(out.bolt[0][0]).toBe('Lightning Bolt');
  expect(out.boltCount).toBeGreaterThan(3);
  expect(out.bolt.some((c) => c[2] > 0)).toBe(true);
  expect(out.dm.some((c) => /Dark Magician/.test(c[0]) && c[1] > 0)).toBe(true);
});
