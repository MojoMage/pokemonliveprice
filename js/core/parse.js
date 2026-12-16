// Turns raw OCR text from a card photo into structured clues:
// collector number ("006/165"), set code ("MEW"), HP, and text that may contain the name.
// OCR on trading cards is noisy, so every clue is a *candidate* that the matcher
// later checks against the list of real cards.
import { fold, canon } from './text.js';

const DIGIT_LOOKALIKE = { O: '0', o: '0', Q: '0', D: '0', I: '1', l: '1', '|': '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2', G: '6', g: '9' };

/** "0O6" -> "006" (only used on tokens that already look like numbers). */
function digitize(token) {
  let out = '';
  for (const ch of token) out += DIGIT_LOOKALIKE[ch] ?? ch;
  return out;
}

/** "006" -> "6", "TG05" -> "TG5", "SWSH020" -> "SWSH20". The form collector numbers are compared in. */
export function numKey(raw) {
  const m = /^([A-Za-z]*)0*(\d+)([A-Za-z]?)$/.exec(String(raw).trim());
  if (!m) return String(raw).trim().toUpperCase();
  return `${m[1].toUpperCase()}${m[2]}${m[3].toLowerCase()}`;
}

function addNumber(map, num, total, weight, kind) {
  if (!num) return;
  const totalKey = total == null ? '' : String(parseInt(total, 10));
  if (total != null && (totalKey === 'NaN' || totalKey === '0')) return;
  const key = `${num}/${totalKey}`;
  const prev = map.get(key);
  if (prev) {
    prev.votes += 1;
    prev.weight = Math.max(prev.weight, weight);
  } else {
    map.set(key, { num, total: totalKey || null, votes: 1, weight, kind });
  }
}

// Note: no regex look-behind anywhere in this file - Safari before iOS 16.4 cannot even
// load a script that contains one. A leading "(^|[^...])" group does the same job.

// "125/197", "TG05/TG30", "GG44 / GG70", "238/, 191" (junk after the slash), "0O6/165"
const NUMBER_RE = /(?:^|[^A-Za-z0-9])([A-Za-z]{0,4})([0-9OoIlSsBZ]{1,3})\s?[/\\|]\s?[^A-Za-z0-9]{0,3}\s?([A-Za-z]{0,4})([0-9OoIlSsB]{1,3})(?![0-9])/g;
// Promo-style ids with no total: "SWSH020", "SVP EN 027", "SM 115", "XY121"
const CODE_RE = /(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]{1,4}?)\s?(?:EN|en|En)?[\]\)\s]{0,3}(\d{1,3})(?![0-9/])/g;
const UPPER_TOKEN_RE = /(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]{1,5})(?![a-z])/g;
const DIGIT_RUN_RE = /(?:^|[^0-9])(\d{5,8})(?![0-9])/g;

function parseNumbers(text, numbers) {
  const flat = text.replace(/\s+/g, ' ');
  for (const m of flat.matchAll(NUMBER_RE)) {
    const numDigits = digitize(m[2]);
    const totalDigits = digitize(m[4]);
    if (!/^\d+$/.test(numDigits) || !/^\d+$/.test(totalDigits)) continue;
    const hadLookalike = numDigits !== m[2] || totalDigits !== m[4];
    const prefix = m[1].toUpperCase();
    const weight = hadLookalike ? 0.7 : 1;
    // With a letter prefix ("TG05") and without it (the letters may be a misread symbol).
    if (prefix) addNumber(numbers, numKey(prefix + numDigits), totalDigits, weight, 'slash');
    addNumber(numbers, numKey(numDigits), totalDigits, prefix ? weight * 0.9 : weight, 'slash');
  }
  // The slash itself is often read as "7" or "1": "21572038" is really "215/203".
  for (const m of flat.matchAll(DIGIT_RUN_RE)) {
    const run = m[1];
    for (let i = 1; i < run.length - 2; i++) {
      if (run[i] !== '7' && run[i] !== '1') continue;
      const num = run.slice(0, i);
      if (num.length > 3) continue;
      for (const len of [3, 2]) {
        const total = run.slice(i + 1, i + 1 + len);
        if (total.length === len) addNumber(numbers, numKey(num), total, 0.45, 'guess');
      }
    }
  }
}

