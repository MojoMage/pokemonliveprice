// PriceDex UI: wires the camera, the scan pipeline, live prices and the deck together.
import { createRecognizer } from './recognizer.js';
import { createCamera, fileToCanvas } from './camera.js';
import { createDeck, entrySell, deckAsText } from './core/deck.js';
import { estimateSell, formatMoney, SELL_RULES, ageLabel, pricesDisagree } from './core/price.js';
import { fetchPokemonCard, pokemonFromIndex, searchMagic, magicByTitle, searchYugioh, fetchOtherById } from './api.js';
import { readRegion } from './ocr.js';
import { fold, levenshtein } from './core/text.js';
import { cardImage } from './core/match.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const video = $('video');
const still = $('still');
const guide = $('guide');

// ---------- small helpers ----------
const storage = (() => {
  try {
    localStorage.setItem('pricedex.test', '1');
    localStorage.removeItem('pricedex.test');
    return localStorage;
  } catch {
    return null; // private browsing: everything still works, just not saved
  }
})();
const SETTINGS_KEY = 'pricedex.settings.v1';
const settings = { auto: true, sound: true, game: 'pokemon', ...(JSON.parse(storage?.getItem(SETTINGS_KEY) ?? '{}')) };
const saveSettings = () => storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const deck = createDeck(storage);
const camera = createCamera(video);
const priced = new Map(); // `${game}|${id}` -> card with prices (this visit only)
const state = {
  screen: 'scan',
  busy: false,
  sheet: null,
  last: null, // what the tag over the camera is showing
  cardCtx: null, // what the detail sheet is showing
  photoMode: false,
  lastAccept: { id: null, sig: null, at: 0 },
  lastTry: 0,
  prevSig: null,
  steady: 0,
  scans: 0,
};

let rec = null;
const recReady = createRecognizer((status, info) => {
  if (status === 'ready') {
    $('start-status').textContent = `Ready. Tagg knows ${rec ? rec.index.cards.length.toLocaleString() : 'over 21,000'} cards.`;
    console.info('[pricedex] picture matcher ready', info);
  } else if (status === 'no-visual') $('start-status').textContent = 'Ready (reading card text only).';
}).then((r) => {
  rec = r;
  if ($('start-status').textContent.startsWith('Getting')) $('start-status').textContent = `Almost ready… learning ${r.index.cards.length.toLocaleString()} cards`;
  r.visualReady.then((ok) => {
    $('start-status').textContent = ok ? `Ready. Tagg knows ${r.index.cards.length.toLocaleString()} cards.` : 'Ready (reading card text only).';
    setTimeout(() => r.warmUp(), 1500); // load the text reader in the background
  });
  return r;
}).catch((err) => {
  console.error('[pricedex] could not load the card list', err);
  $('start-status').textContent = 'Could not load the card list. Check your internet and reload.';
  return null;
});

// ---------- sound, buzz, sparkle ----------
let audio = null;
function beep(notes) {
  if (!settings.sound) return;
  try {
    audio = audio ?? new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    let t = audio.currentTime;
    for (const [freq, dur] of notes) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      t += dur * 0.8;
    }
  } catch { /* sound is a nicety */ }
}
const buzz = (pattern) => navigator.vibrate?.(pattern);
function sparkle(count = 26) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#ffd23f', '#ff5a4e', '#3d8bff', '#12a366', '#ffffff'];
  const box = $('burst');
  for (let i = 0; i < count; i++) {
    const p = document.createElement('i');
    const angle = Math.random() * Math.PI * 2;
    const dist = 120 + Math.random() * 220;
    p.style.background = colors[i % colors.length];
    p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(angle) * dist - 90}px`);
    p.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
    box.appendChild(p);
    setTimeout(() => p.remove(), 1100);
  }
}

let toastTimer = 0;
function toast(text, ms = 3200) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}
function setHint(text) {
  $('hint').textContent = text;
}
const idleHint = () => {
  if (state.photoMode) return 'Tap Scan to use the camera again';
  if (settings.game !== 'pokemon') return 'Fit the card in the frame, tap Scan';
  return settings.auto ? 'Fit your card inside the frame' : 'Fit the card in the frame, tap Scan';
};

// ---------- navigation & sheets ----------
function go(screen) {
  state.screen = screen;
  app.dataset.screen = screen;
  for (const name of ['scan', 'deck', 'search']) $(`screen-${name}`).hidden = name !== screen;
  for (const tab of document.querySelectorAll('.tab')) tab.classList.toggle('is-on', tab.dataset.go === screen);
  if (screen === 'deck') renderDeck();
  if (screen === 'search') setTimeout(() => $('q').focus(), 50);
}
function openSheet(id) {
  closeSheet();
  state.sheet = id;
  $('scrim').hidden = false;
  const el = $(id);
  el.hidden = false;
  el.scrollTop = 0;
  (el.querySelector('.sheet-actions .btn') ?? el.querySelector('button'))?.focus({ preventScroll: true });
}
function closeSheet() {
  if (!state.sheet) return;
  $(state.sheet).hidden = true;
  $('scrim').hidden = true;
  state.sheet = null;
  state.cardCtx = null;
}

// ---------- deck entries ----------
const keyOf = (c) => `${c.game}|${c.id}`;
function variantOf(card, key) {
  const list = card.pricing?.variants ?? [];
  return list.find((v) => v.key === key) ?? list[0] ?? null;
}
function entryFrom(card, variantKey, condition = 'nm') {
  const v = variantOf(card, variantKey);
  return {
    game: card.game,
    id: card.id,
    name: card.name,
    setName: card.setName,
    number: card.number,
    image: card.image,
    variantKey: v?.key ?? null,
    variantLabel: v?.label ?? '',
    shiny: !!v?.shiny,
    condition,
    market: v?.market ?? null,
    pricedAt: v ? Date.now() : null,
  };
}
const subtitle = (c) => [c.setName, c.number ? `#${c.number}` : ''].filter(Boolean).join(' ');

