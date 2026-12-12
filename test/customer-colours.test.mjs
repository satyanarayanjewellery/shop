import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

test('news cards, metadata and actions have explicit colours in both rooms', () => {
  for (const selector of ['news-card', 'news-title', 'news-meta', 'news-snippet', 'news-read', 'news-ask-mintu', 'news-media']) {
    assert.ok(html.includes(`.${selector}{`) || html.includes(`.${selector}:hover{`), `${selector} needs light styling`);
    assert.ok(html.includes(`html.theme-dark .news-card .${selector}`) || html.includes(`html.theme-dark .${selector}{`), `${selector} needs dark styling`);
  }
  // Selection utilities on the body must not be mistaken for a background or text utility.
  assert.match(html, /:not\(body\)\[class\*="bg-amber-"\]/);
  assert.match(html, /html\.theme-dark :not\(body\)\[class\*="bg-amber-"\]/);
});

test('charts use the current room for axes, legend, silver series and radial borders', () => {
  const start = html.indexOf('    function renderChart() {');
  const end = html.indexOf('    // Canvas colours do not follow CSS', start);
  assert.ok(start > 0 && end > start);
  let dark = false;
  const elements = new Map();
  const doc = {
    documentElement: { classList: { contains: () => dark } },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { classList: { contains: () => false, toggle() {} }, getContext: () => ({}) });
      return elements.get(id);
    }
  };
  class Chart {
    constructor(ctx, config) { Object.assign(this, config); this.config = config; }
    update() {}
    destroy() {}
  }
  const state = { activeView: 'charts', chartView: 'growthPct', chartStyle: 'area', chartRange: 'ALL', prices: { gold999: 100, gold995: 99, gold916: 92, gold18: 75, silver999: 50 }, history: [] };
  const ctx = vm.createContext({ document: doc, Chart, state, priceChart: null, getHistoricalSeries: () => [{ year: '2000', gold24: 10, silver999: 5 }, { year: '2026', gold24: 100, silver999: 50 }], fmtINR: String, getCurrentCity: () => ({ name: 'Cuttack' }) });
  vm.runInContext(`${html.slice(start, end)}\nthis.render = renderChart; this.chart = () => priceChart;`, ctx);
  ctx.render();
  assert.equal(ctx.chart().options.plugins.legend.labels.color, '#55544E');
  assert.equal(ctx.chart().options.scales.x.ticks.color, '#6E6C63');
  assert.equal(ctx.chart().data.datasets[1].borderColor, '#8A7B7E');
  dark = true;
  ctx.render();
  assert.equal(ctx.chart().options.plugins.legend.labels.color, '#D6C9CC');
  assert.equal(ctx.chart().data.datasets[1].borderColor, '#D6C9CC');
  for (const style of ['doughnut', 'polarArea']) {
    state.chartStyle = style;
    dark = false;
    ctx.render();
    assert.equal(ctx.chart().options.plugins.legend.labels.color, '#55544E');
    assert.equal(ctx.chart().data.datasets[0].borderColor, '#FFFFFF');
    dark = true;
    ctx.render();
    assert.equal(ctx.chart().data.datasets[0].borderColor, '#130B0E');
  }
  assert.match(html, /addEventListener\('customer-theme-change', \(\) => \{ if \(state\.activeView === 'charts'\) renderChart\(\); \}\)/);
  assert.match(html, /dispatchEvent\(new Event\('customer-theme-change'\)\)/);
});
