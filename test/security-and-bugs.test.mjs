import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const indexHtmlUrl = new URL('../index.html', import.meta.url);
const appJsUrl = new URL('../app.js', import.meta.url);
const adminHtmlUrl = new URL('../admin/index.html', import.meta.url);
const adminCssUrl = new URL('../admin/styles.css', import.meta.url);
const adminJsUrl = new URL('../admin/app.js', import.meta.url);
const customerSwUrl = new URL('../sw.js', import.meta.url);
const adminSwUrl = new URL('../admin/sw.js', import.meta.url);

// The storefront is split: index.html is the markup and app.js is the code that used to be inline in it.
// `html` below is always the markup; `js` is app.js; `suite` is the Admin Studio markup app.js adds on first reveal.
const loadCustomerCode = () => readFile(appJsUrl, 'utf8');
const { customerAdminSuiteMarkup } = await import('../scripts/lib/app-source.mjs');

function loadAdminApi(overrides = {}) {
  const ctx = vm.createContext({
    URL,
    Date,
    Intl,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    TextEncoder,
    TextDecoder,
    AbortController,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    console,
    setTimeout,
    clearTimeout,
    ...overrides
  });
  return { ctx };
}

test('Security 1: GitHub token verification strictly requires explicit push === true (no public-repo bypass)', async () => {
  const js = await loadCustomerCode();
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // Extract customer verifyGitHubToken
  const verStart = js.indexOf('async function verifyGitHubToken(');
  const verEnd = js.indexOf('function blobToBase64(', verStart);
  assert.ok(verStart >= 0 && verEnd > verStart);
  const makeCustomerVerify = (mockFetch) => vm.runInNewContext(
    `const CATALOG_REPO_ADMIN = 'satyanarayanjewellery'; const CATALOG_REPO_NAME = 'shop';\n${js.slice(verStart, verEnd)}\nverifyGitHubToken`,
    { fetch: mockFetch }
  );

  // Load admin verifyGitHubToken
  const { ctx } = loadAdminApi();
  vm.runInContext(adminJs, ctx);
  const adminVerify = ctx.__ADMIN_PWA_API__.verifyGitHubToken;

  const maliciousResponses = [
    { label: 'missing permissions object (public repo)', payload: { full_name: 'satyanarayanjewellery/shop' } },
    { label: 'permissions without push key', payload: { permissions: { pull: true } } },
    { label: 'explicit push: false', payload: { permissions: { pull: true, push: false } } },
    { label: 'non-boolean truthy push', payload: { permissions: { pull: true, push: 'true' } } }
  ];

  for (const { label, payload } of maliciousResponses) {
    const mockFetch = async (url) => {
      if (url.includes('/repos/')) return { ok: true, status: 200, json: async () => payload };
      return { ok: true, status: 200, json: async () => ({ login: 'random-attacker' }) };
    };
    const customerVerify = makeCustomerVerify(mockFetch);
    await assert.rejects(
      customerVerify('ghp_attacker_token'),
      (e) => e.authError === true,
      `Customer verifyGitHubToken must reject ${label}`
    );
    await assert.rejects(
      adminVerify('ghp_attacker_token', mockFetch),
      (e) => e.authError === true,
      `Admin verifyGitHubToken must reject ${label}`
    );
  }

  // Positive case: explicit push: true passes
  const validFetch = async (url) => {
    if (url.includes('/repos/')) return { ok: true, status: 200, json: async () => ({ permissions: { pull: true, push: true } }) };
    return { ok: true, status: 200, json: async () => ({ login: 'satyanarayanjewellery' }) };
  };
  const custOk = await makeCustomerVerify(validFetch)('github_pat_admin');
  assert.equal(custOk.login, 'satyanarayanjewellery');
  const ownOk = await adminVerify('github_pat_admin', validFetch);
  assert.equal(ownOk.login, 'satyanarayanjewellery');
});

test('Security 2: Saved GitHub PAT is never prefilled into visible inputs and is cleared on lock/revocation', async () => {
  const js = await loadCustomerCode();
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // Customer modal must not prefill stored PAT into #admin-gh-token
  const openModalStart = js.indexOf('function openAdminAuthModal()');
  const openModalEnd = js.indexOf('function closeAdminAuthModal()', openModalStart);
  assert.ok(openModalStart >= 0 && openModalEnd > openModalStart);
  const openModalSrc = js.slice(openModalStart, openModalEnd);
  assert.ok(!openModalSrc.includes('productAdmin.ghToken || getStoredGitHubToken()'), 'openAdminAuthModal must not prefill PAT');
  assert.ok(openModalSrc.includes("tokenInput.value = '';"), 'openAdminAuthModal must clear token input');

  // Customer lock must clear in-memory token and reset password input
  const lockStart = js.indexOf("document.getElementById('btn-admin-lock')?.addEventListener");
  const lockEnd = js.indexOf("document.getElementById('btn-share-saved')", lockStart);
  assert.ok(lockStart >= 0 && lockEnd > lockStart);
  const lockSrc = js.slice(lockStart, lockEnd);
  assert.ok(lockSrc.includes("productAdmin.ghToken = '';"), 'Customer lock must clear in-memory PAT');
  assert.ok(lockSrc.includes("tokenInput.type = 'password';"), 'Customer lock must reset input to password');

  // Admin app tryAutoRestoreSession must not prefill #auth-token-input
  const restoreStart = adminJs.indexOf('  async function tryAutoRestoreSession()');
  const restoreEnd = adminJs.indexOf('  function bindEvents()', restoreStart);
  assert.ok(restoreStart >= 0 && restoreEnd > restoreStart);
  const restoreSrc = adminJs.slice(restoreStart, restoreEnd);
  assert.ok(!restoreSrc.includes("$('auth-token-input').value = saved"), 'tryAutoRestoreSession must not prefill PAT into DOM');

  // Admin lockWorkspace must clear input, reset type=password, and clear in-memory token
  const ownLockStart = adminJs.indexOf('  function lockWorkspace(');
  const ownLockEnd = adminJs.indexOf('  async function tryAutoRestoreSession()', ownLockStart);
  assert.ok(ownLockStart >= 0 && ownLockEnd > ownLockStart);
  const ownLockSrc = adminJs.slice(ownLockStart, ownLockEnd);
  assert.ok(ownLockSrc.includes("tokenInp.value = '';"));
  assert.ok(ownLockSrc.includes("tokenInp.type = 'password';"));
  assert.ok(ownLockSrc.includes("state.admin.token = '';"));

  // Admin online handler must lock out revoked tokens on authError
  const onlineStart = adminJs.indexOf("window.addEventListener('online'");
  const onlineEnd = adminJs.indexOf("window.addEventListener('offline'", onlineStart);
  assert.ok(onlineStart >= 0 && onlineEnd > onlineStart);
  const onlineSrc = adminJs.slice(onlineStart, onlineEnd);
  assert.ok(onlineSrc.includes('if (err && err.authError)'), 'online re-check must detect authError');
  assert.ok(onlineSrc.includes('lockWorkspace(true)'), 'online re-check must lock out revoked token');
});

