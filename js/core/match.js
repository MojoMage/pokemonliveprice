// Decides which card was scanned by combining two kinds of evidence:
//   - picture matching (js/core/visual.js): "this photo looks like card X"
//   - printed text read by OCR (js/core/parse.js): name, collector number, set code, HP
// Pure functions; shared by the app and the tests.
import { canon, coreName, fold, fuzzyFind, levenshtein, allowedErrors, grams } from './text.js';
import { numKey } from './parse.js';

export const IMAGE_HOST = 'https://assets.tcgdex.net/';

/** Expand the compact JSON in data/pokemon-index.json into lookup tables. */
export function buildIndex(raw) {
  const sets = raw.sets.map((s, si) => ({
    idx: si,
    id: s.id,
    name: s.n,
    official: s.o,
    total: s.t,
    date: s.d || '',
    abbr: (s.a || '').toUpperCase(),
    serie: s.s,
  }));
  const cards = [];
  const byId = new Map();
  const byNum = new Map();
  const byOfficial = new Map();
  const byAbbr = new Map();
  const names = new Map(); // canonical name -> card indices (full names and "core" names)
  const addName = (key, ci) => {
    if (key.length < 2) return;
    let list = names.get(key);
    if (!list) names.set(key, (list = []));
    list.push(ci);
  };
  raw.sets.forEach((s, si) => {
    const set = sets[si];
    if (set.abbr) {
      for (const part of set.abbr.split(':')) {
        if (!byAbbr.has(part)) byAbbr.set(part, []);
        byAbbr.get(part).push(si);
      }
    }
    if (!byOfficial.has(set.official)) byOfficial.set(set.official, []);
    byOfficial.get(set.official).push(si);
    set.first = cards.length;
    for (const c of s.c) {
      const ci = cards.length;
      const card = {
        ci,
        id: `${s.id}-${c[0]}`,
        si,
        lid: c[0],
        num: numKey(c[0]),
        name: c[1],
        key: canon(c[1]),
        core: canon(coreName(c[1])),
        hp: c[2] || 0,
        rarity: c[3] >= 0 ? raw.rarities[c[3]] : '',
        cat: c[4] || 0,
        img: c[5] ? (String(c[6] ?? '').startsWith('ptcg:') ? c[6] : `${IMAGE_HOST}${c[6] ?? `${s.p}/${c[0]}`}`) : null,
      };
      cards.push(card);
      byId.set(card.id, ci);
      if (!byNum.has(card.num)) byNum.set(card.num, []);
      byNum.get(card.num).push(ci);
      addName(card.key, ci);
      if (card.core !== card.key) addName(card.core, ci);
    }
    set.count = cards.length - set.first;
  });
  const newest = sets.reduce((m, s) => (s.date > m ? s.date : m), '');
  return { sets, cards, byId, byNum, byOfficial, byAbbr, names, nameKeys: [...names.keys()], built: raw.built, newest };
}

/** Picture URL for a card: 'low' (small, for lists) or 'high' (for the detail view). */
export function cardImage(card, quality = 'low') {
  if (!card?.img) return null;
  if (card.img.startsWith('ptcg:')) return `https://images.pokemontcg.io/${card.img.slice(5)}${quality === 'high' ? '_hires' : ''}.png`;
  return `${card.img}/${quality}.webp`;
}

/** 0..1 - how recent the set is (kids mostly own recent cards, so ties lean recent). */
function recency(index, card) {
  const d = index.sets[card.si].date;
  if (!d) return 0;
  const year = Number(d.slice(0, 4));
  const newest = Number(index.newest.slice(0, 4)) || year;
  return Math.max(0, 1 - (newest - year) / 12);
}

// ---------------------------------------------------------------------------------
// Text evidence

/** How well a specific card's name is supported by the OCR text (0..1). */
export function nameSupport(card, signals) {
  let best = 0;
  for (const key of card.key === card.core ? [card.key] : [card.key, card.core]) {
    const L = key.length;
    if (L < 2) continue;
    const weight = key === card.key ? 1 : 0.96;
    if (signals.words.has(key)) best = Math.max(best, weight);
    if (L < 4) continue;
    for (const stream of signals.streams) {
      const { dist } = fuzzyFind(key, stream);
      const sim = 1 - dist / L;
      if (sim >= 0.62) best = Math.max(best, sim * weight);
      if (best >= 1) return 1;
    }
  }
  return best;
}

