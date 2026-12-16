import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, canon, levenshtein, fuzzyFind, coreName, allowedErrors } from '../../js/core/text.js';

test('fold strips accents, punctuation and case', () => {
  assert.equal(fold('Pokémon’s  Flabébé!'), 'pokemons flabebe');
  assert.equal(fold("Farfetch'd"), 'farfetchd');
  assert.equal(fold(null), '');
});

test('canon merges characters OCR confuses', () => {
  assert.equal(canon('Iono'), canon('lono'));
  assert.equal(canon('P1kachu'), canon('Pikachu'));
  assert.equal(canon('Mr. Mime'), 'mrmlme');
});

test('levenshtein', () => {
  assert.equal(levenshtein('kitten', 'sitting'), 3);
  assert.equal(levenshtein('same', 'same'), 0);
  assert.equal(levenshtein('', 'abc'), 3);
  assert.ok(levenshtein('charizard', 'blastoise', 2) > 2, 'early exit still reports "too far"');
});

test('fuzzyFind locates a misspelt word inside junk', () => {
  const hit = fuzzyFind('pikachu', 'xxfepikaehultr6zz');
  assert.equal(hit.dist, 1);
  assert.equal(fuzzyFind('furret', 'abcfurretxyz').dist, 0);
  assert.equal(fuzzyFind('abc', '').dist, 3);
});

test('coreName drops the logo-style suffix', () => {
  assert.equal(coreName('Charizard ex'), 'charizard');
  assert.equal(coreName('Umbreon VMAX'), 'umbreon');
  assert.equal(coreName('M Charizard-EX'), 'charizard');
  assert.equal(coreName('Pikachu'), 'pikachu');
  assert.equal(coreName('Mew ex'), 'mew');
});

test('short names tolerate no typos, long names a few', () => {
  assert.equal(allowedErrors(4), 0);
  assert.equal(allowedErrors(7), 1);
  assert.equal(allowedErrors(12), 2);
  assert.equal(allowedErrors(20), 3);
});
