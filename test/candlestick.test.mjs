import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('    const CANDLE_LIB_SRC = ');
const end = html.indexOf('    function renderChart() {', start);
const flush = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));

function desk(respond) {
  assert.ok(start > 0 && end > start);
  const nodes = new Map();
  const urls = [];
  const calls = { setData: [], update: [], volSetData: [], volUpdate: [], range: 0 };
  const clock = { now: 1_798_030_000_000 };
  class FakeDate extends Date {
    static now() { return clock.now; }
  }
  const series = { setData: (bars) => calls.setData.push(plain(bars)), update: (bar) => calls.update.push(plain(bar)), applyOptions() {} };
  const volSeries = { setData: (bars) => calls.volSetData.push(plain(bars)), update: (bar) => calls.volUpdate.push(plain(bar)), applyOptions() {} };
  const chart = {
    addSeries: (type) => (type && type.__vol ? volSeries : series), applyOptions() {}, subscribeCrosshairMove() {},
    priceScale: () => ({ applyOptions() {} }), timeScale: () => ({ setVisibleLogicalRange() { calls.range++; } })
  };
  const context = vm.createContext({
    Date: FakeDate,
    document: {
      hidden: false,
      documentElement: { classList: { contains: () => false } },
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, { textContent: '', style: {} });
        return nodes.get(id);
      }
    },
    state: { activeView: 'charts', chartStyle: 'candle' },
    LightweightCharts: { createChart: () => chart, CandlestickSeries: {}, HistogramSeries: { __vol: true } },
    fmtTime: () => '3:05 pm',
    setTimeout: () => 1,
    clearTimeout() {},
    fetchWithTimeout: async (url) => { urls.push(url); return { json: respond(url) }; }
  });
  vm.runInContext(`${html.slice(start, end)}
    var renderChart = renderCandleChart;
    Object.assign(globalThis, { parseCandles, mergeCandles, candleState, CANDLE_PROVIDERS, CANDLE_BARS });`, context);
  return { context, urls, calls, clock, text: (id) => nodes.get(id).textContent };
}

const T = 1_798_029_600_000; // a 10-minute boundary
const M5 = 300_000;
// Newest first, exactly as the exchanges send them.
const ROWS = [
  [String(T + M5), '3605.2', '3608.3', '3604.9', '3606.9', '1'],
  [String(T), '3603.5', '3605.2', '3601.4', '3605.2', '1'],
  [String(T - M5), '3606.3', '3606.4', '3601.5', '3603.5', '1']
];
const okx = (rows) => ({ code: '0', data: rows });