/** Search ALL card names for ones that appear in the OCR text. */
export function findNames(index, signals) {
  const hits = new Map(); // key -> score
  const streams = signals.streams.map((s) => ({ s, g3: grams(s, 3), g2: grams(s, 2) }));
  for (const key of index.nameKeys) {
    const L = key.length;
    if (L < 3) continue;
    let score = 0;
    if (signals.words.has(key)) score = 1;
    else if (L >= 5 && L <= 7) {
      // short names: a whole OCR word must be within one typo
      for (const w of signals.words) {
        if (Math.abs(w.length - L) <= 1 && levenshtein(w, key, 1) <= 1) {
          score = Math.max(score, 1 - 1 / L);
          break;
        }
      }
    }
    if (score < 1 && L >= 5) {
      const allow = L <= 6 ? 0 : allowedErrors(L);
      for (const { s, g3, g2 } of streams) {
        // quick reject: with <= `allow` typos at least one n-gram must survive intact
        const set = L >= 7 ? g3 : g2;
        const n = L >= 7 ? 3 : 2;
        let shared = false;
        for (let i = 0; i + n <= L; i++) {
          if (set.has(key.slice(i, i + n))) {
            shared = true;
            break;
          }
        }
        if (!shared) continue;
        const { dist } = fuzzyFind(key, s);
        if (dist <= allow) score = Math.max(score, (L - 1.5 * dist) / L);
      }
    }
    if (score > 0) {
      // Longer names are stronger evidence; "evolves from X" names a different card.
      let weighted = score * Math.min(1, 0.6 + L / 22);
      if (signals.evolvesFrom.includes(key)) weighted *= 0.35;
      hits.set(key, weighted);
    }
  }
  // A short name inside a longer matched name ("Mew" in "Mewtwo") is not separate evidence.
  const keys = [...hits.keys()].sort((a, b) => b.length - a.length);
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      if (keys[i].includes(keys[j]) && hits.has(keys[i]) && hits.get(keys[i]) >= 0.5) hits.delete(keys[j]);
    }
  }
  return hits;
}

function totalsMatch(official, total) {
  if (total == null) return 'none';
  const o = String(official);
  if (o === total) return 'exact';
  if (o.length === total.length && levenshtein(o, total, 1) <= 1) return 'near';
  if (total.length >= 2 && o.length === total.length + 1 && o.startsWith(total)) return 'near'; // last digit cut off
  return 'no';
}

/**
 * Score every card the OCR text could be describing.
 * @returns {Map<number, {score:number, why:object}>} card index -> evidence
 */