test('Security 3: Zero inline event handlers, external URL sanitization, referrer policy, and strict remote catalog media', async () => {
  const html = await readFile(indexHtmlUrl, 'utf8');
  const js = await loadCustomerCode();
  const suite = customerAdminSuiteMarkup();
  const adminHtml = await readFile(adminHtmlUrl, 'utf8');
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // Referrer policies in both PWAs
  assert.ok(html.includes('<meta name="referrer" content="strict-origin-when-cross-origin" />'));
  assert.ok(adminHtml.includes('<meta name="referrer" content="no-referrer" />'));

  // Zero inline on*= event handler attributes in HTML & templates
  const inlineHandlerRe = /\son(?:error|click|load|mouseover|focus|blur|submit|change|input)\s*=/i;
  assert.equal(inlineHandlerRe.test(html), false, 'index.html must not contain inline on*= event handlers');
  assert.equal(inlineHandlerRe.test(adminHtml), false, 'admin/index.html must not contain inline on*= event handlers');
  assert.equal(inlineHandlerRe.test(adminJs), false, 'admin/app.js must not contain inline on*= event handlers');
  assert.equal(inlineHandlerRe.test(suite), false, 'the Admin Studio template app.js mounts must not contain inline on*= event handlers');
  assert.equal(inlineHandlerRe.test(js), false, 'app.js must not contain inline on*= event handlers in its HTML templates');

  // Test sanitizeExternalUrl from app.js
  const sanStart = js.indexOf('function sanitizeExternalUrl(');
  const sanEnd = js.indexOf('function sanitizeImgUrl(', sanStart);
  assert.ok(sanStart >= 0 && sanEnd > sanStart);
  const sanitizeExternalUrl = vm.runInNewContext(`${js.slice(sanStart, sanEnd)}\nsanitizeExternalUrl`, { URL });
  assert.equal(sanitizeExternalUrl('https://economictimes.indiatimes.com/news'), 'https://economictimes.indiatimes.com/news');
  assert.equal(sanitizeExternalUrl('http://example.com/article'), 'http://example.com/article');
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), '#');
  assert.equal(sanitizeExternalUrl('JAVASCRIPT:alert(1)'), '#');
  assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), '#');
  assert.equal(sanitizeExternalUrl('vbscript:msgbox(1)'), '#');
  assert.equal(sanitizeExternalUrl('//evil.example/phish'), '#');
  assert.equal(sanitizeExternalUrl(''), '#');
  assert.equal(sanitizeExternalUrl(null), '#');

  // Remote catalog manifest loaders must only accept CATALOG_MEDIA_PREFIX (no remote blob:/data:)
  const custLoadStart = js.indexOf('async function loadPublishedCatalog(');
  const custLoadEnd = js.indexOf('async function ensureProductsLoaded(', custLoadStart);
  assert.ok(custLoadStart >= 0 && custLoadEnd > custLoadStart);
  assert.ok(js.slice(custLoadStart, custLoadEnd).includes('clean.startsWith(CATALOG_MEDIA_PREFIX)'));

  const ownLoadStart = adminJs.indexOf('  async function loadPublishedCatalog()');
  const ownLoadEnd = adminJs.indexOf('  async function refreshAllCatalog()', ownLoadStart);
  assert.ok(adminJs.slice(ownLoadStart, ownLoadEnd).includes('clean.startsWith(CATALOG_MEDIA_PREFIX)'));
});

test('Bug Fix 1: Cold-load FX hedges in both PWAs always settle even when daily fails before live rejects', async () => {
  // 1. Customer app.js fetchFxWithHedge
  const js = await loadCustomerCode();
  const hedgeStart = js.indexOf('function fetchFxWithHedge()');
  const hedgeEnd = js.indexOf('function refreshLiveFx(', hedgeStart);
  assert.ok(hedgeStart >= 0 && hedgeEnd > hedgeStart);

  const runCustomerHedge = (fetchFromTiers) => vm.runInNewContext(
    `const FX_TIERS = [[{name:'live'}], [{name:'daily'}]];
     const FX_DAILY_HEDGE_MS = 20;
     function commitFxRate() {}
     ${js.slice(hedgeStart, hedgeEnd)}
     fetchFxWithHedge()`,
    { fetchFromTiers, setTimeout, clearTimeout, Promise }
  );

  // Race: hedge fires at 20ms -> daily rejects at 30ms -> live rejects at 60ms.
  // Previously hung forever! Must settle to null cleanly.
  const custNull = await Promise.race([
    runCustomerHedge((tiers) => new Promise((_, reject) => {
      const isLive = tiers[0][0].name === 'live';
      setTimeout(() => reject(new Error('down')), isLive ? 60 : 10);
    })),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Customer fetchFxWithHedge hung!')), 400))
  ]);
  assert.equal(custNull, null, 'Customer fetchFxWithHedge must settle to null when daily fails before live fails');

  // 2. Admin admin/app.js refreshLiveFx
  const adminJs = await readFile(adminJsUrl, 'utf8');
  const fastAdminJs = adminJs.replace('const FX_DAILY_HEDGE_MS = 700;', 'const FX_DAILY_HEDGE_MS = 20;');
  const { ctx } = loadAdminApi({
    fetch: (url) => new Promise((_, reject) => {
      const isLive = /currency-converter\.live|fxapi\.app/.test(url);
      setTimeout(() => reject(new Error('offline')), isLive ? 60 : 5);
    })
  });
  vm.runInContext(fastAdminJs, ctx);
  const api = ctx.__ADMIN_PWA_API__;
  const ownRes = await Promise.race([
    api.refreshLiveFx(true),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Admin refreshLiveFx hung!')), 500))
  ]);
  assert.equal(ownRes, null, 'Admin refreshLiveFx must settle cleanly when offline');
  assert.equal(api.state.live.fxInFlight, null, 'Admin fxInFlight lock must be released after failure');
});

