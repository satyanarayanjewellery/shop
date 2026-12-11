import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../admin/app.js', import.meta.url), 'utf8');

test('news polling runs only on the visible news tab and backs off after failures', () => {
  const start = html.indexOf('    function scheduleNewsRefresh() {');
  const end = html.indexOf('    function guaranteeSilverAndRupeeCoverage', start);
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
  vm.runInContext(`const NEWS_CACHE_TTL_MS = 1000; const NEWS_MAX_BACKOFF_MS = 60000;
    let newsRefreshTimer = null; let newsFailureStreak = 0;
    ${html.slice(start, end)}
    globalThis.schedule = scheduleNewsRefresh;
    globalThis.fail = n => { newsFailureStreak = n; };`, context);
  context.schedule();
  assert.equal([...timers.values()][0].delay, 1000);
  context.fail(3);
  context.schedule();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 8000);
  const [id, timer] = [...timers.entries()][0];
  timers.delete(id);
  timer.fn();
  assert.equal(calls, 1);
  context.document.hidden = true;
  context.schedule();
  assert.equal(timers.size, 0);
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
  const start = html.indexOf('    async function settleMarketSync(');
  const end = html.indexOf('    async function syncLiveAPIs(', start);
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
