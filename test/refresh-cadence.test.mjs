import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The customer cadence code ships in app.js; the admin desk in admin/app.js.
const html = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../admin/app.js', import.meta.url), 'utf8');

test('news polling runs only on the visible news tab and backs off after failures', () => {
  const start = html.indexOf('function scheduleNewsRefresh() {');
  const end = html.indexOf('function guaranteeSilverAndRupeeCoverage', start);
  assert.ok(start >= 0 && end > start);
  const timers = new Map();
  let nextId = 0;
  let calls = 0;
  const context = vm.createContext({
    document: { hidden: false }, state: { activeView: 'news' },
    setTimeout(fn, delay) { const id = ++nextId; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    loadLiveNews() { calls++; }
  });
  vm.runInContext(`const NEWS_CACHE_TTL_MS = 15 * 60 * 1000; const NEWS_RETRY_BASE_MS = 60 * 1000;
    let newsRefreshTimer = null; let newsFailureStreak = 0;
    ${html.slice(start, end)}
    globalThis.schedule = scheduleNewsRefresh;
    globalThis.fail = n => { newsFailureStreak = n; };`, context);
  // Normal: 15 min refresh
  context.schedule();
  assert.equal([...timers.values()][0].delay, 15 * 60 * 1000);
  // After 1 failure: 2 min
  context.fail(1);
  context.schedule();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 2 * 60 * 1000);
  // After 2 failures: 4 min
  context.fail(2);
  context.schedule();
  assert.equal([...timers.values()][0].delay, 4 * 60 * 1000);
  const [id, timer] = [...timers.entries()][0];
  timers.delete(id);
  timer.fn();
  assert.equal(calls, 1);
  // Hidden page: no refresh scheduled
  context.document.hidden = true;
  context.schedule();
  assert.equal(timers.size, 0);
  // Different tab: no refresh scheduled
  context.document.hidden = false;
  context.state.activeView = 'rates';
  context.schedule();
  assert.equal(timers.size, 0);
});

test('both desks use one-millisecond target for metal and FX cadence and admin prevents overlapping metal polls', () => {
  for (const code of [html, admin]) {
    assert.match(code, /const REST_FALLBACK_MS = 1;/);
    assert.match(code, /const FX_LIVE_REFRESH_MS = 1;/);
  }
  assert.match(admin, /if \(metalsRestInFlight\) return;/);
  assert.match(admin, /finally\s*\{\s*metalsRestInFlight = false;/);
});

test('connected metal sync does not wait for slow FX, but initial sync does', async () => {
  const start = html.indexOf('async function settleMarketSync(');
  const end = html.indexOf('async function syncLiveAPIs(', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({});
  vm.runInContext(`${html.slice(start, end)}; globalThis.settle = settleMarketSync;`, context);
  let finishFx;
  const fx = new Promise(resolve => { finishFx = resolve; });
  const connected = await context.settle(Promise.resolve(1), Promise.resolve(2), fx, false);
  assert.equal(connected[0].value, 1);
  assert.equal(connected[1].value, 2);
  assert.equal(connected[2].status, 'pending');
  let finished = false;
  const initial = context.settle(Promise.resolve(1), Promise.resolve(2), fx, true).then(v => { finished = true; return v; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  finishFx(83);
  assert.equal((await initial)[2].value, 83);
  const rejected = await context.settle(Promise.resolve(1), Promise.resolve(2), Promise.reject(new Error('offline')), false);
  assert.equal(rejected[2].status, 'pending');
});

test('metal polling subtracts request time and admin does not wait for FX', () => {
  assert.match(html, /Math\.max\(0, target - elapsedMs\)/);
  const start = admin.indexOf('  async function syncMetalsRest(');
  const end = admin.indexOf('  function disconnectLiveWebSockets(', start);
  const body = admin.slice(start, end);
  assert.match(body, /refreshLiveFx\(isManual\)\.catch/);
  assert.match(body, /Promise\.allSettled\(\[goldP, silverP\]\)/);
});

test('news refresh cadence matches documented backoff: 15 min normal, 2/4/8/15 min after failures', () => {
  // Read REAL constants from index.html
  const ttlMatch = html.match(/const NEWS_CACHE_TTL_MS\s*=\s*([^;]+);/);
  const retryMatch = html.match(/const NEWS_RETRY_BASE_MS\s*=\s*([^;]+);/);
  assert.ok(ttlMatch, 'NEWS_CACHE_TTL_MS constant found');
  assert.ok(retryMatch, 'NEWS_RETRY_BASE_MS constant found');

  const ttlExpr = ttlMatch[1];
  const retryExpr = retryMatch[1];
  const NEWS_CACHE_TTL_MS = eval(ttlExpr);
  const NEWS_RETRY_BASE_MS = eval(retryExpr);

  // Expected values: 15 min normally, then 2, 4, 8, 15 min max
  assert.equal(NEWS_CACHE_TTL_MS, 15 * 60 * 1000, 'NEWS_CACHE_TTL_MS should be 15 minutes');
  assert.equal(NEWS_RETRY_BASE_MS, 60 * 1000, 'NEWS_RETRY_BASE_MS should be 60 seconds');

  const start = html.indexOf('function scheduleNewsRefresh() {');
  const end = html.indexOf('function guaranteeSilverAndRupeeCoverage', start);
  assert.ok(start >= 0 && end > start);

  const timers = new Map();
  let nextId = 0;
  const context = vm.createContext({
    document: { hidden: false }, state: { activeView: 'news' },
    setTimeout(fn, delay) { const id = ++nextId; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    loadLiveNews() { throw new Error('simulated failure'); }
  });
  vm.runInContext(`const NEWS_CACHE_TTL_MS = ${NEWS_CACHE_TTL_MS}; const NEWS_RETRY_BASE_MS = ${NEWS_RETRY_BASE_MS};
    let newsRefreshTimer = null; let newsFailureStreak = 0;
    ${html.slice(start, end)}
    globalThis.schedule = scheduleNewsRefresh;
    globalThis.setStreak = (n) => { newsFailureStreak = n; };`, context);

  // Streak 0: 15 min normally
  context.schedule();
  assert.equal([...timers.values()][0].delay, 15 * 60 * 1000);

  // Streak 1: 2 min
  context.setStreak(1);
  context.schedule();
  assert.equal([...timers.values()][0].delay, 2 * 60 * 1000);

  // Streak 2: 4 min
  context.setStreak(2);
  context.schedule();
  assert.equal([...timers.values()][0].delay, 4 * 60 * 1000);

  // Streak 3: 8 min
  context.setStreak(3);
  context.schedule();
  assert.equal([...timers.values()][0].delay, 8 * 60 * 1000);

  // Streak 4: 15 min (capped by TTL)
  context.setStreak(4);
  context.schedule();
  assert.equal([...timers.values()][0].delay, 15 * 60 * 1000);
});
