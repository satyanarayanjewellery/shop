// "vs open" baseline rollover.
//
// The spot/FX/₹ deltas on the Customer board are all measured against state.sessionOpen. That
// baseline used to be captured once per launch and never revisited, so an installed PWA left
// running overnight (or across a weekend) kept reporting yesterday's — or last Friday's — first
// print as today's open. These tests freeze the new contract: the baseline is stamped with the
// IST trading date, rolls forward only on real live data, and every capture goes through one
// helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// The baseline code ships in app.js; the 30 s tick that notices a rollover is started there too.
const html = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

const SESSION_HEADER = '// ---------------------------------------------------------------------------\n// SESSION BASELINE ("vs open")';
const SESSION_END = '// =========================================================================\n// CORE UTILITY & PRICING HELPERS';

function slice(startNeedle, endNeedle) {
  const start = html.indexOf(startNeedle);
  const end = html.indexOf(endNeedle, start);
  assert.ok(start >= 0 && end > start, `Could not slice ${JSON.stringify(startNeedle)} .. ${JSON.stringify(endNeedle)}`);
  return html.slice(start, end);
}

function loadBaseline() {
  const code = [
    slice(SESSION_HEADER, SESSION_END),
    slice('function todayIstIsoInline(', 'function nextInlineBillNo('),
    'return { setSessionBaseline, rollSessionBaseline, sessionBaselineInputsReady, todayIstIsoInline };'
  ].join('\n');
  const state = {
    cityId: 'cuttack',
    sessionOpen: null,
    openPrices: null,
    live: { spotGold: 0, spotSilver: 0, usdInr: 0, connected: false }
  };
  const ctx = vm.runInNewContext(
    `(function () {
      const computeCityPrices = (cityId, spotGold, spotSilver, usdInr) => ({ cityId, spotGold, spotSilver, usdInr });
${code}
    })()`,
    { state }
  );
  return { state, ...ctx };
}

test('Bug Fix 6: "vs open" baseline carries its IST trading date and rolls over on a new day', () => {
  const { state, setSessionBaseline, rollSessionBaseline } = loadBaseline();

  // Friday 27 Nov 2026, 15:30 IST.
  const fri = Date.parse('2026-11-27T10:00:00Z');
  setSessionBaseline(3188.5, 38.2, 92.4, fri);
  assert.equal(state.sessionOpen.dayKey, '2026-11-27');
  assert.deepEqual(
    { g: state.openPrices.spotGold, s: state.openPrices.spotSilver, fx: state.openPrices.usdInr },
    { g: 3188.5, s: 38.2, fx: 92.4 }
  );

  // Same IST day: a late tick must not reset the reference.
  state.live = { spotGold: 3191, spotSilver: 38.25, usdInr: 92.41, connected: true };
  assert.equal(rollSessionBaseline(Date.parse('2026-11-27T15:00:00Z')), false); // 20:30 IST, same day
  assert.equal(state.sessionOpen.dayKey, '2026-11-27');
  assert.equal(state.sessionOpen.spotGold, 3188.5);

  // Saturday 28 Nov 2026, 10:30 IST: the app has been open overnight.
  const satTs = Date.parse('2026-11-28T05:00:00Z');
  assert.equal(rollSessionBaseline(satTs), true);
  assert.equal(state.sessionOpen.dayKey, '2026-11-28');
  assert.equal(state.sessionOpen.spotGold, 3191);
  assert.equal(state.sessionOpen.spotSilver, 38.25);
  assert.equal(state.sessionOpen.usdInr, 92.41);
  assert.equal(state.openPrices.spotGold, 3191, '₹ open board is recomputed with the new baseline');
  assert.equal(state.sessionOpen.capturedAt, satTs);
});

test('Bug Fix 6: baseline never rolls from a cached/offline or incomplete snapshot', () => {
  const { state, setSessionBaseline, rollSessionBaseline, sessionBaselineInputsReady } = loadBaseline();

  setSessionBaseline(3188.5, 38.2, 92.4, Date.parse('2026-11-27T10:00:00Z'));
  state.live = { spotGold: 3191, spotSilver: 38.25, usdInr: 92.41, connected: false };
  assert.equal(rollSessionBaseline(Date.parse('2026-11-28T05:00:00Z')), false);
  assert.equal(state.sessionOpen.dayKey, '2026-11-27', 'offline hydration must not fake a new open');

  state.live.connected = true;
  state.live.usdInr = 0;
  assert.equal(sessionBaselineInputsReady(), false);
  assert.equal(rollSessionBaseline(Date.parse('2026-11-28T05:00:00Z')), false);
  assert.equal(state.sessionOpen.dayKey, '2026-11-27');
});

test('Bug Fix 6: IST date helper is timezone-correct across the midnight boundary', () => {
  const { todayIstIsoInline } = loadBaseline();
  assert.equal(todayIstIsoInline(new Date('2026-11-27T18:29:00Z')), '2026-11-27'); // 23:59 IST
  assert.equal(todayIstIsoInline(new Date('2026-11-27T18:31:00Z')), '2026-11-28'); // 00:01 IST
  assert.equal(todayIstIsoInline(new Date('2026-11-28T10:00:00Z')), '2026-11-28');
});

test('Bug Fix 6: every baseline capture goes through setSessionBaseline and the schedule snoops for rollover', () => {
  const captures = html.match(/state\.sessionOpen = \{/g) || [];
  assert.equal(captures.length, 1, 'only setSessionBaseline may write state.sessionOpen directly');

  // Cached hydration stamps the snapshot's own timestamp, not "now".
  assert.match(
    html,
    /setSessionBaseline\(state\.live\.spotGold, state\.live\.spotSilver, state\.live\.usdInr, state\.live\.cachedTs\)/
  );

  const schedule = slice('function renderMarketHoursUI()', SESSION_HEADER);
  assert.match(schedule, /const baselineRolled = rollSessionBaseline\(\);/);
  assert.match(schedule, /if \(baselineRolled && state\.live\.connected\)/);
  assert.match(schedule, /if \(marketReopened && sessionBaselineInputsReady\(\)\)/, 'reopen starts a new session baseline');
  assert.ok(schedule.includes('setSessionBaseline(state.live.spotGold, state.live.spotSilver, state.live.usdInr);'));

  // The schedule is evaluated every 30 s, so an overnight session is noticed without a reload.
  assert.match(html, /setInterval\(renderMarketHoursUI, 30000\)/);
});

test('Bug Fix 6: silver USD purity tiles share the 999-fineness normalisation of gold and the ₹ board', () => {
  assert.ok(html.includes('sPrice * (916 / 999)'), '916 must be normalised against 999 fineness');
  assert.ok(html.includes('sPrice * (750 / 999)'), '750 must be normalised against 999 fineness');
  assert.ok(!html.includes('sPrice * 0.916'));
  assert.ok(!html.includes('sPrice * 0.750'));
});