test('Bug Fix 2: Admin silver accuracy unit, statutory preview city parity, IST date stamping, and h23 midnight clock', async () => {
  const js = await loadCustomerCode();
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // Silver indicative row in fetchMarketAccuracy uses /g (matching theirInr / 1000)
  const accStart = adminJs.indexOf('  async function fetchMarketAccuracy(');
  const accEnd = adminJs.indexOf('  function renderMarketAccuracy()', accStart);
  assert.ok(accStart >= 0 && accEnd > accStart);
  const accSrc = adminJs.slice(accStart, accEnd);
  assert.ok(accSrc.includes("localUnit: '/g'"), 'Silver indicative per-gram row must use /g, not /kg');
  assert.ok(!accSrc.includes("localUnit: metal === 'gold' ? '/g' : '/kg'"));

  // Statutory preview compares Cuttack current vs Cuttack preview (no city mismatch)
  const prevStart = adminJs.indexOf('  function renderStatutoryPreview()');
  const prevEnd = adminJs.indexOf('  function renderStatutoryNotice()', prevStart);
  assert.ok(prevStart >= 0 && prevEnd > prevStart);
  const prevSrc = adminJs.slice(prevStart, prevEnd);
  assert.ok(prevSrc.includes("const current = computeCityPrices('cuttack'"), 'Statutory preview must compare Cuttack current vs Cuttack preview');

  // IST date stamp rolls over at 00:00 IST (18:30 UTC), not 00:00 UTC
  const { ctx } = loadAdminApi();
  vm.runInContext(adminJs, ctx);
  const todayIstIso = ctx.__ADMIN_PWA_API__.todayIstIso;
  // 2026-11-27T20:00:00Z is 2026-11-28 01:30 AM IST
  assert.equal(todayIstIso(new Date('2026-11-27T20:00:00Z')), '2026-11-28');
  // 2026-11-27T18:00:00Z is 2026-11-27 11:30 PM IST
  assert.equal(todayIstIso(new Date('2026-11-27T18:00:00Z')), '2026-11-27');

  // Midnight hour handling uses hourCycle: 'h23' and % 24
  assert.ok(adminJs.includes("hourCycle: 'h23'"));
  assert.ok(adminJs.includes('% 24'));
  assert.ok(js.includes("hourCycle: 'h23'"));
});

test('Bug Fix 3: Dynamic statutory GST in Calculator, Lightbox & Mintu; empty catalog count; lightbox ObjectURL isolation; HTTP 422 retry', async () => {
  const js = await loadCustomerCode();
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // Calculator uses statutoryRatesFor dynamically when available
  const calcStart = js.indexOf('function getPerGramPrice(');
  const calcEnd = js.indexOf('function switchToolTab(', calcStart);
  assert.ok(calcStart >= 0 && calcEnd > calcStart);
  const nodes = new Map();
  const fakeDoc = {
    getElementById: (id) => {
      if (!nodes.has(id)) nodes.set(id, { value: '', checked: false, textContent: '' });
      return nodes.get(id);
    }
  };
  fakeDoc.getElementById('calc-metal').value = '22K';
  fakeDoc.getElementById('calc-weight').value = '10';
  fakeDoc.getElementById('calc-unit').value = 'g';
  fakeDoc.getElementById('calc-making').value = '10';
  fakeDoc.getElementById('calc-making-type').value = 'pct';
  fakeDoc.getElementById('calc-gst-toggle').checked = true;

  const qDynamic = vm.runInNewContext(`${js.slice(calcStart, calcEnd)}\ncomputeQuote()`, {
    state: { prices: { gold916ExGstGram: 10000 } },
    TROY_OZ_TO_GRAMS: 31.1034768,
    statutoryRatesFor: () => ({ importDutyPct: 15, gstPct: 5 }),
    fmtINR: (n) => `₹${Math.round(n)}`,
    document: fakeDoc
  });
  assert.equal(qDynamic.gstPct, 5, 'Calculator must adopt dynamic statutory GST%');
  assert.equal(qDynamic.gstAmount, Math.round((100000 + 10000) * 0.05));

  // Empty catalog shows "0 pieces" once loaded instead of "Collection loading…" forever
  assert.ok(js.includes("resultsEl.textContent = productAdmin.catalogLoaded ? '0 pieces' : 'Collection loading…';"));

  // Lightbox ObjectURL pools are isolated and revoked on close in both PWAs
  assert.ok(js.includes('lightboxObjectUrls: []'));
  assert.ok(js.includes('function revokeLightboxObjectUrls()'));
  assert.ok(js.includes('resolveItemMediaList(item, productAdmin.lightboxObjectUrls)'));
  assert.ok(adminJs.includes('lightboxObjectUrls: []'));
  assert.ok(adminJs.includes('function revokeLightboxObjectUrls()'));
  assert.ok(adminJs.includes('resolveDisplayMedia(item, state.admin.lightboxObjectUrls)'));

  // Media PUT retries with existing sha on HTTP 422 in both PWAs
  assert.ok(js.includes('/HTTP 422|"sha" wasn\'t supplied/i'));
  assert.ok(adminJs.includes('/HTTP 422|"sha" wasn\'t supplied/i'));
});