export function textEvidence(index, signals) {
  const out = new Map();
  const bump = (ci, pts, tag) => {
    let e = out.get(ci);
    if (!e) out.set(ci, (e = { score: 0, why: {} }));
    if ((e.why[tag] ?? 0) < pts) {
      e.score += pts - (e.why[tag] ?? 0);
      e.why[tag] = pts;
    }
  };

  // Set codes printed on modern cards ("MEW", "PAL", "SVP").
  const hintedSets = new Set();
  for (const tok of signals.tokens) for (const si of index.byAbbr.get(tok) ?? []) hintedSets.add(si);

  // Collector numbers.
  for (const n of signals.numbers) {
    const strength = Math.min(1, n.weight) * (n.votes > 1 ? 1 : 0.9);
    for (const ci of index.byNum.get(n.num) ?? []) {
      const set = index.sets[index.cards[ci].si];
      const t = totalsMatch(set.official, n.total);
      if (t === 'exact') bump(ci, 58 * strength + Math.min(8, 3 * (n.votes - 1)), 'number');
      else if (t === 'near') bump(ci, 30 * strength, 'number');
      else if (hintedSets.has(set.idx)) bump(ci, 40 * strength, 'number');
    }
    // One misread digit in the number itself ("785/193" for "185/193"): weak clue.
    if (n.total && n.kind === 'slash' && /^\d+$/.test(n.num)) {
      for (const si of index.byOfficial.get(Number(n.total)) ?? []) {
        const set = index.sets[si];
        for (let ci = set.first; ci < set.first + set.count; ci++) {
          const c = index.cards[ci];
          if (c.num !== n.num && c.num.length === n.num.length && levenshtein(c.num, n.num, 1) === 1) bump(ci, 14 * strength, 'number');
        }
      }
    }
  }
  // Promo-style ids: "SWSH020", or set code + number ("SVP 027").
  for (const c of signals.codes) {
    for (const ci of index.byNum.get(c.joined) ?? []) bump(ci, 55, 'number');
    for (const si of index.byAbbr.get(c.code) ?? []) {
      for (const ci of index.byNum.get(c.num) ?? []) if (index.cards[ci].si === si) bump(ci, 52, 'number');
    }
  }
  for (const [ci] of out) if (hintedSets.has(index.cards[ci].si)) bump(ci, 10, 'set');

  // Names: verify the number candidates, and add name-only candidates.
  for (const [ci] of out) {
    const ns = nameSupport(index.cards[ci], signals);
    if (ns > 0) bump(ci, 42 * ns, 'name');
  }
  const nameHits = findNames(index, signals);
  const ranked = [...nameHits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  for (const [key, score] of ranked) {
    for (const ci of index.names.get(key) ?? []) {
      const card = index.cards[ci];
      bump(ci, 42 * score * (card.key === key ? 1 : 0.96), 'name');
      if (hintedSets.has(card.si)) bump(ci, 10, 'set');
    }
  }

  // HP breaks ties between cards that share a name.
  const strongHp = signals.hp.filter((h) => h.strong).map((h) => h.value);
  const anyHp = signals.hp.map((h) => h.value);
  for (const [ci, e] of out) {
    const card = index.cards[ci];
    if (!card.hp) continue;
    if (strongHp.includes(card.hp)) bump(ci, 12, 'hp');
    else if (anyHp.includes(card.hp)) bump(ci, 5, 'hp');
    else if (strongHp.length && e.why.name) e.score -= 5;
  }
  return out;
}

// ---------------------------------------------------------------------------------
// Fusion

export const THRESHOLDS = {
  visualSimHigh: 0.7, // a picture this similar is trusted when it leads by visualMargin...
  visualMargin: 0.06,
  visualSim: 0.6, // ...a so-so match must lead the best different-looking card by visualMarginWide
  visualMarginWide: 0.1,
  twinGap: 0.045, // printings that look the same score within this of each other
  accept: 78, // combined score needed to accept without asking
  acceptMargin: 14,
  offer: 30, // minimum score for a card to be offered in "Which one is yours?"
};

function visualPoints(sim) {
  return 80 * Math.max(0, Math.min(1, (sim - 0.38) / 0.42));
}

/**
 * @param index   from buildIndex()
 * @param visual  [{id, sim}] best-first from the picture matcher (may be empty)
 * @param signals from parseOcr() (may be null when OCR has not run)
 * @returns {{status:'match'|'pick'|'none', best?:object, candidates:object[], confidence:number, needsText:boolean, reason:string}}
 */
export function decide(index, visual = [], signals = null) {
  const vis = visual
    .map((v) => ({ ci: index.byId.get(v.id), sim: v.sim }))
    .filter((v) => v.ci !== undefined);
  const result = (status, list, confidence, reason, needsText = false) => ({
    status,
    best: status === 'match' ? list[0] : undefined,
    candidates: list.slice(0, 8),
    confidence,
    needsText,
    reason,
  });
  const view = (ci, score, why) => ({ card: index.cards[ci], set: index.sets[index.cards[ci].si], score, why });

  // --- Picture evidence on its own
  let strongVisual = false;
  let twins = [];
  if (vis.length) {
    const top = vis[0];
    const topCard = index.cards[top.ci];
    const other = vis.find((v) => index.cards[v.ci].core !== topCard.core);
    const margin = top.sim - (other ? other.sim : 0);
    // Very similar picture: a small lead is enough. So-so picture: it must lead clearly.
    strongVisual = (top.sim >= THRESHOLDS.visualSimHigh && margin >= THRESHOLDS.visualMargin)
      || (top.sim >= THRESHOLDS.visualSim && margin >= THRESHOLDS.visualMarginWide);
    if (strongVisual) twins = vis.filter((v) => index.cards[v.ci].core === topCard.core && v.sim >= top.sim - THRESHOLDS.twinGap);
    if (strongVisual && twins.length === 1) {
      // If the text clearly says something else, do not trust the picture blindly.
      if (signals) {
        const text = textEvidence(index, signals);
        const rival = [...text.entries()].sort((a, b) => b[1].score - a[1].score)[0];
        if (rival && rival[0] !== top.ci && rival[1].score >= 90 && rival[1].why.number && rival[1].why.name && top.sim < 0.72) {
          return result('pick', [view(rival[0], rival[1].score, rival[1].why), view(top.ci, visualPoints(top.sim), { picture: top.sim })], 0.5, 'picture and text disagree');
        }
      }
      return result('match', [view(top.ci, 100, { picture: top.sim, margin })], Math.min(0.99, 0.8 + margin), 'picture match');
    }
  }

  // --- Same artwork printed in several sets: the collector number decides.
  if (strongVisual && twins.length > 1) {
    if (!signals) return result('pick', twins.map((t) => view(t.ci, visualPoints(t.sim), { picture: t.sim })), 0.5, 'same picture in several sets', true);
    const text = textEvidence(index, signals);
    const scored = twins
      .map((t) => {
        const e = text.get(t.ci);
        const numberPts = e?.why.number ?? 0;
        const setPts = e?.why.set ?? 0;
        return { t, pts: numberPts + setPts, why: { picture: t.sim, ...(e?.why ?? {}) } };
      })
      .sort((a, b) => b.pts - a.pts || b.t.sim - a.t.sim || recency(index, index.cards[b.t.ci]) - recency(index, index.cards[a.t.ci]));
    const list = scored.map((s) => view(s.t.ci, visualPoints(s.t.sim) + s.pts, s.why));
    if (scored[0].pts >= 28 && scored[0].pts - (scored[1]?.pts ?? 0) >= 12) return result('match', list, 0.9, 'picture + number');
    return result('pick', list, 0.5, 'same picture in several sets');
  }

  // --- Picture is unsure: we need the printed text.
  if (!signals) {
    const list = vis.slice(0, 8).map((v) => view(v.ci, visualPoints(v.sim), { picture: v.sim }));
    return result(list.length ? 'pick' : 'none', list, 0.2, 'picture unsure', true);
  }
  const text = textEvidence(index, signals);
  const totals = new Map();
  for (const [ci, e] of text) totals.set(ci, { score: e.score, why: { ...e.why } });
  vis.slice(0, 30).forEach((v, rank) => {
    const pts = visualPoints(v.sim) * (rank === 0 ? 1 : 0.92);
    const e = totals.get(v.ci);
    if (e) {
      e.score += pts;
      e.why.picture = v.sim;
    } else if (rank < 10) totals.set(v.ci, { score: pts, why: { picture: v.sim } });
  });
  const ranked = [...totals.entries()]
    .map(([ci, e]) => ({ ci, ...e, score: e.score + 2 * recency(index, index.cards[ci]) }))
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return result('none', [], 0, 'nothing readable');
  const list = ranked.filter((r) => r.score >= THRESHOLDS.offer).map((r) => view(r.ci, r.score, r.why));
  if (!list.length) return result('none', [], 0, 'nothing convincing');
  const top = ranked[0];
  const second = ranked[1];
  const kinds = ['number', 'name', 'picture'].filter((k) => top.why[k] && (k !== 'picture' || top.why.picture >= 0.5)).length;
  const margin = top.score - (second ? second.score : 0);
  if (top.score >= THRESHOLDS.accept && margin >= THRESHOLDS.acceptMargin && kinds >= 2) {
    return result('match', list, Math.min(0.95, 0.6 + margin / 100), 'text + picture agree');
  }
  // A full, unambiguous collector number + name is enough even without the picture.
  if (top.why.number >= 50 && top.why.name >= 25 && margin >= THRESHOLDS.acceptMargin) return result('match', list, 0.8, 'number + name');
  return result('pick', list, 0.4, 'several possibilities');
}

// ---------------------------------------------------------------------------------
// Typed search ("charizard 125", "pikachu promo")

export function searchCards(index, query, limit = 30) {
  // "4/102" = card number / cards in the set, exactly as printed on the card.
  let wantTotal = null;
  const raw = String(query ?? '').replace(/([A-Za-z]*\d+)\s*\/\s*[A-Za-z]*(\d+)/, (m, n, t) => {
    wantTotal = Number(t);
    return ` ${n} `;
  });
  const q = fold(raw);
  if (q.length < 2 && wantTotal == null) return [];
  const words = q.split(' ').filter(Boolean);
  const isNumber = (w) => /^[a-z]{0,4}\d{1,3}$/.test(w) && /\d/.test(w);
  const numbers = words.filter(isNumber).map((w) => numKey(w));
  const textWords = words.filter((w) => !isNumber(w));
  const text = canon(textWords.join(''));
  const out = [];
  for (const card of index.cards) {
    const set = index.sets[card.si];
    if (wantTotal != null && set.official !== wantTotal) continue;
    let score = 0;
    if (text) {
      const pos = card.key.indexOf(text);
      if (card.key === text) score = 100;
      else if (pos === 0) score = 80 - Math.min(20, card.key.length - text.length);
      else if (pos > 0) score = 55;
      else if (text.length >= 5 && Math.abs(card.key.length - text.length) <= 2 && levenshtein(card.key, text, 2) <= 2) score = 45;
      else {
        // "pikachu 151", "charizard base set": some words may name the set instead
        const setKey = canon(set.name);
        const rest = textWords.filter((w) => !card.key.includes(canon(w)));
        if (rest.length && rest.length < textWords.length && rest.every((w) => setKey.includes(canon(w)))) score = setKey === canon(rest.join('')) ? 72 : 60;
        else continue;
      }
    }
    if (numbers.length) {
      if (numbers.includes(card.num)) score += 40;
      else if (text && numbers.some((n) => canon(set.name).includes(n))) score += 8; // the number was the set's name ("151")
      else if (text) score -= 25;
      else continue;
    }
    if (wantTotal != null) score += 30;
    if (score <= 0) continue;
    out.push({ card, set, score: score + 6 * recency(index, card) });
  }
  out.sort((a, b) => b.score - a.score || (a.set.date < b.set.date ? 1 : -1));
  return out.slice(0, limit);
}