test('the chart offers 1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d, 1w and 1M for gold and silver', () => {
  const buttons = [...html.matchAll(/data-candle-bar="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M']);
  assert.deepEqual(Object.keys(desk(() => ({})).context.CANDLE_BARS), buttons);
  assert.deepEqual([...html.matchAll(/data-candle-metal="([^"]+)"/g)].map((m) => m[1]), ['gold', 'silver']);
  assert.match(html, /const CANDLE_HISTORY_TARGET = 10000;/, 'first load must page up to ~10,000 candles');
  assert.match(html, /const CANDLE_HISTORY_PAGES = 120;/, 'page cap must allow a full 10,000-candle OKX history (300/page)');
});

test('candles are sorted oldest first and impossible rows are dropped', () => {
  const { context } = desk(() => ({}));
  const candles = context.parseCandles([...ROWS, ['1797811200000', '10', '5', '1', '9'], ['x', '1', '1', '1', '1'], null]);
  assert.deepEqual(plain(candles.map((k) => k.t)), [T - M5, T, T + M5]);
  for (const bad of [null, [], [ROWS[0]]]) assert.throws(() => context.parseCandles(bad));
});

test('10-minute candles are built from complete real 5-minute candles', () => {
  const { context } = desk(() => ({}));
  const merged = plain(context.mergeCandles(context.parseCandles(ROWS), 600_000));
  assert.deepEqual(merged, [{ t: T, o: 3603.5, h: 3608.3, l: 3601.4, c: 3606.9, v: 2 }], 'the half-filled first bucket is dropped and volume is summed');
});

test('candles draw in India time and say they are not the shop rate', async () => {
  const { context, calls, text } = desk(() => okx(ROWS));
  context.renderChart();
  assert.match(text('chart-caption'), /Loading/);
  await flush();
  assert.equal(calls.setData.length, 1);
  assert.deepEqual(calls.setData[0][1], { time: T / 1000 + 19800, open: 3603.5, high: 3605.2, low: 3601.4, close: 3605.2, v: 1 });
  assert.match(text('chart-caption'), /futures on OKX · US\$ per oz · India time · Market guide only, not our shop rate/);
  assert.equal(text('candle-close'), '$3,606.90 ▲ +0.05%');
  assert.equal(text('candle-ohl'), 'Open $3,605.20 · High $3,608.30 · Low $3,604.90 · Vol 1');
  assert.equal(calls.volSetData.length, 1, 'volume bars must be drawn under the candles');
  assert.deepEqual(calls.volSetData[0].map((b) => b.time), calls.setData[0].map((b) => b.time));
  assert.deepEqual(calls.volSetData[0].map((b) => b.value), [1, 1, 1]);
  assert.equal(calls.volSetData[0][2].color, 'rgba(11, 125, 113, 0.4)', 'up-candle volume uses the light-theme up colour');
});

test('live updates fetch only new candles and keep the zoom position', async () => {
  let rows = ROWS;
  const d = desk(() => okx(rows));
  d.context.renderChart();
  await flush();
  for (let i = 0; i < 5; i++) d.context.renderChart();
  await flush();
  assert.equal(d.urls.length, 2, 'first load pages once more and stops when no older candles come back');
  assert.match(d.urls[0], /limit=300$/);
  assert.match(d.urls[1], /&after=\d+&limit=300$/);

  rows = [[String(T + 2 * M5), '3607', '3609', '3606', '3608', '1'], [String(T + M5), '3605.2', '3608.3', '3604.9', '3607', '1']];
  d.clock.now += 5001;
  d.context.renderChart();
  await flush();
  assert.match(d.urls[2], /limit=3$/);
  assert.equal(d.calls.setData.length, 1);
  assert.equal(d.calls.range, 1);
  assert.deepEqual(d.calls.update.map((k) => k.close), [3607, 3608], 'the closing candle is finalised and the new one added');
  assert.deepEqual(d.calls.volUpdate.map((k) => k.value), [1, 1], 'live volume updates follow the candles');

  // After a long pause the new candles no longer overlap, so the full history is reloaded.
  rows = [[String(T + 9 * M5), '3607', '3609', '3606', '3608', '1'], [String(T + 8 * M5), '3605', '3608', '3604', '3607', '1']];
  d.clock.now += 5001;
  d.context.renderChart();
  await flush();
  assert.match(d.urls.at(-1), /limit=300$/);
  assert.equal(d.calls.setData.length, 2);
});

test('first load pages backwards through older history and dedupes by time', async () => {
  const pageRows = (endT, n) => Array.from({ length: n }, (_, i) => {
    const t = endT - i * M5;
    return [String(t), '100', '101', '99', '100.5', '1'];
  });
  const d = desk((url) => {
    const after = Number(new URL(url).searchParams.get('after') || Infinity);
    return okx(pageRows(Math.min(T + M5, after - M5), 3));
  });
  d.context.renderChart();
  await flush();
  await flush();
  assert.ok(d.urls.length > 2, 'history must be fetched across several pages');
  assert.match(d.urls[1], new RegExp(`after=${T - M5}&limit=300$`), 'page 2 must page before the oldest candle of page 1');
  const raw = plain(d.context.candleState.cache.get('gold:5m').raw);
  assert.ok(raw.length > 9, 'cache must hold many pages of history, not just the first 300-candle page');
  const times = raw.map((k) => k.t);
  assert.deepEqual(times, [...new Set(times)].sort((a, b) => a - b), 'history is sorted oldest-first with no duplicates');
  assert.equal(times[times.length - 1], T + M5);
  assert.equal(d.calls.setData.length, 1);
  assert.equal(d.calls.setData[0].length, raw.length, 'every paged candle reaches the chart');
});

test('candles fall back to Bybit, and an outage never shows invented prices', async () => {
  const backup = desk((url) => (new URL(url).hostname === 'www.okx.com' ? { code: '51001', data: [] } : { retCode: 0, result: { list: ROWS } }));
  backup.context.renderChart();
  await flush();
  assert.match(backup.text('chart-caption'), /futures on Bybit/);

  let online = false;
  const d = desk(() => { if (!online) throw new Error('offline'); return okx(ROWS); });
  d.context.renderChart();
  await flush();
  assert.equal(d.calls.setData.length, 0);
  assert.match(d.text('chart-caption'), /could not load/);
  d.context.renderChart();
  assert.equal(d.urls.length, 2, 'failures must not be retried on every repaint');

  online = true;
  d.clock.now += 30_001;
  d.context.renderChart();
  await flush();
  assert.equal(d.calls.setData.length, 1);
  online = false;
  d.clock.now += 30_001;
  d.context.renderChart();
  await flush();
  assert.match(d.text('chart-caption'), /^Not live, last updated 3:05 pm/);
});

test('candlestick sources are allowed by the CSP, integrity-checked, and never price the board', () => {
  const allowed = new Set(html.match(/connect-src([^;]*)/)[1].trim().split(/\s+/));
  const { context } = desk(() => ({}));
  assert.equal(context.CANDLE_PROVIDERS.length, 2);
  for (const provider of context.CANDLE_PROVIDERS) {
    const { origin } = new URL(provider.url('XAU', context.CANDLE_BARS['1d'], 300));
    assert.ok(allowed.has(origin), `${provider.name} (${origin}) must be in connect-src`);
  }
  const engine = html.slice(start, end);
  assert.match(engine, /lightweight-charts@\d+\.\d+\.\d+\//, 'the library version must be pinned');
  assert.match(engine, /CANDLE_LIB_INTEGRITY = 'sha384-[A-Za-z0-9+/=]{64}'/);
  assert.match(engine, /s\.integrity = CANDLE_LIB_INTEGRITY/);
  assert.doesNotMatch(engine, /state\.prices|computeCityPrices|state\.history/);
});