function parseCodes(text, codes, tokens) {
  const flat = text.replace(/\s+/g, ' ');
  for (const m of flat.matchAll(UPPER_TOKEN_RE)) {
    let tok = m[1];
    tokens.add(tok);
    if (tok.length > 3 && tok.endsWith('EN')) tokens.add(tok.slice(0, -2)); // "MEWEN" -> "MEW"
  }
  for (const m of flat.matchAll(CODE_RE)) {
    let code = m[1];
    if (code.length > 3 && code.endsWith('EN')) code = code.slice(0, -2);
    const key = `${code} ${numKey(m[2])}`;
    const prev = codes.get(key);
    if (prev) prev.votes += 1;
    else codes.set(key, { code, num: numKey(m[2]), joined: numKey(code + m[2]), votes: 1 });
  }
}

function parseHp(text, hp) {
  const flat = text.replace(/\s+/g, ' ');
  const add = (value, strong) => {
    const v = parseInt(digitize(value), 10);
    if (!Number.isFinite(v) || v < 10 || v > 400 || v % 10 !== 0) return;
    const prev = hp.get(v);
    if (!prev || (strong && !prev.strong)) hp.set(v, { value: v, strong: strong || prev?.strong || false, votes: (prev?.votes ?? 0) + 1 });
    else prev.votes += 1;
  };
  for (const m of flat.matchAll(/\bH\s?P\s{0,2}([0-9OolI]{2,3})(?![0-9])/g)) add(m[1], true);
  for (const m of flat.matchAll(/(?:^|[^0-9])([0-9OolI]{2,3})\s{0,2}H\s?P\b/g)) add(m[1], true);
  for (const m of flat.matchAll(/(?:^|[^0-9/])(\d{2,3})(?![0-9/])/g)) add(m[1], false);
}

function parseEvolvesFrom(folded, out) {
  // "Evolves from Charmeleon" sits right next to the name and names a DIFFERENT Pokémon.
  for (const m of folded.matchAll(/(?:evolves|volves|olves|evolve) (?:from|trom|fom|frorn) ([a-z]+)(?: ([a-z]+))?/g)) {
    if (m[1]) out.add(canon(m[1]));
    if (m[1] && m[2]) out.add(canon(`${m[1]}${m[2]}`));
  }
  for (const m of folded.matchAll(/put ([a-z]+) on(?:to)? the/g)) out.add(canon(m[1]));
}

/**
 * @param {{region:'top'|'bottom'|'full', text:string}[]} passes
 * @returns clues for the matcher
 */
export function parseOcr(passes) {
  const numbers = new Map();
  const codes = new Map();
  const tokens = new Set();
  const hp = new Map();
  const streams = [];
  const words = new Set();
  const evolvesFrom = new Set();

  for (const pass of passes) {
    const text = String(pass?.text ?? '');
    if (!text.trim()) continue;
    const region = pass.region ?? 'full';
    if (region !== 'top') {
      parseNumbers(text, numbers);
      parseCodes(text, codes, tokens);
    }
    if (region !== 'bottom') {
      parseHp(text, hp);
      const folded = fold(text);
      parseEvolvesFrom(folded, evolvesFrom);
      const stream = canon(text).slice(0, 700);
      if (stream.length >= 3) streams.push(stream);
      for (const w of folded.split(' ')) if (w.length >= 3) words.add(canon(w));
      // OCR splits names across lines on busy artwork ("Pik / aC / hu"): also keep joined neighbours.
      const parts = folded.split(' ').filter(Boolean);
      for (let i = 0; i + 1 < parts.length; i++) {
        const two = parts[i] + parts[i + 1];
        if (two.length >= 4 && two.length <= 14) words.add(canon(two));
        if (i + 2 < parts.length) {
          const three = two + parts[i + 2];
          if (three.length >= 5 && three.length <= 14) words.add(canon(three));
        }
      }
    }
  }

  return {
    numbers: [...numbers.values()].sort((a, b) => b.votes * b.weight - a.votes * a.weight),
    codes: [...codes.values()],
    tokens: [...tokens],
    hp: [...hp.values()].sort((a, b) => Number(b.strong) - Number(a.strong) || b.votes - a.votes),
    streams,
    words,
    evolvesFrom: [...evolvesFrom],
  };
}
