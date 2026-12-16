import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeck, deckTotals, deckAsText, entrySell, STORAGE_KEY } from '../../js/core/deck.js';
import { formatMoney } from '../../js/core/price.js';

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = String(v); } };
}
const zard = { id: 'sv03.5-006', name: 'Charizard ex', setName: '151', number: '006/165', variantKey: 'holofoil', variantLabel: 'Holo', shiny: true, market: 8.72 };
const furret = { id: 'swsh3-136', name: 'Furret', setName: 'Darkness Ablaze', number: '136/189', variantKey: 'normal', variantLabel: 'Normal', market: 0.24 };

test('scanning cards one after another builds the deck and its total', () => {
  const deck = createDeck(fakeStorage());
  deck.add(zard);
  deck.add(furret);
  deck.add({ id: 'base1-4', name: 'Charizard', market: 991.32, variantKey: 'holofoil', shiny: true });
  const t = deck.totals();
  assert.equal(t.count, 3);
  assert.equal(t.rows, 3);
  assert.equal(t.market, 1000.28);
  assert.equal(t.sell, 599.16); // 4.36 + 0.01 + 594.79
  assert.equal(deck.items[0].name, 'Charizard', 'newest first');
});

test('the same card twice becomes ×2, not two rows', () => {
  const deck = createDeck(fakeStorage());
  deck.add(furret);
  deck.add(furret);
  assert.equal(deck.items.length, 1);
  assert.equal(deck.items[0].qty, 2);
  assert.equal(deck.totals().count, 2);
  assert.equal(deck.totals().market, 0.48);
});

test('a different version or condition of the same card is its own row', () => {
  const deck = createDeck(fakeStorage());
  deck.add(furret);
  deck.add({ ...furret, variantKey: 'reverse-holofoil', variantLabel: 'Reverse holo', market: 0.39, shiny: true });
  deck.add({ ...furret, condition: 'mp' });
  assert.equal(deck.items.length, 3);
});

test('undo takes one copy back out', () => {
  const deck = createDeck(fakeStorage());
  const e = deck.add(furret);
  deck.add(furret);
  deck.removeOne(e.uid);
  assert.equal(deck.items[0].qty, 1);
  deck.removeOne(e.uid);
  assert.equal(deck.items.length, 0);
});

test('editing: quantity, condition, version; zero quantity removes', () => {
  const deck = createDeck(fakeStorage());
  const e = deck.add(zard);
  deck.update(e.uid, { qty: 3 });
  assert.equal(deck.totals().count, 3);
  assert.equal(deck.totals().market, 26.16);
  deck.update(e.uid, { condition: 'mp' });
  assert.equal(entrySell(deck.items[0]).value, 6.1);
  deck.update(e.uid, { qty: 0 });
  assert.equal(deck.items.length, 0);
});

test('editing a row into a twin merges them', () => {
  const deck = createDeck(fakeStorage());
  deck.add(furret);
  const rev = deck.add({ ...furret, variantKey: 'reverse-holofoil', market: 0.39 });
  deck.update(rev.uid, { variantKey: 'normal', market: 0.24 });
  assert.equal(deck.items.length, 1);
  assert.equal(deck.items[0].qty, 2);
});

test('the deck survives a reload', () => {
  const storage = fakeStorage();
  const a = createDeck(storage);
  a.add(zard);
  a.add(furret);
  const b = createDeck(storage);
  assert.equal(b.items.length, 2);
  assert.equal(b.totals().market, 8.96);
});

test('broken or missing storage never crashes the app', () => {
  assert.equal(createDeck(fakeStorage({ [STORAGE_KEY]: '{not json' })).items.length, 0);
  assert.equal(createDeck(fakeStorage({ [STORAGE_KEY]: '{"a":1}' })).items.length, 0);
  assert.equal(createDeck(fakeStorage({ [STORAGE_KEY]: '[null,{"id":"x"},{"id":"y","name":"Y","qty":1}]' })).items.length, 1);
  const noStorage = createDeck(null);
  noStorage.add(furret);
  assert.equal(noStorage.items.length, 1);
  const full = createDeck({ getItem: () => null, setItem: () => { throw new Error('quota'); } });
  full.add(furret);
  assert.equal(full.items.length, 1);
});

test('cards without a price count as cards but add nothing to the total', () => {
  const deck = createDeck(fakeStorage());
  deck.add(zard);
  deck.add({ id: 'x-1', name: 'Mystery', market: null });
  const t = deck.totals();
  assert.equal(t.count, 2);
  assert.equal(t.unpriced, 1);
  assert.equal(t.market, 8.72);
});

test('clear empties everything and tells listeners', () => {
  const deck = createDeck(fakeStorage());
  let calls = 0;
  deck.onChange(() => calls++);
  deck.add(zard);
  deck.clear();
  assert.equal(deck.items.length, 0);
  assert.equal(calls, 2);
  assert.deepEqual(deckTotals([]), { count: 0, rows: 0, market: 0, sell: 0, unpriced: 0 });
});

test('share text lists every card with both prices', () => {
  const deck = createDeck(fakeStorage());
  deck.add(furret);
  deck.add(zard);
  deck.add(zard);
  const text = deckAsText(deck.items, formatMoney);
  assert.ok(text.startsWith('My deck: 3 cards'));
  assert.ok(text.includes('2x Charizard ex #006/165 (151) [Holo] — sell $8.72, shop $17.44'));
  assert.ok(text.includes('Furret #136/189 (Darkness Ablaze) — sell $0.01, shop $0.24'));
});
