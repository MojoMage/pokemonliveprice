// The kid's deck: every scanned card, with a running total. Saved on the device only.
import { estimateSell, round2 } from './price.js';

export const STORAGE_KEY = 'pricedex.deck.v1';

/**
 * @param storage  anything with getItem/setItem (localStorage in the app, a fake in tests)
 */
export function createDeck(storage = null) {
  let items = [];
  const listeners = new Set();

  const load = () => {
    try {
      const raw = storage?.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      items = Array.isArray(parsed) ? parsed.filter((e) => e && e.id && e.name) : [];
    } catch {
      items = [];
    }
  };
  const save = () => {
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      /* storage full or blocked (private browsing): the deck still works for this visit */
    }
    for (const fn of listeners) fn(api);
  };
  const keyOf = (e) => `${e.game ?? 'pokemon'}|${e.id}|${e.variantKey ?? ''}|${e.condition ?? 'nm'}`;

  const api = {
    get items() {
      return items;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Add a card; scanning the same card twice raises its count instead of adding a new row. */
    add(entry) {
      const clean = {
        uid: entry.uid ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
        game: entry.game ?? 'pokemon',
        id: entry.id,
        name: entry.name,
        setName: entry.setName ?? '',
        number: entry.number ?? '',
        image: entry.image ?? null,
        variantKey: entry.variantKey ?? null,
        variantLabel: entry.variantLabel ?? '',
        shiny: !!entry.shiny,
        condition: entry.condition ?? 'nm',
        market: Number.isFinite(entry.market) ? entry.market : null,
        qty: Math.max(1, Math.floor(entry.qty ?? 1)),
        pricedAt: entry.pricedAt ?? null,
        addedAt: entry.addedAt ?? Date.now(),
      };
      const existing = items.find((e) => keyOf(e) === keyOf(clean));
      if (existing) {
        existing.qty += clean.qty;
        existing.market = clean.market ?? existing.market;
        existing.pricedAt = clean.pricedAt ?? existing.pricedAt;
        existing.addedAt = clean.addedAt;
        save();
        return existing;
      }
      items.unshift(clean);
      save();
      return clean;
    },
    update(uid, patch) {
      const e = items.find((x) => x.uid === uid);
      if (!e) return null;
      Object.assign(e, patch);
      if (e.qty < 1) return api.remove(uid);
      // Changing version/condition can make two rows identical: merge them.
      const twin = items.find((x) => x !== e && keyOf(x) === keyOf(e));
      if (twin) {
        e.qty += twin.qty;
        items = items.filter((x) => x !== twin);
      }
      save();
      return e;
    },
    remove(uid) {
      const before = items.length;
      items = items.filter((e) => e.uid !== uid);
      if (items.length !== before) save();
      return null;
    },
    /** Take one copy back out (the "Undo" after a scan). */
    removeOne(uid) {
      const e = items.find((x) => x.uid === uid);
      if (!e) return;
      if (e.qty > 1) {
        e.qty -= 1;
        save();
      } else api.remove(uid);
    },
    clear() {
      items = [];
      save();
    },
    totals() {
      return deckTotals(items);
    },
  };
  load();
  return api;
}

export function entrySell(entry) {
  return estimateSell(entry.market, { condition: entry.condition, shiny: entry.shiny });
}

/** Card count, total shop price and total sell price for a list of deck entries. */
export function deckTotals(items) {
  let count = 0;
  let market = 0;
  let sell = 0;
  let unpriced = 0;
  for (const e of items) {
    count += e.qty;
    const s = entrySell(e);
    if (s.value == null) {
      unpriced += e.qty;
      continue;
    }
    market += s.value * e.qty;
    sell += s.quick * e.qty;
  }
  return { count, rows: items.length, market: round2(market), sell: round2(sell), unpriced };
}

/** Plain-text summary for sharing ("copy my list"). */
export function deckAsText(items, formatMoney) {
  const t = deckTotals(items);
  const lines = items.map((e) => {
    const s = entrySell(e);
    const bits = [e.qty > 1 ? `${e.qty}x` : '', e.name, e.number ? `#${e.number}` : '', e.setName ? `(${e.setName})` : '', e.variantLabel && e.variantLabel !== 'Normal' ? `[${e.variantLabel}]` : ''];
    return `${bits.filter(Boolean).join(' ')} — sell ${formatMoney(s.quick == null ? null : s.quick * e.qty)}, shop ${formatMoney(s.value == null ? null : s.value * e.qty)}`;
  });
  return [`My deck: ${t.count} cards`, `Sell value: about ${formatMoney(t.sell)}  |  Shop price: ${formatMoney(t.market)}`, '', ...lines].join('\n');
}
