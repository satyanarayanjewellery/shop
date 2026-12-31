import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// The storefront ships as separate classic files: markup in index.html, styles in styles.css,
// code in app.js (theme toggle in customer-theme.js), and the Admin Studio is added by app.js on
// first reveal. The helpers below hand each part out under the name the suite has always used.
const htmlUrl = new URL('../index.html', import.meta.url);
const appUrl = new URL('../app.js', import.meta.url);
const stylesUrl = new URL('../styles.css', import.meta.url);
const themeUrl = new URL('../customer-theme.js', import.meta.url);
const { customerAdminSuiteMarkup, customerEverything } = await import('../scripts/lib/app-source.mjs');

// The page's markup, and only that.
async function loadHtml() {
  return readFile(htmlUrl, 'utf8');
}

// The storefront's code (app.js).
async function loadJs() {
  return readFile(appUrl, 'utf8');
}

// The storefront's code as one classic-script scope: app.js followed by customer-theme.js, in
// document order — where `sj-customer-theme`, the theme toggle and the app constants now live.
async function loadCode() {
  return `${await readFile(appUrl, 'utf8')}\n${await readFile(themeUrl, 'utf8')}`;
}

// The storefront stylesheet (styles.css).
async function loadCss() {
  return readFile(stylesUrl, 'utf8');
}

// Markup + styles + code + the Admin Studio markup: every shipped byte of the storefront.
async function loadEverything() {
  return customerEverything();
}

function makeFakeDom(values = {}) {
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) {
      const init = values[id];
      const node = {
        id,
        value: typeof init === 'object' && init !== null && 'value' in init ? init.value : (init ?? ''),
        checked: typeof init === 'object' && init !== null && 'checked' in init ? init.checked : false,
        textContent: '',
        className: '',
        classList: {
          hidden: false,
          toggle(cls, force) { if (cls === 'hidden') this.hidden = Boolean(force); },
          add() {},
          remove() {}
        },
        focus() {},
        removeAttribute() {},
        setAttribute() {}
      };
      nodes.set(id, node);
    }
    return nodes.get(id);
  };
  return {
    document: { getElementById: (id) => getNode(id) },
    getNode
  };
}

const samplePrices = {
  gold999ExGst: 131000, gold999: 134930, gold995ExGst: 130869, gold995: 134795,
  gold916ExGst: 120083, gold916: 123686, gold18ExGst: 98250, gold18: 101177,
  gold999ExGstGram: 13100, gold999Gram: 13493,
  gold995ExGstGram: 13086.9, gold995Gram: 13479.5,
  gold916ExGstGram: 12008.3, gold916Gram: 12368.6,
  gold18ExGstGram: 9825, gold18Gram: 10117.7,
  silver999ExGst: 124000, silver999: 127720,
  silver999ExGstGram: 124, silver999Gram: 127.72,
  silver925ExGst: 114700, silver925: 118141,
  silver925ExGstGram: 114.7, silver925Gram: 118.141,
  silver750ExGst: 93000, silver750: 95790,
  silver750ExGstGram: 93, silver750Gram: 95.79,
  silverMCX: 108000, silverMCXGst: 111240,
  spotGold: 4100, spotSilver: 48, usdInr: 85
};

test('catalogue prices are clearly marked indicative and WhatsApp enquiries ask customers to confirm', async () => {
  const html = await loadJs();
  assert.match(html, /'catalog-price-note': 'ଆନୁମାନିକ ଦର/);
  assert.match(html, /'catalog-price-note': 'संकेतात्मक कीमत/);
  assert.match(html, /priceNum > 0 \? `<span class="shop-price-note">\$\{t\('catalog-price-note'\) \|\| 'Indicative price · confirm today'\}<\/span>` : ''/);
  assert.match(html, /price > 0 \? \(t\('catalog-price-note'\) \|\| 'Indicative price · please confirm today'\) : ''/);
});

test('head has SEO, social and PWA hooks', async () => {
  const html = await loadHtml();
  for (const part of [
    'name="description"',
    'name="theme-color"',
    'property="og:title"',
    'property="og:description"',
    'name="twitter:card"',
    'rel="manifest" href="manifest.webmanifest"',
    'rel="apple-touch-icon"',
    'application/ld+json',
    'JewelryStore'
  ]) assert.ok(html.includes(part), part);
});

test('share and freshness controls live in the tools view, not on the rates board', async () => {
  const html = await loadHtml();
  const js = await loadJs();
  const css = await loadCss();
  const toolsStart = html.indexOf('<div id="view-tools"');
  const toolsEnd = html.indexOf('<!-- Mobile Bottom Navigation', toolsStart);
  assert.ok(toolsStart >= 0 && toolsEnd > toolsStart);
  const toolsView = html.slice(toolsStart, toolsEnd);

  for (const id of [
    'btn-share-rates', 'btn-share-whatsapp', 'btn-copy-rates', 'btn-print-rates',
    'rates-updated-label', 'rates-stale-badge', 'panel-share'
  ]) assert.ok(toolsView.includes(`id="${id}"`), `tools view: ${id}`);
  assert.ok(toolsView.includes('data-tool-tab="share"'));
  assert.match(js, /const tabs = \['calculator', 'old-gold', 'old-silver', 'history', 'wedding', 'mintu', 'visit', 'share'\]/);

  const ratesView = html.slice(html.indexOf('<div id="view-rates"'), html.indexOf('<div id="view-products"'));
  for (const id of ['btn-share-rates', 'btn-share-whatsapp', 'btn-copy-rates', 'btn-print-rates', 'rates-updated-label', 'rates-stale-badge']) {
    assert.ok(!ratesView.includes(`id="${id}"`), `share control still on rates view: ${id}`);
  }
  assert.ok(html.includes('id="rates-live-region"'));
  assert.ok(html.includes('class="skip-link"'));
  assert.ok(html.includes('href="#main-content"'), 'skip link must land on the main landmark, not one tab');
  assert.ok(css.includes('@media print'));
  assert.ok(css.includes('prefers-reduced-motion'));
});

test('tola units and price alerts ship deliberately', async () => {
  const html = await loadEverything();
  // Tola/bhori is a first-class calculator/exchange unit (one exact shared
  // constant). Price alerts — once removed entirely — ship again as an
  // on-device-only feature under a NEW storage key, while the boot cleanup
  // still deletes the legacy v1 alerts key and its old tile updater stays gone.
  assert.match(html, /const TOLA_TO_GRAMS = 11\.6638038;/, 'tola constant must ship');
  assert.ok(html.includes('<option value="tola">'), 'weight selects must offer tola');
  assert.ok(!html.includes('updateTolaTiles'), 'legacy tola tile updater stays removed');
  assert.ok(!html.includes('TOLA_GRAMS'), 'only the exact TOLA_TO_GRAMS constant ships');
  for (const present of [
    'id="price-alert-panel"', 'id="btn-save-price-alert"', 'id="alert-target-input"',
    'id="alert-metal-select"', 'id="alert-condition-select"',
    'loadPriceAlerts', 'checkPriceAlerts', 'renderPriceAlerts',
    "const PRICE_ALERTS_KEY = 'satyanarayan-price-alerts-v2'"
  ]) assert.ok(html.includes(present), present);
  assert.match(html, /'satyanarayan_price_alerts_v1'\]\.forEach\(key => localStorage\.removeItem\(key\)\)/, 'legacy v1 alerts key cleanup must stay');
});

test('header date/time is rendered at boot and ticks every second', async () => {
  const html = await loadHtml();
  const js = await loadJs();
  assert.ok(html.includes('id="header-live-datetime"'));

  const bootStart = js.indexOf('(function bootApp() {');
  const bootEnd = js.indexOf('})();', bootStart);
  assert.ok(bootStart >= 0 && bootEnd > bootStart);
  const boot = js.slice(bootStart, bootEnd);
  assert.match(boot, /^ {2}bootStep\('renderHeaderDateTime', \(\) => \{ renderHeaderDateTime\(\); \}\);$/m);
  assert.match(boot, /setInterval\(renderHeaderDateTime, 1000\)/);
  assert.ok(!js.slice(0, bootStart).includes('setInterval(renderHeaderDateTime, 1000)'), 'clock interval is only started once');

  const start = js.indexOf('const HEADER_DT_FORMATTER =');
  const end = js.indexOf('function renderMarketHoursUI()', start);
  assert.ok(start >= 0 && end > start);
  const el = { id: 'header-live-datetime', textContent: '--' };
  const context = {
    getEl: (id) => (id === el.id ? el : null),
    setText: (node, value) => { node.textContent = value; }
  };
  const render = vm.runInNewContext(`${js.slice(start, end)}\nrenderHeaderDateTime`, context);
  render();
  assert.match(el.textContent, /IST$/);
  assert.match(el.textContent, /\d{2}:\d{2}:\d{2}/);
});

test('WhatsApp channel link and its styling are preserved', async () => {
  const html = await loadHtml();
  const css = await loadCss();
  assert.match(html, /id="whatsapp-channel-link" href="https:\/\/whatsapp\.com\/channel\/0029Vb9XXVnKgsNmtesNKy1A"/);
  assert.ok(css.includes('.bg-emerald-500\\/20{background-color:rgba(16,185,129,0.2)}'));
  assert.ok(html.includes('S.browser_fallback_url='));
});

test('customer theme toggle supports persistent light and dark modes', async () => {
  const html = await loadHtml();
  const themeJs = await readFile(themeUrl, 'utf8');
  const css = await loadCss();
  assert.match(html, /id="customer-theme-toggle"[^>]*aria-label="Switch to light theme"/);
  assert.match(html, /sj-customer-theme/);
  assert.match(themeJs, /root\.classList\.toggle\('theme-dark'\)/);
  assert.match(themeJs, /setAttribute\('content', isDark \? '#070506' : '#F7F6F2'\)/);
  assert.match(css, /html\.theme-dark \.shop-hero/);
  assert.match(css, /html\.theme-dark \.glass-card/);
});

test('manifest and service worker are valid, referenced, and prevent cache poisoning', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'Satyanarayan Jewellers — Live Gold & Silver Price Desk');
  assert.equal(manifest.theme_color, '#070506');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  assert.ok(manifest.icons.some(i => i.sizes === '192x192'));
  assert.ok(manifest.icons.some(i => i.sizes === '512x512'));
  const sw = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  const swCacheMatch = sw.match(/const CACHE = 'sj-price-desk-v(\d+)';/);
  assert.ok(swCacheMatch && Number(swCacheMatch[1]) >= 16, 'Customer SW CACHE version must be >= 16');
  assert.match(sw, /index\.html/);
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /client\.navigate\(client\.url\)/,
    'a worker update must refresh already-open customer apps, including legacy shells without update listeners');
  assert.match(sw, /!url\.pathname\.includes\('\/admin\/'\)/,
    'customer worker updates must not navigate the separately-scoped Admin PWA');
  const html = await loadJs();
  assert.ok(html.includes("navigator.serviceWorker.register('sw.js')"));

  // Execute sw.js in a mock ServiceWorkerGlobalScope to verify non-OK responses are not cached
  const listeners = {};
  const cacheStore = new Map([['./index.html', { ok: true, type: 'basic', body: 'cached-shell' }]]);
  const cacheApi = {
    put: async (k, v) => { cacheStore.set(typeof k === 'string' ? k : k.url, v); },
    match: async (k) => cacheStore.get(typeof k === 'string' ? k : k.url)
  };
  let nextFetchRes = { ok: false, status: 500, type: 'basic', clone() { return { ...this }; } };
  const navigatedClients = [];
  const windowClients = [
    { url: 'https://example.com/shop/', navigate: async (url) => { navigatedClients.push(url); } },
    { url: 'https://example.com/shop/admin/', navigate: async (url) => { navigatedClients.push(url); } }
  ];
  const swContext = {
    URL,
    self: {
      location: { origin: 'https://example.com', href: 'https://example.com/sw.js' },
      addEventListener: (type, fn) => { listeners[type] = fn; },
      skipWaiting: () => {},
      clients: { claim: async () => {}, matchAll: async () => windowClients }
    },
    caches: {
      open: async () => cacheApi,
      match: async (k) => cacheStore.get(typeof k === 'string' ? k : k.url),
      keys: async () => [],
      delete: async () => true
    },
    fetch: async () => nextFetchRes
  };
  vm.runInNewContext(sw, swContext);

  // A newly activated customer worker refreshes stale customer windows, but leaves Admin PWA open.
  let activation;
  listeners.activate({ waitUntil: (promise) => { activation = promise; } });
  await activation;
  assert.deepEqual(navigatedClients, ['https://example.com/shop/']);

  // 1. Navigation returning HTTP 500 should fall back to cached shell and NOT overwrite cache
  let responded;
  listeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.com/' },
    respondWith: (p) => { responded = p; }
  });
  const navRes = await responded;
  assert.equal(navRes.body, 'cached-shell');
  assert.equal(cacheStore.get('./index.html').body, 'cached-shell');

  // 2. Navigation returning HTTP 200 same-origin: the launch paints the cached shell at once and
  //    the fresh markup replaces it in the cache for the next launch (no network round trip in
  //    front of first paint, which is what keeps Android's launch screen up).
  nextFetchRes = { ok: true, status: 200, type: 'basic', body: 'fresh-shell', headers: { get: () => 'text/html' }, clone() { return { ...this }; } };
  listeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.com/' },
    respondWith: (p) => { responded = p; }
  });
  const freshRes = await responded;
  assert.equal(freshRes.body, 'cached-shell', 'first paint is served from cache');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cacheStore.get('./index.html').body, 'fresh-shell', 'fresh shell replaces the cached copy for the next launch');

  // 3. Statutory duty/GST is policy data: it must bypass stale-while-revalidate so a changed
  //    duty is never masked by a cached copy (which would misprice every rupee figure).
  nextFetchRes = { ok: true, status: 200, type: 'basic', body: '{"gold":{"importDutyPct":15}}', clone() { return { ...this }; } };
  let statutoryResponded;
  listeners.fetch({
    request: { method: 'GET', mode: 'cors', url: 'https://example.com/catalog/statutory-rates.json' },
    respondWith: (p) => { statutoryResponded = p; }
  });
  const statutoryRes = await statutoryResponded;
  assert.equal(statutoryRes.body, '{"gold":{"importDutyPct":15}}', 'statutory rates must come from the network');
});

test('relative-age helper formats ages correctly', async () => {
  const html = await loadJs();
  const start = html.indexOf('function formatRelativeAge(');
  const end = html.indexOf('function updateRatesUpdatedLabel()', start);
  assert.ok(start >= 0 && end > start);
  const source = html.slice(start, end);
  const fn = vm.runInNewContext(`${source}\nformatRelativeAge`, {});
  assert.equal(fn(0), 'just now');
  assert.equal(fn(5000), 'just now');
  assert.equal(fn(45000), '45s ago');
  assert.equal(fn(5 * 60000), '5m ago');
  assert.equal(fn(65 * 60000), '1h 5m ago');
  assert.equal(fn(-1), 'just now');
});

