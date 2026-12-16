import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateSell, formatMoney, normalizePokemonPricing, buildLinks, ageLabel, pricesDisagree, SELL_RULES, round2 } from '../../js/core/price.js';

test('the sell price is always below the shop price', () => {
  for (const market of [0.05, 0.5, 1.99, 2, 4.99, 5, 19.99, 20, 99.99, 100, 2105.87]) {
    for (const condition of Object.keys(SELL_RULES.condition)) {
      const s = estimateSell(market, { condition });
      assert.ok(s.quick < s.value || s.value <= 0.04, `${market} ${condition}: sell ${s.quick} vs worth ${s.value}`);
      assert.ok(s.quick > 0);
      assert.ok(s.credit >= s.quick);
    }
  }
});

test('shop cash offer follows the published buylist tiers', () => {
  assert.equal(estimateSell(3).quick, 1.2); // 40%
  assert.equal(estimateSell(8.72).quick, 4.36); // 50%
  assert.equal(estimateSell(50).quick, 27.5); // 55%
  assert.equal(estimateSell(991.32).quick, 594.79); // 60%
  assert.equal(estimateSell(8.72).credit, 5.23); // ten points more in store credit
  assert.equal(estimateSell(8.72).rate, 0.5);
});

test('cheap cards are bulk: pennies, a little more if shiny', () => {
  const plain = estimateSell(0.24);
  assert.equal(plain.kind, 'bulk');
  assert.equal(plain.quick, 0.01);
  assert.equal(estimateSell(0.39, { shiny: true }).quick, 0.04);
  assert.equal(estimateSell(0.02, { shiny: true }).quick, 0.02, 'never more than the card is worth');
  assert.equal(estimateSell(1.99).kind, 'bulk');
  assert.equal(estimateSell(2).kind, 'single');
});

test('condition lowers both prices', () => {
  const nm = estimateSell(20);
  const played = estimateSell(20, { condition: 'mp' });
  assert.equal(nm.value, 20);
  assert.equal(played.value, 14);
  assert.equal(played.quick, 7); // 50% tier once it is worth $14
  assert.ok(estimateSell(20, { condition: 'dmg' }).quick < played.quick);
  assert.equal(estimateSell(20, { condition: 'nonsense' }).value, 20, 'unknown condition = like new');
});

test('a worn card can drop into the bulk bin', () => {
  assert.equal(estimateSell(2.5).kind, 'single');
  assert.equal(estimateSell(2.5, { condition: 'mp' }).kind, 'bulk');
});

test('eBay estimate: 13.25% + per-order fee + postage', () => {
  const s = estimateSell(8.72).ebay;
  assert.equal(s.fee, round2(8.72 * 0.1325 + 0.3));
  assert.equal(s.shipping, 1);
  assert.equal(s.net, round2(8.72 - s.fee - 1));
  const big = estimateSell(100).ebay;
  assert.equal(big.fee, 13.65); // 13.25 + 0.40
  assert.equal(big.shipping, 4.75);
  assert.equal(big.net, 81.6);
  assert.ok(big.worthIt);
  assert.equal(estimateSell(0.5).ebay.worthIt, false, 'postage eats cheap cards');
  assert.ok(estimateSell(0.5).ebay.net < 0);
});

test('missing or silly prices do not explode', () => {
  for (const bad of [null, undefined, NaN, 0, -3, Infinity]) {
    const s = estimateSell(bad);
    assert.equal(s.quick, null);
    assert.equal(s.kind, 'unknown');
  }
});

test('formatMoney', () => {
  assert.equal(formatMoney(4.3), '$4.30');
  assert.equal(formatMoney(0.01), '$0.01');
  assert.equal(formatMoney(2105.87), '$2,106');
  assert.equal(formatMoney(12.5, { currency: '€' }), '€12.50');
  assert.equal(formatMoney(null), '—');
  assert.equal(formatMoney(NaN), '—');
});