test('Bug Fix 4: Both Service Workers normalize ?t= cache keys and never return undefined offline', async () => {
  for (const [label, swUrl] of [['customer sw.js', customerSwUrl], ['admin/sw.js', adminSwUrl]]) {
    const swCode = await readFile(swUrl, 'utf8');
    const listeners = {};
    const cacheStore = new Map();
    const cacheApi = {
      put: async (k, v) => { cacheStore.set(typeof k === 'string' ? k : k.url, v); },
      match: async (k) => cacheStore.get(typeof k === 'string' ? k : k.url)
    };
    let fetchMode = 'online';
    const ctx = {
      URL,
      Response,
      self: {
        // A real service worker always has location.href (https://example.com/shop/sw.js);
        // both workers resolve relative paths such as './index.html' against it.
        location: { origin: 'https://example.com', href: 'https://example.com/shop/' + (label.includes('admin') ? 'admin/' : '') + 'sw.js' },
        addEventListener: (t, fn) => { listeners[t] = fn; },
        skipWaiting: () => {},
        clients: { claim: () => {} }
      },
      caches: {
        open: async () => cacheApi,
        match: async (k) => cacheStore.get(typeof k === 'string' ? k : k.url),
        keys: async () => [],
        delete: async () => true
      },
      fetch: async (req) => {
        if (fetchMode === 'offline') throw new Error('network down');
        if (fetchMode === 'http-error') return { ok: false, status: 503, type: 'basic', body: 'upstream unavailable' };
        const body = req.url.includes('products.json') ? '[{"id":"p1"}]' : '{"gold":{"importDutyPct":15}}';
        return { ok: true, status: 200, type: 'basic', body, clone() { return { ...this }; } };
      }
    };
    vm.runInNewContext(swCode, ctx);

    // 1. Online fetch with ?t=111 caches under normalized pathname (no ?t= pollution)
    let p;
    listeners.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://example.com/shop/catalog/statutory-rates.json?t=111' },
      respondWith: (resP) => { p = resP; }
    });
    const onlineStat = await p;
    assert.equal(onlineStat.body, '{"gold":{"importDutyPct":15}}', `${label}: online statutory`);
    assert.ok(cacheStore.has('/shop/catalog/statutory-rates.json'), `${label}: statutory cached by pathname`);

    listeners.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://example.com/shop/catalog/products.json?t=111' },
      respondWith: (resP) => { p = resP; }
    });
    await p;
    assert.ok(cacheStore.has('/shop/catalog/products.json'), `${label}: products cached by pathname`);

    // HTTP errors resolve fetch() rather than rejecting it. They must still fall back to the last
    // good policy/catalog response instead of surfacing a 503 or replacing the cached copy.
    fetchMode = 'http-error';
    listeners.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://example.com/shop/catalog/statutory-rates.json?t=err' },
      respondWith: (resP) => { p = resP; }
    });
    const failedStat = await p;
    assert.equal(failedStat.body, '{"gold":{"importDutyPct":15}}', `${label}: HTTP statutory error uses cached data`);
    listeners.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://example.com/shop/catalog/products.json?t=err' },
      respondWith: (resP) => { p = resP; }
    });
    const failedProducts = await p;
    assert.equal(failedProducts.body, '[{"id":"p1"}]', `${label}: HTTP catalog error uses cached data`);
    assert.equal(cacheStore.get('/shop/catalog/statutory-rates.json').body, '{"gold":{"importDutyPct":15}}', `${label}: bad policy response never poisons cache`);
    assert.equal(cacheStore.get('/shop/catalog/products.json').body, '[{"id":"p1"}]', `${label}: bad catalog response never poisons cache`);

    // 2. Offline fetch with a DIFFERENT ?t=222 hits the cached pathname!
    fetchMode = 'offline';
    listeners.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://example.com/shop/catalog/statutory-rates.json?t=222' },
      respondWith: (resP) => { p = resP; }
    });
    const offlineStat = await p;
    assert.equal(offlineStat.body, '{"gold":{"importDutyPct":15}}', `${label}: offline statutory cache hit despite ?t=222`);

    listeners.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://example.com/shop/catalog/products.json?t=222' },
      respondWith: (resP) => { p = resP; }
    });
    const offlineProd = await p;
    assert.equal(offlineProd.body, '[{"id":"p1"}]', `${label}: offline products cache hit despite ?t=222`);

    // 3. Offline uncached asset and navigation return a valid 503 Response, never undefined
    listeners.fetch({
      request: { method: 'GET', mode: 'navigate', url: 'https://example.com/shop/' },
      respondWith: (resP) => { p = resP; }
    });
    const offlineNav = await p;
    assert.ok(offlineNav && offlineNav.status === 503, `${label}: uncached offline navigate returns 503 Response`);

    listeners.fetch({
      // An uncached asset inside the worker's own scope (the admin worker lives in /shop/admin/).
      request: { method: 'GET', mode: 'cors', url: label.includes('admin') ? 'https://example.com/shop/admin/missing-asset.png' : 'https://example.com/shop/missing-asset.png' },
      respondWith: (resP) => { p = resP; }
    });
    const offlineAsset = await p;
    assert.ok(offlineAsset && offlineAsset.status === 503, `${label}: uncached offline asset returns 503 Response`);
  }
});

test('Bug Fix 5: Admin HTML/CSS have zero undefined CSS variables and all md-span grid utilities are defined', async () => {
  const adminHtml = await readFile(adminHtmlUrl, 'utf8');
  const adminCss = await readFile(adminCssUrl, 'utf8');

  // Every var(--foo) used in admin/index.html and admin/styles.css must be defined in admin/styles.css
  const definedVars = new Set([...adminCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const usedVars = new Set([
    ...[...adminHtml.matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1]),
    ...[...adminCss.matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1])
  ]);
  const missingVars = [...usedVars].filter((v) => !definedVars.has(v));
  assert.deepEqual(missingVars, [], `Undefined CSS variables in Admin PWA: ${missingVars.join(', ')}`);

  // Every md-span-* class referenced in admin/index.html must be defined in admin/styles.css
  const usedSpans = new Set([...adminHtml.matchAll(/\b(md-span-\d+)\b/g)].map((m) => m[1]));
  for (const cls of usedSpans) {
    assert.ok(adminCss.includes(`.${cls}`), `admin/styles.css must define .${cls}`);
  }
});