test('share-text builder includes GST and spot lines without tola', async () => {
  const html = await loadJs();
  const start = html.indexOf('function buildRatesShareText()');
  const end = html.indexOf('function announceRates()', start);
  assert.ok(start >= 0 && end > start);
  const source = html.slice(start, end);
  const context = {
    state: { prices: samplePrices, live: { lastSync: new Date('2026-11-25T03:30:00Z') } },
    getCurrentCity: () => ({ name: 'Cuttack', state: 'Odisha' }),
    formatIndianInt: (n) => {
      const neg = n < 0;
      const s = String(neg ? -n : n);
      const len = s.length;
      if (len <= 3) return neg ? '-' + s : s;
      const last3 = s.slice(len - 3);
      let rest = s.slice(0, len - 3);
      let out = '';
      while (rest.length > 2) {
        out = ',' + rest.slice(rest.length - 2) + out;
        rest = rest.slice(0, rest.length - 2);
      }
      return (neg ? '-' : '') + rest + out + ',' + last3;
    },
    fmtINR: (n) => '₹' + (() => {
      const neg = n < 0;
      const s = String(neg ? -n : n);
      const len = s.length;
      if (len <= 3) return neg ? '-' + s : s;
      const last3 = s.slice(len - 3);
      let rest = s.slice(0, len - 3);
      let out = '';
      while (rest.length > 2) {
        out = ',' + rest.slice(rest.length - 2) + out;
        rest = rest.slice(0, rest.length - 2);
      }
      return (neg ? '-' : '') + rest + out + ',' + last3;
    })(Math.round(n)),
    fmtUSD: (n) => '$' + Number(n).toFixed(2),
    // The share card states the duty/GST it was priced with, so this must come from the model.
    statutoryRatesFor: () => ({ importDutyPct: 15, gstPct: 3 }),
    statutoryLabel: () => '15% duty + 3% GST'
  };
  const build = vm.runInNewContext(`${source}\nbuildRatesShareText`, context);
  const text = build();
  for (const part of ['Satyanarayan Jewellers', 'Cuttack', 'Gold (per 10g', '999:', '916 (22K):', 'Silver (per kg', 'MCX estimate', 'Spot:', 'Indicative estimates', '15% duty + 3% GST']) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(text.includes('incl. 3% GST'), 'the GST percentage must come from the statutory model');
  assert.match(text, /₹1,31,000/); // 999 gold per 10g, ex-GST
  assert.ok(!text.toLowerCase().includes('tola'));
});

test('admin tools and two-factor authentication are removed', async () => {
  const html = await loadCode();
  for (const absent of [
    'id="admin-login-modal"', 'id="panel-admin"', 'data-tool-tab="admin"',
    'id="twofa-setup"', 'id="twofa-login-wrap"', 'state.admin', 'adminMult',
    'openAdminModal', 'renderAdminUI', 'Ctrl+Shift+A'
  ]) assert.ok(!html.includes(absent), absent);
  for (const key of ['satyanarayan_admin_pass_v1', 'satyanarayan_admin_offset_v1', 'sj_admin_totp_secret_v1', 'sj_totp_pending']) {
    assert.ok(html.includes(key), `cleanup for ${key}`);
  }
  const markup = await loadHtml();
  for (const tab of ['calculator', 'old-gold', 'old-silver', 'mintu', 'share']) {
    assert.ok(markup.includes(`data-tool-tab="${tab}"`));
    assert.ok(markup.includes(`id="panel-${tab}"`));
  }
});

test('price calculator handles percentage, per-gram, and flat making charges without double percent sign', async () => {
  const html = await loadJs();
  assert.ok((await loadHtml()).includes('<span id="quote-making-pct">8%</span>'), 'markup does not hardcode trailing %');
  const start = html.indexOf('function getPerGramPrice(');
  const end = html.indexOf('function switchToolTab(', start);
  assert.ok(start >= 0 && end > start);
  const source = html.slice(start, end);
  const fmtINR = (n, d = 0) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });

  // Percentage mode (10g 22K, 8% making, 3% GST)
  const domPct = makeFakeDom({
    'calc-metal': '22K', 'calc-weight': '10', 'calc-unit': 'g',
    'calc-making': '8', 'calc-making-type': 'pct', 'calc-gst-toggle': { checked: true }
  });
  const qPct = vm.runInNewContext(`${source}\ncomputeQuote()`, {
    state: { prices: samplePrices }, TROY_OZ_TO_GRAMS: 31.1034768, fmtINR, document: domPct.document
  });
  assert.equal(qPct.baseValue, 120083);
  assert.equal(qPct.makingCharges, 9607);
  assert.equal(qPct.gstAmount, 3891);
  assert.equal(qPct.grandTotal, 133581);
  assert.equal(domPct.getNode('quote-making-pct').textContent, '8%');

  // Per-gram mode (10g 22K, ₹500/g, GST off)
  const domPerG = makeFakeDom({
    'calc-metal': '22K', 'calc-weight': '10', 'calc-unit': 'g',
    'calc-making': '500', 'calc-making-type': 'per_g', 'calc-gst-toggle': { checked: false }
  });
  const qPerG = vm.runInNewContext(`${source}\ncomputeQuote()`, {
    state: { prices: samplePrices }, TROY_OZ_TO_GRAMS: 31.1034768, fmtINR, document: domPerG.document
  });
  assert.equal(qPerG.makingCharges, 5000);
  assert.equal(qPerG.gstAmount, 0);
  assert.equal(domPerG.getNode('quote-making-pct').textContent, '₹500/g');

  // Flat mode
  const domFlat = makeFakeDom({
    'calc-metal': '24K', 'calc-weight': '1', 'calc-unit': '10g',
    'calc-making': '2500', 'calc-making-type': 'flat', 'calc-gst-toggle': { checked: true }
  });
  const qFlat = vm.runInNewContext(`${source}\ncomputeQuote()`, {
    state: { prices: samplePrices }, TROY_OZ_TO_GRAMS: 31.1034768, fmtINR, document: domFlat.document
  });
  assert.equal(qFlat.baseValue, 131000);
  assert.equal(qFlat.makingCharges, 2500);
  assert.equal(domFlat.getNode('quote-making-pct').textContent, '₹2,500 flat');
});

test('old gold exchange applies stone deduction and hallmark vs non-hallmark policy', async () => {
  const html = await loadJs();
  const unitStart = html.indexOf('function unitToGrams(');
  const unitEnd = html.indexOf('function computeQuote(', unitStart);
  const ogStart = html.indexOf('function computeOldGoldExchange()');
  const ogEnd = html.indexOf('function computeOldSilverExchange()', ogStart);
  assert.ok(ogStart >= 0 && ogEnd > ogStart);
  const source = html.slice(unitStart, unitEnd) + '\n' + html.slice(ogStart, ogEnd);
  const fmtINR = (n, d = 0) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });

  const domHm = makeFakeDom({ 'og-purity': '91.6', 'og-weight': '10', 'og-unit': 'g', 'og-stone': '1', 'og-new-bill': '' });
  const resHm = vm.runInNewContext(`${source}\ncomputeOldGoldExchange()`, {
    state: { prices: samplePrices, ogHallmark: true }, TROY_OZ_TO_GRAMS: 31.1034768, fmtINR, document: domHm.document
  });
  assert.equal(resHm.netGrams, 9);
  assert.equal(resHm.deductPct, 0);
  assert.equal(Math.round(resHm.netValue), Math.round(9 * samplePrices.gold916ExGstGram));

  const domNonHm = makeFakeDom({ 'og-purity': '91.6', 'og-weight': '10', 'og-unit': 'g', 'og-stone': '1', 'og-new-bill': '' });
  const resNonHm = vm.runInNewContext(`${source}\ncomputeOldGoldExchange()`, {
    state: { prices: samplePrices, ogHallmark: false }, TROY_OZ_TO_GRAMS: 31.1034768, fmtINR, document: domNonHm.document
  });
  assert.equal(resNonHm.deductPct, 30);
  assert.equal(Math.round(resNonHm.netValue), Math.round(9 * samplePrices.gold916ExGstGram * 0.7));
});

test('market schedule accurately distinguishes weekday open, daily break, and weekend close', async () => {
  const html = await loadJs();
  const start = html.indexOf('const DAY_MAP =');
  const end = html.indexOf('const HEADER_DT_FORMATTER =', start);
  assert.ok(start >= 0 && end > start);
  const getMarketSchedule = vm.runInNewContext(`${html.slice(start, end)}\ngetMarketSchedule`, {
    state: { marketMode: 'INR' }
  });

  // Wed 2026-11-25 06:00 UTC = 11:30 AM IST (MCX open) and 1:00 AM EST (Global Spot open)
  const wed = getMarketSchedule(new Date('2026-11-25T06:00:00Z'));
  assert.equal(wed.globalSpot.isOpen, true);
  assert.equal(wed.indiaMcx.isOpen, true);

  // Wed 2026-11-25 22:30 UTC = 5:30 PM EST (Global Spot daily 1h break)
  const rollover = getMarketSchedule(new Date('2026-11-25T22:30:00Z'));
  assert.equal(rollover.globalSpot.isOpen, false);
  assert.equal(rollover.globalSpot.pillText, 'DAILY BREAK');

  // Sat 2026-11-28 10:00 UTC (Weekend closed for both)
  const sat = getMarketSchedule(new Date('2026-11-28T10:00:00Z'));
  assert.equal(sat.globalSpot.isOpen, false);
  assert.equal(sat.globalSpot.isWeekend, true);
  assert.equal(sat.indiaMcx.isOpen, false);
  assert.equal(sat.indiaMcx.isWeekend, true);
});

