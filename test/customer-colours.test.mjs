import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Markup lives in index.html, colour rules in styles.css, and the chart painter in app.js
// (the theme toggle that tells it to repaint is customer-theme.js).
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
const appJs = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const themeJs = await readFile(new URL('../customer-theme.js', import.meta.url), 'utf8');

test('news cards, metadata and actions have explicit colours in both rooms', () => {
  for (const selector of ['news-card', 'news-title', 'news-meta', 'news-snippet', 'news-read', 'news-ask-mintu', 'news-media']) {
    assert.ok(css.includes(`.${selector}{`) || css.includes(`.${selector}:hover{`), `${selector} needs light styling`);
    assert.ok(css.includes(`html.theme-dark .news-card .${selector}`) || css.includes(`html.theme-dark .${selector}{`), `${selector} needs dark styling`);
  }
  // Selection utilities on the body must not be mistaken for a background or text utility.
  assert.match(css, /:not\(body\)\[class\*="bg-amber-"\]/);
  assert.match(css, /html\.theme-dark :not\(body\)\[class\*="bg-amber-"\]/);
});

test('charts use the current room for axes, legend, silver series and radial borders', () => {
  const start = appJs.indexOf('function renderChart() {');
  const end = appJs.indexOf('// Canvas colours do not follow CSS', start);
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
  vm.runInContext(`${appJs.slice(start, end)}\nthis.render = renderChart; this.chart = () => priceChart;`, ctx);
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
  assert.match(appJs, /addEventListener\('customer-theme-change', \(\) => \{ if \(state\.activeView === 'charts'\) renderChart\(\); \}\)/);
  assert.match(themeJs, /dispatchEvent\(new Event\('customer-theme-change'\)\)/);
});

test('every purity tile wears the same colour — no featured 999 plate', () => {
  // No highlighted variant may return in markup, theme layers, or Ruby tokens.
  const everything = `${html}\n${css}\n${appJs}`;
  assert.ok(!everything.includes('rate-tile-gold-hi'), 'gold 999 must not use a highlighted tile class');
  assert.ok(!everything.includes('rate-tile-silver-hi'), 'silver 999 must not use a highlighted tile class');
  assert.ok(!everything.includes('--ruby-feature'), 'Ruby feature tokens must stay removed');
  assert.ok(!everything.includes('var(--ruby-feature'), 'Ruby feature rule must stay removed');

  // All purity pills in the INR + USD boards share one class per metal:
  // exactly two pill styles total (gold + silver), and 999 uses them too.
  const pills = [...html.matchAll(/<span class="mt-2 block py-1 rounded-lg([^"]*)">([^<]+)<\/span>/g)];
  assert.ok(pills.length >= 30, `expected purity pills, found ${pills.length}`);
  const pillStyles = new Set(pills.map((m) => m[1]));
  assert.equal(pillStyles.size, 2, `purity pills must use one style per metal, found: ${[...pillStyles].join(' | ')}`);
  const pill999 = new Set(pills.filter((m) => m[2] === '999').map((m) => m[1]));
  assert.equal(pill999.size, 2, '999 pills must match the other purities (one gold, one silver style)');
  for (const style of pillStyles) {
    assert.ok(!style.includes('bg-amber-500 text-slate-950'), 'solid gold 999 pill must stay removed');
    assert.ok(!style.includes('bg-slate-200 text-slate-950'), 'solid silver 999 pill must stay removed');
  }

  // Sub-prices under every purity tile share one muted colour.
  const subPrices = [...html.matchAll(/id="(?:gold|silver)-(?:exgst|gst|intl|usd)-[^"]+" class="text-\[9px\] sm:text-\[10px\] ([^ ]+) tabular-nums/g)];
  assert.ok(subPrices.length >= 30, `expected tile sub-prices, found ${subPrices.length}`);
  const subColours = new Set(subPrices.map((m) => m[1]));
  assert.equal(subColours.size, 1, `tile sub-prices must share one colour, found: ${[...subColours].join(', ')}`);
});
