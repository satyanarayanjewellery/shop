// Progressive first paint.
//
// Gold and silver are fetched from independent hosts. Waiting for BOTH before the first frame
// doubled the cold-start wait whenever one feed was slow (a blocked tier-0 host, a throttled
// phone network). The board now paints the moment the rupee rate and at least one metal are
// held, rendering the missing metal as "₹--" and filling it in when its own quote lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// The paint path and the card renderer ship in app.js, not in the page's markup.
const appUrl = new URL('../app.js', import.meta.url);

async function loadHtml() {
  return readFile(appUrl, 'utf8');
}

async function loadPaintPath() {
  const html = await loadHtml();
  const start = html.indexOf('function livePaintState() {');
  const end = html.indexOf('async function syncLiveAPIs(', start);
  assert.ok(start >= 0 && end > start, 'paint path must exist between livePaintState and syncLiveAPIs');
  return html.slice(start, end);
}

function makeState({ gold = NaN, silver = NaN, fx = NaN } = {}) {
  return {
    live: { spotGold: gold, spotSilver: silver, usdInr: fx },
    prices: null,
    sessionOpen: null,
    openPrices: null,
    marketMode: 'INR',
    cityId: 'cuttack',
    history: []
  };
}

function computeCityPrices(cityId, gold, silver, fx) {
  return {
    cityId,
    spotGold: Number.isFinite(gold) ? gold : NaN,
    spotSilver: Number.isFinite(silver) ? silver : NaN,
    usdInr: Number.isFinite(fx) ? fx : NaN,
    gold999: Number.isFinite(gold) ? Math.round(gold * 1000) : NaN,
    silver999: Number.isFinite(silver) ? Math.round(silver * 1000) : NaN
  };
}

// Run the paint path against a fresh VM context; `state` is shared so a second call paints again.
function paint(state, { cached = null, calls = [] } = {}) {
  const context = vm.createContext({
    state,
    Number,
    NaN,
    Infinity,
    Math,
    isFinite,
    readCachedRates: () => cached,
    setSessionBaseline: (gold, silver, fx) => {
      state.sessionOpen = { spotGold: gold, spotSilver: silver, usdInr: fx };
      state.openPrices = computeCityPrices(state.cityId, gold, silver, fx);
    },
    computeCityPrices,
    renderAllViews: (flashDirs, animateReveal) => calls.push({ flashDirs, animateReveal })
  });
  vm.runInContext(paintSource, context);
  vm.runInContext('paintLiveSnapshot("gold")', context);
  return context;
}

let paintSource = '';
test('paint path slice is available to the VM harness', async () => {
  paintSource = await loadPaintPath();
  assert.ok(paintSource.includes('function livePaintState('));
  assert.ok(paintSource.includes('function paintLiveSnapshot('));
});

test('gold + rupee paint immediately; silver stays a placeholder until it lands', async () => {
  const state = makeState({ gold: 4101, fx: 83.5 });
  const calls = [];
  paint(state, { calls });
  assert.equal(calls.length, 1, 'one metal plus the rupee must be enough to paint');
  assert.equal(state.prices.spotGold, 4101);
  assert.ok(Number.isNaN(state.prices.spotSilver), 'the missing metal must render as NaN (₹--)');
  assert.equal(state.prices.usdInr, 83.5);
  assert.equal(state.sessionOpen, null, 'a half snapshot must not become the session baseline');
  assert.equal(calls[0].animateReveal, true, 'the first frame is the reveal');
  assert.equal(calls[0].flashDirs.gold, null);
  assert.equal(calls[0].flashDirs.silver, null);
});

test('silver fills the placeholder and establishes the baseline when it lands', async () => {
  const state = makeState({ gold: 4101, fx: 83.5 });
  const calls = [];
  paint(state, { calls });
  state.live.spotSilver = 48.11;
  paint(state, { calls });
  assert.equal(calls.length, 2, 'the second metal must repaint the board');
  assert.equal(state.prices.spotSilver, 48.11);
  assert.ok(state.sessionOpen, 'a complete snapshot must become the session baseline');
  assert.equal(state.openPrices.spotSilver, 48.11);
});

test('the rupee rate is mandatory — no paint without it', async () => {
  const state = makeState({ gold: 4101 });
  const calls = [];
  paint(state, { calls });
  assert.equal(calls.length, 0);
  assert.equal(state.prices, null);
});

test('no metal at all means nothing to price', async () => {
  const state = makeState({ fx: 83.5 });
  const calls = [];
  paint(state, { calls });
  assert.equal(calls.length, 0);
  assert.equal(state.prices, null);
});

test('a cached snapshot fills the missing half instead of leaving a placeholder', async () => {
  const state = makeState({ gold: 4101, fx: 83.5 });
  const calls = [];
  paint(state, { cached: { spotGold: 4101, spotSilver: 48.11, usdInr: 83.5 }, calls });
  assert.equal(calls.length, 1);
  assert.equal(state.prices.spotSilver, 48.11);
  assert.ok(state.sessionOpen, 'the cached half completes the baseline');
});

test('an unchanged snapshot does not repaint', async () => {
  const state = makeState({ gold: 4101, silver: 48.11, fx: 83.5 });
  const calls = [];
  paint(state, { calls });
  paint(state, { calls });
  assert.equal(calls.length, 1);
});

test('the board renders a neutral dash instead of a NaN percentage', async () => {
  const html = await loadHtml();
  const start = html.indexOf('function updateDeltaBadge(');
  const end = html.indexOf('// =========================================================================\n// ALL-TIME HISTORICAL', start);
  assert.ok(start >= 0 && end > start);
  const badge = { dataset: {}, className: '', textContent: '' };
  const context = vm.createContext({ state: { marketActiveOpen: true } });
  vm.runInContext(html.slice(start, end), context);
  context.updateDeltaBadge(badge, NaN, false);
  assert.equal(badge.textContent, '—');
  assert.equal(badge.dataset.badgeState, 'pending');
});

test('the render path no longer gates on a session baseline', async () => {
  const html = await loadHtml();
  const cards = html.slice(html.indexOf('function renderPriceCards('), html.indexOf('// Paint on the next frame'));
  assert.ok(!/if \(!state\.prices \|\| !state\.sessionOpen\) return;/.test(cards), 'a half-painted board must still be paintable');
  const paint = html.slice(html.indexOf('function renderPriceCardsNow('), html.indexOf('// =========================================================================\n// ALL-TIME HISTORICAL'));
  assert.ok(!/if \(!p \|\| !state\.sessionOpen\) return;/.test(paint), 'renderPriceCardsNow must tolerate a missing baseline');
  assert.ok(paint.includes('Number.isFinite(p.gold999)'), 'the gold delta must be NaN-guarded');
});