test('Security 4: CSP headers, path-traversal-safe media URLs, hardened CSV formula escaping & inline order sanitization', async () => {
  const html = await readFile(indexHtmlUrl, 'utf8');
  const js = await loadCustomerCode();
  const suite = customerAdminSuiteMarkup();
  const adminHtml = await readFile(adminHtmlUrl, 'utf8');
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // 1. Both HTML entrypoints declare CSP meta without unsafe-eval, blocking object-src/base-uri/form-action
  for (const [label, src] of [['index.html', html], ['admin/index.html', adminHtml]]) {
    const m = src.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
    assert.ok(m, `${label} must declare a Content-Security-Policy meta tag`);
    const csp = m[1];
    assert.ok(!csp.includes('unsafe-eval'), `${label} CSP must not allow unsafe-eval`);
    assert.ok(csp.includes("object-src 'none'"), `${label} CSP must set object-src 'none'`);
    assert.ok(csp.includes("base-uri 'self'"), `${label} CSP must set base-uri 'self'`);
    assert.ok(csp.includes("form-action 'self'"), `${label} CSP must set form-action 'self'`);
  }

  // 2. sanitizeCatalogMediaUrl rejects dot-segments (.. / .) in both PWAs
  const custMediaStart = js.indexOf('function sanitizeCatalogMediaUrl(');
  const custMediaEnd = js.indexOf('function mediaExtFromFile(', custMediaStart);
  assert.ok(custMediaStart >= 0 && custMediaEnd > custMediaStart);
  const custSanitizeMedia = vm.runInNewContext(`${js.slice(custMediaStart, custMediaEnd)}\nsanitizeCatalogMediaUrl`);

  const { ctx } = loadAdminApi();
  vm.runInContext(adminJs, ctx);
  const adminApi = ctx.__ADMIN_PWA_API__;

  for (const [label, fn] of [['customer', custSanitizeMedia], ['admin', adminApi.sanitizeCatalogMediaUrl]]) {
    assert.equal(fn('catalog/media/ring-1.jpg'), 'catalog/media/ring-1.jpg', `${label}: accepts valid media path`);
    assert.equal(fn('catalog/media/..'), '', `${label}: rejects catalog/media/..`);
    assert.equal(fn('catalog/media/.'), '', `${label}: rejects catalog/media/.`);
    assert.equal(fn('catalog/media/..%2Fproducts.json'), '', `${label}: rejects encoded/dot traversal`);
    assert.equal(fn('catalog/media/foo..bar.jpg'), '', `${label}: rejects .. anywhere in path`);
  }

  // 3. Hardened CSV formula injection protection (leading tab/space before =, +, -, @)
  const csv = adminApi.catalogItemsToCsv([
    { id: '1', name: '\t=CMD()', category: 'Gold', purity: '22K', weight: 1, makingPct: 10, price: 1000, note: ' +1+1' },
    { id: '2', name: '  @SUM(A1)', category: 'Silver', purity: '999', weight: 1, makingPct: 10, price: 100, note: '-cmd' }
  ]);
  assert.match(csv, /'\t=CMD\(\)/);
  assert.match(csv, /' \+1\+1/);
  assert.match(csv, /'  @SUM\(A1\)/);
  assert.match(csv, /'-cmd/);
  assert.ok(js.includes('/^[\\s\\t]*[=+\\-@]/.test(s)'), 'Customer inline CSV export must also guard whitespace/tab-prefixed formulas');

  // 4. Inline order book sanitization rejects malformed/tampered records
  const ordStart = js.indexOf('const INLINE_ORDER_STATUSES =');
  const ordEnd = js.indexOf('function saveInlineOrders(', ordStart);
  assert.ok(ordStart >= 0 && ordEnd > ordStart);
  const sanitizeInlineOrder = vm.runInNewContext(
    `${js.slice(ordStart, ordEnd)}\nsanitizeInlineOrderRecord`,
    { readShopStorage: () => [], renderInlineOrders: () => {}, ADMIN_ORDER_BOOK_KEY: 'k', productAdmin: { orders: [] } }
  );
  assert.equal(sanitizeInlineOrder(null), null);
  assert.equal(sanitizeInlineOrder({ customerName: 'Asha' }), null);
  const cleaned = sanitizeInlineOrder({
    customerName: 'Asha Devi',
    item: 'Necklace',
    metal: '<script>',
    status: 'Hacked',
    dueDate: 'not-a-date',
    phone: '+91-98765 43210abc',
    weight: -5,
    advance: 2500.6
  });
  assert.equal(cleaned.metal, '22K');
  assert.equal(cleaned.status, 'Booked');
  assert.equal(cleaned.dueDate, '');
  assert.equal(cleaned.phone, '+919876543210');
  assert.equal(cleaned.weight, 0);
  assert.equal(cleaned.advance, 2501);
});

test('Bug Fix 7: Late FX upgrade, Spot INR 999-fineness, dynamic bill GST & priceBasis parity, batch draft stop-on-error', async () => {
  const js = await loadCustomerCode();
  const adminJs = await readFile(adminJsUrl, 'utf8');

  // 1. Customer fetchFxWithHedge commits late live FX upgrade after daily hedge already painted
  const hedgeStart = js.indexOf('function fetchFxWithHedge()');
  const hedgeEnd = js.indexOf('function refreshLiveFx(', hedgeStart);
  assert.ok(hedgeStart >= 0 && hedgeEnd > hedgeStart);
  const committed = [];
  const res = await vm.runInNewContext(
    `const FX_TIERS = [[{name:'live'}], [{name:'daily'}]];
     const FX_DAILY_HEDGE_MS = 10;
     function commitFxRate(fx, isUpgrade) { committed.push({ fx, isUpgrade }); }
     ${js.slice(hedgeStart, hedgeEnd)}
     fetchFxWithHedge()`,
    {
      committed,
      setTimeout,
      clearTimeout,
      Promise,
      fetchFromTiers: (tiers) => new Promise((resolve) => {
        const isLive = tiers[0][0].name === 'live';
        setTimeout(() => resolve({ rate: isLive ? 86.42 : 86.10, source: tiers[0][0].name }), isLive ? 45 : 5);
      })
    }
  );
  assert.equal(res.source, 'daily', 'Daily hedge paints fast first');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(committed.length, 1, 'Late live FX must still trigger commitFxRate upgrade');
  assert.equal(committed[0].fx.rate, 86.42);
  assert.equal(committed[0].isUpgrade, true);

  // 2. Customer International Spot INR uses 999 fineness for 916 & 750 across Gold and Silver
  assert.ok(!js.includes('silverIntl1gInr * 0.916'));
  assert.ok(!js.includes('silverIntl1gInr * 0.750'));
  assert.ok(js.includes('silverIntl1gInr * (916 / 999)'));
  assert.ok(js.includes('silverIntl1gInr * (750 / 999)'));
  assert.ok(js.includes('goldIntl1gInr * GOLD_22K_FACTOR'));
  assert.ok(js.includes('const GOLD_22K_FACTOR = 22 / 24'));
  assert.ok(js.includes('goldIntl1gInr * GOLD_18K_FACTOR'));

  // 3. Admin computeBillTotals allocates discount proportionally across mixed-metal GST lines & addCatalogItemToBill honours statutory GST + metal-only priceBasis
  const { ctx } = loadAdminApi();
  vm.runInContext(adminJs, ctx);
  const api = ctx.__ADMIN_PWA_API__;
  const mixedTotals = api.computeBillTotals({
    includeGst: true,
    discount: 1000,
    lines: [
      { desc: 'Gold Ring', metal: '22K', weight: 10, ratePerGram: 1000, makingVal: 0, makingType: 'pct' }, // 10,000
      { desc: 'Silver Bowl', metal: 'S999', weight: 100, ratePerGram: 100, makingVal: 0, makingType: 'pct' } // 10,000
    ]
  }, null, {
    gold: { importDutyPct: 6, agriCessPct: 0, socialWelfarePct: 0, retailPremiumPct: 0, gstPct: 3 },
    silver: { importDutyPct: 6, agriCessPct: 0, socialWelfarePct: 0, retailPremiumPct: 0, gstPct: 5 }
  });
  // Pre-discount taxable: 20,000 (10k @ 3% = 300, 10k @ 5% = 500 -> 800). Discount 1000 -> 19,000 (95% of 800 = 760)
  assert.equal(mixedTotals.gstTotal, 760, 'Mixed-metal bill discount must apportion GST by each line rate');

  // Verify neither Admin nor Inline bill hardcodes `/ 1.03` for flat catalog prices
  assert.ok(!adminJs.includes('Number(item.price) / 1.03'), 'Admin addCatalogItemToBill must not hardcode / 1.03');
  assert.ok(!js.includes('Number(item.price) / 1.03'), 'Inline addCatalogItemToInlineBill must not hardcode / 1.03');
  assert.ok(adminJs.includes("item.priceBasis === 'metal'"), 'Admin addCatalogItemToBill must honour metal-only priceBasis');
  assert.ok(js.includes("item.priceBasis === 'metal'"), 'Inline addCatalogItemToInlineBill must honour metal-only priceBasis');

  // 4. priceBasis parity across inline publish/reprice/edit and admin edit modal
  assert.ok(js.includes("priceBasis: Number(item.price) > 0 ? (item.priceBasis || 'metal_making_gst') : ''"));
  assert.ok(js.includes("priceBasis: 'metal_making_gst'"));
  assert.ok(adminJs.includes("editPriceEl.dataset.basis = item.priceBasis || ''"));
  assert.ok(adminJs.includes("priceBasis: price > 0 ? (editPriceEl?.dataset.basis === 'metal' ? 'metal' : 'metal_making_gst') : ''"));

  // 5. Inline batch draft publish stops cleanly on error instead of masking failures
  const batchStart = js.indexOf("document.getElementById('btn-publish-all-drafts')?.addEventListener('click'");
  const batchEnd = js.indexOf('// Inline Admin Suite: Tabs', batchStart);
  assert.ok(batchStart >= 0 && batchEnd > batchStart);
  const batchSrc = js.slice(batchStart, batchEnd);
  assert.ok(batchSrc.includes('manageBatch: true') && batchSrc.includes('if (!ok) break;'));
});

test('Security 5 & Bug Fix 8: GSTIN backup isolation, discount bill math order, IST timestamps, static-page hardening & SW shop-config freshness', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const js = await loadCustomerCode();
  const suite = customerAdminSuiteMarkup();
  const adminJs = await readFile(new URL('../admin/app.js', import.meta.url), 'utf8');
  const adminHtml = await readFile(new URL('../admin/index.html', import.meta.url), 'utf8');
  const adminCss = await readFile(new URL('../admin/styles.css', import.meta.url), 'utf8');
  const legalHtml = await readFile(new URL('../legal.html', import.meta.url), 'utf8');
  const notFoundHtml = await readFile(new URL('../404.html', import.meta.url), 'utf8');
  const rootSw = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  const adminSw = await readFile(new URL('../admin/sw.js', import.meta.url), 'utf8');

  const storeMap = new Map();
  const domNodes = new Map([
    ['backup-last-export', { textContent: '' }],
    ['backup-order-count', { textContent: '' }],
    ['backup-draft-count', { textContent: '' }]
  ]);
  const { ctx } = loadAdminApi({
    localStorage: {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => { storeMap.set(k, String(v)); },
      removeItem: (k) => { storeMap.delete(k); }
    }
  });
  vm.runInContext(adminJs, ctx);
  ctx.document = { getElementById: (id) => domNodes.get(id) || null };
  const api = ctx.__ADMIN_PWA_API__;

  // 1. Foreign GSTIN backup with non-empty orders/drafts must be rejected outright (never populate records)
  const foreignBackup = api.validateBackupPayload({
    gstin: '27AAAAA0000A1Z5',
    orders: [{ id: 'ord-foreign', customerName: 'Intruder', item: 'Chain' }],
    drafts: [{ id: 'prod-foreign', name: 'Intruder Ring', price: 50000 }]
  });
  assert.equal(foreignBackup.ok, false);
  assert.equal(foreignBackup.fatal, true);
  assert.deepEqual([...foreignBackup.orders], [], 'Foreign GSTIN backup must never yield importable orders');
  assert.deepEqual([...foreignBackup.drafts], [], 'Foreign GSTIN backup must never yield importable drafts');

  // 2. Confirm modal warnings use plain text (never raw <br>/<strong> tags in textContent) + pre-line CSS
  assert.ok(!adminJs.includes('<br><br><strong>Warnings:</strong>'), 'openConfirm uses textContent; warnings must be plain text');
  assert.match(adminCss, /#confirm-msg\s*\{[^}]*white-space:\s*pre-line/);

  // 3. CSV exports neutralize pipe-prefixed formulas and ASCII control chars
  const pipeCsv = api.catalogItemsToCsv([
    { id: 'p1', name: ' |cmd', category: 'Gold', purity: '22K', weight: 1, makingPct: 10, price: 1000, note: 'ok\x00note' }
  ]);
  assert.match(pipeCsv, /' \|cmd/);
  assert.ok(!pipeCsv.includes('\x00'));
  const pipeAuditCsv = api.auditEntriesToCsv([
    { at: '2026-11-30T06:30:00.000Z', action: '|calc', detail: 'ok', by: 'owner' }
  ]);
  assert.match(pipeAuditCsv, /'\|calc/);

  // 4. Discounted bill share text & inline HTML show pre-discount subtotal + discount BEFORE post-discount taxable value
  const billTotals = api.computeBillTotals({
    includeGst: true,
    discount: 500,
    lines: [{ desc: '22K Ring', metal: '22K', weight: 5, ratePerGram: 9000, makingVal: 10, makingType: 'pct' }]
  });
  const shareTxt = api.buildBillShareText({ docType: 'GST Estimate', billNo: 'SJ-1', customerName: 'Meera' }, billTotals);
  const discIdx = shareTxt.indexOf('Less Special Discount');
  const taxIdx = shareTxt.indexOf('Taxable Subtotal');
  assert.ok(discIdx > 0 && taxIdx > discIdx, 'Discount must appear before post-discount Taxable Subtotal in Admin bill share text');

  // Slice from the address helper so the bill header's profile-driven showroom line is included.
  const inlineBillStart = js.indexOf('function shopAddressLine()');
  const inlineBillEnd = js.indexOf('function populateInlineBillPicker()', inlineBillStart);
  assert.ok(inlineBillStart >= 0 && inlineBillEnd > inlineBillStart);
  const { buildInlineBillHtml, buildInlineBillShareText } = vm.runInNewContext(
    `${js.slice(inlineBillStart, inlineBillEnd)}\n({ buildInlineBillHtml, buildInlineBillShareText })`,
    {
      SHOP_GSTIN: '21AFNPP7926E1ZC',
      escapeHtml: (s) => String(s ?? ''),
      formatShopPrice: (n) => `₹${Math.round(Number(n) || 0)}`,
      todayIstIsoInline: () => '2026-11-30'
    }
  );
  const inlineHtml = buildInlineBillHtml({ docType: 'GST Estimate', billNo: 'SJ-1', customerName: 'Meera' }, billTotals);
  assert.ok(inlineHtml.indexOf('Less Special Discount') < inlineHtml.indexOf('Taxable Value'),
    'Inline bill HTML must display Less Special Discount before post-discount Taxable Value');
  const inlineShare = buildInlineBillShareText({ docType: 'GST Estimate', billNo: 'SJ-1', customerName: 'Meera' }, billTotals);
  assert.ok(inlineShare.includes('Special Discount') && inlineShare.indexOf('Special Discount') < inlineShare.indexOf('Taxable:'),
    'Inline bill WhatsApp share text must include Special Discount before Taxable');

  // 5. fmtTime formats in Asia/Kolkata (IST) regardless of host OS timezone
  const utcMidnight = new Date('2026-11-30T00:00:00.000Z'); // 05:30:00 am IST
  assert.match(api.fmtTime(utcMidnight), /0?5:30:00/);

  // 6. Cuttack preset uses +1.6% Gold and +1.55% Silver (matching the published statutory rates), never stale 0% Silver
  assert.ok(adminJs.includes("$('st-gold-spread').value = '1.6'"));
  assert.ok(adminJs.includes("$('st-silver-spread').value = '1.55'"));
  assert.ok(adminHtml.includes('+1.6% Au · +1.55% Ag'));

  // 7. Order-to-bill never silently invents 10g when order weight is 0, and backups include drafts
  assert.ok(!adminJs.includes('weight: Number(ord.weight) || 10'), 'Admin order-to-bill must not invent 10g weight');
  assert.ok(!js.includes('weight: Number(ord.weight) || 10'), 'Inline order-to-bill must not invent 10g weight');
  assert.ok(js.includes('drafts,') && adminJs.includes('const base = buildBackupPayload();'), 'JSON backups in both apps must include local drafts');

  // 8. Backup card renders exportedAt timestamps on devices that exported a backup
  storeMap.set('satyanarayan_admin_backup_meta_v1', JSON.stringify({
    exportedAt: '2026-11-30T08:00:00.000Z',
    orders: 4,
    drafts: 2
  }));
  api.renderBackupCard();
  assert.match(domNodes.get('backup-last-export').textContent, /^Exported .* \(4 orders, 2 drafts\)$/);

  // 9. publishItemToGitHub strips leading non-alphanumerics so media paths always pass sanitizeCatalogMediaUrl
  assert.ok(js.includes(".replace(/^[^a-zA-Z0-9]+/, '')"));
  assert.ok(adminJs.includes(".replace(/^[^a-zA-Z0-9]+/, '')"));

  // 10. Static pages & storefront security: sendBeacon checks HTTPS/same-origin, legal.html avoids innerHTML, 404.html has CSP & valid #tools deep link
  assert.ok(js.includes("parsed.origin !== window.location.origin && parsed.protocol !== 'https:'"));
  assert.ok(!legalHtml.includes('links.innerHTML ='), 'legal.html must construct contact links via safe DOM nodes instead of innerHTML');
  // The contact links are built by legal.js, the classic script legal.html now loads (script-src 'self' only).
  const legalJs = await readFile(new URL('../legal.js', import.meta.url), 'utf8');
  assert.ok(!legalJs.includes('innerHTML'), 'legal.js must construct contact links via safe DOM nodes instead of innerHTML');
  assert.ok(!/\son(?:error|click|load|mouseover|focus|blur|submit|change|input)\s*=/i.test(legalJs), 'legal.js must not use inline on*= handlers');
  assert.ok(legalHtml.includes('<script src="legal.js" defer></script>'), 'legal.html must load legal.js');
  assert.match(legalHtml, /script-src 'self';/, 'legal.html must keep script-src free of unsafe-inline');
  assert.ok(notFoundHtml.includes('http-equiv="Content-Security-Policy"'));
  assert.ok(notFoundHtml.includes('name="referrer" content="strict-origin-when-cross-origin"'));
  assert.ok(notFoundHtml.includes('href="/shop/#tools"'), '404.html tools button must deep-link to #tools');
  assert.ok(!notFoundHtml.includes('#6E5B60'), '404.html footer text must meet WCAG AA contrast');

  // 11. Both Service Workers fetch shop-config.js network-first with precache offline fallback.
  // The customer worker now matches its own code/style files by exact in-scope path (shellAssetKey)
  // rather than any path that merely ends in /shop-config.js, so a look-alike is never cached.
  for (const [label, sw] of [['sw.js', rootSw], ['admin/sw.js', adminSw]]) {
    assert.ok(sw.includes('shop-config.js'), label + ': shop-config.js is part of the worker');
    assert.ok(sw.includes('fetch(req, { cache:' + " 'no-cache'" + ' })'), label + ': shop-config.js is fetched network-first with cache no-cache');
  }
});


test('Security 5: CodeQL clean-ups stay fixed (single-pass unescape, anchored hosts, session-only AI key)', async () => {
  const js = await loadCustomerCode();
  const legalHtml = await readFile(new URL('../legal.html', import.meta.url), 'utf8');

  // --- stripHtmlText must unescape entities exactly once ----------------------------------
  const stripStart = js.indexOf('// Single-source entity table for one-pass unescaping of feed text.');
  const stripEnd = js.indexOf('function cleanNewsTitle(', stripStart);
  assert.ok(stripStart >= 0 && stripEnd > stripStart, 'stripHtmlText + entity table must exist');
  const stripHtmlText = vm.runInNewContext(`${js.slice(stripStart, stripEnd)}\nstripHtmlText`, { String });
  // Chained replaces used to decode "&amp;lt;" into "<"; escaping must survive one pass only.
  assert.equal(stripHtmlText('Tom &amp;lt; Jerry'), 'Tom &lt; Jerry');
  assert.equal(stripHtmlText('&amp;amp;'), '&amp;');
  assert.equal(stripHtmlText('&lt;b&gt;'), '<b>');
  assert.equal(stripHtmlText('<b>Rate</b>&nbsp;today'), 'Rate today');
  assert.equal(stripHtmlText('&quot;Gold&quot;'), '"Gold"');
  // The chained pattern must not return.
  assert.ok(!js.includes(".replace(/&amp;/g, '&')\n" + "        .replace(/&quot;/g"), 'chained entity replaces must not return');

  // --- sanitizeImgUrl decodes the ampersand entity in one pass ----------------------------
  const imgStart = js.indexOf('function sanitizeImgUrl(url) {');
  const imgEnd = js.indexOf('function extractImgFromHtml(', imgStart);
  assert.ok(imgStart >= 0 && imgEnd > imgStart);
  const sanitizeImgUrl = vm.runInNewContext(`${js.slice(imgStart, imgEnd)}\nsanitizeImgUrl`, { String });
  assert.equal(sanitizeImgUrl('https://cdn.example/a.jpg?x=1&amp;y=2'), 'https://cdn.example/a.jpg?x=1&y=2');
  assert.equal(sanitizeImgUrl('https://cdn.example/a.jpg?x=1&#038;y=2'), 'https://cdn.example/a.jpg?x=1&y=2');
  assert.equal(sanitizeImgUrl('//cdn.example/a.jpg'), 'https://cdn.example/a.jpg', 'protocol-relative image URLs must normalize without throwing');
  assert.ok(!js.includes(".replace(/&amp;/g, '&').replace(/&#038;/g, '&')"), 'chained ampersand decode must not return');

  // --- Google News host test is host-anchored, not a substring match ---------------------
  const hostStart = js.indexOf('// Host-anchored check: only the real news.google.com origin');
  const hostEnd = js.indexOf('function sanitizeImgUrl(', hostStart);
  assert.ok(hostStart >= 0 && hostEnd > hostStart, 'isGoogleNewsUrl must exist');
  const isGoogleNewsUrl = vm.runInNewContext(`${js.slice(hostStart, hostEnd)}\nisGoogleNewsUrl`, {
    URL,
    window: { location: { href: 'https://satyanarayanjewellery.github.io/shop/' } }
  });
  assert.equal(isGoogleNewsUrl('https://news.google.com/rss/articles/abc'), true);
  assert.equal(isGoogleNewsUrl('https://in.news.google.com/rss/articles/abc'), true);
  // A query string that merely mentions the host must never be treated as Google News.
  assert.equal(isGoogleNewsUrl('https://evil.example/?u=news.google.com'), false);
  assert.equal(isGoogleNewsUrl('https://evilnews.google.com.example/x'), false);
  assert.equal(isGoogleNewsUrl('javascript:alert(1)'), false);
  assert.ok(!js.includes("!/news\\.google\\.com/i.test(it.url)"), 'unanchored google-news regex must not return');

  // --- The optional Gemini key stays in memory; storage copies are scrubbed --------------
  assert.ok(js.includes('function scrubStoredGeminiKey()'), 'scrubStoredGeminiKey helper must exist');
  assert.ok(!js.includes('lsSet(STORAGE_KEYS.geminiKey'), 'AI key must not be written through lsSet');
  assert.ok(!js.includes('lsGet(STORAGE_KEYS.geminiKey'), 'AI key must not be read from storage');
  assert.ok(!js.includes('sessionStorage.setItem(STORAGE_KEYS.geminiKey'), 'AI key must not be persisted to sessionStorage');
  assert.ok(js.includes('apiKey: \'\','), 'the key must start empty rather than being rehydrated from storage');
  const scrubStart = js.indexOf('function scrubStoredGeminiKey() {');
  const scrubEnd = js.indexOf('const state = {', scrubStart);
  assert.ok(scrubStart >= 0 && scrubEnd > scrubStart, 'scrubStoredGeminiKey must be locatable');
  const scrubSrc = js.slice(scrubStart, scrubEnd);
  assert.ok(scrubSrc.includes('localStorage.removeItem(STORAGE_KEYS.geminiKey)'), 'legacy clear-text copy must be scrubbed');
  assert.ok(scrubSrc.includes('sessionStorage.removeItem(STORAGE_KEYS.geminiKey)'), 'session slot must be scrubbed too');
  assert.ok(js.includes('scrubStoredGeminiKey();\n  const keyDrawer'), 'the scrub must run at boot');
  // And the privacy page has to describe what actually happens now.
  assert.match(legalHtml, /aurumai_gemini_api_key<\/code> \(in memory\)/);
  assert.ok(legalHtml.includes('never written to storage'));
});