function renderTabs(bump = false) {
  const t = deck.totals();
  const badge = $('tab-count');
  badge.hidden = t.count === 0;
  badge.textContent = t.count;
  $('tab-total').textContent = t.count ? formatMoney(t.sell) : '';
  $('tab-deck').setAttribute('aria-label', `My deck, ${plural(t.count, 'card')}, sell value about ${formatMoney(t.sell)}`);
  if (bump) {
    badge.classList.remove('bump');
    void badge.offsetWidth;
    badge.classList.add('bump');
  }
}
deck.onChange(() => {
  renderTabs();
  if (state.screen === 'deck') renderDeck();
});

function thumbHtml(src, cls = 'thumb') {
  return src ? `<span class="${cls}"><img src="${esc(src)}" alt="" loading="lazy" onerror="this.parentNode.classList.add('blank');this.remove()"></span>` : `<span class="${cls} blank"></span>`;
}

function renderDeck() {
  const t = deck.totals();
  $('total-sell').textContent = formatMoney(t.sell);
  $('total-market').textContent = formatMoney(t.market);
  $('total-count').textContent = plural(t.count, 'card');
  $('deck-empty').hidden = t.count > 0;
  $('btn-clear').hidden = t.count === 0;
  $('btn-refresh').disabled = t.count === 0;
  $('btn-share').disabled = t.count === 0;
  $('deck-note').hidden = t.count === 0;
  $('deck-list').innerHTML = deck.items.map((e) => {
    const s = entrySell(e);
    const extra = [e.variantLabel && e.variantLabel !== 'Normal' ? e.variantLabel : '', e.condition !== 'nm' ? SELL_RULES.condition[e.condition]?.label : ''].filter(Boolean).join(', ');
    return `<li class="row" data-uid="${esc(e.uid)}">
      <button type="button" class="row-open" data-open aria-label="Details for ${esc(e.name)}">
        ${thumbHtml(e.image)}
        <span class="row-text"><strong>${esc(e.name)}</strong><span>${esc(subtitle(e))}</span>${extra ? `<span>${esc(extra)}</span>` : ''}</span>
      </button>
      <div class="row-side">
        <span class="row-sell">${s.quick == null ? 'no price' : formatMoney(s.quick * e.qty)}</span>
        <span class="row-shop">${s.value == null ? '' : `shop ${formatMoney(s.value * e.qty)}`}</span>
        <span class="mini-stepper"><button type="button" data-step="-1" aria-label="One fewer ${esc(e.name)}">−</button><output>${e.qty}</output><button type="button" data-step="1" aria-label="One more ${esc(e.name)}">+</button></span>
      </div>
    </li>`;
  }).join('');
}

// ---------- the tag over the camera ----------
function renderLast() {
  const ctx = state.last;
  const box = $('last');
  $('last-empty').hidden = !!ctx;
  $('last-card').hidden = !ctx;
  box.classList.toggle('is-empty', !ctx);
  if (!ctx) return;
  const { card } = ctx;
  const entry = deck.items.find((e) => e.uid === ctx.uid);
  const img = $('last-img');
  img.parentNode.classList.toggle('blank', !card.image);
  img.hidden = !card.image;
  if (card.image && img.getAttribute('src') !== card.image) img.src = card.image;
  $('last-name').textContent = card.name;
  box.classList.toggle('is-loading', !!ctx.loading);
  const variants = card.pricing?.variants ?? [];
  if (ctx.loading) {
    $('last-sub').textContent = subtitle(card);
    $('last-sell').textContent = 'Checking today’s price…';
    $('last-shop').textContent = '';
  } else if (!entry) {
    $('last-sub').textContent = 'Taken back out of your deck';
    $('last-sell').textContent = '';
    $('last-shop').textContent = '';
  } else {
    const s = entrySell(entry);
    $('last-sub').textContent = `${subtitle(card)}. In your deck${entry.qty > 1 ? ` ×${entry.qty}` : ''}`;
    $('last-sell').textContent = s.quick == null ? 'No price' : formatMoney(s.quick);
    $('last-shop').textContent = s.value == null ? (ctx.error ? 'no internet?' : 'not sold online') : `shop price ${formatMoney(s.value)}`;
  }
  const chips = $('last-variants');
  chips.innerHTML = !ctx.loading && entry && variants.length > 1 && variants.length <= 4
    ? variants.map((v) => `<button type="button" class="chip${v.key === entry.variantKey ? ' is-on' : ''}" role="radio" aria-checked="${v.key === entry.variantKey}" data-variant="${esc(v.key)}">${esc(v.label)}<b>${formatMoney(estimateSell(v.market, { shiny: v.shiny }).quick)}</b></button>`).join('')
    : '';
  $('last-undo').hidden = !!ctx.loading || !entry;
  box.classList.remove('pop');
  if (ctx.loading) {
    void box.offsetWidth;
    box.classList.add('pop');
  }
}

