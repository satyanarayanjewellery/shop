import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Chart controls are markup in index.html; the candle code itself ships in app.js.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const appJs = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const start = appJs.indexOf('const CANDLE_LIB_SRC = ');
const end = appJs.indexOf('function renderChart() {', start);
const flush = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));

function desk(respond, bundled, bundledHourly) {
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
    fetchWithTimeout: async (url) => {
      urls.push(url);
      if (String(url).includes('chart-history-hourly')) {
        if (bundledHourly === 'throw') throw new Error('hourly history unavailable');
        return { json: bundledHourly === undefined ? bundledHourlyFixture() : bundledHourly };
      }
      if (String(url).includes('chart-history-2000')) {
        if (bundled === 'throw') throw new Error('bundled history unavailable');
        return { json: bundled === undefined ? bundledFixture() : bundled };
      }
      return { json: respond(url) };
    }
  });
  vm.runInContext(`${appJs.slice(start, end)}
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
const D = (y, m, d) => Date.UTC(y, m - 1, d);
const BUNDLED_ROWS = [
  [D(2019, 12, 30), 100, 110, 90, 105, 10],
  [D(2019, 12, 31), 105, 112, 95, 100, 10],
  [D(2020, 1, 1), 100, 101, 99, 100.5, 10],
  [D(2020, 1, 2), 100.5, 103, 100, 102, 10],
  [D(2020, 1, 6), 102, 104, 101, 103, 10]
];
const bundledFixture = () => ({ gold: { rows: BUNDLED_ROWS }, silver: { rows: [] } });
const DAILY_ROWS = [ // newest first, as exchanges send them; overlaps the bundled Jan 1-2 candles
  [String(D(2020, 1, 3)), '102', '105', '101', '104', '7'],
  [String(D(2020, 1, 2)), '200', '210', '190', '205', '7'],
  [String(D(2020, 1, 1)), '100', '101', '99', '100.5', '7']
];
const H = (y, m, d, h) => Date.UTC(y, m - 1, d, h);
const HOURLY_BUNDLED_ROWS = [ // file format: t is whole hours since the epoch
  [H(2019, 12, 31, 22) / 3600000, 100, 110, 90, 105, 10],
  [H(2019, 12, 31, 23) / 3600000, 105, 112, 95, 100, 10],
  [H(2020, 1, 1, 0) / 3600000, 100, 101, 99, 100.5, 10],
  [H(2020, 1, 1, 1) / 3600000, 100.5, 103, 100, 102, 10]
];
const bundledHourlyFixture = () => ({ gold: { rows: HOURLY_BUNDLED_ROWS } });
const HOURLY_ROWS = [ // newest first, as exchanges send them; overlaps the last two bundled hours
  [String(H(2020, 1, 1, 1)), '200', '210', '190', '205', '7'],
  [String(H(2020, 1, 1, 0)), '100', '101', '99', '100.5', '7']
];

test('the chart offers 1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d, 1w and 1M for gold and silver', () => {
  const buttons = [...html.matchAll(/data-candle-bar="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M']);
  assert.deepEqual(Object.keys(desk(() => ({})).context.CANDLE_BARS), buttons);
  assert.deepEqual([...html.matchAll(/data-candle-metal="([^"]+)"/g)].map((m) => m[1]), ['gold', 'silver']);
  assert.match(appJs, /const CANDLE_HISTORY_TARGET = 60000;/, 'first load must page up to ~60,000 candles (whole exchange retention)');
  assert.match(appJs, /const CANDLE_HISTORY_PAGES = 400;/, 'page cap must allow a full 60,000-candle OKX history (300/page)');
  assert.match(appJs, /const CANDLE_PAGE_WAVE = 8;/, 'older pages must be fetched in parallel waves');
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
  assert.equal(d.urls.length, 9, 'first load fetches one page plus one parallel wave, then stops when no older candles come back');
  assert.match(d.urls[0], /limit=300$/);
  assert.match(d.urls[1], /&after=\d+&limit=300$/);
  const base = d.urls.length;

  rows = [[String(T + 2 * M5), '3607', '3609', '3606', '3608', '1'], [String(T + M5), '3605.2', '3608.3', '3604.9', '3607', '1']];
  d.clock.now += 5001;
  d.context.renderChart();
  await flush();
  assert.match(d.urls[base], /limit=3$/);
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
  const afters = d.urls.slice(1, 4).map((u) => Number(new URL(u).searchParams.get('after')));
  assert.ok(afters[0] > afters[1] && afters[1] > afters[2], 'wave pages must be predicted progressively further back');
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

test('1d bars blend bundled daily history beneath the live candles', async () => {
  const d = desk(() => okx(DAILY_ROWS));
  d.context.candleState.bar = '1d';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('gold:1d').raw);
  assert.deepEqual(raw.map((k) => k.t), [D(2019, 12, 30), D(2019, 12, 31), D(2020, 1, 1), D(2020, 1, 2), D(2020, 1, 3), D(2020, 1, 6)]);
  assert.equal(raw.find((k) => k.t === D(2020, 1, 2)).o, 200, 'the live exchange candle wins any overlapping day');
  assert.equal(d.calls.setData[0][0].time, D(2019, 12, 30) / 1000, 'bundled candles reach the chart');
  assert.match(d.text('chart-caption'), /incl\. history from 2019/, 'the caption discloses the bundled history');
  assert.equal(d.urls.filter((u) => String(u).includes('chart-history')).length, 1, 'the bundled file is fetched once per session');
});

test('1w bars aggregate bundled daily candles into Monday buckets', async () => {
  const weekly = [
    [String(D(2020, 1, 13)), '310', '315', '305', '312', '9'],
    [String(D(2020, 1, 6)), '300', '310', '290', '305', '9']
  ];
  const d = desk((url) => okx(String(url).includes('1Wutc') ? weekly : DAILY_ROWS));
  d.context.candleState.bar = '1w';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('gold:1w').raw);
  assert.deepEqual(raw, [
    { t: D(2019, 12, 30), o: 100, h: 112, l: 90, c: 102, v: 40 },
    { t: D(2020, 1, 6), o: 300, h: 310, l: 290, c: 305, v: 9 },
    { t: D(2020, 1, 13), o: 310, h: 315, l: 305, c: 312, v: 9 }
  ]);
});

test('1M bars aggregate bundled daily candles into calendar months', async () => {
  const monthly = [
    [String(D(2020, 3, 1)), '410', '415', '405', '412', '9'],
    [String(D(2020, 2, 1)), '400', '410', '390', '405', '9']
  ];
  const d = desk((url) => okx(String(url).includes('1Mutc') ? monthly : DAILY_ROWS));
  d.context.candleState.bar = '1M';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('gold:1M').raw);
  assert.deepEqual(raw, [
    { t: D(2019, 12, 1), o: 100, h: 112, l: 90, c: 100, v: 20 },
    { t: D(2020, 1, 1), o: 100, h: 104, l: 99, c: 103, v: 30 },
    { t: D(2020, 2, 1), o: 400, h: 410, l: 390, c: 405, v: 9 },
    { t: D(2020, 3, 1), o: 410, h: 415, l: 405, c: 412, v: 9 }
  ]);
});

test('a missing bundled file never breaks the live chart', async () => {
  const d = desk(() => okx(DAILY_ROWS), 'throw');
  d.context.candleState.bar = '1d';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('gold:1d').raw);
  assert.deepEqual(raw.map((k) => k.t), [D(2020, 1, 1), D(2020, 1, 2), D(2020, 1, 3)], 'only the live candles are shown');
  assert.equal(d.calls.setData.length, 1);
  assert.doesNotMatch(d.text('chart-caption'), /incl\. history/);
});

test('the bundled dataset really covers 2000 onwards for both metals and is precached', () => {
  const data = JSON.parse(readFileSync(new URL('../data/chart-history-2000.json', import.meta.url), 'utf8'));
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /'\.\/data\/chart-history-2000\.json'/, 'the dataset must be in the service-worker shell');
  assert.match(appJs, /const CANDLE_HISTORY_FILE = 'data\/chart-history-2000\.json';/);
  for (const metal of ['gold', 'silver']) {
    const rows = data[metal].rows;
    assert.ok(rows.length > 6000, `${metal}: bundled history must hold 6,000+ daily candles since 2000`);
    assert.ok(rows[0][0] < Date.UTC(2001, 0, 1), `${metal}: bundled history must start in 2000`);
    const times = rows.map((r) => r[0]);
    assert.deepEqual(times, [...new Set(times)].sort((a, b) => a - b), `${metal}: timestamps sorted and unique`);
    for (const [, o, h, l, c] of rows) assert.ok(h >= Math.max(o, c) && l <= Math.min(o, c) && l > 0, `${metal}: every row is a valid candle`);
  }
  assert.ok(data.gold.rows.at(-1)[0] >= Date.UTC(2025, 0, 1), 'gold bundled history must run into 2025');
  assert.ok(data.silver.rows.at(-1)[0] >= Date.UTC(2025, 0, 1), 'silver bundled history must run into 2025');
  assert.ok(data.gold.rows[0][4] < 400 && data.silver.rows[0][4] < 10, 'year-2000 closes match real history (gold under $400, silver under $10/oz)');
});

test('gold 1h bars blend bundled hourly history beneath the live candles', async () => {
  const d = desk(() => okx(HOURLY_ROWS));
  d.context.candleState.bar = '1h';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('gold:1h').raw);
  assert.deepEqual(raw.map((k) => k.t), [H(2019, 12, 31, 22), H(2019, 12, 31, 23), H(2020, 1, 1, 0), H(2020, 1, 1, 1)]);
  assert.equal(raw.find((k) => k.t === H(2020, 1, 1, 1)).o, 200, 'the live exchange candle wins the overlap');
  assert.match(d.text('chart-caption'), /incl\. history from 2019/);
  assert.equal(d.urls.filter((u) => String(u).includes('chart-history-hourly')).length, 1, 'the hourly file is fetched once per session');
});

test('gold 2h bars aggregate the bundled hourly history into 2-hour buckets', async () => {
  const twoHour = [
    [String(H(2020, 1, 1, 2)), '200', '210', '190', '205', '7'],
    [String(H(2020, 1, 1, 0)), '100', '101', '99', '100.5', '7']
  ];
  const d = desk((url) => okx(String(url).includes('2H') ? twoHour : HOURLY_ROWS));
  d.context.candleState.bar = '2h';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('gold:2h').raw);
  assert.deepEqual(raw, [
    { t: H(2019, 12, 31, 22), o: 100, h: 112, l: 90, c: 100, v: 20 },
    { t: H(2020, 1, 1, 0), o: 100, h: 101, l: 99, c: 100.5, v: 7 },
    { t: H(2020, 1, 1, 2), o: 200, h: 210, l: 190, c: 205, v: 7 }
  ]);
});

test('silver hourly bars use the full live history (no bundled silver hourly exists)', async () => {
  const d = desk(() => okx(HOURLY_ROWS));
  d.context.candleState.metal = 'silver';
  d.context.candleState.bar = '1h';
  d.context.renderChart();
  await flush();
  const raw = plain(d.context.candleState.cache.get('silver:1h').raw);
  assert.deepEqual(raw.map((k) => k.t), [H(2020, 1, 1, 0), H(2020, 1, 1, 1)]);
  assert.doesNotMatch(d.text('chart-caption'), /incl\. history/);
});

test('the bundled hourly dataset extends gold hourly bars back to 2004 and is precached', () => {
  const data = JSON.parse(readFileSync(new URL('../data/chart-history-hourly.json', import.meta.url), 'utf8'));
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /'\.\/data\/chart-history-hourly\.json'/, 'the hourly dataset must be in the service-worker shell');
  assert.match(appJs, /const CANDLE_HOURLY_FILE = 'data\/chart-history-hourly\.json';/);
  const rows = data.gold.rows;
  assert.ok(rows.length > 100000, 'bundled hourly gold must hold 100,000+ candles');
  assert.ok(rows[0][0] * 3600000 < Date.UTC(2005, 0, 1), 'bundled hourly gold must start in 2004');
  const times = rows.map((r) => r[0]);
  assert.deepEqual(times, [...new Set(times)].sort((a, b) => a - b), 'hourly timestamps sorted and unique');
  for (const [, o, h, l, c] of rows) assert.ok(h >= Math.max(o, c) && l <= Math.min(o, c) && l > 0, 'every hourly row is a valid candle');
});

test('candlestick sources are allowed by the CSP, integrity-checked, and never price the board', () => {
  const allowed = new Set(html.match(/connect-src([^;]*)/)[1].trim().split(/\s+/));
  const { context } = desk(() => ({}));
  assert.equal(context.CANDLE_PROVIDERS.length, 2);
  for (const provider of context.CANDLE_PROVIDERS) {
    const { origin } = new URL(provider.url('XAU', context.CANDLE_BARS['1d'], 300));
    assert.ok(allowed.has(origin), `${provider.name} (${origin}) must be in connect-src`);
  }
  const engine = appJs.slice(start, end);
  assert.match(engine, /lightweight-charts@\d+\.\d+\.\d+\//, 'the library version must be pinned');
  assert.match(engine, /CANDLE_LIB_INTEGRITY = 'sha384-[A-Za-z0-9+/=]{64}'/);
  assert.match(engine, /s\.integrity = CANDLE_LIB_INTEGRITY/);
  assert.doesNotMatch(engine, /state\.prices|computeCityPrices|state\.history/);
});