test('markdown renderer and avatar sanitizer defend against XSS and placeholder injection', async () => {
  const html = await loadJs();
  const escStart = html.indexOf('function escapeHtml(');
  const escEnd = html.indexOf('\n}', escStart) + 2;
  const mdStart = html.indexOf('function renderMarkdown(');
  const mdEnd = html.indexOf('// =========================================================================\n// MINTU AVATAR', mdStart);
  assert.ok(escStart >= 0 && mdStart >= 0 && mdEnd > mdStart);

  const renderMarkdown = vm.runInNewContext(`${html.slice(escStart, escEnd)}\n${html.slice(mdStart, mdEnd)}\nrenderMarkdown`, {});
  const xssHtml = renderMarkdown('<script>alert(1)</script>\n@@CODEBLOCK_99@@');
  assert.ok(!xssHtml.includes('<script>'));
  assert.ok(xssHtml.includes('&lt;script&gt;'));
  assert.ok(!xssHtml.includes('undefined'));
  assert.ok(xssHtml.includes('@@CODEBLOCK_99@@'));

  const avStart = html.indexOf('function safeAvatarSrc(');
  const avEnd = html.indexOf('function applyMintuAvatar(', avStart);
  assert.ok(avStart >= 0 && avEnd > avStart);
  const safeAvatarSrc = vm.runInNewContext(`const MINTU_DEFAULT_AVATAR = 'data:image/jpeg;base64,DEFAULT';\n${html.slice(avStart, avEnd)}\nsafeAvatarSrc`, {});
  assert.equal(safeAvatarSrc('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(safeAvatarSrc('" onerror="alert(1)'), 'data:image/jpeg;base64,DEFAULT');
  assert.equal(safeAvatarSrc('javascript:alert(1)'), 'data:image/jpeg;base64,DEFAULT');
  assert.equal(safeAvatarSrc('data:image/svg+xml;base64,PHN2Zz4='), 'data:image/jpeg;base64,DEFAULT');
});

test('security, performance, CSS utility, and cleanup regressions stay fixed', async () => {
  const html = await loadHtml();
  const js = await loadJs();
  const css = await loadCss();
  // Chart.js pinned to valid UMD bundle with SRI + CORS
  assert.ok(js.includes("const CHART_JS_SRC = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js'"));
  assert.match(js, /const CHART_JS_INTEGRITY = 'sha384-[A-Za-z0-9+/=]+'/);
  assert.ok(js.includes("s.crossOrigin = 'anonymous'"));
  // An eager remote <script> would run without the SRI check above and bypass the lazy loader
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i);
  // Gemini API key sent in header, never query string
  assert.ok(js.includes("'x-goog-api-key': apiKey"));
  assert.ok(!js.includes(':generateContent?key='));
  // REST fallback uses a 1s cadence with backoff
  assert.ok(js.includes('const REST_FALLBACK_MS = 1'));
  // No missing CSS utility classes, mobile nav hidden in print, no dead elements/probes
  assert.ok(css.includes('.bg-slate-950\\/50{'));
  assert.ok(css.includes('.hover\\:bg-emerald-500\\/25:hover{'));
  const printIdx = css.indexOf('@media print{');
  assert.ok(printIdx >= 0);
  assert.ok(css.slice(printIdx, printIdx + 350).includes('#mobile-nav-bar'));
  assert.ok(!`${html}\n${js}\n${css}`.includes('mintu-agent.gif'));
  assert.ok(!html.includes('id="os-balance-box"'));
  assert.ok(html.includes('alt="Satyanarayan Jewellers Logo"'));
  assert.ok(!html.includes('alt="DK Logo"'));
});

test('computeCityPrices computes Cuttack and city-adjusted gold & silver rates accurately', async () => {
  const html = await loadJs();
  const constantsStart = html.indexOf('const TROY_OZ_TO_GRAMS =');
  const constantsEnd = html.indexOf('const FX_REFRESH_MS =', constantsStart);
  const citiesStart = html.indexOf('const CITIES = {');
  const citiesEnd = html.indexOf('\n};', citiesStart) + '\n};'.length;
  const fnStart = html.indexOf('function computeCityPrices(');
  const fnEnd = html.indexOf('function formatIndianInt(', fnStart);
  assert.ok(constantsStart >= 0 && constantsEnd > constantsStart);
  assert.ok(citiesStart >= 0 && citiesEnd > citiesStart);
  assert.ok(fnStart >= 0 && fnEnd > fnStart);

  const computeCityPrices = vm.runInNewContext([
    html.slice(constantsStart, constantsEnd),
    html.slice(citiesStart, citiesEnd),
    html.slice(fnStart, fnEnd),
    'computeCityPrices'
  ].join('\n'), {});

  const cuttack = computeCityPrices('cuttack', 4100, 48, 85);
  const expectedGoldBase = (4100 * 85 / 31.1034768) * 1.15 * 10 * 1.016;
  const expectedMcxBase = (48 * 85 / 31.1034768) * 1.15 * 1000 * 1.0000;
  // Silver retail board spread is +1.55% (aligned to the All India Bullion 999 silver board);
  // the MCX wholesale benchmark stays at pure landed parity.
  const expectedSilverBase = expectedMcxBase * 1.0155;
  assert.equal(cuttack.gold999ExGst, Math.round(expectedGoldBase));
  assert.equal(cuttack.gold916, Math.round(expectedGoldBase * 1.03 * (22 / 24)));
  assert.equal(cuttack.silverMCXGst, Math.round(expectedMcxBase * 1.03));
  assert.equal(cuttack.silver925ExGst, Math.round(expectedSilverBase * 925 / 999));

  const delhi = computeCityPrices('delhi', 4100, 48, 85);
  assert.ok(delhi.gold999ExGst > cuttack.gold999ExGst);
});

test('jewellery collection supports image/video uploads with admin-only access and safe media URLs', async () => {
  const html = await loadHtml();            // the page's markup
  const js = await loadJs();                // the storefront code
  const css = await loadCss();              // the storefront styles
  const suite = customerAdminSuiteMarkup(); // the Admin Studio markup app.js adds on first reveal
  const everything = await loadEverything();
  const catalogJson = JSON.parse(await readFile(new URL('../catalog/products.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(catalogJson), 'catalog/products.json must be a JSON array');

  // Upload studio and admin modal stay hidden by default for regular visitors,
  // admin login is strictly GitHub token only (no device PIN bypass), and
  // fixed modals live outside </main> so .app-view transforms never trap/clip them.
  // The studio itself is not in the page: app.js adds it, hidden, when Admin Mode is revealed.
  assert.ok(!html.includes('id="admin-studio"'), 'the studio must not ship in the page markup');
  assert.match(suite, /<section id="admin-studio" class="hidden /);
  assert.match(html, /<div id="admin-auth-modal" class="jewel-modal-backdrop hidden"/);
  assert.match(html, /<div id="product-lightbox" class="jewel-modal-backdrop hidden"/);
  assert.ok(!everything.includes('admin-panel-pin'), 'PIN login panel should be removed (token-only admin access)');
  assert.ok(!everything.includes('admin-tab-pin'), 'PIN login tab should be removed (token-only admin access)');
  const mainEndIdx = html.indexOf('</main>');
  assert.ok(mainEndIdx > 0);
  assert.ok(html.indexOf('id="admin-auth-modal"') > mainEndIdx, 'admin-auth-modal must be outside <main>/.app-view');
  assert.ok(html.indexOf('id="product-lightbox"') > mainEndIdx, 'product-lightbox must be outside <main>/.app-view');
  assert.ok(suite.includes('accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"'));

  // Test sanitizeCatalogMediaUrl()
  const sanStart = js.indexOf('function sanitizeCatalogMediaUrl(');
  const sanEnd = js.indexOf('function mediaExtFromFile(', sanStart);
  assert.ok(sanStart >= 0 && sanEnd > sanStart);
  const sanitizeCatalogMediaUrl = vm.runInNewContext(`${js.slice(sanStart, sanEnd)}\nsanitizeCatalogMediaUrl`, {});
  assert.equal(sanitizeCatalogMediaUrl('catalog/media/prod-123-0.webp'), 'catalog/media/prod-123-0.webp');
  assert.equal(sanitizeCatalogMediaUrl('catalog/media/prod-123-1.mp4'), 'catalog/media/prod-123-1.mp4');
  assert.equal(sanitizeCatalogMediaUrl('blob:https://example.com/abc-123'), 'blob:https://example.com/abc-123');
  assert.equal(sanitizeCatalogMediaUrl('catalog/media/../index.html'), '');
  assert.equal(sanitizeCatalogMediaUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeCatalogMediaUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(sanitizeCatalogMediaUrl('https://evil.example/a.jpg'), '');

  // Test verifyGitHubToken() requires repository push permission
  const verStart = js.indexOf('async function verifyGitHubToken(');
  const verEnd = js.indexOf('function blobToBase64(', verStart);
  assert.ok(verStart >= 0 && verEnd > verStart);
  const makeVerify = (mockFetch) => vm.runInNewContext(
    `const CATALOG_REPO_ADMIN = 'satyanarayanjewellery'; const CATALOG_REPO_NAME = 'shop';\n${js.slice(verStart, verEnd)}\nverifyGitHubToken`,
    { fetch: mockFetch }
  );
  const verifyPush = makeVerify(async (url) => {
    if (url.includes('/repos/')) return { ok: true, status: 200, json: async () => ({ permissions: { push: true } }) };
    return { ok: true, status: 200, json: async () => ({ login: 'satyanarayanjewellery' }) };
  });
  const okRes = await verifyPush('  Bearer "github_pat_valid"  ');
  assert.equal(okRes.login, 'satyanarayanjewellery');
  assert.equal(okRes.token, 'github_pat_valid');

  const verifyReadOnly = makeVerify(async () => ({ ok: true, status: 200, json: async () => ({ permissions: { push: false } }) }));
  await assert.rejects(verifyReadOnly('github_pat_ro'), (e) => e.authError === true && /read-only/i.test(e.message));

  const verifyBad = makeVerify(async () => ({ ok: false, status: 401, json: async () => ({}) }));
  await assert.rejects(verifyBad('github_pat_bad'), (e) => e.authError === true && /invalid or expired/i.test(e.message));

  // Test getVisibleCatalogItems() hides local drafts when locked
  const visStart = js.indexOf('function getVisibleCatalogItems()');
  const visEnd = js.indexOf('function renderProducts()', visStart);
  assert.ok(visStart >= 0 && visEnd > visStart);
  const lockedItems = vm.runInNewContext(`${js.slice(visStart, visEnd)}\ngetVisibleCatalogItems()`, {
    productAdmin: { unlocked: false, publishedItems: [{ id: 'pub-1' }], localItems: [{ id: 'loc-1' }] }
  });
  assert.deepEqual(Array.from(lockedItems, (x) => x.id), ['pub-1']);
  const unlockedItems = vm.runInNewContext(`${js.slice(visStart, visEnd)}\ngetVisibleCatalogItems()`, {
    productAdmin: { unlocked: true, publishedItems: [{ id: 'pub-1' }], localItems: [{ id: 'loc-1' }] }
  });
  assert.deepEqual(Array.from(unlockedItems, (x) => x.id), ['loc-1', 'pub-1']);

  // Admin entry button stays hidden for customers until a secret reveal
  assert.match(html, /<button id="btn-admin-access" type="button" class="shop-admin-btn hidden"/);
  assert.ok(css.includes('.shop-admin-btn.hidden{display:none}'),
    'hidden rule must beat .shop-admin-btn display:inline-flex');
  assert.ok(js.includes('ADMIN_ACCESS_REVEAL_KEY'), 'reveal state must persist per tab');
  assert.ok(js.includes("'#admin'"), 'secret #admin URL hash must reveal admin access');
  assert.ok(js.includes('ADMIN_ACCESS_SECRET'), 'secret "admin" key sequence must reveal admin access');
  const lockIdx = js.indexOf("document.getElementById('btn-admin-lock')");
  assert.ok(lockIdx > 0 && js.slice(lockIdx, lockIdx + 400).includes('concealAdminAccess()'),
    'Lock must re-hide admin access');

  // updateAdminStudioUI() drives the admin button visibility
  const uiStart = js.indexOf('function updateAdminStudioUI()');
  const uiEnd = js.indexOf('function adminSuiteMarkup()', uiStart);
  assert.ok(uiStart >= 0 && uiEnd > uiStart);
  const runAdminUi = (adminState, { suiteMounted = false } = {}) => {
    const dom = makeFakeDom();
    let mounts = 0;
    const run = vm.runInNewContext(`${js.slice(uiStart, uiEnd)}\nupdateAdminStudioUI`, {
      document: dom.document,
      productAdmin: adminState,
      // The studio is added to the page by mountAdminSuite(); only a mounted studio can be shown.
      mountAdminSuite: () => { mounts += 1; return suiteMounted; }
    });
    run();
    dom.mounts = mounts;
    return dom;
  };
  const baseAdminState = () => ({
    unlocked: false,
    ghConnected: false,
    ghLogin: '',
    accessRevealed: false,
    publishedItems: [],
    localItems: []
  });

  const lockedDom = runAdminUi(baseAdminState());
  assert.equal(lockedDom.getNode('btn-admin-access').classList.hidden, true,
    'admin button must be hidden for regular visitors');
  assert.equal(lockedDom.getNode('admin-studio').classList.hidden, true);
  assert.equal(lockedDom.getNode('admin-mode-pill').classList.hidden, true);
  assert.equal(lockedDom.getNode('btn-admin-access-label').textContent, 'Admin');
  assert.equal(lockedDom.mounts, 0, 'a regular visitor never gets the studio mounted');

  const revealedDom = runAdminUi({ ...baseAdminState(), accessRevealed: true });
  assert.equal(revealedDom.getNode('btn-admin-access').classList.hidden, false,
    'admin button must appear after the secret reveal');
  assert.equal(revealedDom.getNode('admin-studio').classList.hidden, true,
    'upload studio must stay hidden until admin mode is unlocked');
  assert.equal(revealedDom.mounts, 0, 'a bare reveal leaves the studio closed');
  assert.ok(!js.includes('accessRevealed ? studio : null'), 'a bare reveal must not open the studio either');

  const activeState = { ...baseAdminState(), unlocked: true, ghConnected: true };
  // Without the studio on the page there is nothing to show: the UI asks for it to be mounted.
  assert.equal(runAdminUi(activeState, { suiteMounted: false }).mounts, 1,
    'a remembered, verified session mounts the studio before showing it');
  const activeDom = runAdminUi(activeState, { suiteMounted: true });
  assert.equal(activeDom.getNode('btn-admin-access').classList.hidden, false,
    'admin button must stay visible while admin mode is active');
  assert.equal(activeDom.getNode('admin-mode-pill').classList.hidden, false);
  assert.equal(activeDom.getNode('admin-studio').classList.hidden, false,
    'the mounted studio is shown once admin mode is unlocked');
  assert.equal(activeDom.getNode('btn-admin-access-label').textContent, 'Token Settings');

  // revealAdminAccess()/concealAdminAccess() flip the flag and persist it per tab
  const recStart = js.indexOf('function revealAdminAccess()');
  const recEnd = js.indexOf('function renderPendingMediaPreviews(', recStart);
  assert.ok(recStart >= 0 && recEnd > recStart);
  const recStore = new Map();
  const recProductAdmin = { accessRevealed: false };
  const recSessionStorage = {
    getItem: (k) => (recStore.has(k) ? recStore.get(k) : null),
    setItem: (k, v) => { recStore.set(k, String(v)); },
    removeItem: (k) => { recStore.delete(k); }
  };
  const { revealAdminAccess, concealAdminAccess } = vm.runInNewContext(
    `${js.slice(recStart, recEnd)}\n({ revealAdminAccess, concealAdminAccess })`,
    {
      productAdmin: recProductAdmin,
      sessionStorage: recSessionStorage,
      ADMIN_ACCESS_REVEAL_KEY: 'sj_admin_access_revealed_v1',
      document: makeFakeDom().document,
      updateAdminStudioUI: () => {},
      // A first reveal is what puts the studio on the page.
      mountAdminSuite: () => { revealMounts.push(1); return true; }
    }
  );
  const revealMounts = [];
  revealAdminAccess();
  assert.equal(recProductAdmin.accessRevealed, true);
  assert.equal(recSessionStorage.getItem('sj_admin_access_revealed_v1'), '1');
  assert.ok(revealMounts.length >= 1, 'revealing admin access mounts the studio');
  concealAdminAccess();
  assert.equal(recProductAdmin.accessRevealed, false);
  assert.equal(recSessionStorage.getItem('sj_admin_access_revealed_v1'), null);
});

test('shop drops the shopping bag and Gemstone/Platinum/Diamond', async () => {
  const html = await loadEverything();

  // Shopping bag/cart fully removed — Saved/wishlist stays
  assert.ok(!html.includes('id="shop-cart"'), 'cart drawer must be removed');
  assert.ok(!html.includes('btn-open-cart'), 'My Bag buttons must be removed');
  assert.ok(!html.includes('product-add-bag'), 'Add-to-bag buttons must be removed');
  assert.ok(!html.includes('SHOP_BAG_KEY'), 'bag storage must be removed');
  assert.ok(!html.includes('Add to bag'), 'no "Add to bag" copy may remain');
  assert.ok(!html.includes('shop-cart-shell'), 'cart drawer CSS must be removed');
  assert.ok(!html.includes('renderShopBag'), 'bag renderer must be removed');
  assert.ok(html.includes('product-save-btn'), 'Saved/wishlist must stay');
  assert.ok(html.includes('saved-count-pill'), 'saved count pill must stay');
  assert.ok(html.includes('product-wa-enquire'), 'per-product WhatsApp enquiry must stay');

  // Gemstone / Platinum / Diamond removed from shop filters and admin upload form
  for (const cat of ['Diamond', 'Platinum', 'Gemstone']) {
    assert.ok(!html.includes(`data-prod-cat="${cat}"`), `${cat} filter pill must be removed`);
    assert.ok(!html.includes(`<option>${cat}</option>`), `${cat} upload option must be removed`);
  }
  const markup = await loadHtml();
  assert.ok(markup.includes('data-prod-cat="Gold"') && markup.includes('data-prod-cat="Silver"'),
    'Gold and Silver pills must stay');

});

test('Mintu flows open the chat panel and no dead view alias remains', async () => {
  const html = await loadEverything();
  // Ask Mintu buttons/tiles must land on the Tools view with the Mintu sub-tab active.
  assert.ok(!html.includes("switchAppView('agent')"), 'dead agent alias must not be used');
  const occurrences = html.match(/switchToolTab\('mintu'\)/g) || [];
  assert.ok(occurrences.length >= 4, 'quote, old-gold, old-silver and news flows must open Mintu');
});

// The inline sheet is hand-written Tailwind: any utility the markup uses but the sheet
// never defines is silently inert. That is what stacked the 7-tab bottom nav into one
// column on phones, so every utility used by markup is now checked against the sheet.
function definedCssNames(css) {
  const names = new Set();
  // Tailwind escapes the variant colon (`hover\:text-white`) and decimals/arbitrary values
  // (`gap-1\.5`, `text-\[8px\]`). Park the escaped colon behind a sentinel so a bare `:`
  // can still end a selector, then normalise every name back to the token markup carries.
  const MARK = '\u0000';
  const parked = css.replace(/\\:/g, MARK);
  for (const match of parked.matchAll(/\.((?:\\[^\s,{}>]|[^\\\s,{}>:])+)/g)) {
    const name = match[1]
      .replace(/::?[a-z-]+(?:\([^)]*\))?$/i, '') // drop trailing :hover / ::placeholder
      .replace(/\\/g, '')
      .split(MARK)
      .join(':');
    if (name) names.add(name);
  }
  return names;
}

function usedClassTokens(sources) {
  const tokens = new Set();
  const add = (value) => {
    for (const token of value.split(/\s+/)) {
      if (token && !token.includes('$') && !token.includes('{') && !token.includes('}')) tokens.add(token);
    }
  };
  for (const source of sources) {
    for (const match of source.matchAll(/\bclass="([^"]*)"/g)) add(match[1]);
    for (const match of source.matchAll(/className = '([^']*)'/g)) add(match[1]);
  }
  return tokens;
}

test('every Tailwind utility used by markup is defined in the storefront stylesheet', async () => {
  const css = await loadCss();
  assert.ok(css.includes('{'), 'storefront stylesheet must exist');
  const defined = definedCssNames(css);
  const knownUtility = /^(?:sm:|md:|lg:|hover:|focus:|active:|group-hover:|selection:|placeholder:|disabled:)?(?:text|bg|border|grid-cols|col-span|gap|space-y|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|min-h|max-w|max-h|rounded|shadow|ring|z|inset|top|bottom|left|right|flex|grid|items|justify|self|font|leading|tracking|opacity|overflow|place|line-clamp|list|object|whitespace|uppercase|tabular-nums|truncate|pointer-events|select|transition|duration|animate|antialiased|sr-only|accent|fill|stroke|no-underline|italic|break|skeleton)(?:-|$)/;
  const markup = await loadHtml();
  const js = await loadJs();
  const missing = [...usedClassTokens([markup, js, customerAdminSuiteMarkup()])]
    .filter((token) => knownUtility.test(token) && !defined.has(token))
    .sort();
  assert.deepEqual(missing, [], `stylesheet is missing: ${missing.join(', ')}`);
});

test('mobile bottom nav is a single 5-tab row that replaces the desktop tabs', async () => {
  const html = await loadHtml();
  const navStart = html.indexOf('id="mobile-nav-bar"');
  assert.ok(navStart >= 0, 'mobile nav must exist');
  const nav = html.slice(navStart, html.indexOf('</nav>', navStart));
  assert.ok(nav.includes('grid grid-cols-5'), 'customer mobile nav must use the 5-column grid');
  const tabs = nav.match(/data-app-view="[a-z]+"/g) || [];
  assert.deepEqual(
    tabs.map((t) => t.slice('data-app-view="'.length, -1)),
    ['charts', 'news', 'rates', 'products', 'tools'],
    'bottom nav must keep exactly the five customer tabs in one row'
  );
  assert.ok(!html.includes('id="view-exchanges"') && !html.includes('id="view-accuracy"'),
    'exchanges and accuracy views must not ship in the customer app');
  // The bar must be hidden from md upward, otherwise it duplicates the desktop tabs.
  assert.ok(/@media \(min-width:768px\)\{#mobile-nav-bar\{display:none\}\}/.test(await loadCss()),
    'mobile nav must be hidden at md and up');
  // Active-tab styling must not rewrite label sizes (it used to inflate them to 10px).
  const js = await loadJs();
  const switchStart = js.indexOf('function switchAppView(');
  assert.ok(switchStart >= 0, 'switchAppView must exist in app.js');
  const switchEnd = js.indexOf('\n}\n', switchStart);
  assert.ok(switchEnd > switchStart, 'switchAppView must be a closed top-level function');
  const switchView = js.slice(switchStart, switchEnd + 2);
  assert.ok(!/lbl\.className\s*=/.test(switchView), 'label sizing must be left to the markup');
  assert.ok(switchView.includes("lbl.classList.toggle('font-semibold', active)"));
});

test('USD/INR feeds are preference-ordered, as-of aware and sanity-guarded', async () => {
  const html = await loadJs();
  const markup = await loadHtml();
  const fxStart = html.indexOf('// USD/INR plausibility band');
  const fxEnd = html.indexOf('const CITIES = {', fxStart);
  assert.ok(fxStart >= 0 && fxEnd > fxStart, 'FX feed block must be locatable');

  const { FX_TIERS, extractFxAsOf, validateUsdInr } = vm.runInNewContext(
    [
      html.slice(fxStart, fxEnd),
      '({ FX_TIERS, extractFxAsOf, validateUsdInr })'
    ].join('\n'),
    { Number, Date, Math, JSON, Infinity }
  );

  // Deterministic preference: live mid-market quotes first (raced), then the dated daily
  // fallbacks (open.er-api, exchangerate-api, floatrates), the duplicated currency-api CDNs,
  // and the stale ECB T+1 fix (Frankfurter) last.
  // (JSON compare: vm-context arrays/objects don't share prototypes with this realm.)
  assert.equal(JSON.stringify(FX_TIERS.map((tier) => tier.map((p) => p.name))),
    JSON.stringify([['currency-converter.live', 'fxapi.app'], ['open.er-api', 'exchangerate-api', 'floatrates'], ['jsDelivr', 'Cloudflare'], ['Frankfurter']]));
  // Live providers must be flagged so the app polls them at 1-minute cadence and labels them live.
  for (const p of FX_TIERS[0]) assert.equal(p.live, true, `${p.name} must carry live: true`);
  for (const tier of FX_TIERS.slice(1)) for (const p of tier) {
    assert.ok(!p.live, `${p.name} is a daily reference feed and must not be flagged live`);
  }
  for (const tier of FX_TIERS) for (const p of tier) {
    assert.equal(typeof p.parse, 'function', `${p.name} needs a parse`);
    assert.equal(typeof p.parseAsOf, 'function', `${p.name} needs parseAsOf so the UI can show the rate's as-of date`);
  }

  // as-of extraction for each provider's real payload shape
  const allProviders = FX_TIERS.flat();
  const findProvider = (name) => {
    const p = allProviders.find((x) => x.name === name);
    assert.ok(p, `${name} must exist in FX_TIERS`);
    return p;
  };
  const erApi = findProvider('open.er-api');
  assert.equal(extractFxAsOf(erApi, { time_last_update_unix: 1795737751 }), 1795737751000);
  assert.equal(extractFxAsOf(erApi, { time_last_update_utc: 'Fri, 27 Nov 2026 00:02:31 +0000' }), Date.parse('Fri, 27 Nov 2026 00:02:31 +0000'));
  const frf = findProvider('Frankfurter');
  assert.equal(extractFxAsOf(frf, { date: '2026-11-26' }), Date.parse('2026-11-26T00:00:00Z'));
  const cdn = findProvider('jsDelivr');
  assert.equal(extractFxAsOf(cdn, { date: '2026-11-26' }), Date.parse('2026-11-26T00:00:00Z'));
  const live = findProvider('currency-converter.live');
  assert.equal(extractFxAsOf(live, { data: { quotes: { INR: { as_of: '2026-11-27T06:46:16+00:00' } }, generated_at: '2026-11-27T06:46:24+00:00' } }), Date.parse('2026-11-27T06:46:16+00:00'));
  assert.equal(extractFxAsOf(findProvider('fxapi.app'), { timestamp: '2026-11-27T06:40:38.607Z' }), Date.parse('2026-11-27T06:40:38.607Z'));
  const eraV4 = findProvider('exchangerate-api');
  assert.equal(extractFxAsOf(eraV4, { time_last_updated: 1795737751 }), 1795737751000);
  assert.equal(extractFxAsOf(eraV4, { date: '2026-11-26' }), Date.parse('2026-11-26T00:00:00Z'));
  const frt = findProvider('floatrates');
  assert.equal(extractFxAsOf(frt, { inr: { date: 'Thu, 26 Nov 2026 16:55:11 GMT' } }), Date.parse('Thu, 26 Nov 2026 16:55:11 GMT'));
  assert.equal(extractFxAsOf(frt, {}), null, 'floatrates without an INR stamp must yield null');
  assert.equal(extractFxAsOf(erApi, {}), null, 'missing timestamp must yield null, not NaN');
  // New tier-1 backups must decode their real payload shapes (never coerce missing data to 0).
  assert.equal(eraV4.parse({ rates: { INR: 92.64 } }), 92.64);
  assert.ok(Number.isNaN(eraV4.parse({})), 'exchangerate-api without INR must not decode to 0');
  assert.equal(frt.parse({ inr: { rate: '92.70658037', date: 'Thu, 10 Dec 2026 16:55:11 GMT' } }), 92.70658037);
  assert.ok(Number.isNaN(frt.parse({})), 'floatrates without INR must not decode to 0');
  assert.equal(extractFxAsOf(erApi, { time_last_update_unix: 'garbage' }), null);

  // Sanity guard: plausible band + max move vs previous rate
  assert.equal(validateUsdInr(92.52, null).ok, true);
  assert.equal(validateUsdInr(92.52, null).value, 92.52);
  assert.equal(validateUsdInr(94.0, 92.5).ok, true, 'a normal intraday-scale move must pass');
  assert.equal(validateUsdInr(94.0, 92.5).value, 94.0);
  assert.equal(validateUsdInr(9.25, null).reason, 'band');
  assert.equal(validateUsdInr(150, null).reason, 'band');
  assert.equal(validateUsdInr(0, null).reason, 'value');
  assert.equal(validateUsdInr(NaN, null).reason, 'value');
  assert.equal(validateUsdInr(95.5, 92.5).reason, 'move', '>2% jump in one refresh must be rejected');
  assert.equal(validateUsdInr(89.0, 92.5).reason, 'move', '>2% drop in one refresh must be rejected');
  assert.equal(validateUsdInr(92.5, 0).ok, true, 'a zero/absent previous rate must not trip the move guard');

  // The guard and as-of stamp must actually be wired into the live sync path
  assert.ok(html.includes('validateUsdInr(res.val, state.live.usdInr)'), 'syncLiveAPIs must validate via validateUsdInr');
  assert.ok(html.includes('state.live.usdInrAsOf = res.asOf || null'), 'sync must store the payload as-of timestamp');
  assert.ok(html.includes('usdInrAsOf: state.live.usdInrAsOf || null'), 'cached rates must persist the as-of timestamp');
  assert.ok(markup.includes('id="news-ticker-inr-label"'), 'the news ticker must carry an FX as-of label');
});

test('the rates screen applies translucent blur to the top and bottom chrome', async () => {
  const html = await loadCss();
  assert.ok(html.includes('html.theme-dark:root #app-header{background:rgba(74,10,34,.78)!important;border-bottom:0!important;backdrop-filter:blur(14px);'));
  assert.ok(html.includes('#mobile-nav-bar{border-top-width:0!important;border-top-color:transparent!important;background:rgba(48,16,32,.82)!important;backdrop-filter:blur(14px);'));
});

test('the rates screen removes the gold divider above mobile navigation', async () => {
  const html = await loadCss();
  assert.ok(html.includes('#mobile-nav-bar{border-top-width:0!important;border-top-color:transparent!important;background:rgba(48,16,32,.82)!important;'));
});

test('India rates show a standalone USD/INR and metal spot panel above Gold and Silver', async () => {
  const html = await loadHtml();
  const panel = html.indexOf('id="inr-board-usd-inr"');
  const goldCard = html.indexOf('<!-- GOLD CARD -->', panel);
  assert.ok(panel >= 0 && goldCard > panel, 'global USD panel must appear above the India metal cards');
  for (const id of ['inr-board-gold-usd', 'inr-board-silver-usd']) assert.ok(html.includes(`id="${id}"`), `missing global spot display: ${id}`);
  const js = await loadJs();
  assert.match(js, /inr-board-gold-usd['\"\)]?[^\n]*fmtUSD\(p\.spotGold\)/);
  assert.match(js, /inr-board-silver-usd['\"\)]?[^\n]*fmtUSD\(p\.spotSilver\)/);
  assert.match(js, /inr-board-usd-inr['\"\)]?[^\n]*fmtINR\(p\.usdInr, 2\)/);
});

test('News refresh is throttled, cache-invalidated, and paints one stable batch', async () => {
  const html = await loadJs();
  assert.match(html, /const NEWS_CACHE_TTL_MS = 15 \* 60 \* 1000/);
  assert.match(html, /const NEWS_CACHE_VERSION = 'v7'/);

  const loadStart = html.indexOf('async function loadLiveNews(isManual = false)');
  const loadEnd = html.indexOf('function scheduleNewsRefresh()', loadStart);
  assert.ok(loadStart >= 0 && loadEnd > loadStart, 'loadLiveNews must exist');
  const loadBody = html.slice(loadStart, loadEnd);
  const batchStart = loadBody.indexOf('const handleBatch = (res) => {');
  const batchEnd = loadBody.indexOf('\n  };', batchStart);
  assert.ok(batchStart >= 0 && batchEnd > batchStart, 'provider batch handler must exist');
  assert.ok(!loadBody.slice(batchStart, batchEnd).includes('renderNewsList()'), 'provider responses must not repaint the entire card list individually');
  assert.match(loadBody, /finally\s*\{[\s\S]*?renderNewsList\(\)/, 'the complete feed should repaint once after providers settle');
});

// ---------------------------------------------------------------------------
// LIVE USD/INR ENGINE — gold & silver INR prices must always be calculated from
// the freshest live mid-market rupee rate, with daily feeds only as a backstop.
// ---------------------------------------------------------------------------
async function loadFxEngine({ fetchFromTiers, state, now = () => 1_000_000 }) {
  const html = await loadJs();
  const engineStart = html.indexOf('// LIVE USD/INR ENGINE');
  const engineEnd = html.indexOf('async function syncLiveAPIs(', engineStart);
  assert.ok(engineStart >= 0 && engineEnd > engineStart, 'live FX engine block must be locatable');
  const constantsStart = html.indexOf('const TROY_OZ_TO_GRAMS =');
  const constantsEnd = html.indexOf('const WS_PROVIDERS =', constantsStart);
  const citiesStart = html.indexOf('const CITIES = {');
  const citiesEnd = html.indexOf('\n};', citiesStart) + '\n};'.length;
  const computeStart = html.indexOf('function computeCityPrices(');
  const computeEnd = html.indexOf('function formatIndianInt(', computeStart);
  const fxStart = html.indexOf('// USD/INR plausibility band');
  const fxEnd = html.indexOf('const CITIES = {', fxStart);
  assert.ok(constantsStart >= 0 && constantsEnd > constantsStart);
  assert.ok(citiesStart >= 0 && citiesEnd > citiesStart);
  assert.ok(computeStart >= 0 && computeEnd > computeStart);
  assert.ok(fxStart >= 0 && fxEnd > fxStart);

  const renders = [];
  const persisted = [];
  const timers = [];
  const fakeDate = class extends Date { static now() { return now(); } };
  const sandbox = {
    Number, Date: fakeDate, Math, JSON, Infinity, Promise, console,
    state,
    fetchFromTiers,
    fmtTime: () => '12:00',
    renderPriceCards: (dirs) => renders.push(dirs),
    updateRatesUpdatedLabel: () => {},
    renderChart: () => {},
    updateAllTools: () => {},
    renderNewsTicker: () => {},
    persistCachedRates: (...args) => persisted.push(args),
    document: { hidden: false },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {}
  };
  vm.runInNewContext([
    html.slice(constantsStart, constantsEnd),
    html.slice(citiesStart, citiesEnd),
    html.slice(computeStart, computeEnd),
    html.slice(fxStart, fxEnd),
    html.slice(engineStart, engineEnd),
    'globalThis.__engine = { refreshLiveFx, applyLiveFxToPrices, scheduleFxSync };'
  ].join('\n'), sandbox);
  return { engine: sandbox.__engine, renders, persisted, timers, sandbox };
}

function makeFxState(overrides = {}) {
  return {
    cityId: 'cuttack',
    marketMode: 'INR',
    activeView: 'rates',
    history: [],
    prices: null,
    live: {
      spotGold: 4100, spotSilver: 48, usdInr: null,
      lastFxSync: 0, lastFxAttempt: 0, isFxFetching: false, fxTimerId: null,
      fxSource: '', fxLive: false, usdInrAsOf: null,
      ...overrides
    }
  };
}

test('live FX engine prices gold & silver from the live mid-market tier and reprices immediately', async () => {
  const clock = 1_000_000;
  const calls = [];
  let rate = 92.9;
  const state = makeFxState();
  const { engine, renders, persisted } = await loadFxEngine({
    now: () => clock,
    state,
    fetchFromTiers: async (tiers) => {
      calls.push(tiers.map((t) => t.map((p) => p.name)));
      return { val: rate, source: 'currency-converter.live', asOf: clock - 30_000, live: true };
    }
  });

  const first = await engine.refreshLiveFx(true);
  assert.equal(first, 92.9);
  assert.equal(state.live.usdInr, 92.9);
  assert.equal(state.live.fxLive, true);
  assert.equal(state.live.fxSource, 'currency-converter.live');
  // Only the live mid-market tier is raced — daily feeds are not consulted when live works.
  assert.equal(JSON.stringify(calls), JSON.stringify([[['currency-converter.live', 'fxapi.app']]]));
  // Gold & silver are repriced from the live rate right away (no metal sync needed).
  const expectedGold = Math.round((4100 * 92.9 / 31.1034768) * 1.15 * 10 * 1.016 * 1.03);
  const expectedSilver = Math.round((48 * 92.9 / 31.1034768) * 1.15 * 1000 * 1.0155 * 1.03);
  assert.equal(state.prices.gold999, expectedGold);
  assert.equal(state.prices.silver999, expectedSilver);
  assert.equal(state.prices.usdInr, 92.9);
  assert.equal(state.history.length, 1);
  assert.equal(persisted.length, 1);

  // Rupee weakens → every INR price moves up and the board flashes upward.
  rate = 93.1;
  const second = await engine.refreshLiveFx(true);
  assert.equal(second, 93.1);
  assert.ok(state.prices.gold999 > expectedGold, 'gold must reprice with the weaker rupee');
  assert.ok(state.prices.silver999 > expectedSilver, 'silver must reprice with the weaker rupee');
  assert.equal(JSON.stringify(renders[renders.length - 1]), JSON.stringify({ gold: 1, silver: 1 }));

  // Rupee strengthens → prices move down, flash downward.
  rate = 92.7;
  await engine.refreshLiveFx(true);
  assert.ok(state.prices.gold999 < expectedGold);
  assert.equal(JSON.stringify(renders[renders.length - 1]), JSON.stringify({ gold: -1, silver: -1 }));
});

test('live FX engine retries the live tier every minute even while a daily fallback rate is held', async () => {
  let clock = 1_000_000;
  const calls = [];
  // Held rate: a daily reference fetched 1 minute ago (well inside the 15-min horizon).
  const state = makeFxState({ usdInr: 92.5, fxLive: false, fxSource: 'open.er-api', lastFxSync: clock - 60_000, lastFxAttempt: clock - 61_000 });
  const { engine } = await loadFxEngine({
    now: () => clock,
    state,
    fetchFromTiers: async (tiers) => {
      calls.push(tiers.map((t) => t.map((p) => p.name)));
      throw new Error('live tier down');
    }
  });

  const kept = await engine.refreshLiveFx(false);
  assert.equal(kept, 92.5, 'a fresh daily fallback rate must be kept while live is down');
  assert.equal(state.live.usdInr, 92.5);
  // Only the live tier was retried — the daily APIs are NOT re-hammered every minute.
  assert.equal(JSON.stringify(calls), JSON.stringify([[['currency-converter.live', 'fxapi.app']]]));

  // One minute later the live tier is retried again (not parked for 15 minutes).
  clock += 61_000;
  await engine.refreshLiveFx(false);
  assert.equal(calls.length, 2, 'live tier must be retried at the 1-minute cadence');
  assert.equal(JSON.stringify(calls[1]), JSON.stringify([['currency-converter.live', 'fxapi.app']]));

  // Once the held rate goes stale (> 15 min), daily tiers backstop it.
  clock += 16 * 60_000;
  state.live.lastFxSync = clock - 16 * 60_000;
  const dailyCalls = [];
  const { engine: engine2 } = await loadFxEngine({
    now: () => clock,
    state,
    fetchFromTiers: async (tiers) => {
      dailyCalls.push(tiers.map((t) => t.map((p) => p.name)));
      if (dailyCalls.length === 1) throw new Error('live tier down');
      return { val: 92.7, source: 'open.er-api', asOf: clock - 3_600_000, live: false };
    }
  });
  const backstop = await engine2.refreshLiveFx(false);
  assert.equal(backstop, 92.7);
  assert.equal(state.live.fxLive, false);
  assert.equal(dailyCalls.length, 2, 'stale rate must fall back to the daily tiers');
  assert.equal(JSON.stringify(dailyCalls[1]), JSON.stringify([['open.er-api', 'exchangerate-api', 'floatrates'], ['jsDelivr', 'Cloudflare'], ['Frankfurter']]));
});

test('live FX engine keeps the last good rate on garbage feeds and shares one in-flight attempt', async () => {
  const clock = 1_000_000;
  const state = makeFxState({ usdInr: 92.5, lastFxSync: clock - 60_000, lastFxAttempt: clock - 61_000 });
  let calls = 0;
  const { engine } = await loadFxEngine({
    now: () => clock,
    state,
    fetchFromTiers: async () => {
      calls += 1;
      return { val: 150, source: 'currency-converter.live', asOf: clock, live: true }; // outside the band
    }
  });
  const kept = await engine.refreshLiveFx(true);
  assert.equal(kept, 92.5, 'a band-rejected live quote must not reprice the board');
  assert.equal(state.live.usdInr, 92.5);
  assert.equal(state.prices, null, 'no reprice may happen on a rejected quote');

  // Concurrent callers (metal sync + heartbeat) share a single in-flight attempt.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let fetches = 0;
  const state2 = makeFxState();
  const { engine: engine2 } = await loadFxEngine({
    clock,
    state: state2,
    fetchFromTiers: () => { fetches += 1; return gate.then(() => ({ val: 92.9, source: 'fxapi.app', asOf: clock, live: true })); }
  });
  const p1 = engine2.refreshLiveFx(true);
  const p2 = engine2.refreshLiveFx(true);
  assert.equal(p1, p2, 'concurrent refreshes must share one in-flight promise');
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, 92.9);
  assert.equal(r2, 92.9);
  assert.equal(fetches, 1, 'only one network attempt may run at a time');
  assert.equal(state2.live.usdInr, 92.9);
});

test('live FX heartbeat targets 1 ms independent of metal syncs and pauses when hidden', async () => {
  const clock = 1_000_000;
  const state = makeFxState({ usdInr: 92.5, lastFxSync: clock, lastFxAttempt: clock });
  const { engine, timers, sandbox } = await loadFxEngine({
    clock,
    state,
    fetchFromTiers: async () => ({ val: 92.5, source: 'currency-converter.live', asOf: clock, live: true })
  });
  engine.scheduleFxSync();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 1, 'heartbeat must target the live FX cadence (1 ms)');
  // Firing the heartbeat reschedules itself and refreshes the rate.
  timers[0].fn();
  assert.equal(timers.length, 2, 'heartbeat must reschedule itself');
  // Hidden tab: no new timer is armed.
  sandbox.document.hidden = true;
  engine.scheduleFxSync();
  assert.equal(timers.length, 2, 'hidden tab must not arm the heartbeat');
});

test('live FX engine is wired into boot, sync, visibility and the global spot board', async () => {
  const html = await loadHtml(); // the boards' markup
  const js = await loadJs();     // the code that drives them
  // The metal sync delegates FX to the engine and never clobbers the engine-owned rate.
  assert.ok(js.includes('const fxPromise = refreshLiveFx(isInitialConnect || isManual);'), 'syncLiveAPIs must delegate to refreshLiveFx');
  assert.ok(!js.includes('state.live.usdInr = fxRes.value;'), 'syncLiveAPIs must not overwrite the engine-owned rate');
  assert.ok(!js.includes('const needFx ='), 'the old 15-minute FX gate must be gone');
  // Boot starts the dedicated heartbeat.
  const bootStart = js.indexOf('(function bootApp() {');
  const bootEnd = js.indexOf('})();', bootStart);
  const boot = js.slice(bootStart, bootEnd);
  assert.ok(boot.includes('scheduleFxSync();'), 'boot must start the FX heartbeat');
  // Visibility change pauses and resumes the heartbeat.
  const visStart = js.indexOf("document.addEventListener('visibilitychange'");
  const visEnd = js.indexOf('});', visStart);
  const vis = js.slice(visStart, visEnd);
  assert.ok(vis.includes('state.live.fxTimerId'), 'visibility handler must manage the FX timer');
  assert.ok(vis.includes('scheduleFxSync();'), 'visibility handler must resume the heartbeat');
  // The FX strip appears only on the global spot board and reports the rate used for India prices.
  const inrStart = html.indexOf('<section id="inr-rates-section"');
  const usdStart = html.indexOf('<section id="usd-spot-section"');
  const usdEnd = html.indexOf('</section>', usdStart);
  assert.ok(inrStart >= 0 && usdStart > inrStart && usdEnd > usdStart);
  const inrBoard = html.slice(inrStart, usdStart);
  const usdBoard = html.slice(usdStart, usdEnd);
  for (const id of ['usd-spot-fx', 'usd-spot-fx-label', 'usd-spot-fx-value', 'usd-spot-fx-source', 'usd-spot-fx-inrper', 'usd-spot-fx-delta']) {
    assert.ok(usdBoard.includes(`id="${id}"`), `global FX strip: ${id}`);
    assert.ok(!inrBoard.includes(`id="${id}"`));
  }
  assert.ok(usdBoard.includes('rate used for India ₹ prices'));
  assert.ok(!html.includes('id="inr-fx-strip"'));
  assert.ok(js.includes('function renderGlobalFxStrip('));
  const paintStart = js.indexOf('function renderPriceCardsNow(');
  const paintEnd = js.indexOf('function renderNewsTicker(', paintStart);
  const paint = js.slice(paintStart, paintEnd);
  assert.ok(paint.includes('renderGlobalFxStrip();'), 'the global spot paint path must render the FX strip');
  // The engine reprices the whole board (history, flash, cache) when the rupee moves.
  const applyStart = js.indexOf('function applyLiveFxToPrices(');
  const applyEnd = js.indexOf('function scheduleFxSync(', applyStart);
  const apply = js.slice(applyStart, applyEnd);
  assert.ok(apply.includes('computeCityPrices(state.cityId, state.live.spotGold, state.live.spotSilver, state.live.usdInr)'), 'FX moves must recompute gold & silver');
  assert.ok(apply.includes('persistCachedRates('), 'FX reprices must persist the cached rates');
});

// ---------------------------------------------------------------------------
// FAST FIRST PAINT — the desk must not wait for the slowest of three independent
// hosts (or for a blocked tier to time out) before showing a price.
// ---------------------------------------------------------------------------
async function loadTierEngine({ fetchImpl, state }) {
  const html = await loadJs();
  const start = html.indexOf('function parseSwissquoteMid(');
  const end = html.indexOf('// =========================================================================\n// LIVE USD/INR ENGINE');
  assert.ok(start >= 0 && end > start, 'tier engine must be locatable');
  const sandbox = {
    Number, Date, Math, JSON, Infinity, Promise, Error, console, AbortController,
    setTimeout, clearTimeout, fetch: fetchImpl,
    // The engine reads live.spotGold/spotSilver/usdInr to decide what it still needs.
    state: { live: { usdInr: null, spotGold: null, spotSilver: null, ...(state && state.live) } },
    window: { addEventListener: () => {} }
  };
  vm.runInNewContext([
    html.slice(start, end),
    'globalThis.api = { fetchFromTiers, GOLD_TIERS, SILVER_TIERS };'
  ].join('\n'), sandbox);
  return sandbox.api;
}

function makeFetch({ dead = /$^/, latency = 80 }) {
  const calls = [];
  const fetchImpl = (url, opts = {}) => {
    calls.push(url);
    if (dead.test(url)) {
      // Host never answers (ad-blocker / ISP DNS): only our own abort ends the request.
      return new Promise((_, reject) => {
        const fail = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); };
        const sig = opts.signal;
        if (sig) { if (sig.aborted) return fail(); sig.addEventListener('abort', fail, { once: true }); }
      });
    }
    return new Promise((resolve) => setTimeout(() => resolve({
      ok: true,
      json: async () => ({ price: 4100, xau: { usd: 4100 }, xag: { usd: 48 }, usd: { inr: 92.9 }, rate: 92.9, rates: { INR: 92.9 }, date: '2026-11-27' })
    }), latency));
  };
  return { fetchImpl, calls };
}

test('global spot feed list contains only intraday quote providers', async () => {
  const { fetchImpl } = makeFetch({ latency: 30 });
  const api = await loadTierEngine({ fetchImpl, state: {} });
  assert.equal(api.GOLD_TIERS.length, 2, 'physical spot races first, exchange quotes hedge as backup');
  const providers = api.GOLD_TIERS.flat();
  assert.equal(providers.map((p) => p.name).sort().join(','), 'Bybit,Coinbase,OKX,Swissquote,gold-api');
  assert.ok(providers.every((p) => !/currency-api|jsdelivr|cloudflare/i.test(p.url)), 'daily conversion snapshots must not be used as live spot');
  const res = await api.fetchFromTiers(api.GOLD_TIERS);
  assert.equal(res.source, 'gold-api', 'the valid intraday quote provider should supply spot');
  assert.equal(res.val, 4100);
  assert.ok(Number.isFinite(res.ms) && res.ms >= 0, 'the winning provider must report its round-trip in ms');
  // Tier 1 must be exchange spot/ticker mids only — the rung that hedges the physical feeds.
  const backupUrls = api.GOLD_TIERS[1].map((p) => p.url).join(' | ');
  assert.ok(/coinbase/.test(backupUrls) && /bybit/.test(backupUrls) && /okx/.test(backupUrls),
    `tier-1 backups must be intraday exchange feeds, got: ${backupUrls}`);
});

test('spot feed failures do not silently fall back to a daily conversion rate', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    throw new Error('intraday source unavailable');
  };
  const api = await loadTierEngine({ fetchImpl, state: {} });
  await assert.rejects(api.fetchFromTiers(api.GOLD_TIERS), /intraday source unavailable/i);
  assert.equal(calls.length, 5, 'both physical feeds and all three exchange backups are attempted');
  assert.ok(calls.every((url) => /swissquote|gold-api\.com|coinbase|bybit|okx/i.test(url)),  'no daily-rate source should be queried');
});

test('tier-1 exchange backups decode the providers\u2019 real ticker payloads', async () => {
  const { fetchImpl } = makeFetch({ latency: 5 });
  const api = await loadTierEngine({ fetchImpl, state: {} });
  const byName = (tiers, name) => tiers[1].find((p) => p.name === name);
  // Payload shapes captured from the live endpoints (10 Dec 2026).
  const coinbase = byName(api.GOLD_TIERS, 'Coinbase');
  assert.equal(coinbase.parse({ data: { amount: '3722.2390756935927238', base: 'XAU', currency: 'USD' } }), 3722.2390756935927238);
  const bybit = byName(api.GOLD_TIERS, 'Bybit');
  assert.equal(
    bybit.parse({ retCode: 0, retMsg: 'OK', result: { category: 'linear', list: [{ symbol: 'XAUUSDT', bid1Price: '3729.51', ask1Price: '3729.52' }] } }),
    (3729.51 + 3729.52) / 2
  );
  const okx = byName(api.GOLD_TIERS, 'OKX');
  assert.equal(
    okx.parse({ code: '0', data: [{ instType: 'SWAP', instId: 'XAU-USDT-SWAP', bidPx: '3726.9', askPx: '3727' }] }),
    (3726.9 + 3727) / 2
  );
  // Malformed or empty payloads must decode to NaN (rejected by the ladder), never to 0.
  for (const p of api.GOLD_TIERS[1]) assert.ok(Number.isNaN(p.parse({})), `${p.name} must reject an empty payload`);
  for (const p of api.SILVER_TIERS[1]) assert.ok(Number.isNaN(p.parse({})), `silver ${p.name} must reject an empty payload`);
  // Silver backups share the same shapes with XAG symbols.
  const sBybit = byName(api.SILVER_TIERS, 'Bybit');
  assert.equal(sBybit.parse({ result: { list: [{ symbol: 'XAGUSDT', bid1Price: '44.24', ask1Price: '44.25' }] } }), (44.24 + 44.25) / 2);
  const sOkx = byName(api.SILVER_TIERS, 'OKX');
  assert.equal(sOkx.parse({ data: [{ instId: 'XAG-USDT-SWAP', bidPx: '44.2', askPx: '44.21' }] }), (44.2 + 44.21) / 2);
});

test('each metal paints on its own feed and FX hedges instead of blocking the board', async () => {
  const html = await loadJs();
  // Gold and silver must not be gated behind a single all-three-feeds Promise.allSettled paint.
  const syncStart = html.indexOf('async function syncLiveAPIs(');
  const syncEnd = html.indexOf('function scheduleRetrySync(', syncStart);
  const sync = html.slice(syncStart, syncEnd);
  assert.ok(/paintLiveSnapshot\('gold'\)/.test(sync), 'gold must paint as soon as its feed lands');
  assert.ok(/paintLiveSnapshot\('silver'\)/.test(sync), 'silver must paint as soon as its feed lands');
  assert.ok(!/const allOk =/.test(sync), 'no single all-or-nothing gate may hold the board back');
  assert.ok(sync.includes('if (goldOk || silverOk)'), 'one working metal must be enough to be live');
  // The status pill must repaint after the settle decides "live" even when the
  // final paint changed no price (paintLiveSnapshot returns early then) -
  // otherwise it stays stuck showing "Connecting..." beside a live board.
  assert.ok(!sync.includes('if (!havePrices) renderLiveStatusUI()'), 'the live-status repaint must not be gated on missing prices');
  const liveAt = sync.indexOf("state.live.status = havePrices ? 'live' : 'connecting';");
  const repaintAt = sync.indexOf('renderLiveStatusUI();', liveAt);
  assert.ok(liveAt >= 0 && repaintAt > liveAt, 'sync must repaint the status pill after setting the live status');
  // The successful sync records its wall-clock duration for the footer/diagnostics readout.
  assert.ok(sync.includes('state.live.lastFetchMs = elapsedMs'), 'sync must record the fetch duration');
  assert.ok(sync.includes("recordVital('fetch', elapsedMs)"), 'sync must record the fetch duration in diagnostics');
  // A metal feed can fail without leaving the desk stuck on skeletons forever.
  assert.ok(sync.includes('scheduleRetrySync()'), 'a never-connected desk must retry on a timer');
  // Cold-load FX hedges the live tier against the daily ladder with an upgrade path.
  const hedgeStart = html.indexOf('function fetchFxWithHedge(');
  const hedgeEnd = html.indexOf('function refreshLiveFx(', hedgeStart);
  assert.ok(hedgeStart >= 0 && hedgeEnd > hedgeStart, 'fetchFxWithHedge must exist');
  const hedge = html.slice(hedgeStart, hedgeEnd);
  assert.ok(hedge.includes('FX_DAILY_HEDGE_MS'), 'the daily ladder must be hedged in');
  assert.ok(hedge.includes('commitFxRate(fresh, true)'), 'a late live quote must upgrade a daily fallback rate');
  assert.match(html, /const FX_DAILY_HEDGE_MS = \d+;/, 'the hedge delay must be a named constant');
  // Paint may borrow the cached snapshot for the metal that has not arrived yet.
  assert.ok(html.includes('function readCachedRates('), 'cached rates must be readable by the paint path');
});

// ---------------------------------------------------------------------------
// PRICE ACCURACY — every ₹ figure must be traceable to a live quote, the current
// statutory duty/GST, and a value that passed a sanity guard. These tests pin the
// guarantees that make the board's numbers exact rather than merely plausible.
// ---------------------------------------------------------------------------
async function loadStatutoryEngine({ statutory = null } = {}) {
  const html = await loadJs();
  const start = html.indexOf('const TROY_OZ_TO_GRAMS =');
  const end = html.indexOf('const GOLD_RETAIL_PREMIUM =');
  assert.ok(start >= 0 && end > start, 'statutory block must be locatable');
  const helpersStart = html.indexOf('function spotInBand(');
  const helpersEnd = html.indexOf('// Effective statutory rates', helpersStart);
  assert.ok(helpersStart > start && helpersEnd > helpersStart, 'statutory helpers must be locatable');
  const sandbox = { Number, Math, Date, JSON, Infinity, state: { statutory } };
  vm.runInNewContext([
    html.slice(start, end),
    html.slice(helpersStart, helpersEnd),
    'globalThis.api = { DEFAULT_STATUTORY_RATES, INDIA_IMPORT_DUTY_MULTIPLIER, INDIA_GST_MULTIPLIER, statutoryRatesFor, importDutyMultiplier, gstMultiplier, retailPremiumMultiplier, spotInBand, acceptSpot, roundSpot, roundFxRate, statutoryIsStale, SPOT_BANDS, fxFreshness, FX_LIVE_MAX_AGE_MS };'
  ].join('\n'), sandbox);
  return sandbox.api;
}

test('statutory duty & GST match the current Indian law and are data-overridable', async () => {
  const api = await loadStatutoryEngine();
  // 15% effective import duty = 10% BCD + 5% AIDC (Customs Notification 16/2026, 13 May 2026),
  // 3% GST (unchanged by the Sept-2025 GST 2.0 rationalisation). The published data file may
  // intentionally override the compiled board premium (currently +1.6% gold, +1.55% silver).
  assert.equal(api.DEFAULT_STATUTORY_RATES.gold.importDutyPct, 15);
  assert.equal(api.DEFAULT_STATUTORY_RATES.gold.gstPct, 3);
  assert.equal(api.DEFAULT_STATUTORY_RATES.gold.retailPremiumPct, 1.6);
  assert.equal(api.DEFAULT_STATUTORY_RATES.silver.importDutyPct, 15);
  assert.equal(api.DEFAULT_STATUTORY_RATES.silver.gstPct, 3);
  assert.equal(api.DEFAULT_STATUTORY_RATES.silver.retailPremiumPct, 1.55);
  assert.equal(api.INDIA_IMPORT_DUTY_MULTIPLIER, 1.15);
  assert.equal(api.INDIA_GST_MULTIPLIER, 1.03);
  assert.equal(api.importDutyMultiplier('gold'), 1.15);
  assert.equal(api.importDutyMultiplier('silver'), 1.15);
  assert.equal(api.gstMultiplier('gold'), 1.03);
  assert.equal(api.retailPremiumMultiplier('gold'), 1.016);
  assert.equal(api.retailPremiumMultiplier('silver'), 1.0155);

  // The published data file must exist, parse, and agree with the compiled defaults.
  const policy = JSON.parse(await readFile(new URL('../catalog/statutory-rates.json', import.meta.url), 'utf8'));
  for (const metal of ['gold', 'silver']) {
    assert.equal(policy[metal].importDutyPct, api.DEFAULT_STATUTORY_RATES[metal].importDutyPct, metal);
    assert.equal(policy[metal].gstPct, api.DEFAULT_STATUTORY_RATES[metal].gstPct, metal);
    assert.ok(Number.isFinite(policy[metal].retailPremiumPct) && policy[metal].retailPremiumPct >= -10 && policy[metal].retailPremiumPct <= 25, `${metal} published retail spread must be in range`);
    assert.match(policy[metal].effectiveFrom, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(policy[metal].verifiedOn, /^\d{4}-\d{2}-\d{2}$/);
  }

  // A published policy must not contradict itself. The note is prose the owner reads in the Admin
  // form and the desk surfaces to customers, so the number it quotes has to be the number that
  // actually prices the board — a lost decimal point here silently misprices every silver rupee.
  for (const metal of ['gold', 'silver']) {
    const quoted = policy[metal].note.match(/\+([\d.]+)%/);
    assert.ok(quoted, `${metal} note must quote its board spread (e.g. "+1.6% Cuttack retail board spread")`);
    assert.equal(
      Number(quoted[1]),
      policy[metal].retailPremiumPct,
      `${metal} note quotes +${quoted[1]}% but retailPremiumPct is ${policy[metal].retailPremiumPct}`
    );
    // The note is rendered in full by both PWAs; a truncated one reads as a bug to the owner.
    assert.ok(!/\u00d7$/.test(policy[metal].note.trim()), `${metal} note must not end mid-sentence (truncated at a length cap)`);
  }

  // A duty or retail board spread change is a data edit: an override replaces the default for THAT metal only…
  const overridden = await loadStatutoryEngine({
    statutory: {
      gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 0 },
      silver: { importDutyPct: 10, gstPct: 3, retailPremiumPct: 1.75 }
    }
  });
  assert.equal(overridden.importDutyMultiplier('silver'), 1.10);
  assert.equal(overridden.importDutyMultiplier('gold'), 1.15, 'gold must keep its own duty');
  assert.equal(overridden.retailPremiumMultiplier('gold'), 1.0, '0% retail spread restores pure landed parity');
  assert.equal(overridden.retailPremiumMultiplier('silver'), 1.0175, 'silver accepts its own retail board spread');
  // Negative spread (bullion discount) is supported within [-10%, +25%]; out-of-range spreads are ignored.
  const discounted = await loadStatutoryEngine({ statutory: { gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: -1.5 } } });
  assert.equal(discounted.retailPremiumMultiplier('gold'), 0.985);
  const badSpread = await loadStatutoryEngine({ statutory: { gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 90 } } });
  assert.equal(badSpread.retailPremiumMultiplier('gold'), 1.016, 'out-of-range spread must fall back to default');
  // …and an out-of-range duty override is ignored rather than mispricing the shop.
  const garbage = await loadStatutoryEngine({ statutory: { gold: { importDutyPct: 0, gstPct: 3 } } });
  assert.equal(garbage.importDutyMultiplier('gold'), 1.15, 'a 0% duty is not a real Indian rate');
  const nonsense = await loadStatutoryEngine({ statutory: { gold: { importDutyPct: 900, gstPct: 3 } } });
  assert.equal(nonsense.importDutyMultiplier('gold'), 1.15);
  // A missing override must not be coerced to 0 (Number(null) === 0 regression guard).
  const empty = await loadStatutoryEngine({ statutory: {} });
  assert.equal(empty.importDutyMultiplier('gold'), 1.15);
  assert.equal(empty.retailPremiumMultiplier('gold'), 1.016);
  assert.equal(empty.retailPremiumMultiplier('silver'), 1.0155, 'silver default board spread is +1.55%');
  assert.equal(empty.statutoryRatesFor('gold').importDutyPct, 15);
  assert.equal(empty.statutoryRatesFor('gold').retailPremiumPct, 1.6);
  assert.equal(empty.statutoryRatesFor('silver').gstPct, 3);
  assert.equal(empty.statutoryRatesFor('silver').retailPremiumPct, 1.55);
});

test('an FX quote is only labelled live while the provider\'s own as-of is recent', async () => {
  const api = await loadStatutoryEngine();
  const now = Date.parse('2026-11-29T09:00:00Z');
  // Fresh intraday quote → live.
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.fxFreshness(now - 30_000, true, now))),
    { live: true, asOf: now - 30_000, ageMs: 30_000 }
  );
  // The exact case observed in the field: currency-converter.live answered inside the "live" tier
  // while self-reporting as_of ~34 hours earlier. That must NOT be presented as live.
  const delayed = api.fxFreshness(now - 34 * 3600_000, true, now);
  assert.equal(delayed.live, false, 'a 34-hour-old quote cannot be labelled live');
  assert.ok(delayed.ageMs > 33 * 3600_000);
  // The boundary is FX_LIVE_MAX_AGE_MS (10 minutes).
  assert.equal(api.fxFreshness(now - api.FX_LIVE_MAX_AGE_MS, true, now).live, true);
  assert.equal(api.fxFreshness(now - api.FX_LIVE_MAX_AGE_MS - 1, true, now).live, false);
  // A daily reference feed is never live, however fresh its timestamp looks.
  assert.equal(api.fxFreshness(now - 1_000, false, now).live, false);
  // A provider that publishes no timestamp cannot substantiate a live claim.
  assert.equal(api.fxFreshness(null, true, now).live, false);
  assert.equal(api.fxFreshness(NaN, true, now).live, false);
  // Clock skew on the phone (an as-of slightly in the future) must not read as stale.
  assert.equal(api.fxFreshness(now + 60_000, true, now).live, true);

  // Both desks must judge freshness the same way — one shared rule, not a per-screen label.
  const html = await loadJs();
  const adminJs = await readFile(new URL('../admin/app.js', import.meta.url), 'utf8');
  assert.ok(html.includes('function fxFreshness('), 'Customer Desk must expose fxFreshness');
  assert.ok(adminJs.includes('function fxFreshness('), 'Admin Desk must expose fxFreshness');
  assert.ok(!/state\.live\.fxLive \? 'live'/.test(html), 'no screen may call a feed live on the flag alone');
});

test('price math applies duty then retail board spread then GST on top', async () => {
  const html = await loadJs();
  const constStart = html.indexOf('const TROY_OZ_TO_GRAMS =');
  const constEnd = html.indexOf('const CITIES = {');
  const citiesStart = html.indexOf('const CITIES = {');
  const citiesClose = html.indexOf('\n};', citiesStart);
  assert.ok(citiesStart >= 0 && citiesClose > citiesStart, 'CITIES table must be locatable');
  const citiesEnd = citiesClose + '\n};'.length;
  const helpersStart = html.indexOf('function spotInBand(');
  const helpersEnd = html.indexOf('function statutoryLabel(', helpersStart);
  const fnStart = html.indexOf('function computeCityPrices(');
  const fnEnd = html.indexOf('function formatIndianInt(', fnStart);
  const computeCityPrices = vm.runInNewContext([
    html.slice(constStart, constEnd),
    html.slice(citiesStart, citiesEnd),
    html.slice(helpersStart, helpersEnd),
    html.slice(fnStart, fnEnd),
    'computeCityPrices'
  ].join('\n'), {});

  const spotGold = 4100, spotSilver = 48, usdInr = 88;
  const p = computeCityPrices('cuttack', spotGold, spotSilver, usdInr);
  const landedGold = (spotGold * usdInr / 31.1034768) * 1.15;
  const retailGold = landedGold * 1.016;
  const landedSilver = (spotSilver * usdInr / 31.1034768) * 1.15;
  const retailSilver = landedSilver * 1.0155; // +1.55% Cuttack retail board spread
  // ex-GST is the duty-paid landed value + Cuttack retail board spread; GST is 3% ON TOP of it.
  assert.equal(p.gold999ExGst, Math.round(retailGold * 10));
  assert.equal(p.gold999, Math.round(retailGold * 10 * 1.03));
  assert.equal(p.silver999ExGst, Math.round(retailSilver * 1000));
  assert.equal(p.silver999, Math.round(retailSilver * 1000 * 1.03));
  assert.ok(Math.abs(p.gold999 / p.gold999ExGst - 1.03) < 0.0001, 'incl-GST must be 3% above ex-GST');
  assert.ok(Math.abs(p.silver999 / p.silver999ExGst - 1.03) < 0.0001);
  // Per-gram tiles are the per-10g / per-kg prices divided consistently (no rounding drift).
  assert.ok(Math.abs(p.gold999ExGstGram * 10 - retailGold * 10) < 0.01);
  assert.ok(Math.abs(p.silver999ExGstGram * 1000 - retailSilver * 1000) < 0.01);
  // Alloy purities are exact fractions of the 999 base.
  assert.equal(p.gold916ExGst, Math.round(retailGold * 10 * (22 / 24)));
  assert.equal(p.silver925ExGst, Math.round(retailSilver * 1000 * 925 / 999));

  // A silently wrong duty (the Number(null) → 0 bug) would make a ₹1.2 lakh board ~15% cheaper;
  // assert the magnitude so a regression cannot hide behind "close enough".
  assert.ok(p.gold999ExGst > 100000, `gold 999 per 10g looks unlanded: ${p.gold999ExGst}`);
});

test('out-of-domain and wild-jump quotes are rejected instead of repricing the board', async () => {
  const api = await loadStatutoryEngine();
  // Domain: gold USD/oz, silver USD/oz.
  assert.equal(api.acceptSpot(4100, 'gold', null).ok, true);
  assert.equal(api.acceptSpot(48, 'silver', null).ok, true);
  assert.equal(api.acceptSpot(4.1, 'gold', null).reason, 'band', 'a 100x-low gold print must be dropped');
  assert.equal(api.acceptSpot(41000, 'gold', null).reason, 'band');
  assert.equal(api.acceptSpot(0.48, 'silver', null).reason, 'band');
  assert.equal(api.acceptSpot(NaN, 'gold', null).reason, 'band');
  // Jump guard: no real session moves >12% in one print.
  assert.equal(api.acceptSpot(4500, 'gold', 4100).ok, true, 'a normal move must pass');
  assert.equal(api.acceptSpot(4100 * 1.2, 'gold', 4100).reason, 'move');
  assert.equal(api.acceptSpot(4100 * 0.7, 'gold', 4100).reason, 'move');
  // A missing previous value (cold start / offline restore) must not block a genuine quote.
  assert.equal(api.acceptSpot(4800, 'gold', null).ok, true);
  // Accepted values are normalized so a persisted snapshot restores exactly equal.
  assert.equal(api.acceptSpot(4100.123456789, 'gold', null).value, api.roundSpot(4100.123456789));
  assert.equal(api.roundSpot(4100.1) + 0, 4100.1);
  assert.equal(api.roundFxRate(92.1234567891), 92.123457);

  const html = await loadJs();
  // Spot REST guards must remain independent for the concurrent metal ladders.
  // Derivatives are never used to update the board, calibrated or otherwise.
  assert.ok(html.includes("const goldGuard = (val) => acceptSpot(val, 'gold'"), 'REST gold must be guarded');
  assert.ok(html.includes("const silverGuard = (val) => acceptSpot(val, 'silver'"), 'REST silver must be guarded');
  assert.ok(!html.includes('let spotGuard'), 'the guard must be a parameter, never shared module state');
  assert.match(html, /function raceTier\(tier, timeoutMs, guard = null\)/);
  assert.match(html, /function fetchFromTiers\(tiers, forceAll = false, onUpgrade = null, guard = null\)/);
  // The cached snapshot is validated before it can paint.
  const readStart = html.indexOf('\nfunction readCachedRates(');
  const readEnd = html.indexOf('\nfunction hydrateCachedRates(', readStart);
  assert.ok(readStart >= 0 && readEnd > readStart, 'readCachedRates must be locatable');
  const read = html.slice(readStart, readEnd);
  assert.ok(read.includes("spotInBand(cached.spotGold, 'gold')"), 'cached gold must be domain-checked');
  assert.ok(read.includes("validateUsdInr(cached.usdInr, null).ok"), 'cached FX must be validated');
});

test('a restored snapshot is never presented as a live price', async () => {
  const html = await loadJs();
  const markup = await loadHtml();
  const start = html.indexOf('function hydrateCachedRates(');
  const end = html.indexOf('async function fetchWithTimeout(', start);
  assert.ok(start >= 0 && end > start);
  const hydrate = html.slice(start, end);
  // Hydration restores the snapshot's OWN timestamp and provenance…
  assert.ok(hydrate.includes('state.live.cachedTs = Number.isFinite(cached.ts) ? cached.ts : null'));
  assert.ok(hydrate.includes('state.live.hydratedFromCache = true'));
  // …must not claim a live connection…
  assert.ok(!/connected\s*=\s*true/.test(hydrate), 'hydration must not mark the desk live');
  assert.ok(!/lastSync\s*=\s*new Date\(\)/.test(hydrate), 'hydration must not stamp "now" on old data');

  // …and the freshness label reports the age of the DATA, with a "not live" badge.
  const labelStart = html.indexOf('function updateRatesUpdatedLabel()');
  const labelEnd = html.indexOf('function buildRatesShareText(', labelStart);
  const label = html.slice(labelStart, labelEnd);
  assert.ok(label.includes('const liveTs = state.live && state.live.lastSync'), 'live time must be tracked separately');
  assert.ok(label.includes('const cacheTs = Number(state.live && state.live.cachedTs) || 0'), 'cache time must be used');
  assert.ok(label.includes('const fromCache = !liveTs'));
  assert.ok(label.includes('not live'), 'a restored board must say it is not live');
  assert.ok(label.includes('LIVE_TICK_FRESH_MS'), 'staleness must follow tick freshness');
  assert.match(html, /const LIVE_TICK_FRESH_MS = \d+ \* 1000;/);

  // Persisted snapshots are normalized and carry FX provenance + as-of.
  const persistStart = html.indexOf('function persistCachedRates(');
  const persistEnd = html.indexOf('// A restored snapshot is authoritative', persistStart);
  const persist = html.slice(persistStart, persistEnd);
  assert.ok(persist.includes('spotGold: roundSpot(spotGold)'), 'persist must normalize spot');
  assert.ok(persist.includes('usdInr: roundFxRate(usdInr)'), 'persist must normalize FX');
  assert.ok(persist.includes('fxSource: state.live.fxSource'), 'persist must keep FX provenance');
  assert.ok(persist.includes('usdInrAsOf: state.live.usdInrAsOf'), 'persist must keep the FX as-of');

  // A restored snapshot is also surfaced in the UI, not just internally.
  for (const id of ['cache-notice', 'cache-notice-text']) assert.ok(markup.includes(`id="${id}"`), id);
});

test('the statutory duty/GST model flags a stale regime and refuses corrupt data', async () => {
  const api = await loadStatutoryEngine();
  // The compiled regime was verified on 13 May 2026, so it is not stale today…
  assert.equal(api.statutoryIsStale(Date.parse('2026-11-27T00:00:00Z')), false);
  // …but a year on it must ask for re-verification instead of trusting it silently.
  assert.equal(api.statutoryIsStale(Date.parse('2027-06-01T00:00:00Z')), true);

  const html = await loadJs();
  // Loaded at boot and revalidated on a slow cadence.
  assert.ok(html.includes('loadStatutoryRates();'), 'boot must load the statutory data');
  assert.ok(html.includes('STATUTORY_MIN_REFRESH_MS'), 'statutory data must be revalidated');
  assert.ok(html.includes('STATUTORY_RATES_PATH = \'catalog/statutory-rates.json\''));
  // The loader refuses a corrupt/out-of-range policy file rather than pricing off it.
  const sanitizeStart = html.indexOf('function sanitizeStatutoryPayload(');
  const sanitizeEnd = html.indexOf('async function loadStatutoryRates(', sanitizeStart);
  const sanitize = html.slice(sanitizeStart, sanitizeEnd);
  assert.ok(sanitize.includes('duty > 60'), 'duty must be range-checked');
  assert.ok(sanitize.includes('gst > 30'), 'GST must be range-checked');
  assert.ok(sanitize.includes('prem < -10 || prem > 25'), 'retail board spread must be range-checked');
  assert.ok(sanitize.includes('return null'), 'an invalid payload must be rejected wholesale');

  // Execute sanitizeStatutoryPayload & readCachedStatutory directly for spread validation and legacy cache migration.
  const defaultsStart = html.indexOf('const DEFAULT_STATUTORY_RATES =');
  const defaultsEnd = html.indexOf('const STATUTORY_REVIEW_DAYS =', defaultsStart);
  let stored = '';
  const box = {
    Number, JSON,
    STORAGE_KEYS: { statutoryRates: 'satyanarayan_statutory_rates_v1' },
    lsGet: () => stored
  };
  vm.runInNewContext([
    html.slice(defaultsStart, defaultsEnd),
    sanitize,
    'globalThis.out = { sanitizeStatutoryPayload, readCachedStatutory };'
  ].join('\n'), box);

  // Legacy cache without retailPremiumPct inherits compiled defaults and flags legacySchema so network revalidates.
  stored = JSON.stringify({
    fetchedAt: Date.now(),
    rates: {
      gold: { importDutyPct: 15, gstPct: 3, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-27' },
      silver: { importDutyPct: 15, gstPct: 3, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-27' }
    }
  });
  const legacy = box.out.readCachedStatutory();
  assert.equal(legacy.legacySchema, true);
  assert.equal(legacy.rates.gold.retailPremiumPct, 1.6);
  assert.equal(legacy.rates.silver.retailPremiumPct, 1.55);

  // Modern cache with explicit retailPremiumPct is preserved cleanly (including 0% and negative discounts).
  stored = JSON.stringify({
    fetchedAt: Date.now(),
    rates: {
      gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
      silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: -1.25, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
    }
  });
  const current = box.out.readCachedStatutory();
  assert.equal(current.legacySchema, false);
  assert.equal(current.rates.gold.retailPremiumPct, 0);
  assert.equal(current.rates.silver.retailPremiumPct, -1.25);

  // Out-of-range retailPremiumPct rejects the entire policy file.
  assert.equal(box.out.sanitizeStatutoryPayload({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 40 },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 0 }
  }), null);
});

test('the price board cannot sit on stale numbers when the frame clock stalls', async () => {
  const html = await loadJs();
  const start = html.indexOf('function renderPriceCards(');
  const end = html.indexOf('function renderGlobalFxStrip()', start);
  assert.ok(start >= 0 && end > start);
  const paint = html.slice(start, end);
  // A queued frame must always have a timer backstop, otherwise a backgrounded tab / powersave
  // browser keeps the old prices on screen while the desk already holds newer ones.
  assert.ok(paint.includes('queuePriceFrame()'), 'paints must go through the single queue helper');
  assert.match(paint, /priceRenderRaf\s*=\s*requestAnimationFrame\(flushPriceRender\);/);
  assert.ok(paint.includes('PRICE_PAINT_STALL_MS'), 'the stall fallback must be a named constant');
  assert.match(paint, /if \(priceRenderRaf\) flushPriceRender\(\)/, 'a stalled frame must fall back to a timer paint');

  const flushStart = html.indexOf('function flushPriceRender()');
  const flushEnd = html.indexOf('function renderPriceCards(flashDirs', flushStart);
  const flush = html.slice(flushStart, flushEnd);
  // Flushing must clear the backstop timer so ordinary paints do not double-render.
  assert.ok(flush.includes('clearTimeout(priceThrottleTimer)'), 'flush must clear the stall timer');
  assert.match(html, /const PRICE_PAINT_STALL_MS = \d+;/);
});

test('exchange comparison and accuracy checker live only in the admin desk', async () => {
  const html = await loadEverything();
  // The customer storefront must not ship the admin views or their machinery at all.
  for (const marker of [
    'id="view-exchanges"', 'id="view-accuracy"', 'data-app-view="exchanges"', 'data-app-view="accuracy"',
    'renderExchangeComparison', 'renderMarketAccuracy', 'fetchMarketAccuracy', 'computeExchangeRows',
    'EXCHANGE_MARKETS', 'MARKET_FEEDS', 'state.exchanges', 'state.marketAccuracy'
  ]) {
    assert.ok(!html.includes(marker), `customer app must not contain ${marker}`);
  }
  assert.ok(!html.includes('data-admin-view-nav'), 'no admin-only nav hooks should remain');
  assert.ok(html.includes('id="mobile-nav-grid" class="grid grid-cols-5'));
  // The private admin desk still offers both sections.
  const adminHtml = await readFile(new URL('../admin/index.html', import.meta.url), 'utf8');
  assert.ok(adminHtml.includes('data-view="exchanges"'), 'admin desk keeps Exchanges');
  assert.ok(adminHtml.includes('data-view="accuracy"'), 'admin desk keeps Accuracy');
  const adminJs = await readFile(new URL('../admin/app.js', import.meta.url), 'utf8');
  assert.ok(adminJs.includes('function renderExchangeComparison()'));
  assert.ok(adminJs.includes('function renderMarketAccuracy()'));
});


test('rates footer and shop introduction omit the removed copy', async () => {
  const html = await loadHtml();
  const footer = html.slice(html.indexOf('  <footer class="text-[11px]'), html.indexOf('  </footer>') + '      </footer>'.length);
  assert.ok(footer.includes('GSTIN: 21AFNPP7926E1ZC'));
  assert.ok(!footer.includes('footer-sources'));
  assert.ok(!footer.includes('Informational only'));
  assert.ok(!footer.includes('Priced with'));
  const hero = html.match(/<p class="shop-hero-sub">(.*?)<\/p>/)?.[1];
  assert.ok(hero?.includes('showroom pickup.'));
  assert.ok(!hero.includes('insured delivery'));
});


test('collection omits the removed certification and pricing statements', async () => {
  const html = await loadHtml();
  const start = html.indexOf('<section class="shop-gallery"');
  const end = html.indexOf('</section>', start);
  assert.ok(start >= 0 && end > start);
  const gallery = html.slice(start, end);
  assert.ok(gallery.includes('Our Collection'));
  assert.ok(gallery.includes('id="product-list"'));
  assert.ok(!gallery.includes('Every piece is BIS hallmarked'));
  assert.ok(!gallery.includes('Prices shown are indicative'));
});


test('the bullion chart ships a text equivalent for screen readers and offline fallback', async () => {
  const html = await loadHtml();
  const js = await loadJs();
  // A canvas is opaque to assistive tech and stays blank when Chart.js cannot load, so the
  // series must also exist as readable text, wired to the chart's own labels.
  assert.ok(html.includes('role="img" aria-labelledby="chart-title" aria-describedby="chart-caption"'),
    'chart canvas container must expose an accessible name');
  assert.ok(html.includes('id="chart-sr-summary"'), 'the chart needs a text summary node');
  const summaryIdx = html.indexOf('id="chart-sr-summary"');
  assert.ok(html.slice(summaryIdx, summaryIdx + 200).includes('class="sr-only"'), 'the summary must be screen-reader only');

  // The renderer must fill it from the same series it plots.
  const renderStart = js.indexOf('function renderChart() {');
  const renderEnd = js.indexOf('// Canvas colours do not follow CSS', renderStart);
  assert.ok(renderStart >= 0 && renderEnd > renderStart);
  const renderer = js.slice(renderStart, renderEnd);
  assert.ok(renderer.includes("document.getElementById('chart-sr-summary')"));
  assert.match(renderer, /srSummary\.textContent = `\$\{startItem\.year\} to \$\{endItem\.year\}/,
    'the summary must state the plotted range and figures');
});

test('copy regressions stay fixed', async () => {
  const html = await loadJs();
  const legal = await readFile(new URL('../legal.html', import.meta.url), 'utf8');
  const catalog = JSON.parse(await readFile(new URL('../catalog/products.json', import.meta.url), 'utf8'));
  assert.ok(!legal.includes('IGI/IGI-style'), 'the doubled certification acronym must not return');
  assert.ok(legal.includes('lab certificate (IGI, GIA or GRS)'), 'returns must name real laboratories');
  for (const item of catalog) {
    assert.ok(!/^Necles$/i.test(String(item.note || '')), `${item.id}: customer-facing note must be spelled correctly`);
  }
  // Rates shared to WhatsApp must draft to the showroom number, not WhatsApp's own picker.
  assert.ok(html.includes("const url = SJ_SHOP ? SJ_SHOP.whatsappHref(text) : 'https://wa.me/?text='"),
    'share-rates must reuse the profile number');
});

test('rates footer shows sync time, fetch duration and ticks/s alongside GSTIN', async () => {
  const html = await loadHtml();   // the rates footer is page markup
  const js = await loadJs();       // its sync readout is painted by app.js
  const footerStart = html.indexOf('      <footer class="text-[11px]');
  const footerEnd = html.indexOf('      </footer>', footerStart);
  assert.ok(footerStart >= 0 && footerEnd > footerStart, 'rates footer must exist');
  const footer = html.slice(footerStart, footerEnd + '      </footer>'.length);
  assert.ok(footer.includes('id="footer-sync-meta"'));
  assert.ok(footer.includes('GSTIN: 21AFNPP7926E1ZC'));
  assert.ok(!footer.includes('Live WS'));
  assert.ok(!footer.includes('Live Feed'));

  const fmtStart = js.indexOf('function fmtTimeMs(');
  const fmtEnd = js.indexOf('function escapeHtml(', fmtStart);
  const metaStart = js.indexOf('function formatFooterSyncMeta(');
  const metaEnd = js.indexOf('function renderPriceCardsNow(', metaStart);
  assert.ok(fmtStart >= 0 && fmtEnd > fmtStart && metaStart >= 0 && metaEnd > metaStart);

  let rendered = null;
  const state = {
    live: { lastSync: null, lastFetchMs: 0 },
    ws: { connected: false, ticksPerSec: 0 }
  };
  const el = { id: 'footer-sync-meta', textContent: '--:--:--.---' };
  const ctx = vm.createContext({
    Date,
    state,
    getEl: (id) => (id === 'footer-sync-meta' ? el : null),
    setText: (node, val) => { node.textContent = val; rendered = val; }
  });
  vm.runInContext(js.slice(fmtStart, fmtEnd) + '\n' + js.slice(metaStart, metaEnd), ctx);

  assert.equal(ctx.formatFooterSyncMeta(null, 0), '--:--:--.---');
  assert.equal(ctx.formatFooterSyncMeta(new Date('invalid'), 5), '--:--:--.---');

  const sample = new Date(2026, 10, 27, 18, 45, 12, 34);
  assert.equal(ctx.formatFooterSyncMeta(sample, 0), '18:45:12.034');
  assert.equal(ctx.formatFooterSyncMeta(sample, 4), '18:45:12.034 · 4 ticks/s');
  assert.equal(ctx.formatFooterSyncMeta(sample, 0, 412), '18:45:12.034 · 412 ms');
  assert.equal(ctx.formatFooterSyncMeta(sample, 4, 412), '18:45:12.034 · 412 ms · 4 ticks/s');
  assert.equal(ctx.formatFooterSyncMeta(sample, 0, 0), '18:45:12.034');

  // Offline / cached state keeps placeholder.
  ctx.renderFooterSyncMeta();
  assert.equal(rendered, '--:--:--.---');

  // REST sync updates time, the measured fetch duration and (when connected) ticks/s.
  state.live.lastSync = sample;
  state.live.lastFetchMs = 412;
  state.ws.ticksPerSec = 9;
  state.ws.connected = false;
  ctx.renderFooterSyncMeta();
  assert.equal(rendered, '18:45:12.034 · 412 ms');
  assert.equal(el.title, 'Live data fetch took 412 ms');

  // Connected WS appends ticks/s.
  state.ws.connected = true;
  ctx.renderFooterSyncMeta();
  assert.equal(rendered, '18:45:12.034 · 412 ms · 9 ticks/s');

  // Wiring checks: REST sync, price render, WS close, and WS disconnect all refresh the footer readout.
  const syncBody = js.slice(js.indexOf('async function syncLiveAPIs('), js.indexOf('function scheduleRetrySync('));
  assert.ok(syncBody.includes('renderFooterSyncMeta();'));
  const paintBody = js.slice(js.indexOf('function renderPriceCardsNow('), js.indexOf('function updateDeltaBadge('));
  assert.ok(paintBody.includes('renderFooterSyncMeta();'));
  const wsCloseBody = js.slice(js.indexOf('ws.onclose = () => {'), js.indexOf('function disconnectLiveWebSocket('));
  assert.ok(wsCloseBody.includes('renderFooterSyncMeta();'));
  const disconnectBody = js.slice(js.indexOf('function disconnectLiveWebSocket('), js.indexOf('function sanitizeStatutoryPayload('));
  assert.ok(disconnectBody.includes('renderFooterSyncMeta();'));
});

test('the gold room is the default room, and the cream room is one tap away', async () => {
  const html = await loadHtml();
  const css = await loadCss();
  const themeJs = await readFile(themeUrl, 'utf8');

  // --- boot: the gold room is applied unless the visitor explicitly chose the cream room -----
  const boot = html.match(/<script>try\{if\(localStorage\.getItem\('sj-customer-theme'\)(.*?)\)document\.documentElement\.classList\.add\('theme-dark'\)\}catch\{\}<\/script>/);
  assert.ok(boot, 'the pre-paint theme boot script must exist');
  assert.equal(boot[1], "!=='light'", 'the gold room must be the default, not the opt-in');

  // --- the dark room must actually be a full treatment, not a stub ---------------------------
  const darkRules = (css.match(/html\.theme-dark/g) || []).length;
  assert.ok(darkRules > 90, `the gold room needs its full rule set (found ${darkRules})`);
  assert.ok(!css.includes('--ruby-page:'), 'route-specific Ruby page colors must not override the shared theme surface');
  assert.ok(!css.includes('body:has(#view-rates:not(.hidden))'), 'the active view must not swap the page background to an unrelated color');

  // --- first paint must not flash cream: the meta and the manifest claim the gold room -------
  assert.ok(html.includes('<meta name="theme-color" content="#070506" id="theme-color-meta" />'), 'theme-color must match the dark surface at load');
  const manifest = JSON.parse(await readFile(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.theme_color, '#070506');
  assert.equal(manifest.background_color, '#070506');

  // --- the toggle opens the cream room and describes the room you are NOT in -----------------
  assert.ok(themeJs.includes("const dark = () => root.classList.contains('theme-dark');"), 'the toggle must key off the dark room');
  assert.ok(themeJs.includes("button.querySelector('.theme-toggle-label').textContent = isDark ? 'Light' : 'Dark';"), 'the toggle label must name the room it switches to');
  assert.ok(themeJs.includes("button.setAttribute('aria-label', `Switch to ${target} theme`);"), 'the toggle must announce the target room');

  // Its resting markup must match the gold room, or a keyboard user hears the wrong state.
  assert.match(html, /id="customer-theme-toggle"[^>]*aria-pressed="true"/);
  assert.match(html, /<span class="theme-toggle-label">Light<\/span>/);
});

test('saved jewellery can be shared as WhatsApp links without exposing drafts', async () => {
  const html = await loadHtml();
  const js = await loadJs();
  assert.match(html, /id="btn-share-saved"[^>]*Share saved/);
  assert.match(js, /productAdmin\.publishedItems\.filter\(\(item\) => productAdmin\.savedIds\.has\(item\.id\)\)/);
  assert.match(js, /https:\/\/wa\.me\/\?text=\$\{encodeURIComponent\(message\)\}/);
  assert.match(js, /encodeURIComponent\(sku\)/);
  assert.match(js, /addEventListener\('click', shareSavedProducts\)/);
});

test('news ads: sponsored slots render only inside the news feed, labelled, with no third-party ad script', async () => {
  const js = await loadJs();
  const css = await loadCss();
  const html = await loadHtml();

  // The slot system sits immediately before renderNewsList, and only that
  // renderer may insert a sponsored card into a feed.
  const adsStart = js.indexOf('// Sponsored slots — NEWS FEED ONLY.');
  const adsEnd = js.indexOf('function renderNewsList()', adsStart);
  assert.ok(adsStart >= 0 && adsEnd > adsStart, 'the sponsored-slot system must sit immediately before renderNewsList');
  const adsSrc = js.slice(adsStart, adsEnd);
  const renderEnd = js.indexOf('async function loadLiveNews', adsEnd);
  assert.ok(renderEnd > adsEnd, 'renderNewsList must be locatable');
  const renderSrc = js.slice(adsEnd, renderEnd);
  assert.match(renderSrc, /newsAdCardHtml\(adQueue\[adCursor\+\+ % adQueue\.length\]\)/, 'renderNewsList inserts the sponsored card');
  assert.match(renderSrc, /\(idx \+ 1\) % NEWS_AD_EVERY === 0 && idx \+ 1 < filtered\.length/, 'ads are spaced between stories and never trail the feed');
  assert.equal((js.match(/newsAdCardHtml\(/g) || []).length, 2, 'ad renderer: its definition plus the single news-feed call site');
  assert.equal((js.match(/NEWS_ADS/g) || []).length, 2, 'the slot list is defined once and read once');

  // No third-party ad network anywhere, and the shipped CSP still allows no external scripts.
  assert.ok(!js.includes('adsbygoogle') && !js.includes('googlesyndication') && !html.includes('adsbygoogle'), 'no third-party ad script may ship');
  assert.match(html, /script-src 'self'/, 'the CSP must stay self-only');
  assert.ok(!/\b\d{10}\b/.test(adsSrc), 'ad slots must not hardcode a phone number — WhatsApp CTAs use shop-config.js');

  // Functional: run the slot system with the real escape/sanitize helpers.
  const escapeSrc = js.slice(js.indexOf('function escapeHtml(str) {'), js.indexOf('function showToast('));
  const extSrc = js.slice(js.indexOf('function sanitizeExternalUrl(url) {'), js.indexOf('// Host-anchored check: only the real news.google.com origin'));
  const imgSrc = js.slice(js.indexOf('function sanitizeImgUrl(url) {'), js.indexOf('function extractImgFromHtml('));
  assert.ok(escapeSrc && extSrc && imgSrc, 'escape/sanitize helpers must be locatable');
  const shop = {
    profile: { whatsapp: '9999999999' },
    whatsappNumber: () => '9999999999',
    whatsappHref: (text) => `https://wa.me/919999999999?text=${encodeURIComponent(text)}`
  };
  const sandbox = { String, URL, window: { SJShop: shop } };
  vm.runInNewContext([
    escapeSrc, extSrc, imgSrc, adsSrc,
    'globalThis.__ads = { NEWS_ADS, eligibleNewsAds, newsAdCardHtml, NEWS_AD_EVERY };'
  ].join('\n'), sandbox);
  const ads = sandbox.__ads;
  assert.ok(Array.isArray(ads.NEWS_ADS) && ads.NEWS_ADS.length >= 2, 'house slots ship by default');
  assert.ok(ads.NEWS_ADS.some((ad) => ad.id === 'house-shop'), 'the own-shop house slot exists');
  assert.ok(ads.NEWS_ADS.some((ad) => ad.id === 'house-advertise'), 'the advertise-here house slot exists');
  assert.equal(ads.eligibleNewsAds('all').length, ads.NEWS_ADS.length, 'unrestricted slots show on every tab');
  assert.ok(ads.NEWS_AD_EVERY >= 3, 'ads stay sparse inside the feed');

  // The house card is labelled, sponsored-rel and chats to the profile number.
  const house = ads.NEWS_ADS.find((ad) => ad.id === 'house-shop');
  const houseHtml = ads.newsAdCardHtml(house);
  assert.match(houseHtml, /news-ad-card/, 'the card carries the ad styling hook');
  assert.match(houseHtml, />Ad</, 'the Ad badge is visible');
  assert.match(houseHtml, /Sponsored · Satyanarayan Jewellers/, 'the advertiser is named');
  assert.match(houseHtml, /https:\/\/wa\.me\/919999999999\?text=/, 'the CTA uses the configured WhatsApp number');
  assert.match(houseHtml, /rel="sponsored noopener noreferrer"/, 'paid links carry rel=sponsored');

  // Category targeting + escaping + scheme filtering on a hostile slot.
  ads.NEWS_ADS.push({
    id: 'test-gold', advertiser: 'X <b>Y</b>', title: '<script>alert(1)</script>',
    text: 't', url: 'javascript:alert(1)', cta: 'Click', categories: ['gold']
  });
  assert.ok(!ads.eligibleNewsAds('silver').some((ad) => ad.id === 'test-gold'), 'a gold-only slot stays out of the silver tab');
  assert.ok(ads.eligibleNewsAds('gold').some((ad) => ad.id === 'test-gold'), 'a gold-only slot shows on the gold tab');
  const hostileHtml = ads.newsAdCardHtml(ads.NEWS_ADS.find((ad) => ad.id === 'test-gold'));
  assert.doesNotMatch(hostileHtml, /<script>alert/, 'advertiser copy is escaped, never injected');
  assert.match(hostileHtml, /&lt;script&gt;/);
  assert.doesNotMatch(hostileHtml, /javascript:/i, 'non-https advertiser URLs are dropped');
  assert.doesNotMatch(hostileHtml, /news-ad-cta/, 'a slot with no safe destination renders no CTA');

  // A plain https merchant slot renders its link.
  const partnerHtml = ads.newsAdCardHtml({ title: 'Partner offer', advertiser: 'Cafe', text: '', url: 'https://example.com/offer', cta: 'Visit' });
  assert.match(partnerHtml, /href="https:\/\/example\.com\/offer"/);
  assert.match(partnerHtml, /rel="sponsored noopener noreferrer"/);

  // Both rooms style the ad chrome.
  assert.ok(css.includes('.news-ad-badge'), 'the ad badge needs base styling');
  assert.ok(css.includes('html.theme-dark .news-ad-badge'), 'the ad badge needs gold-room styling');
});
