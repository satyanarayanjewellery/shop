// Shop profile, structured data, catalogue samples, legal pages and admin operations.
//
// These pin the "missing pieces" layer added in v1.0.19:
//   * one editable shop profile (shop-config.js) driving contact/WhatsApp/hours/JSON-LD
//   * published sample catalogue with real media and stock quantities
//   * legal & offline pages, security.txt, sitemap/robots and PWA shortcuts
//   * admin inventory health, audit log, backup restore and client diagnostics

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import vm from 'node:vm';

const file = (rel) => new URL(`../${rel}`, import.meta.url);
const read = (rel) => readFile(file(rel), 'utf8');
const loadJson = async (rel) => JSON.parse(await read(rel));

function loadShopConfig(source) {
  const ctx = vm.createContext({ URL, Date, Number, Math, Array, Object, JSON, String, encodeURIComponent, console });
  vm.runInContext(source, ctx, { filename: 'shop-config.js' });
  assert.ok(ctx.SJShop, 'shop-config.js must expose SJShop');
  return ctx.SJShop;
}

function loadAdminApi(adminJs) {
  const store = new Map();
  const ctx = vm.createContext({
    URL, Date, Intl, Math, Number, String, Array, Object, JSON, Set, Map, RegExp, Error, Promise,
    TextEncoder, TextDecoder, AbortController, console, setTimeout, clearTimeout,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key)
    },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary')
  });
  vm.runInContext(adminJs, ctx, { filename: 'admin/app.js' });
  assert.ok(ctx.__ADMIN_PWA_API__, 'admin/app.js must expose its helper API');
  return { api: ctx.__ADMIN_PWA_API__, store };
}

const configSource = await read('shop-config.js');
const customerHtml = await read('index.html');   // the storefront's markup
const customerJs = await read('app.js');         // the storefront's code (was inline in index.html)
const customerCode = customerHtml + "\n" + customerJs; // "the customer app ships this": either file
const adminHtml = await read('admin/index.html');
const adminJs = await read('admin/app.js');

// ---------------------------------------------------------------------------
// 1. Shop profile
// ---------------------------------------------------------------------------

test('shop profile publishes the owner-supplied contact number without a placeholder', () => {
  const shop = loadShopConfig(configSource);
  const profile = shop.profile;
  assert.equal(profile.name, 'Satyanarayan Jewellers');
  assert.equal(profile.gstin, '21AFNPP7926E1ZC');
  assert.equal(profile.address.locality, 'Cuttack');
  assert.equal(profile.address.region, 'Odisha');
  assert.equal(profile.whatsapp, '9583201185');
  assert.equal(profile.phone, '+91 95832 01185');
  assert.equal(shop.whatsappNumber(), '919583201185');
  assert.equal(shop.telHref(), 'tel:+919583201185');
  assert.equal(profile.email, 'care@satyanarayanjewellers.in', 'email is owner-supplied and published');
  // Owner-supplied showroom address: printed on slips, in JSON-LD and on the storefront strip.
  assert.equal(profile.address.street, 'Plot D37, Sector 7, Markat Nagar (CDA)');
  assert.equal(profile.address.postalCode, '753014');
  assert.ok(Array.isArray(profile.hours) && profile.hours.length === 7, 'one hours entry per day');
  assert.deepEqual([...profile.languages], ['en', 'or', 'hi']);
});

test('WhatsApp numbers normalise to wa.me country-code form and encode the message', () => {
  const shop = loadShopConfig(configSource);
  shop.profile.whatsapp = '98765 43210';
  assert.equal(shop.whatsappNumber(), '919876543210');
  assert.equal(shop.whatsappHref('Hello & hi'), 'https://wa.me/919876543210?text=Hello%20%26%20hi');
  shop.profile.whatsapp = '09876543210';
  assert.equal(shop.whatsappNumber(), '919876543210');
  shop.profile.whatsapp = '+91 98765 43210';
  assert.equal(shop.whatsappNumber(), '919876543210');
  shop.profile.whatsapp = '';
  assert.equal(shop.whatsappNumber(), '', 'unset profile must not invent a number');
  // Without a number the message still opens WhatsApp with the draft text.
  assert.equal(shop.whatsappHref('Hi'), 'https://wa.me/?text=Hi');
});

test('call, email, map and address helpers produce safe contact links', () => {
  const shop = loadShopConfig(configSource);
  assert.equal(shop.telHref(), 'tel:+919583201185');
  assert.equal(shop.mailtoHref('Hi'), 'mailto:care@satyanarayanjewellers.in?subject=Hi');
  shop.profile.phone = '9876543210';
  shop.profile.email = 'care@example.in';
  assert.equal(shop.telHref(), 'tel:+919876543210');
  assert.equal(shop.mailtoHref('Enquiry'), 'mailto:care@example.in?subject=Enquiry');
  assert.match(shop.mapsHref(), /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/);
  const lines = shop.addressLines();
  assert.equal(lines[0], 'Satyanarayan Jewellers');
  assert.ok(lines.some((line) => line.includes('Cuttack, Odisha')));
  assert.equal(lines[lines.length - 1], 'India');
});