const furret = {
  pricing: {
    cardmarket: { updated: '2026-12-15T12:23:52.547Z', unit: 'EUR', idProduct: 483559, avg: 0.1, low: 0.02, trend: 0.1, avg30: 0.09, 'trend-holo': 0.34 },
    tcgplayer: {
      unit: 'USD',
      updated: '2026-12-15T12:24:05.435Z',
      'reverse-holofoil': { productId: 219333, lowPrice: 0.17, midPrice: 0.4, highPrice: 19.56, marketPrice: 0.39, directLowPrice: null },
      normal: { productId: 219333, lowPrice: 0.03, midPrice: 0.25, highPrice: 19.56, marketPrice: 0.24, directLowPrice: 0.15 },
    },
  },
};

test('TCGdex pricing is normalised; the common version comes first', () => {
  const p = normalizePokemonPricing(furret, 1.07);
  assert.deepEqual(p.variants.map((v) => v.key), ['normal', 'reverse-holofoil']);
  assert.equal(p.defaultKey, 'normal');
  assert.equal(p.variants[0].market, 0.24);
  assert.equal(p.variants[0].label, 'Normal');
  assert.equal(p.variants[1].label, 'Reverse holo');
  assert.equal(p.variants[1].shiny, true);
  assert.equal(p.tcgplayerProductId, 219333);
  assert.equal(p.cardmarket.eur, 0.1);
  assert.equal(p.cardmarket.usd, 0.11);
  assert.equal(p.updated, '2026-12-15T12:24:05.435Z');
});

test('market price falls back to mid, then low', () => {
  const p = normalizePokemonPricing({ pricing: { tcgplayer: { holofoil: { marketPrice: null, midPrice: 7.5, lowPrice: 5 }, normal: { marketPrice: null, midPrice: null, lowPrice: null } } } });
  assert.equal(p.variants.length, 1);
  assert.equal(p.variants[0].market, 7.5);
  assert.equal(p.variants[0].label, 'Holo');
});

test('no US price: use the European one, converted', () => {
  const p = normalizePokemonPricing({ pricing: { cardmarket: { trend: 10, updated: 'x' } } }, 1.1);
  assert.equal(p.variants[0].key, 'cardmarket');
  assert.equal(p.variants[0].market, 11);
});

test('no prices at all', () => {
  for (const card of [{}, { pricing: null }, { pricing: { tcgplayer: {}, cardmarket: {} } }, null]) {
    const p = normalizePokemonPricing(card, 1.07);
    assert.deepEqual(p.variants, []);
    assert.equal(p.defaultKey, null);
  }
});

test('links point at the right places', () => {
  const l = buildLinks({ name: 'Charizard ex', number: '006/165', setName: '151', tcgplayerProductId: 123 });
  assert.equal(l.tcgplayer, 'https://www.tcgplayer.com/product/123');
  assert.ok(l.ebaySold.includes('LH_Sold=1') && l.ebaySold.includes('LH_Complete=1'));
  assert.ok(l.ebaySold.includes(encodeURIComponent('pokemon Charizard ex 006/165 151')));
  assert.ok(l.priceCharting.startsWith('https://www.pricecharting.com/search-products'));
  assert.ok(buildLinks({ name: 'X' }).tcgplayer.includes('/search/'));
});

test('ageLabel', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(ageLabel('2026-12-16T11:59:40Z', now), 'just now');
  assert.equal(ageLabel('2026-12-16T11:15:00Z', now), '45 min ago');
  assert.equal(ageLabel('2026-12-16T02:00:00Z', now), '10 hours ago');
  assert.equal(ageLabel('2026-12-15T02:00:00Z', now), '34 hours ago');
  assert.equal(ageLabel('2026-12-13T12:00:00Z', now), '3 days ago');
  assert.equal(ageLabel('garbage', now), '');
});

test('warns when two marketplaces disagree wildly about an expensive card', () => {
  assert.equal(pricesDisagree(991.32, 198.9), true, 'Base Set Charizard: US vs Europe');
  assert.equal(pricesDisagree(8.72, 9.05), false);
  assert.equal(pricesDisagree(0.24, 1.2), false, 'pennies are not worth a warning');
  assert.equal(pricesDisagree(40, 12), true);
  assert.equal(pricesDisagree(40, null), false);
  assert.equal(pricesDisagree(0, 12), false);
});