function celebrate(sell) {
  app.classList.add('is-hit');
  setTimeout(() => app.classList.remove('is-hit'), 900);
  if (sell >= 50) {
    beep([[523, 0.12], [659, 0.12], [784, 0.12], [1047, 0.3]]);
    buzz([40, 60, 40, 60, 120]);
    sparkle(60);
    setHint('WOW. That one is a big hit!');
  } else if (sell >= 10) {
    beep([[659, 0.11], [784, 0.11], [988, 0.22]]);
    buzz([40, 50, 80]);
    sparkle(30);
    setHint('Nice pull! That card is worth real money.');
  } else {
    beep([[784, 0.09], [1047, 0.14]]);
    buzz(35);
    setHint(sell < 0.5 ? 'Got it. Not every card is a treasure!' : 'Got it! Scan your next card.');
  }
}

/** A card was recognised (or chosen): show it, fetch today's price, put it in the deck. */
async function acceptCard(card, loader) {
  state.scans++;
  const ticket = state.scans;
  state.last = { card, loading: true, uid: null };
  renderLast();
  let full = card;
  let error = false;
  if (loader) {
    try {
      full = await loader();
    } catch (err) {
      console.warn('[pricedex] price lookup failed', err);
      error = true;
    }
  }
  priced.set(keyOf(full), full);
  const entry = deck.add(entryFrom(full, full.pricing?.defaultKey));
  renderTabs(true);
  if (state.last && ticket === state.scans) {
    state.last = { card: full, loading: false, uid: entry.uid, error };
    renderLast();
    const s = entrySell(entry);
    if (error) {
      setHint('Added, but the price did not load. Check your internet.');
      beep([[440, 0.12]]);
    } else if (s.quick == null) {
      setHint('Added. Nobody is selling this one online right now.');
      beep([[660, 0.12]]);
    } else celebrate(s.quick);
  }
  return entry;
}

function acceptPokemon(view) {
  const base = pokemonFromIndex(view.card, view.set);
  return acceptCard(base, () => fetchPokemonCard(view.card, view.set));
}