test('opening hours resolve in IST, not the visitor timezone, and honour holiday closures', () => {
  const shop = loadShopConfig(configSource);
  // 2026-11-30 is a Monday. 12:00 IST == 06:30 UTC.
  assert.equal(shop.istNow(new Date('2026-11-30T06:30:00Z')).day, 1);
  assert.equal(shop.openState(new Date('2026-11-30T06:30:00Z')).open, true, 'Monday midday is open');
  // 21:30 IST == 16:00 UTC — after the 20:30 close.
  assert.equal(shop.openState(new Date('2026-11-30T16:00:00Z')).open, false, 'Monday night is closed');
  // Sunday 20:00 IST == 14:30 UTC — closed at 18:00.
  assert.equal(shop.openState(new Date('2026-11-29T14:30:00Z')).open, false, 'Sunday closes at 18:00');
  // Sunday 12:00 IST == 06:30 UTC — open.
  assert.equal(shop.openState(new Date('2026-11-29T06:30:00Z')).open, true, 'Sunday midday is open');
  shop.profile.holidayClosures = ['2026-11-30'];
  const holiday = shop.openState(new Date('2026-11-30T06:30:00Z'));
  assert.equal(holiday.open, false);
  assert.equal(holiday.reason, 'holiday');
  // 00:30 IST on 2026-11-30 is 2026-11-29T19:00:00Z in UTC — holiday closure must still match 2026-11-30 IST!
  assert.equal(shop.istNow(new Date('2026-11-29T19:00:00Z')).isoDate, '2026-11-30');
  assert.equal(shop.openState(new Date('2026-11-29T19:00:00Z')).reason, 'holiday');
  // 01:00 IST on 2026-12-01 (2026-11-30T19:30:00Z in UTC) is the next IST day, so no longer the 2026-11-30 holiday.
  assert.equal(shop.istNow(new Date('2026-11-30T19:30:00Z')).isoDate, '2026-12-01');
  assert.equal(shop.openState(new Date('2026-11-30T19:30:00Z')).reason, 'outside');

  shop.profile.email = 'bad?bcc=attacker@example.com';
  assert.equal(shop.mailtoHref('Hi'), '', 'mailtoHref must reject query/header injection in email');
});

test('profile completeness lists exactly the unpublished contact fields', () => {
  const shop = loadShopConfig(configSource);
  // Email and geo are now published (care@satyanarayanjewellers.in, {lat:20.4851,lng:85.8653})
  // so missingFields should return empty immediately.
  assert.deepEqual([...shop.missingFields()], []);
  assert.equal(shop.isConfigured(), true);
});

// ---------------------------------------------------------------------------
// 2. Customer contact, language and structured data
// ---------------------------------------------------------------------------

