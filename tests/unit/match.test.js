import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildIndex, decide, textEvidence, findNames, nameSupport, searchCards, cardImage } from '../../js/core/match.js';
import { parseOcr } from '../../js/core/parse.js';

const raw = JSON.parse(await readFile(new URL('../fixtures/mini-index.json', import.meta.url), 'utf8'));
const index = buildIndex(raw);
const read = (top, bottom) => parseOcr([...(top ? [{ region: 'top', text: top }] : []), ...(bottom ? [{ region: 'bottom', text: bottom }] : [])]);
const best = (d) => d.best?.card.id;

test('index: ids, numbers, images, set codes', () => {
  assert.equal(index.cards.length, 20);
  const c = index.cards[index.byId.get('sv03.5-006')];
  assert.equal(c.name, 'Charizard ex');
  assert.equal(c.num, '6');
  assert.equal(c.core, 'charlzard');
  assert.equal(cardImage(c), 'https://assets.tcgdex.net/en/sv/sv03.5/006/low.webp');
  assert.equal(cardImage(index.cards[index.byId.get('swsh9tg-TG05')]), null, 'cards without a picture have no image URL');
  assert.deepEqual(index.byAbbr.get('MEW'), [index.sets.findIndex((s) => s.id === 'sv03.5')]);
  assert.ok(index.byAbbr.has('TG'), 'compound set codes are split');
});

test('number + name read cleanly -> confident match', () => {
  const d = decide(index, [], read('Furret HP 110\nEvolves from Sentret', 'D 136/189'));
  assert.equal(d.status, 'match');
  assert.equal(best(d), 'swsh3-136');
});

test('the "evolves from" Pokémon is not mistaken for the card', () => {
  const s = read('Furret\nEvolves from Sentret', '');
  const names = findNames(index, s);
  assert.ok(names.get('furret') > (names.get('sentret') ?? 0));
});

test('same number in two sets: the name decides', () => {
  // 6/165 exists in both Expedition (Charizard) and 151 (Charizard ex); 25/165 is Raichu vs Pikachu
  const d = decide(index, [], read('BASIC Pikachu HP 60', 'G MEW EN 025/165'));
  assert.equal(d.status, 'match');
  assert.equal(best(d), 'sv03.5-025');
});

test('same number and same base name: HP and set code decide, otherwise ask', () => {
  const withHp = decide(index, [], read('Charizard ex HP 330', 'MEW EN 006/165'));
  assert.equal(best(withHp), 'sv03.5-006');
  const bare = decide(index, [], read('Charizard', '6/165'));
  assert.equal(bare.status, 'pick', 'cannot tell Expedition Charizard from 151 Charizard ex');
  assert.deepEqual(new Set(bare.candidates.slice(0, 2).map((c) => c.card.id)), new Set(['ecard1-6', 'sv03.5-006']));
});

test('misread digits are outvoted by the name', () => {
  // real OCR output for Iono 185/193: three wrong readings and "lono" for the name
  const d = decide(index, [], parseOcr([
    { region: 'top', text: '(- SDD ee RA\n| lono' },
    { region: 'bottom', text: '(6) 785/103 #' },
    { region: 'bottom', text: 'OEE 185/103' },
    { region: 'bottom', text: 'FOEED 15/103' },
    { region: 'bottom', text: 'Bf(PaLo] 185/193 &' },
  ]));
  assert.equal(best(d), 'sv02-185');
});

test('promo without a slash number', () => {
  const d = decide(index, [], read('BASIC Pikachu HP 70', 'D SWSH020 ©2020 Pokémon'));
  assert.equal(best(d), 'swshp-SWSH020');
});

test('picture match alone is accepted when clear', () => {
  const d = decide(index, [{ id: 'base1-4', sim: 0.86 }, { id: 'base1-2', sim: 0.52 }], null);
  assert.equal(d.status, 'match');
  assert.equal(best(d), 'base1-4');
  assert.equal(d.needsText, false);
});

test('picture match that is not clearly ahead is NOT accepted on its own', () => {
  const d = decide(index, [{ id: 'base1-4', sim: 0.55 }, { id: 'base1-2', sim: 0.53 }], null);
  assert.notEqual(d.status, 'match');
  assert.equal(d.needsText, true);
});

