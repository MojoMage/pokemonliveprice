// Price maths. Two different numbers matter and kids constantly mix them up:
//   - "shop price": what it costs to BUY the card (TCGplayer market price)
//   - "sell price": what you can actually GET for it - always lower
// Everything here is a pure function so it can be unit-tested.

/**
 * How the sell price is estimated. No free feed publishes what shops pay for every
 * card, so this follows published buylist policies of US card shops (checked Dec 2026):
 * most pay about 50% of TCGplayer market in cash and ~60% in store credit, less for
 * cheap cards, more for expensive ones, and pennies for "bulk" under about $2.
 * eBay fees are eBay's published rates for trading cards.
 */
export const SELL_RULES = {
  bulkUnder: 2, // below this a shop treats the card as bulk
  bulk: { plain: 0.01, shiny: 0.04 }, // dollars per bulk card
  tiers: [
    { min: 100, cash: 0.6 },
    { min: 20, cash: 0.55 },
    { min: 5, cash: 0.5 },
    { min: 2, cash: 0.4 },
  ],
  creditBonus: 0.1, // store credit pays about 10 percentage points more than cash
  condition: {
    nm: { label: 'Like new', factor: 1 },
    lp: { label: 'A little worn', factor: 0.85 },
    mp: { label: 'Played a lot', factor: 0.7 },
    dmg: { label: 'Damaged', factor: 0.45 },
  },
  ebay: {
    feeRate: 0.1325, // final value fee, trading cards, sellers without a store
    orderFeeSmall: 0.3, // per order, orders of $10 or less
    orderFeeLarge: 0.4, // per order, orders over $10
    shipEnvelope: 1.0, // eBay standard envelope, allowed for cards up to $20
    shipTracked: 4.75, // tracked package for anything pricier
    envelopeMax: 20,
  },
};

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export function formatMoney(value, { currency = '$' } = {}) {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : 2;
  return `${value < 0 ? '-' : ''}${currency}${abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/**
 * @param {number} market  shop price in dollars for a near-mint copy
 * @param {{condition?: 'nm'|'lp'|'mp'|'dmg', shiny?: boolean}} opts
 */
export function estimateSell(market, opts = {}) {
  const cond = SELL_RULES.condition[opts.condition ?? 'nm'] ?? SELL_RULES.condition.nm;
  if (market == null || !Number.isFinite(market) || market <= 0) {
    return { market: null, value: null, quick: null, credit: null, ebay: null, kind: 'unknown' };
  }
  const value = round2(market * cond.factor); // what this copy is worth in this condition
  let quick;
  let credit;
  let kind;
  let rate = null;
  if (value < SELL_RULES.bulkUnder) {
    kind = 'bulk';
    const base = opts.shiny ? SELL_RULES.bulk.shiny : SELL_RULES.bulk.plain;
    quick = Math.min(base, value); // never more than the card is worth
    credit = quick;
  } else {
    kind = 'single';
    rate = SELL_RULES.tiers.find((t) => value >= t.min).cash;
    quick = round2(value * rate);
    credit = round2(value * (rate + SELL_RULES.creditBonus));
  }
  const e = SELL_RULES.ebay;
  const fee = round2(value * e.feeRate + (value > 10 ? e.orderFeeLarge : e.orderFeeSmall));
  const shipping = value > e.envelopeMax ? e.shipTracked : e.shipEnvelope;
  const net = round2(value - fee - shipping);
  return {
    market: round2(market),
    value,
    quick: round2(quick),
    credit: round2(credit),
    rate,
    kind,
    ebay: { sold: value, fee, shipping, net, worthIt: net > quick && net >= 1 },
  };
}

const VARIANT_LABELS = {
  normal: 'Normal',
  holofoil: 'Holo',
  'reverse-holofoil': 'Reverse holo',
  '1st-edition': '1st Edition',
  '1st-edition-normal': '1st Edition',
  '1st-edition-holofoil': '1st Edition holo',
  unlimited: 'Unlimited',
  'unlimited-normal': 'Unlimited',
  'unlimited-holofoil': 'Unlimited holo',
};
// When a card has several versions, the one most kids own comes first.
const VARIANT_ORDER = ['normal', 'holofoil', 'unlimited', 'unlimited-normal', 'unlimited-holofoil', 'reverse-holofoil', '1st-edition', '1st-edition-normal', '1st-edition-holofoil'];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** Pull the price fields out of a TCGdex card response into one tidy shape. */
export function normalizePokemonPricing(card, fxEurUsd = null) {
  const tp = card?.pricing?.tcgplayer;
  const cm = card?.pricing?.cardmarket;
  const variants = [];
  let productId = null;
  if (tp && typeof tp === 'object') {
    for (const [key, v] of Object.entries(tp)) {
      if (!v || typeof v !== 'object') continue;
      const market = num(v.marketPrice) ?? num(v.midPrice) ?? num(v.lowPrice);
      if (market == null) continue;
      productId = productId ?? v.productId ?? null;
      variants.push({
        key,
        label: VARIANT_LABELS[key] ?? key.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
        market,
        low: num(v.lowPrice),
        mid: num(v.midPrice),
        high: num(v.highPrice),
        shiny: /holo/.test(key),
        source: 'TCGplayer',
      });
    }
    variants.sort((a, b) => {
      const ia = VARIANT_ORDER.indexOf(a.key);
      const ib = VARIANT_ORDER.indexOf(b.key);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
  }
  let cardmarket = null;
  if (cm && typeof cm === 'object') {
    const eur = num(cm.trend) ?? num(cm.avg30) ?? num(cm.avg7) ?? num(cm.avg);
    const eurHolo = num(cm['trend-holo']) ?? num(cm['avg30-holo']);
    if (eur != null || eurHolo != null) {
      cardmarket = {
        eur,
        eurHolo,
        usd: eur != null && fxEurUsd ? round2(eur * fxEurUsd) : null,
        usdHolo: eurHolo != null && fxEurUsd ? round2(eurHolo * fxEurUsd) : null,
        updated: cm.updated ?? null,
        productId: cm.idProduct ?? null,
      };
    }
  }
  // No US price at all: fall back to the European one so the card is not shown as worthless.
  if (!variants.length && cardmarket && fxEurUsd) {
    const eur = cardmarket.eur ?? cardmarket.eurHolo;
    variants.push({ key: 'cardmarket', label: 'Europe price', market: round2(eur * fxEurUsd), low: null, mid: null, high: null, shiny: false, source: 'Cardmarket' });
  }
  return {
    variants,
    defaultKey: variants[0]?.key ?? null,
    updated: tp?.updated ?? cm?.updated ?? null,
    cardmarket,
    tcgplayerProductId: productId,
  };
}

export function buildLinks({ name, number, setName, tcgplayerProductId, cardmarketProductId, game = 'pokemon' }) {
  const terms = [name, number, setName].filter(Boolean).join(' ');
  const q = encodeURIComponent(terms);
  const gameWord = game === 'pokemon' ? 'pokemon' : game === 'mtg' ? 'mtg' : 'yugioh';
  return {
    tcgplayer: tcgplayerProductId
      ? `https://www.tcgplayer.com/product/${tcgplayerProductId}`
      : `https://www.tcgplayer.com/search/all/product?q=${q}`,
    ebaySold: `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(`${gameWord} ${terms}`)}&LH_Sold=1&LH_Complete=1`,
    priceCharting: `https://www.pricecharting.com/search-products?type=prices&q=${q}`,
    cardmarket: cardmarketProductId
      ? `https://www.cardmarket.com/en/Pokemon/Products?idProduct=${cardmarketProductId}`
      : `https://www.cardmarket.com/en/${game === 'mtg' ? 'Magic' : game === 'ygo' ? 'YuGiOh' : 'Pokemon'}/Products/Search?searchString=${encodeURIComponent(name ?? '')}`,
  };
}

/**
 * True when two marketplaces disagree so much about a card that a kid should double-check
 * before selling (typical for 1999-2003 cards, where 1st-edition and later print runs look
 * alike but are priced very differently).
 */
export function pricesDisagree(usdA, usdB, { ratio = 2.5, floor = 5 } = {}) {
  if (!(usdA > 0) || !(usdB > 0)) return false;
  if (Math.max(usdA, usdB) < floor) return false; // nobody needs a warning about pennies
  return Math.max(usdA, usdB) / Math.min(usdA, usdB) >= ratio;
}

/** "3 hours ago", "yesterday", "5 days ago" */
export function ageLabel(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 90) return mins <= 1 ? 'just now' : `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 36) return `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