test('customer app keeps the shared profile wired without the removed showroom card', () => {
  // The "Visit the showroom" card (with its open/closed pill and hours table) and the rates-tab
  // strip that jumped to it were removed; the shared profile still drives everything else.
  for (const retired of ['shop-contact', 'shop-contact-address', 'shop-hours-list', 'shop-open-pill',
    'shop-contact-whatsapp', 'rates-showroom-strip', 'shop-privacy-note', 'renderShopContact',
    'refreshShopOpenState', 'data-shop-contact-jump']) {
    assert.ok(!customerCode.includes(retired), `${retired} was removed and must not return`);
  }
  assert.ok(customerHtml.includes('<script src="shop-config.js"></script>'), 'profile must load before the app');
  assert.ok(customerHtml.includes('<script src="app.js" defer></script>'), 'the storefront code must load after the markup');
  // The page keeps exactly two tiny inline bootstraps (theme class, WhatsApp channel link) and nothing else.
  const inlineBootstraps = [...customerHtml.matchAll(/<script(?![^>]*src=)(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script[^>]*>/g)].map((m) => m[1]);
  assert.ok(inlineBootstraps.length === 2 && inlineBootstraps.every((code) => code.length < 1000), 'no storefront code may return inline to index.html');
  assert.ok(customerJs.includes("const SHOP_WHATSAPP_NUMBER = SJ_SHOP ? SJ_SHOP.whatsappNumber() : ''"),
    'enquiry links must read the profile, never a hardcoded number');
  assert.ok(!/const SHOP_WHATSAPP_NUMBER = '\d/.test(customerCode), 'no hardcoded WhatsApp number may return');
  assert.ok(customerJs.includes('renderStoreStructuredData();'), 'JSON-LD must still paint from the profile');
  assert.ok(customerHtml.includes('role="status" aria-live="polite"'), 'live regions must stay announced');
});

test('customer showroom strip renders address, IST open state and call/WhatsApp/directions from the profile', () => {
  // The strip is the customer-visible counterpart of the admin Shop Profile card: the visitor can
  // see where the showroom is, whether it is open right now, and act on it without leaving the app.
  for (const id of ['showroom-strip-title', 'showroom-strip-address', 'showroom-strip-open',
    'showroom-strip-open-text', 'showroom-strip-call', 'showroom-strip-whatsapp', 'showroom-strip-directions']) {
    assert.ok(customerHtml.includes(`id="${id}"`), `showroom strip must expose #${id}`);
  }
  // It must sit inside the collection view, above the filter toolbar, and never print on the rate board.
  const stripIdx = customerHtml.indexOf('id="showroom-strip-title"');
  assert.ok(stripIdx > customerHtml.indexOf('id="view-products"'), 'strip belongs to the storefront view');
  assert.ok(stripIdx < customerHtml.indexOf('class="glass-card shop-toolbar"'), 'strip leads the storefront');
  assert.match(customerHtml, /<section class="showroom-strip no-print"/, 'strip must stay off the printed rate board');

  // Every value is derived from shop-config.js — no invented address, phone or map link.
  assert.ok(customerJs.includes('function renderShowroomStrip()'));
  assert.ok(customerJs.includes('renderShowroomStrip();'), 'the strip must paint on boot');
  assert.ok(customerJs.includes('function refreshShowroomOpenState()'));
  for (const fn of ['addressLines()', 'telHref()', 'whatsappHref(', 'mapsHref()', 'openState()']) {
    assert.ok(customerJs.includes(`SJ_SHOP.${fn}`), `showroom strip must read SJ_SHOP.${fn}`);
  }
  // Unpublished fields hide their control instead of rendering a dead link.
  assert.ok(customerJs.includes("callEl.hidden = true"), 'a blank phone must hide the call action');

  // Execute the shipped renderer against a stub DOM to prove the live values resolve.
  const start = customerJs.indexOf('function renderShowroomStrip()');
  const end = customerJs.indexOf('function renderShowroomStructuredData', start) > 0
    ? customerJs.indexOf('function renderShowroomStructuredData', start)
    : customerJs.indexOf('function renderCatalogStructuredData()', start);
  assert.ok(start >= 0 && end > start, 'showroom renderer must be locatable');
  const nodes = new Map();
  const makeNode = (id) => {
    const node = { id, hidden: true, textContent: '', href: '#', dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
    nodes.set(id, node);
    return node;
  };
  for (const id of ['showroom-strip-title', 'showroom-strip-address', 'showroom-strip-call',
    'showroom-strip-whatsapp', 'showroom-strip-directions', 'showroom-strip-open', 'showroom-strip-open-text']) makeNode(id);

  const shopCtx = vm.createContext({ URL, Date, Number, Math, Array, Object, JSON, String, encodeURIComponent });
  vm.runInContext(configSource, shopCtx, { filename: 'shop-config.js' });
  const ctx = vm.createContext({
    window: { setInterval: () => 1 },
    URL, Date, Number, Math, Array, Object, JSON, String, setTimeout, setInterval,
    SJ_SHOP: shopCtx.SJShop,
    SHOP_PROFILE: shopCtx.SJShop.profile,
    document: { hidden: false, getElementById: (id) => nodes.get(id) || null }
  });
  vm.runInContext(`${customerJs.slice(start, end)}\nthis.render = renderShowroomStrip;`, ctx, { filename: 'showroom-strip.js' });
  ctx.render();

  const address = nodes.get('showroom-strip-address');
  assert.equal(address.textContent, 'Plot D37, Sector 7, Markat Nagar (CDA), Cuttack, Odisha - 753014, India',
    'address comes from addressLines() without repeating the shop name');
  const call = nodes.get('showroom-strip-call');
  assert.equal(call.hidden, false);
  assert.equal(call.href, 'tel:+919583201185', 'call action dials the published landline/mobile');
  const wa = nodes.get('showroom-strip-whatsapp');
  assert.equal(wa.hidden, false);
  assert.match(wa.href, /^https:\/\/wa\.me\/919583201185\?text=/, 'WhatsApp pre-fills the showroom number');
  const directions = nodes.get('showroom-strip-directions');
  assert.equal(directions.hidden, false);
  assert.match(directions.href, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/, 'directions use the profile map query');
  const open = nodes.get('showroom-strip-open');
  assert.equal(open.hidden, false, 'the open/closed pill is always painted');
  assert.match(open.dataset.openState, /^(open|closed)$/, 'the pill states open or closed');
  assert.match(nodes.get('showroom-strip-open-text').textContent, /(Open now · until \d{2}:\d{2} IST|Closed now · .* IST|Closed today · holiday)/,
    'the pill carries an IST wall-clock sentence');
});

test('printed slips and the storefront strip carry the published Markat Nagar address', () => {
  const shop = loadShopConfig(configSource);
  const lines = shop.addressLines();
  assert.ok(lines.includes('Plot D37, Sector 7, Markat Nagar (CDA)'), 'street line must be published');
  assert.ok(lines.includes('Cuttack, Odisha - 753014'), 'city line must carry the Markat Nagar PIN');
  assert.equal(lines[0], 'Satyanarayan Jewellers');
  assert.equal(lines[lines.length - 1], 'India');

  // A counter slip must never print a street the shop has left behind.
  for (const [label, source] of [['customer', customerCode], ['admin', adminJs]]) {
    assert.ok(!/Naya Sarak/i.test(source), `${label} slips must not hardcode an old street`);
  }
  // Each app must build its address line from the profile (the customer one lives in app.js).
  for (const [label, source] of [['customer', customerJs], ['admin', adminJs]]) {
    assert.ok(source.includes('function ' + (label === 'customer' ? 'shopAddressLine' : 'billShopLine') + '()'),
      `${label} slips need a profile-driven address line`);
  }
  // Both slip headers must render that helper instead of a literal city string.
  assert.match(customerJs, /\$\{escapeHtml\(shopAddressLine\(\)\)\} · GSTIN:/);
  assert.match(adminJs, /\$\{escapeHtml\(billShopLine\(\)\)\} · BIS Hallmarked/);

  // The storefront strip shows the full street + PIN, not just the city.
  assert.ok(customerJs.includes('const lines = SJ_SHOP.addressLines()'), 'strip reads the shared address');
  assert.match(decodeURIComponent(shop.mapsHref()), /20\.4851,85\.8653/, 'directions target the published geo coordinates');
});

test('customer footer links to the legal pages and privacy disclosure', () => {
  for (const href of ['legal.html#privacy', 'legal.html#terms', 'legal.html#returns', '.well-known/security.txt']) {
    assert.ok(customerHtml.includes(`href="${href}"`), `footer must link ${href}`);
  }
  assert.ok(customerCode.includes('satyanarayan_client_errors_v1'), 'local crash log key must be documented in code');
});

test('language switch ships Odia and Hindi for every tagged string', () => {
  assert.ok(customerHtml.includes('id="app-language"'), 'language selector must exist');
  const tagged = new Set([...customerHtml.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(tagged.size >= 5, `expected the curated strings to be tagged, got ${tagged.size}`);
  const dicts = customerJs.slice(customerJs.indexOf('const I18N = {'), customerJs.indexOf('const FALLBACK_DAYS'));
  assert.ok(dicts.length > 0, 'the I18N dictionary must be locatable in app.js');
  for (const lang of ['or', 'hi']) {
    assert.ok(dicts.includes(`${lang}: {`), `${lang} dictionary must exist`);
    const dict = dicts.slice(dicts.indexOf(`${lang}: {`));
    for (const key of tagged) {
      assert.ok(dict.includes(`'${key}':`) || dict.includes(`${key}:`), `${lang} is missing the "${key}" translation`);
    }
  }
  // Devanagari and Odia script must actually be present (not transliterated).
  assert.match(customerCode, /[\u0B00-\u0B7F]/, 'Odia script missing');
  assert.match(customerCode, /[\u0900-\u097F]/, 'Devanagari script missing');
  assert.ok(customerJs.includes("document.documentElement.lang = active === 'en' ? 'en-IN' : `${active}-IN`"),
    'the document language must follow the switch');
});

test('structured data covers the store, its hours and the live catalogue', () => {
  assert.ok(customerHtml.includes('id="store-structured-data"'), 'store JSON-LD must be addressable');
  assert.ok(customerHtml.includes('"openingHoursSpecification"'), 'opening hours must ship in JSON-LD');
  assert.ok(customerHtml.includes('"identifier":{"@type":"PropertyValue","name":"GSTIN"'), 'GSTIN belongs in JSON-LD');
  assert.ok(customerJs.includes('function renderStoreStructuredData()'));
  assert.ok(customerJs.includes('function renderCatalogStructuredData()'));
  assert.ok(customerJs.includes("'@type': 'ItemList'"));
  // Availability URLs are matched by schema path/suffix: checking a whole URL inside a
  // bundled document is exactly what CodeQL flags as incomplete URL sanitization.
  for (const availability of ['InStock', 'PreOrder', 'OutOfStock']) {
    assert.ok(customerJs.includes('schema.org/' + availability) || customerHtml.includes('schema.org/' + availability), `missing ${availability} availability mapping`);
  }
  assert.ok(customerJs.includes('renderCatalogStructuredData();'), 'catalogue JSON-LD must refresh with the grid');
});

test('customer app keeps a local-only analytics and crash ledger', () => {
  assert.ok(customerJs.includes('function initClientDiagnostics()'));
  assert.ok(customerJs.includes("window.addEventListener('unhandledrejection'"));
  assert.ok(customerJs.includes("PerformanceObserver"));
  assert.ok(customerCode.includes('analyticsEndpoint'), 'opt-in endpoint must exist but stay blank by default');
  const shop = loadShopConfig(configSource);
  assert.equal(shop.profile.analyticsEndpoint, '', 'no third-party analytics is called out of the box');
  assert.equal(shop.profile.analytics.enabled, true);
});

// ---------------------------------------------------------------------------
// 3. Published sample catalogue
// ---------------------------------------------------------------------------

test('published catalogue ships pieces with real, on-disk media', async () => {
  const products = await loadJson('catalog/products.json');
  // The number of published pieces is a business decision, not a schema guarantee: the owner
  // clears out `sample: true` placeholders as real stock is photographed, so the catalogue may
  // legitimately drop to a single piece. Assert the shape that keeps the storefront correct,
  // never a fixed item count.
  assert.ok(Array.isArray(products), 'catalog/products.json must be a JSON array');
  assert.ok(products.length >= 1, 'a published catalogue must carry at least one piece');
  const ids = new Set();
  const mediaDir = new Set(await readdir(file('catalog/media')));
  for (const item of products) {
    assert.ok(typeof item.id === 'string' && item.id.length > 2);
    assert.ok(!ids.has(item.id), `duplicate product id ${item.id}`);
    ids.add(item.id);
    assert.ok(item.name && item.name.length <= 80, `${item.id}: name required`);
    assert.ok(['Gold', 'Silver', 'Other'].includes(item.category), `${item.id}: category`);
    assert.ok(Number(item.weight) > 0, `${item.id}: weight`);
    assert.ok(Number(item.makingPct) >= 0 && Number(item.makingPct) <= 100, `${item.id}: making %`);
    // Making is charged either as % (`pct`, legacy shape) or ₹ per gram (`per_g`); a record
    // that names a mode must carry a sane figure for it and never mix the two units.
    const makingType = item.makingType === undefined ? 'pct' : item.makingType;
    assert.ok(['pct', 'per_g'].includes(makingType), `${item.id}: making type`);
    assert.ok(Number(item.makingPerGram) >= 0, `${item.id}: making per gram`);
    if (makingType === 'per_g') assert.equal(Number(item.makingPct), 0, `${item.id}: per-gram pieces store 0%`);
    else assert.equal(Number(item.makingPerGram) || 0, 0, `${item.id}: percent pieces store ₹0/g`);
    assert.ok(Number(item.price) > 0, `${item.id}: published price`);
    assert.equal(item.priceBasis, 'metal_making_gst', `${item.id}: price basis must match the storefront claim`);
    assert.ok(['in_stock', 'made_to_order', 'sold_out'].includes(item.stockStatus), `${item.id}: stock status`);
    assert.ok(Number.isInteger(item.stockQty) && item.stockQty >= 0, `${item.id}: stock quantity`);
    assert.equal(typeof item.sample, 'boolean', `${item.id}: sample status must be explicit`);
    assert.ok(Array.isArray(item.media) && item.media.length >= 1, `${item.id}: needs at least one photo`);
    for (const media of item.media) {
      assert.match(media.src, /^catalog\/media\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/, `${item.id}: unsafe media path`);
      const name = media.src.split('/').pop();
      assert.ok(mediaDir.has(name), `${item.id}: ${media.src} is missing from catalog/media`);
      const info = await stat(file(media.src));
      assert.ok(info.size > 1024 && info.size < 2 * 1024 * 1024, `${item.id}: ${media.src} should be a web-sized photo`);
    }
  }
  // Whatever ships must still anchor the storefront: one highlighted piece and an explicit
  // sample flag on every record so a placeholder can always be told apart from real stock.
  assert.ok(products.some((item) => item.featured), 'at least one showroom pick');
  for (const item of products) {
    assert.equal(typeof item.sample, 'boolean', `${item.id}: sample flag must be explicit`);
  }
});

test('every publish path stamps an explicit sample marker on new catalogue records', () => {
  for (const [label, source] of [['Customer desk', customerJs], ['Admin desk', adminJs]]) {
    assert.match(
      source,
      /sample: item\.sample === true/,
      `${label} publish payload must state the sample marker explicitly`
    );
  }
});

test('storefront accepts the published media shape without loosening URL safety', () => {
  const start = customerJs.indexOf('function sanitizeCatalogMediaUrl(');
  const end = customerJs.indexOf('function mediaExtFromFile(', start);
  assert.ok(start >= 0 && end > start);
  const sanitize = vm.runInNewContext(`${customerJs.slice(start, end)}\nsanitizeCatalogMediaUrl`, {});
  for (const name of ['sj-temple-necklace.jpg', 'sj-gold-coin-5g.jpg']) {
    assert.equal(sanitize(`catalog/media/${name}`), `catalog/media/${name}`);
  }
  assert.equal(sanitize('catalog/media/../products.json'), '');
  assert.equal(sanitize('https://evil.example/x.jpg'), '');
});

// ---------------------------------------------------------------------------
// 4. Legal, offline, security.txt, SEO surface
// ---------------------------------------------------------------------------

test('legal page carries privacy, terms, returns, shipping and a grievance route', async () => {
  const html = await read('legal.html');
  for (const id of ['privacy', 'data', 'terms', 'pricing', 'returns', 'shipping', 'grievance']) {
    assert.ok(html.includes(`id="${id}"`), `missing section #${id}`);
  }
  assert.ok(html.includes('shop-config.js'), 'legal contact details must come from the profile');
  assert.ok(html.includes('GSTIN: 21AFNPP7926E1ZC'));
  assert.ok(html.includes('This app stores on your device') || html.includes('What this app stores on your device'));
  assert.ok(html.includes('satyanarayan_client_errors_v1'), 'storage disclosure must match the real key');
  assert.ok(html.includes('<link rel="canonical"') && html.includes('legal.html'));
  assert.ok(html.includes('http-equiv="Content-Security-Policy"'));
  assert.ok(!/on(?:click|error)=/i.test(html), 'no inline event handlers');
  assert.ok(html.includes('href="index.html"'), 'must link back to the app');
});

test('offline page is self-contained, branded and precached', async () => {
  const html = await read('offline.html');
  assert.ok(html.includes('You are offline'));
  assert.ok(html.includes('href="index.html"'));
  assert.ok(html.includes('noindex'), 'the offline shell must not be indexed');
  assert.ok(!/https?:\/\//.test(html.replace(/https:\/\/schema\.org[^"]*/g, '')), 'offline page must not need the network');
  const sw = await read('sw.js');
  assert.ok(sw.includes("'./offline.html'"), 'offline page must be in the precache shell');
  assert.ok(sw.includes("caches.match('./offline.html')"), 'navigate fallback should use the offline page');
});

test('security.txt follows RFC 9116 and points at the real repository', async () => {
  const txt = await read('.well-known/security.txt');
  assert.match(txt, /^Contact: https:\/\/github\.com\/satyanarayanjewellery\/shop\/security\/advisories\/new$/m);
  const expires = txt.match(/^Expires: (.+)$/m);
  assert.ok(expires, 'Expires is required');
  assert.ok(Date.parse(expires[1]) > Date.parse('2027-01-01'), 'Expires must be in the future');
  assert.match(txt, /^Canonical: https:\/\/satyanarayanjewellery\.github\.io\/shop\/\.well-known\/security\.txt$/m);
  assert.match(txt, /^Preferred-Languages: en, or, hi$/m);
});

test('sitemap and robots expose the new legal page and security contact', async () => {
  const sitemap = await read('sitemap.xml');
  assert.ok(sitemap.includes('/shop/legal.html</loc>'), 'legal page must be in the sitemap');
  assert.ok(sitemap.includes('/shop/</loc>'), 'the app root must stay in the sitemap');
  const robots = await read('robots.txt');
  assert.ok(robots.includes('Allow: /shop/.well-known/security.txt'));
  assert.ok(robots.includes('Disallow: /shop/admin/'), 'the admin desk must stay out of crawls');
});

test('customer manifest shortcuts land on real, deep-linkable views', async () => {
  const manifest = await loadJson('manifest.webmanifest');
  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 4);
  // The view hash router is storefront code: app.js owns VIEW_HASHES, not the page markup.
  const js = await read('app.js');
  assert.ok(js.includes('VIEW_HASHES = {'), 'app.js must route view hashes');
  for (const shortcut of manifest.shortcuts) {
    const hash = shortcut.url.split('#')[1];
    assert.ok(hash, `${shortcut.name}: shortcut must deep link`);
    const routes = js.slice(js.indexOf('VIEW_HASHES = {'), js.indexOf('VIEW_HASHES = {') + 200);
    assert.ok(routes.includes(`#${hash}`), `${shortcut.name}: #${hash} is not routed`);
    for (const icon of shortcut.icons) await stat(file(icon.src));
  }
  assert.deepEqual(manifest.display_override, ['standalone', 'minimal-ui']);
  assert.equal(manifest.launch_handler.client_mode, 'navigate-existing');
});

test('service worker shell precaches the new pages and config', async () => {
  const sw = await read('sw.js');
  assert.match(sw, /const CACHE = 'sj-price-desk-v\d+';/);
  for (const asset of ['./legal.html', './offline.html', './styles.css', './app.js', './customer-theme.js']) {
    assert.ok(sw.includes(`'${asset}'`), `${asset} must be precached`);
    await stat(file(asset.replace('./', '')));
  }
  // shop-config.js is precached through the exact-name shell asset list (it is network-first at runtime).
  assert.ok(sw.includes("'shop-config.js', 'app.js', 'customer-theme.js', 'styles.css', 'legal.js', 'offline.js'"), 'shop-config.js must be a precached shell asset');
  assert.ok(sw.includes("`./${name}`"), 'each shell asset is precached under its ./ path');
  await stat(file('shop-config.js'));
  const adminSw = await read('admin/sw.js');
  assert.ok(adminSw.includes("'../shop-config.js'"), 'admin shell needs the shared profile offline');
});

// ---------------------------------------------------------------------------
// 5. Admin operations: low stock, audit log, backup restore, diagnostics
// ---------------------------------------------------------------------------

test('inventory health counts stock states and flags only tracked low stock', () => {
  const { api } = loadAdminApi(adminJs);
  assert.equal(api.normalizeStockQty('3'), 3);
  assert.equal(api.normalizeStockQty(-4), 0);
  assert.equal(api.normalizeStockQty('abc'), 0);
  assert.equal(api.normalizeStockQty(2.9), 2);

  const health = api.computeInventoryHealth([
    { id: 'a', name: 'Ring', stockStatus: 'in_stock', stockQty: 1 },
    { id: 'b', name: 'Chain', stockStatus: 'in_stock', stockQty: 8 },
    { id: 'c', name: 'Bangle', stockStatus: 'in_stock' },
    { id: 'd', name: 'Kada', stockStatus: 'made_to_order', stockQty: 0 },
    { id: 'e', name: 'Coin', stockStatus: 'sold_out', stockQty: 0 },
    { id: 'f', name: '', stockStatus: 'in_stock' }
  ]);
  assert.equal(health.total, 5, 'records without a name are ignored');
  assert.equal(health.inStock, 3);
  assert.equal(health.madeToOrder, 1);
  assert.equal(health.soldOut, 1);
  assert.equal(health.lowStock, 1, 'only tracked stock at or below two pieces alerts');
  assert.deepEqual([...health.lowStockItems.map((item) => item.id)], ['a']);
  assert.equal(health.unitsInStock, 9, 'untracked zero never inflates or deflates the count');
  assert.equal(api.isLowStockItem({ name: 'Kada', stockStatus: 'made_to_order', stockQty: 1 }), false);
});

test('inventory print sheet escapes item text and lists stock states', () => {
  const { api } = loadAdminApi(adminJs);
  const html = api.buildInventoryPrintHtml([
    { name: '<img src=x onerror=alert(1)>', sku: 'SJ-1', purity: '22K', weight: 4.2, stockStatus: 'in_stock', stockQty: 2, price: 52000 },
    { name: 'Silver Payal', sku: 'SJ-2', purity: '999', weight: 42, stockStatus: 'sold_out', stockQty: 0, price: 8000 }
  ]);
  assert.ok(!html.includes('<img src=x'), 'item names must be escaped');
  assert.ok(html.includes('&lt;img src=x'));
  assert.ok(html.includes('Sold Out') && html.includes('In Stock'));
  assert.ok(html.includes('Inventory Sheet'));
  assert.ok(html.includes('₹52,000') || html.includes('52,000'));
});

test('audit log entries sanitise and export without CSV formula injection', () => {
  const { api } = loadAdminApi(adminJs);
  assert.equal(api.sanitizeAuditEntry(null), null);
  assert.equal(api.sanitizeAuditEntry({ action: '   ' }), null);
  const entry = api.sanitizeAuditEntry({ action: '  Published item  ', detail: 'line1\nline2', at: 'not-a-date' });
  assert.equal(entry.action, 'Published item');
  assert.equal(entry.detail, 'line1 line2');
  assert.ok(!Number.isNaN(Date.parse(entry.at)), 'invalid timestamps fall back to now');

  const csv = api.auditEntriesToCsv([
    { at: '2026-11-30T06:30:00.000Z', action: '=HYPERLINK("http://evil")', detail: ' +1+1', by: 'owner' }
  ]);
  assert.match(csv, /^timestamp,action,detail,by$/m);
  assert.match(csv, /'=HYPERLINK/, 'leading = must be neutralised');
  assert.match(csv, /' \+1\+1/, 'leading space + operator must be neutralised');
  assert.ok(!csv.includes('\n=HYPERLINK'));
});

test('backup restore validates GSTIN, orders and drafts before touching anything', () => {
  const { api } = loadAdminApi(adminJs);
  assert.equal(api.validateBackupPayload('{broken').ok, false);
  assert.match(api.validateBackupPayload('{broken').errors[0], /not valid JSON/i);
  assert.equal(api.validateBackupPayload('[]').ok, false);

  const otherGstin = api.validateBackupPayload(JSON.stringify({ gstin: '29AAAAA0000A1Z5', orders: [] }));
  assert.equal(otherGstin.ok, false);
  assert.ok(otherGstin.errors.some((error) => /GSTIN/.test(error)));

  const good = api.validateBackupPayload({
    exportedAt: '2026-11-29T10:00:00.000Z',
    gstin: '21AFNPP7926E1ZC',
    orders: [{ id: 'ord-1', customerName: 'Asha', item: 'Necklace', phone: '9876543210', status: 'Ready' }],
    drafts: [{ id: 'prod-1', name: 'Draft Ring', price: '45000', stockQty: '3', media: [{ src: 'catalog/media/x.jpg' }] }]
  });
  assert.equal(good.ok, true, good.errors.join(' '));
  assert.equal(good.orders.length, 1);
  assert.equal(good.orders[0].customerName, 'Asha');
  assert.equal(good.drafts.length, 1);
  assert.equal(good.drafts[0].price, 45000);
  assert.equal(good.drafts[0].stockQty, 3);
  assert.deepEqual([...good.drafts[0].media], [], 'blob media cannot be restored from JSON');
  assert.equal(good.drafts[0].restored, true);

  const messy = api.validateBackupPayload({
    orders: [{ customerName: '', item: '' }],
    drafts: [{ name: '' }, { name: 'Good Draft', category: 'Platinum' }]
  });
  assert.equal(messy.orders.length, 0);
  assert.equal(messy.drafts.length, 1);
  assert.equal(messy.drafts[0].category, 'Gold', 'unknown categories fall back to Gold');
  assert.ok(messy.errors.length >= 2, 'skipped records must be reported, not hidden');
});

test('admin desk wires restore, audit, diagnostics, print and low-stock controls', () => {
  for (const id of ['inventory-health-card', 'inv-kpi-low', 'btn-print-inventory', 'btn-export-lowstock',
    'btn-import-backup', 'import-backup-input', 'btn-export-backup-here', 'audit-log-card',
    'btn-export-audit', 'btn-clear-audit', 'shop-profile-card', 'client-diagnostics-card',
    'diag-client-errors', 'diag-vitals', 'diag-fetch']) {
    assert.ok(adminHtml.includes(`id="${id}"`), `admin markup is missing #${id}`);
  }
  for (const id of ['f-stock-qty', 'edit-stock-qty']) {
    assert.ok(adminHtml.includes(`id="${id}"`), `stock quantity input #${id} missing`);
  }
  assert.ok(adminHtml.includes('<script src="../shop-config.js" defer></script>'), 'admin must load the shared profile');
  // Wiring exists in app.js
  for (const marker of [
    'function computeInventoryHealth', 'function validateBackupPayload', 'function applyBackupImport',
    'function logAudit', 'function renderClientDiagnosticsCard', 'function bindAdminInsightEvents',
    'bindAdminInsightEvents();', 'renderInventoryHealth();', 'renderAdminInsights();',
    'vitals.fetch'
  ]) {
    assert.ok(adminJs.includes(marker), `admin/app.js is missing ${marker}`);
  }
  // Behaviour is recorded, not just rendered
  for (const action of ['Published item live', 'Saved local draft', 'Deleted item', 'Batch reprice',
    'Published statutory rates', 'Backup restored']) {
    assert.ok(adminJs.includes(action), `audit action "${action}" is never logged`);
  }
});

test('low stock quantity survives the publish payload and the CSV export', () => {
  assert.ok(adminJs.includes('stockQty: normalizeStockQty(item.stockQty)'), 'publish must carry stock quantity');
  assert.ok(adminJs.includes("'stock_qty'"), 'CSV must expose stock quantity');
  assert.ok(adminJs.includes('Low stock · ${normalizeStockQty(item.stockQty)} left'), 'catalogue card must warn');
  const { api } = loadAdminApi(adminJs);
  const csv = api.catalogItemsToCsv([{ id: 'x', name: 'Ring', stockStatus: 'in_stock', stockQty: 2, price: 1000 }]);
  assert.match(csv.split('\n')[0], /stock_status,stock_qty,featured/);
  assert.match(csv.split('\n')[1], /in_stock,2,/);
});

test('version metadata stays in lockstep after this change', async () => {
  const pkg = await loadJson('package.json');
  const customer = await read('index.html');
  const customerJsSource = await read('app.js');
  const admin = await read('admin/index.html');
  const adminJsSource = await read('admin/app.js');
  assert.ok(customerJsSource.includes(`const APP_VERSION = 'v${pkg.version}'`));
  assert.ok(customerJsSource.includes(`const ADMIN_APP_VERSION = 'v${pkg.version} Beta'`));
  assert.ok(!customer.includes('const APP_VERSION'), 'index.html must not carry its own copy of the version');
  assert.ok(adminJsSource.includes(`const ADMIN_APP_VERSION = 'v${pkg.version} Beta'`));
  assert.ok(admin.includes(`>v${pkg.version} Beta<`), 'every admin badge must show the bumped Beta version');
  const sw = await read('sw.js');
  const adminSw = await read('admin/sw.js');
  assert.match(sw, /const CACHE = 'sj-price-desk-v\d+';/);
  assert.match(adminSw, /const CACHE = 'sj-admin-desk-v\d+';/);
  // The new pages must carry the same version family in their cache names.
  assert.ok(Number(sw.match(/sj-price-desk-v(\d+)/)[1]) > 34, 'customer cache must move past the last release');
  assert.ok(Number(adminSw.match(/sj-admin-desk-v(\d+)/)[1]) > 23, 'admin cache must move past the last release');
});
