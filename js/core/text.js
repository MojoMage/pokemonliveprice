// Text helpers for matching messy OCR output against real card names.
// Pure functions, shared by the browser app and the unit tests.

/** Lowercase, strip accents and punctuation, collapse whitespace: "Pokémon’s  Flabébé" -> "pokemons flabebe". */
export function fold(input) {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// OCR regularly confuses these look-alike characters, so both sides of every
// comparison are mapped onto one representative first ("Iono" and "lono" become equal).
const LOOKALIKE = { 0: 'o', 1: 'l', i: 'l', 5: 's', 8: 'b', 2: 'z', 6: 'g', 9: 'g', q: 'g' };

/** fold() + remove spaces + merge look-alike characters. This is the form names are compared in. */
export function canon(input) {
  const folded = fold(input).replace(/ /g, '');
  let out = '';
  for (const ch of folded) out += LOOKALIKE[ch] ?? ch;
  return out;
}

/** Classic edit distance with an early exit once it exceeds `max`. */
export function levenshtein(a, b, max = Infinity) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (!la) return lb;
  if (!lb) return la;
  let prev = new Array(lb + 1);
  let cur = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[lb];
}

/**
 * Best approximate occurrence of `pattern` anywhere inside `text` (Sellers' algorithm).
 * @returns {{dist:number, end:number}} smallest edit distance and the index in `text` just past the match
 */
export function fuzzyFind(pattern, text) {
  const m = pattern.length;
  const n = text.length;
  if (!m) return { dist: 0, end: 0 };
  if (!n) return { dist: m, end: 0 };
  let prev = new Uint16Array(m + 1);
  let cur = new Uint16Array(m + 1);
  for (let i = 0; i <= m; i++) prev[i] = i;
  let best = m;
  let bestEnd = 0;
  for (let j = 1; j <= n; j++) {
    cur[0] = 0; // a match may start anywhere in the text
    const tc = text.charCodeAt(j - 1);
    for (let i = 1; i <= m; i++) {
      const cost = pattern.charCodeAt(i - 1) === tc ? 0 : 1;
      const del = prev[i] + 1;
      const ins = cur[i - 1] + 1;
      const sub = prev[i - 1] + cost;
      cur[i] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    if (cur[m] < best) {
      best = cur[m];
      bestEnd = j;
      if (best === 0) break;
    }
    [prev, cur] = [cur, prev];
  }
  return { dist: best, end: bestEnd };
}

/** How many OCR mistakes we tolerate for a name of a given length when searching ALL names. */
export function allowedErrors(len) {
  if (len <= 4) return 0;
  if (len <= 8) return 1;
  if (len <= 13) return 2;
  return 3;
}

/** Set of character n-grams of a string (used as a cheap pre-filter before fuzzy search). */
export function grams(s, n) {
  const out = new Set();
  for (let i = 0; i + n <= s.length; i++) out.add(s.slice(i, i + n));
  return out;
}

// Words that follow a Pokémon's name on the card but are drawn as logos OCR rarely reads.
const SUFFIX_WORDS = new Set(['ex', 'gx', 'v', 'vmax', 'vstar', 'vunion', 'break', 'star', 'prime', 'legend', 'lvx', 'lv', 'x', 'delta', 'species']);

/** "Charizard ex" -> "Charizard"; "Umbreon VMAX" -> "Umbreon"; "M Charizard-EX" -> "Charizard". */
export function coreName(name) {
  const words = fold(name).split(' ').filter(Boolean);
  while (words.length > 1 && SUFFIX_WORDS.has(words[words.length - 1])) words.pop();
  if (words.length > 1 && (words[0] === 'm' || words[0] === 'mega')) words.shift();
  return words.join(' ');
}
