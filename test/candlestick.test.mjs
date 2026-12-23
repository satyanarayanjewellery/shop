import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('    const CANDLE_LIMIT = ');
const end = html.indexOf('    function renderChart() {', start);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function desk(respond) {
  assert.ok(start > 0 && end > start);
  const nodes = new Map();
  const urls = [];
  const clock = { now: 1_797_990_000_000 };
  class FakeDate extends Date {
    static now() { return clock.now; }
  }
  const context = vm.createContext({
    Date: FakeDate,
    document: {
      hidden: false,
      documentElement: { classList: { contains: () => false } },
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, { textContent: '', getContext: () => ({}) });
        return nodes.get(id);
      }
    },
    state: { activeView: 'charts', chartStyle: 'candle' },
    Chart: class { constructor(ctx, config) { this.config = config; } destroy() {} },
    fmtTime: () => '3:05 pm',
    setTimeout: () => 1,
    clearTimeout() {},
    fetchWithTimeout: async (url) => { urls.push(url); return { json: respond(url) }; }
  });
  vm.runInContext(`let priceChart = null; ${html.slice(start, end)}
    var renderChart = renderCandleChart;
    Object.assign(globalThis, { parseCandles, candleState, CANDLE_PROVIDERS, CANDLE_BARS, chart: () => priceChart });`, context);
  return { context, urls, clock, text: (id) => nodes.get(id).textContent };
}

// Newest first, exactly as the exchanges send them.
const ROWS = [
  ['1797984000000', '3612.8', '3620.7', '3589.4', '3605.2', '1'],
  ['1797897600000', '3600', '3633.9', '3574', '3612.7', '1']
];

test('candles are sorted oldest first and impossible rows are dropped', () => {
  const { context } = desk(() => ({}));
  const candles = context.parseCandles([...ROWS, ['1797811200000', '10', '5', '1', '9'], ['x', '1', '1', '1', '1'], null]);
  assert.deepEqual(candles.map((k) => k.t), [1797897600000, 1797984000000]);
  assert.equal(candles[1].h, 3620.7);
  for (const bad of [null, [], [ROWS[0]]]) assert.throws(() => context.parseCandles(bad));
});

test('candlestick chart draws real open/high/low/close and says it is not the shop rate', async () => {
  const { context, urls, text } = desk(() => ({ code: '0', data: ROWS }));
  context.renderChart();
  assert.match(text('chart-caption'), /Loading/);
  await flush();
  const [body, wick] = context.chart().config.data.datasets;
  assert.deepEqual(JSON.parse(JSON.stringify(body.data)), [[3600, 3612.7], [3605.2, 3612.8]]);
  assert.deepEqual(JSON.parse(JSON.stringify(wick.data)), [[3574, 3633.9], [3589.4, 3620.7]]);
  assert.notEqual(body.backgroundColor[0], body.backgroundColor[1], 'rising and falling candles need different colours');
  assert.match(text('chart-caption'), /futures on OKX · US\$ per troy oz · Market guide only, not our shop rate/);
  // Frequent rate repaints must neither refetch nor rebuild the chart.
  const drawn = context.chart();
  for (let i = 0; i < 5; i++) context.renderChart();
  assert.equal(urls.length, 1);
  assert.equal(context.chart(), drawn);
});

test('candles fall back to Bybit, and an outage never shows invented prices', async () => {
  const backup = desk((url) => (url.includes('okx') ? { code: '51001', data: [] } : { retCode: 0, result: { list: ROWS } }));
  backup.context.renderChart();
  await flush();
  assert.match(backup.text('chart-caption'), /futures on Bybit/);

  const down = desk(() => { throw new Error('offline'); });
  down.context.renderChart();
  await flush();
  assert.equal(down.context.chart(), null);
  assert.match(down.text('chart-caption'), /could not load/);
  down.context.renderChart();
  assert.equal(down.urls.length, 2, 'failures must not be retried on every repaint');
});

test('saved candles are marked as saved when a refresh fails', async () => {
  let online = true;
  const d = desk(() => { if (!online) throw new Error('offline'); return { code: '0', data: ROWS }; });
  d.context.renderChart();
  await flush();
  online = false;
  d.clock.now += 61_000;
  d.context.renderChart();
  await flush();
  assert.ok(d.context.chart());
  assert.match(d.text('chart-caption'), /^Saved at 3:05 pm, could not refresh/);
});

test('candlestick hosts are allowed by the CSP and candles never price the board', () => {
  const allowed = new Set(html.match(/connect-src([^;]*)/)[1].trim().split(/\s+/));
  const { context } = desk(() => ({}));
  assert.equal(context.CANDLE_PROVIDERS.length, 2);
  for (const provider of context.CANDLE_PROVIDERS) {
    const { origin } = new URL(provider.url('XAU', context.CANDLE_BARS['1D']));
    assert.ok(allowed.has(origin), `${provider.name} (${origin}) must be in connect-src`);
  }
  assert.ok(html.includes('data-chart-style="candle"'));
  assert.doesNotMatch(html.slice(start, end), /state\.prices|computeCityPrices|state\.history/);
});
