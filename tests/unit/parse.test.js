import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOcr, numKey } from '../../js/core/parse.js';

const nums = (text) => parseOcr([{ region: 'bottom', text }]).numbers.map((n) => `${n.num}/${n.total}`);

test('numKey normalises collector numbers', () => {
  assert.equal(numKey('006'), '6');
  assert.equal(numKey('TG05'), 'TG5');
  assert.equal(numKey('SWSH020'), 'SWSH20');
  assert.equal(numKey('12a'), '12a');
});

test('reads a plain collector number', () => {
  assert.ok(nums('Illus. PLANETA Mochizuki G MEW EN 006/165 **').includes('6/165'));
  assert.ok(nums('©1995 Nintendo 4/102 *').includes('4/102'));
});

test('copes with typical OCR damage around the slash', () => {
  assert.ok(nums('H] 238/, \n 191').includes('238/191'), 'junk and a line break after the slash');
  assert.ok(nums('ONE 21572038 e—').includes('215/203'), 'slash read as 7');
  assert.ok(nums('0O6/165').includes('6/165'), 'letter O for zero');
  assert.ok(nums('136 / 189').includes('136/189'), 'spaces');
});

test('gallery numbers keep their letters', () => {
  assert.ok(nums('TG05/TG30').includes('TG5/30'));
});

test('votes add up across passes', () => {
  const s = parseOcr([{ region: 'bottom', text: '020/103' }, { region: 'bottom', text: 'x 020/103 y' }, { region: 'bottom', text: '20/10' }]);
  assert.equal(s.numbers[0].num, '20');
  assert.equal(s.numbers[0].total, '103');
  assert.equal(s.numbers[0].votes, 2);
});

test('promo ids and set codes', () => {
  const s = parseOcr([{ region: 'bottom', text: 'D SWSH020 ©2020 Pokémon' }, { region: 'bottom', text: 'G SVPEN 027' }]);
  assert.ok(s.codes.some((c) => c.joined === 'SWSH20'));
  assert.ok(s.codes.some((c) => c.code === 'SVP' && c.num === '27'));
  assert.ok(s.tokens.includes('SVP'));
});

test('HP is read from either side of the number', () => {
  const a = parseOcr([{ region: 'top', text: 'Charizard ex HP 330' }]);
  assert.equal(a.hp[0].value, 330);
  assert.ok(a.hp[0].strong);
  const b = parseOcr([{ region: 'top', text: 'Charizard 120 HP' }]);
  assert.equal(b.hp[0].value, 120);
  assert.ok(b.hp[0].strong);
});

test('numbers are only taken from the bottom, names only from the top', () => {
  const s = parseOcr([{ region: 'top', text: 'Pikachu 25/165' }, { region: 'bottom', text: 'Charizard' }]);
  assert.equal(s.numbers.length, 0);
  assert.equal(s.streams.length, 1);
  assert.ok(s.streams[0].includes('plkachu'));
});

test('"evolves from" names are remembered so they can be discounted', () => {
  const s = parseOcr([{ region: 'top', text: 'Charizard\nEvolves from Charmeleon' }]);
  assert.ok(s.evolvesFrom.includes('charmeleon'));
});

test('names split across lines are re-joined', () => {
  const s = parseOcr([{ region: 'top', text: 'Pik\n\naC\n\nhu' }]);
  assert.ok(s.words.has('plkachu'));
});

test('empty input is harmless', () => {
  const s = parseOcr([{ region: 'top', text: '' }, null, { region: 'bottom', text: '   ' }]);
  assert.equal(s.numbers.length, 0);
  assert.equal(s.streams.length, 0);
});