test('same artwork in two sets: ask, unless the number settles it', () => {
  const visual = [{ id: 'sv02-185', sim: 0.93 }, { id: 'sv04.5-080', sim: 0.92 }, { id: 'base1-2', sim: 0.4 }];
  const blind = decide(index, visual, null);
  assert.equal(blind.status, 'pick');
  assert.equal(blind.reason, 'same picture in several sets');
  const withNumber = decide(index, visual, read('', 'G PAF EN 080/091'));
  assert.equal(withNumber.status, 'match');
  assert.equal(best(withNumber), 'sv04.5-080');
  const other = decide(index, visual, read('', 'PAL EN 185/193'));
  assert.equal(best(other), 'sv02-185');
});

test('different versions of one Pokémon in the same set are told apart by number', () => {
  const visual = [{ id: 'swsh7-215', sim: 0.9 }, { id: 'swsh7-095', sim: 0.5 }];
  assert.equal(best(decide(index, visual, null)), 'swsh7-215', 'different artwork -> picture decides');
});

test('unsure picture + matching text agree -> match', () => {
  const d = decide(index, [{ id: 'swsh3-136', sim: 0.5 }, { id: 'base1-2', sim: 0.48 }], read('Furret', '136/189'));
  assert.equal(d.status, 'match');
  assert.equal(best(d), 'swsh3-136');
});

test('picture and text strongly disagree -> ask instead of guessing', () => {
  const d = decide(index, [{ id: 'base1-2', sim: 0.66 }, { id: 'base1-58', sim: 0.5 }], read('Furret HP 110', '136/189'));
  assert.equal(d.status, 'pick');
  assert.equal(d.candidates[0].card.id, 'swsh3-136');
});

test('rubbish in -> nothing out', () => {
  const d = decide(index, [], read('~~ |||  %%', 'zz qq'));
  assert.equal(d.status, 'none');
  assert.equal(d.candidates.length, 0);
});

test('short names need an exact word, so noise does not become "Mew"', () => {
  const noisy = read('remewing the newest', '');
  assert.equal(nameSupport(index.cards[index.byId.get('sv03.5-151')], noisy) >= 0.9, false);
  const clean = read('BASIC Mew ex HP 180', '');
  assert.ok(findNames(index, clean).has('mew') || findNames(index, clean).has('mewex'));
});

test('text evidence scores an exact number higher than a near one', () => {
  const ev = textEvidence(index, read('', '136/189'));
  const exact = ev.get(index.byId.get('swsh3-136')).score;
  const near = ev.get(index.byId.get('swsh3-135'))?.score ?? 0;
  assert.ok(exact > near + 20);
});

test('typed search', () => {
  assert.equal(searchCards(index, 'charizard 6')[0].card.num, '6');
  assert.equal(searchCards(index, 'pika')[0].card.name, 'Pikachu');
  assert.equal(searchCards(index, 'umbreon vmax 215')[0].card.id, 'swsh7-215');
  assert.equal(searchCards(index, 'iono').length, 2);
  assert.equal(searchCards(index, 'pikachu 151')[0].card.id, 'sv03.5-025', 'a word can name the set');
  assert.equal(searchCards(index, 'charzard')[0].card.name.startsWith('Charizard'), true, 'small typos are forgiven');
  assert.equal(searchCards(index, 'charizard 6/165').length, 2, 'number/total as printed on the card');
  assert.equal(searchCards(index, 'charizard ex 006/165')[0].card.id, 'sv03.5-006');
  assert.equal(searchCards(index, '4/102')[0].card.id, 'base1-4', 'the printed number alone is enough');
  assert.equal(searchCards(index, 'charizard base set')[0].card.id, 'base1-4', 'exact set name beats a longer one');
  assert.equal(searchCards(index, 'pikachu swsh020')[0].card.id, 'swshp-SWSH020', 'promo numbers with letters');
  assert.deepEqual(searchCards(index, 'x'), []);
  assert.deepEqual(searchCards(index, 'zzzzzz'), []);
});