// ---------- picker ("Which one is yours?") ----------
let pickHandler = null;
function openPicker(items, { title = 'Which one is yours?', sub = '', onPick, onNone }) {
  $('pick-title').textContent = title;
  $('pick-sub').textContent = sub;
  $('pick-list').innerHTML = items.map((it, i) => `<li><button type="button" class="pick" data-i="${i}">
      ${thumbHtml(it.image, 'card-pic')}
      <strong>${esc(it.name)}</strong>
      <span>${esc(it.setName)}</span>
      <span class="num">${it.number ? `#${esc(it.number)}` : ''}${it.note ? ` ${esc(it.note)}` : ''}</span>
    </button></li>`).join('');
  pickHandler = { items, onPick, onNone };
  openSheet('sheet-pick');
}
$('pick-list').addEventListener('click', (ev) => {
  const btn = ev.target.closest('.pick');
  if (!btn || !pickHandler) return;
  const { items, onPick } = pickHandler;
  closeSheet();
  onPick(items[Number(btn.dataset.i)]);
});
$('pick-none').addEventListener('click', () => {
  const h = pickHandler;
  closeSheet();
  if (h?.onNone) h.onNone();
  else go('search');
});

function pickFromDecision(decision) {
  const items = decision.candidates.map((c) => ({
    view: c,
    name: c.card.name,
    setName: c.set.name,
    number: c.set.official > 0 && /^\d+$/.test(c.card.lid) ? `${c.card.lid}/${c.set.official}` : c.card.lid,
    image: cardImage(c.card, 'low'),
  }));
  const sameArt = decision.reason === 'same picture in several sets';
  openPicker(items, {
    title: 'Which one is yours?',
    sub: sameArt ? 'This picture was printed in more than one set. The little number at the bottom of your card tells you which.' : 'Tagg was not sure. Tap the card that matches yours.',
    onPick: (it) => acceptPokemon(it.view),
    onNone: () => {
      $('q').value = decision.candidates[0]?.card.name ?? '';
      go('search');
      runSearch();
    },
  });
}

// ---------- scanning ----------
function frameSignature() {
  // Tiny grey snapshot of the guide area: used to notice "the picture is steady" and "a new card arrived".
  if (!camera.isOn()) return null;
  const r = camera.toVideoRect(guide);
  const c = frameSignature.canvas ?? (frameSignature.canvas = Object.assign(document.createElement('canvas'), { width: 24, height: 32 }));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, 24, 32);
  const d = ctx.getImageData(0, 0, 24, 32).data;
  const sig = new Float32Array(24 * 32);
  let mean = 0;
  for (let i = 0; i < sig.length; i++) {
    sig[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    mean += sig[i];
  }
  mean /= sig.length;
  let dev = 0;
  for (let i = 0; i < sig.length; i++) dev += Math.abs(sig[i] - mean);
  sig.mean = mean;
  sig.contrast = dev / sig.length;
  return sig;
}
function sigDiff(a, b) {
  if (!a || !b) return 255;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}

const frameCanvas = document.createElement('canvas');

async function scan({ manual = true, source = null } = {}) {
  if (state.busy) return null;
  if (!rec) {
    if (manual) toast('One moment, Tagg is still getting ready.');
    await recReady;
    if (!rec) return null;
  }
  if (settings.game !== 'pokemon') return scanOther(source);
  let canvas = source;
  let guideRect = null;
  if (!canvas) {
    if (!camera.isOn()) {
      if (manual) startCamera();
      return null;
    }
    canvas = camera.grab(frameCanvas);
    guideRect = camera.toVideoRect(guide);
  }
  state.busy = true;
  app.classList.add('is-busy');
  state.lastTry = Date.now();
  const sigAtScan = source ? null : frameSignature();
  if (manual) setHint('Looking…');
  let res = null;
  try {
    const onStage = (s) => manual && setHint(s === 'reading' ? 'Reading the card…' : 'Looking…');
    res = await rec.recognize(canvas, { guide: guideRect, mode: guideRect ? 'framed' : 'loose', quick: !manual, onStage });
    if (manual && guideRect && res.decision.status === 'none') {
      // Maybe the card was not lined up: look again over a wider area.
      res = await rec.recognize(canvas, { guide: guideRect, mode: 'wide', onStage });
    }
    window.__pricedex.lastScan = res;
    const d = res.decision;
    if (d.status === 'match') {
      // Auto-scan never adds the same card twice in a row: the card is probably just
      // still lying there. A second copy takes a deliberate tap on Scan.
      const sameAsLast = d.best.card.id === state.lastAccept.id;
      if (manual || !sameAsLast) {
        state.lastAccept = { id: d.best.card.id, sig: sigAtScan, at: Date.now() };
        acceptPokemon(d.best); // price loads in the background; scanning can continue
      } else {
        state.lastAccept.sig = sigAtScan;
        if (Date.now() - state.lastAccept.at > 2500) setHint('Same card again. Tap Scan to add another copy.');
      }
    } else if (d.status === 'pick' && (manual || d.reason === 'same picture in several sets')) {
      const first = d.candidates[0];
      const again = !manual && first && first.card.core === state.lastAccept.core && sigDiff(sigAtScan, state.lastAccept.sig) <= 16;
      if (!again) {
        state.lastAccept = { id: null, core: first?.card.core, sig: sigAtScan, at: Date.now() };
        beep([[660, 0.1]]);
        pickFromDecision(d);
      }
    } else if (manual) {
      beep([[330, 0.14], [262, 0.2]]);
      setHint('Hmm, Tagg could not tell which card that is');
      toast('Try again with the card flat, filling the frame, and no glare. Or tap Find and type its name.', 5200);
    }
  } catch (err) {
    console.error('[pricedex] scan failed', err);
    if (manual) toast('Something went wrong with that scan. Try again.');
  } finally {
    state.busy = false;
    app.classList.remove('is-busy');
    if (manual && $('hint').textContent.startsWith('Looking')) setHint(idleHint());
  }
  return res;
}

// Magic / Yu-Gi-Oh!: read the title printed at the top of the card, then look it up.
async function scanOther(source) {
  let canvas = source;
  if (!canvas) {
    if (!camera.isOn()) return startCamera();
    const frame = camera.grab(frameCanvas);
    const r = camera.toVideoRect(guide);
    canvas = document.createElement('canvas');
    canvas.width = Math.round(r.w);
    canvas.height = Math.round(r.h);
    canvas.getContext('2d').drawImage(frame, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  }
  state.busy = true;
  app.classList.add('is-busy');
  setHint('Reading the card name…');
  try {
    const titleBox = { x: 0.04, y: 0.025, w: 0.8, h: 0.1 };
    const reads = [];
    for (const [mode, psm] of [['maxc', '7'], ['gray', '7'], ['adapt', '6']]) {
      const text = (await readRegion(canvas, titleBox, mode, psm)).split('\n').map((l) => l.replace(/[^A-Za-z0-9',.\- ]/g, ' ').replace(/\s+/g, ' ').trim()).filter((l) => l.length >= 3);
      reads.push(...text);
      if (!text.length) continue;
      const title = text.sort((a, b) => b.length - a.length)[0];
      const found = settings.game === 'mtg' ? await magicByTitle(title) : await searchYugioh(title);
      if (found.length) {
        const want = fold(title);
        found.sort((a, b) => levenshtein(fold(a.name), want) - levenshtein(fold(b.name), want));
        const sameName = found.filter((c) => c.name === found[0].name);
        if (sameName.length === 1) acceptCard(sameName[0]);
        else {
          beep([[660, 0.1]]);
          openPicker(sameName.slice(0, 12), { sub: 'This card was printed in more than one set. Tap yours.', onPick: (c) => acceptCard(c) });
        }
        return;
      }
    }
    beep([[330, 0.14], [262, 0.2]]);
    setHint('Could not read the name on that card');
    toast(reads.length ? `Tagg read “${reads[0]}” but found no card with that name. Tap Find to type it.` : 'Hold the card flat and close so its name is easy to read, or tap Find to type it.', 5200);
  } catch (err) {
    console.error('[pricedex] scan failed', err);
    toast('Could not look that card up. Check your internet and try again.');
  } finally {
    state.busy = false;
    app.classList.remove('is-busy');
  }
}

async function startCamera() {
  const btn = $('btn-start');
  btn.disabled = true;
  try {
    await camera.start();
    $('start').hidden = true;
    exitPhotoMode();
    $('btn-torch').hidden = !camera.hasTorch();
    setHint(idleHint());
    navigator.wakeLock?.request?.('screen').catch(() => {});
    recReady.then(() => {});
  } catch (err) {
    console.warn('[pricedex] camera unavailable', err);
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    $('start-status').textContent = denied
      ? 'The camera is blocked. Allow it in your browser settings, or use a photo instead.'
      : 'No camera found here. Use a photo of your card, or type its name.';
  } finally {
    btn.disabled = false;
  }
}

function enterPhotoMode(canvas) {
  state.photoMode = true;
  still.width = canvas.width;
  still.height = canvas.height;
  still.getContext('2d').drawImage(canvas, 0, 0);
  still.hidden = false;
  guide.style.visibility = 'hidden';
  $('start').hidden = true;
}
function exitPhotoMode() {
  state.photoMode = false;
  still.hidden = true;
  guide.style.visibility = '';
}

async function onPhoto(file) {
  if (!file) return;
  try {
    const canvas = await fileToCanvas(file);
    enterPhotoMode(canvas);
    go('scan');
    setHint('Looking at your photo…');
    await scan({ manual: true, source: canvas });
  } catch (err) {
    toast(err?.message ?? 'Could not open that photo.');
  }
}

// Auto-scan: when the picture holds steady on something new, try to recognise it.
setInterval(() => {
  if (!settings.auto || settings.game !== 'pokemon' || state.screen !== 'scan' || state.sheet || state.busy || state.photoMode || document.hidden || !camera.isOn() || !rec) return;
  const sig = frameSignature();
  if (!sig) return;
  const moved = sigDiff(sig, state.prevSig);
  state.prevSig = sig;
  state.steady = moved < 7 ? state.steady + 1 : 0;
  if (state.steady < 2) return;
  if (sig.contrast < 9) return; // blank table, lens covered
  if (sig.mean < 38) {
    if (camera.hasTorch()) setHint('It is dark. Tap Light.');
    return;
  }
  const sinceTry = Date.now() - state.lastTry;
  const newScene = sigDiff(sig, state.lastAccept.sig) > 16;
  if ((newScene && sinceTry > 900) || sinceTry > 4000) scan({ manual: false });
}, 400);

// ---------- card detail sheet ----------
function renderCardSheet() {
  const ctx = state.cardCtx;
  if (!ctx) return;
  const { card } = ctx;
  const entry = ctx.uid ? deck.items.find((e) => e.uid === ctx.uid) : null;
  const variantKey = entry?.variantKey ?? ctx.variantKey ?? card.pricing?.defaultKey;
  const condition = entry?.condition ?? ctx.condition ?? 'nm';
  const v = variantOf(card, variantKey);
  const market = v?.market ?? entry?.market ?? null;
  const s = estimateSell(market, { condition, shiny: v?.shiny ?? entry?.shiny });

  const pic = $('card-img');
  const big = card.imageLarge ?? card.image;
  pic.parentNode.classList.toggle('blank', !big);
  pic.hidden = !big;
  if (big) pic.src = big;
  pic.alt = big ? `${card.name} card` : '';
  $('card-name').textContent = card.name;
  $('card-set').textContent = subtitle(card);
  $('card-extra').textContent = [card.rarity, card.game === 'mtg' ? 'Magic: The Gathering' : card.game === 'ygo' ? 'Yu-Gi-Oh!' : ''].filter(Boolean).join(', ');

  $('card-sell').textContent = ctx.loading ? '…' : s.quick == null ? 'No price' : formatMoney(s.quick);
  $('card-market').textContent = ctx.loading ? '…' : s.value == null ? '—' : formatMoney(s.value);
  const age = card.pricing?.updated ? ageLabel(card.pricing.updated) : card.pricing?.updatedNote ?? '';
  $('card-updated').textContent = age ? `(${age})` : '';
  $('price-tag').classList.toggle('is-hit', (s.quick ?? 0) >= 10);
  $('card-why').textContent = ctx.loading ? 'Checking today’s price…'
    : s.quick == null ? (ctx.error ? 'The price did not load. Check your internet and open this card again.' : 'No shop is listing this card online right now, so there is no price to show.')
    : s.kind === 'bulk' ? 'Shops call cards under $2 “bulk” and pay only pennies each. This one is nicer to keep or trade with a friend.'
    : `A card shop would pay about ${Math.round(s.rate * 100)}% of the shop price in cash, or about ${formatMoney(s.credit)} in store credit.`;
  const europe = v?.shiny ? card.pricing?.cardmarket?.usdHolo ?? card.pricing?.cardmarket?.usd : card.pricing?.cardmarket?.usd;
  if (!ctx.loading && v?.source === 'TCGplayer' && pricesDisagree(v.market, europe)) {
    $('card-why').textContent += ` Heads up: shops disagree a lot about this card (about ${formatMoney(europe)} in Europe). Old cards come in look-alike versions with very different prices, so double-check before you sell.`;
  }

  const variants = card.pricing?.variants ?? [];
  $('field-variant').hidden = variants.length < 2;
  $('card-variants').innerHTML = variants.map((x) => `<button type="button" class="chip${x.key === v?.key ? ' is-on' : ''}" role="radio" aria-checked="${x.key === v?.key}" data-variant="${esc(x.key)}">${esc(x.label)}<b>${formatMoney(x.market)}</b></button>`).join('');
  $('card-conditions').innerHTML = Object.entries(SELL_RULES.condition).map(([k, c]) => `<button type="button" class="chip${k === condition ? ' is-on' : ''}" role="radio" aria-checked="${k === condition}" data-condition="${k}">${esc(c.label)}</button>`).join('');
  $('field-qty').hidden = !entry;
  if (entry) $('qty').textContent = entry.qty;

  const rows = [];
  const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
  if (v) rows.push([`${esc(v.source)} market price<small>${esc(v.label)}${age ? `, checked ${esc(age)}` : ''}. ${link(card.links.tcgplayer, 'See it on TCGplayer')}</small>`, formatMoney(v.market)]);
  if (v?.low != null) rows.push(['Cheapest listing<small>lowest price someone is asking</small>', formatMoney(v.low)]);
  if (card.pricing?.ebay) rows.push([`eBay price<small>${link(card.links.ebaySold, 'See sold listings on eBay')}</small>`, formatMoney(card.pricing.ebay)]);
  if (s.ebay) rows.push([`Selling it on eBay yourself<small>estimate after eBay’s ${formatMoney(s.ebay.fee)} fee and ${formatMoney(s.ebay.shipping)} postage. ${link(card.links.ebaySold, 'Check real sold prices')}</small>`, s.ebay.net > 0 ? formatMoney(s.ebay.net) : 'not worth it']);
  const cm = card.pricing?.cardmarket;
  if (cm?.eur != null) rows.push([`Cardmarket (Europe)<small>${cm.usd != null ? `about ${formatMoney(cm.usd)}` : 'trend price'}. ${link(card.links.cardmarket, 'See it on Cardmarket')}</small>`, formatMoney(cm.eur, { currency: '€' })]);
  rows.push([`Double-check<small>${link(card.links.priceCharting, 'Look it up on PriceCharting')}</small>`, '']);
  if (s.credit != null && s.kind !== 'bulk') rows.push(['Card shop, store credit<small>estimate</small>', formatMoney(s.credit)]);
  $('card-sources').innerHTML = rows.map(([dt, dd]) => `<dt>${dt}</dt><dd>${dd}</dd>`).join('');

  $('card-primary').textContent = entry ? (state.screen === 'scan' ? 'Scan next card' : 'Done') : 'Add to my deck';
  $('card-primary').disabled = !!ctx.loading;
  $('card-remove').hidden = !entry;
  $('card-wrong').hidden = !(entry && ctx.fromScan && card.game === 'pokemon');
}

async function openCard(ctx) {
  state.cardCtx = null;
  openSheet('sheet-card');
  state.cardCtx = ctx;
  renderCardSheet();
  // Deck rows remember the price they were added at; fetch the rest (versions, sources) when opened.
  if (!ctx.card.pricing && ctx.reload) {
    ctx.loading = true;
    renderCardSheet();
    try {
      ctx.card = await ctx.reload();
      priced.set(keyOf(ctx.card), ctx.card);
    } catch {
      ctx.error = true;
    }
    ctx.loading = false;
    if (state.cardCtx === ctx) renderCardSheet();
  }
}

function reloaderFor(entry) {
  if (entry.game === 'pokemon') {
    const ci = rec?.index.byId.get(entry.id);
    if (ci === undefined) return null;
    const card = rec.index.cards[ci];
    return () => fetchPokemonCard(card, rec.index.sets[card.si]);
  }
  return () => fetchOtherById(entry.game, entry.id);
}
function stubFromEntry(e) {
  return { game: e.game, id: e.id, name: e.name, setName: e.setName, number: e.number, rarity: '', image: e.image, imageLarge: e.image?.replace('/low.webp', '/high.webp').replace(/(images\.pokemontcg\.io\/.+?)\.png$/, '$1_hires.png') ?? null, pricing: null, links: {} };
}

function applyToCard(patch) {
  const ctx = state.cardCtx;
  if (!ctx) return;
  if (ctx.uid) {
    const entry = deck.items.find((e) => e.uid === ctx.uid);
    if (!entry) return;
    const next = { ...patch };
    if (patch.variantKey) {
      const v = variantOf(ctx.card, patch.variantKey);
      Object.assign(next, { variantLabel: v.label, market: v.market, shiny: v.shiny, pricedAt: Date.now() });
    }
    const updated = deck.update(ctx.uid, next);
    if (updated) ctx.uid = updated.uid;
    if (state.last?.uid === entry.uid && updated) state.last.uid = updated.uid;
  } else Object.assign(ctx, patch);
  renderCardSheet();
  renderLast();
}

// ---------- search ----------
let searchTimer = 0;
let searchTicket = 0;
function resultHtml(items) {
  return items.map((it, i) => `<li><button type="button" class="result" data-i="${i}">
      ${thumbHtml(it.image)}
      <span class="row-text"><strong>${esc(it.name)}</strong><span>${esc(subtitle(it))}</span></span>
      <span class="price">${it.price != null ? formatMoney(it.price) : ''}</span>
    </button></li>`).join('');
}
let searchItems = [];
async function runSearch() {
  const q = $('q').value.trim();
  const ticket = ++searchTicket;
  const status = $('search-status');
  if (q.length < 2) {
    searchItems = [];
    $('results').innerHTML = '';
    status.textContent = settings.game === 'pokemon' ? 'Type a name. Add the little number from the bottom of the card to find the exact one.' : 'Type the card’s name.';
    return;
  }
  try {
    if (settings.game === 'pokemon') {
      const r = await recReady;
      if (!r || ticket !== searchTicket) return;
      searchItems = r.search(q, 40).map((x) => ({ ...pokemonFromIndex(x.card, x.set), view: x }));
    } else {
      status.textContent = 'Searching…';
      const found = settings.game === 'mtg' ? await searchMagic(q) : await searchYugioh(q);
      if (ticket !== searchTicket) return;
      searchItems = found.map((c) => ({ ...c, price: c.pricing?.variants[0]?.market ?? null }));
    }
    $('results').innerHTML = resultHtml(searchItems);
    status.textContent = searchItems.length ? `${plural(searchItems.length, 'card')} found. Tap one to see its price.` : `No card called “${q}”. Check the spelling, or try just the first few letters.`;
  } catch (err) {
    console.warn('[pricedex] search failed', err);
    status.textContent = 'The search did not work. Check your internet and try again.';
  }
}
$('q').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, settings.game === 'pokemon' ? 120 : 450);
});
$('results').addEventListener('click', (ev) => {
  const btn = ev.target.closest('.result');
  if (!btn) return;
  const it = searchItems[Number(btn.dataset.i)];
  if (it.game === 'pokemon') openCard({ card: it, reload: () => fetchPokemonCard(it.view.card, it.view.set) });
  else openCard({ card: it });
});

// ---------- events ----------
document.querySelectorAll('[data-go]').forEach((el) => el.addEventListener('click', () => go(el.dataset.go)));
document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeSheet));
$('scrim').addEventListener('click', closeSheet);
document.addEventListener('keydown', (ev) => ev.key === 'Escape' && closeSheet());

$('btn-start').addEventListener('click', () => {
  beep([[880, 0.06]]);
  startCamera();
});
$('btn-type').addEventListener('click', () => go('search'));
$('btn-scan').addEventListener('click', () => {
  if (state.photoMode) {
    exitPhotoMode();
    if (!camera.isOn()) startCamera();
    setHint(idleHint());
    return;
  }
  scan({ manual: true });
});
for (const id of ['file', 'file2']) {
  $(id).addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    onPhoto(file);
  });
}
$('btn-auto').addEventListener('click', () => {
  settings.auto = !settings.auto;
  saveSettings();
  syncSettings();
  toast(settings.auto ? 'Auto-scan is on. Just hold a card in the frame.' : 'Auto-scan is off. Tap Scan for each card.');
});
$('btn-torch').addEventListener('click', async () => {
  const on = $('btn-torch').getAttribute('aria-pressed') !== 'true';
  if (await camera.setTorch(on)) $('btn-torch').setAttribute('aria-pressed', String(on));
});
$('btn-help').addEventListener('click', () => openSheet('sheet-help'));
$('opt-sound').addEventListener('change', (ev) => {
  settings.sound = ev.target.checked;
  saveSettings();
});
document.querySelectorAll('.game').forEach((btn) => btn.addEventListener('click', () => {
  settings.game = btn.dataset.game;
  saveSettings();
  syncSettings();
  $('q').value = '';
  runSearch();
}));

function syncSettings() {
  app.dataset.game = settings.game;
  document.querySelectorAll('.game').forEach((b) => {
    const on = b.dataset.game === settings.game;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-checked', String(on));
  });
  const autoOk = settings.game === 'pokemon';
  $('btn-auto').hidden = !autoOk;
  $('btn-auto').setAttribute('aria-pressed', String(settings.auto));
  $('auto-label').textContent = settings.auto ? 'Auto on' : 'Auto off';
  $('opt-sound').checked = settings.sound;
  $('q').placeholder = settings.game === 'pokemon' ? 'Card name, like “charizard 125”' : settings.game === 'mtg' ? 'Magic card name' : 'Yu-Gi-Oh! card name';
  if (!$('start').hidden) return;
  setHint(idleHint());
}

// tag over the camera
$('last-open').addEventListener('click', () => {
  const ctx = state.last;
  if (!ctx || ctx.loading) return;
  const entry = deck.items.find((e) => e.uid === ctx.uid);
  openCard({ card: ctx.card, uid: entry?.uid ?? null, fromScan: true });
});
$('last-undo').addEventListener('click', () => {
  const ctx = state.last;
  if (!ctx?.uid) return;
  deck.removeOne(ctx.uid);
  state.lastAccept = { id: null, sig: null, at: 0 };
  renderLast();
  toast('Taken back out of your deck.');
});
$('last-variants').addEventListener('click', (ev) => {
  const chip = ev.target.closest('[data-variant]');
  const ctx = state.last;
  if (!chip || !ctx?.uid) return;
  const v = variantOf(ctx.card, chip.dataset.variant);
  const updated = deck.update(ctx.uid, { variantKey: v.key, variantLabel: v.label, market: v.market, shiny: v.shiny });
  if (updated) ctx.uid = updated.uid;
  renderLast();
});

// detail sheet
$('card-variants').addEventListener('click', (ev) => {
  const chip = ev.target.closest('[data-variant]');
  if (chip) applyToCard({ variantKey: chip.dataset.variant });
});
$('card-conditions').addEventListener('click', (ev) => {
  const chip = ev.target.closest('[data-condition]');
  if (chip) applyToCard({ condition: chip.dataset.condition });
});
$('qty-minus').addEventListener('click', () => {
  const entry = deck.items.find((e) => e.uid === state.cardCtx?.uid);
  if (entry && entry.qty > 1) applyToCard({ qty: entry.qty - 1 });
});
$('qty-plus').addEventListener('click', () => {
  const entry = deck.items.find((e) => e.uid === state.cardCtx?.uid);
  if (entry) applyToCard({ qty: entry.qty + 1 });
});
$('card-primary').addEventListener('click', () => {
  const ctx = state.cardCtx;
  if (!ctx) return;
  if (!ctx.uid) {
    const entry = deck.add(entryFrom(ctx.card, ctx.variantKey ?? ctx.card.pricing?.defaultKey, ctx.condition ?? 'nm'));
    priced.set(keyOf(ctx.card), ctx.card);
    renderTabs(true);
    beep([[784, 0.09], [1047, 0.14]]);
    toast(`${ctx.card.name} is in your deck.`);
    state.last = { card: ctx.card, loading: false, uid: entry.uid };
    renderLast();
  }
  closeSheet();
});
$('card-remove').addEventListener('click', () => {
  const ctx = state.cardCtx;
  if (!ctx?.uid) return;
  deck.remove(ctx.uid);
  closeSheet();
  renderLast();
  toast('Removed from your deck.');
});
$('card-wrong').addEventListener('click', () => {
  const ctx = state.cardCtx;
  const res = window.__pricedex.lastScan;
  if (ctx?.uid) deck.removeOne(ctx.uid);
  state.lastAccept = { id: null, sig: null, at: 0 };
  closeSheet();
  state.last = null;
  renderLast();
  const others = (res?.decision?.candidates ?? []).filter((c) => c.card.id !== ctx?.card.id);
  const lookalikes = (res?.visual ?? []).map((v) => rec.index.byId.get(v.id)).filter((ci) => ci !== undefined && rec.index.cards[ci].id !== ctx?.card.id)
    .map((ci) => ({ card: rec.index.cards[ci], set: rec.index.sets[rec.index.cards[ci].si] }));
  const pool = [...others, ...lookalikes].filter((c, i, a) => a.findIndex((x) => x.card.id === c.card.id) === i).slice(0, 8);
  if (pool.length) pickFromDecision({ candidates: pool, reason: 'wrong card' });
  else go('search');
});

// deck page
$('deck-list').addEventListener('click', (ev) => {
  const row = ev.target.closest('.row');
  if (!row) return;
  const entry = deck.items.find((e) => e.uid === row.dataset.uid);
  if (!entry) return;
  const step = ev.target.closest('[data-step]');
  if (step) {
    const qty = entry.qty + Number(step.dataset.step);
    if (qty < 1) {
      deck.remove(entry.uid);
      toast(`${entry.name} removed.`);
    } else deck.update(entry.uid, { qty });
    return;
  }
  if (ev.target.closest('[data-open]')) {
    const known = priced.get(keyOf(entry));
    openCard({ card: known ?? stubFromEntry(entry), uid: entry.uid, reload: known ? null : reloaderFor(entry) });
  }
});
$('btn-clear').addEventListener('click', () => openSheet('sheet-confirm'));
$('confirm-yes').addEventListener('click', () => {
  deck.clear();
  state.last = null;
  renderLast();
  closeSheet();
  toast('Your deck is empty.');
});
$('btn-share').addEventListener('click', async () => {
  const text = deckAsText(deck.items, formatMoney);
  try {
    if (navigator.share) await navigator.share({ title: 'My card deck', text });
    else {
      await navigator.clipboard.writeText(text);
      toast('Your list is copied. Paste it anywhere.');
    }
  } catch { /* sharing was cancelled */ }
});
$('btn-refresh').addEventListener('click', async () => {
  const btn = $('btn-refresh');
  btn.disabled = true;
  await recReady;
  const items = [...deck.items];
  let done = 0;
  let failed = 0;
  for (const e of items) {
    btn.textContent = `Updating ${++done}/${items.length}`;
    try {
      let card;
      if (e.game === 'pokemon') {
        const ci = rec?.index.byId.get(e.id);
        if (ci === undefined) continue;
        const c = rec.index.cards[ci];
        card = await fetchPokemonCard(c, rec.index.sets[c.si], { fresh: true });
      } else card = await fetchOtherById(e.game, e.id);
      priced.set(keyOf(card), card);
      const v = variantOf(card, e.variantKey);
      if (v) deck.update(e.uid, { market: v.market, pricedAt: Date.now() });
    } catch {
      failed++;
    }
    await sleep(120); // be gentle with the free price service
  }
  btn.textContent = 'Update prices';
  btn.disabled = false;
  toast(failed ? `Updated, but ${plural(failed, 'card')} did not load. Check your internet.` : 'All prices are fresh.');
});

document.addEventListener('visibilitychange', () => {
  // Phones cut the camera when the app goes to the background: bring it back.
  if (!document.hidden && $('start').hidden && !state.photoMode && (!camera.isOn() || video.paused)) startCamera();
});

// help sheet: show the real numbers the estimate uses
{
  const tiers = [...SELL_RULES.tiers].sort((a, b) => a.min - b.min);
  $('help-rates').innerHTML = [
    `<li><span>Cards under ${formatMoney(SELL_RULES.bulkUnder)} (“bulk”)</span><b>1¢ to 4¢ each</b></li>`,
    ...tiers.map((t, i) => `<li><span>Cards worth ${formatMoney(t.min)}${tiers[i + 1] ? ` to ${formatMoney(tiers[i + 1].min)}` : ' or more'}</span><b>about ${Math.round(t.cash * 100)}%</b></li>`),
  ].join('');
}

// ---------- hooks for tests and troubleshooting ----------
window.__pricedex = {
  ready: recReady.then((r) => (r ? r.visualReady.then(() => true) : false)),
  state,
  deck,
  settings,
  lastScan: null,
  go,
  get recognizer() {
    return rec;
  },
  /** Where the on-screen guide sits in camera pixels (null until the camera is on). */
  guideRect: () => (camera.isOn() ? { ...camera.toVideoRect(guide), videoWidth: video.videoWidth, videoHeight: video.videoHeight } : null),
  /** Scan a picture from a web address as if the kid had picked it as a photo. */
  async scanUrl(url, { accept = true } = {}) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error(`could not load ${url}`));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
    await recReady;
    let res;
    if (accept) {
      enterPhotoMode(canvas);
      res = await scan({ manual: true, source: canvas });
    } else res = await rec.recognize(canvas, { mode: 'loose' });
    const d = res?.decision;
    return {
      status: d?.status,
      reason: d?.reason,
      id: d?.best?.card.id ?? null,
      name: d?.best?.card.name ?? null,
      candidates: (d?.candidates ?? []).slice(0, 5).map((c) => `${c.card.id} ${c.card.name}`),
      visual: (res?.visual ?? []).slice(0, 3).map((v) => `${v.id} ${v.sim.toFixed(2)}`),
      timing: res?.timing,
    };
  },
};

syncSettings();
renderTabs();
renderLast();
if (deck.items.length) $('start-status').textContent = `Welcome back. ${plural(deck.totals().count, 'card')} in your deck.`;
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
