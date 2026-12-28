import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  incrementTrailingVersion,
  verifyRepoVersions,
  applyVersionToRepo,
  bumpRepoVersion,
  checkUpdatedAgainstBase
} from '../scripts/bump-version.mjs';
import { customerAdminSuiteMarkup } from '../scripts/lib/app-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN_DIR = path.join(ROOT, 'admin');

const adminHtml = fs.readFileSync(path.join(ADMIN_DIR, 'index.html'), 'utf8');
const adminCss = fs.readFileSync(path.join(ADMIN_DIR, 'styles.css'), 'utf8');
const adminJs = fs.readFileSync(path.join(ADMIN_DIR, 'app.js'), 'utf8');
const adminSw = fs.readFileSync(path.join(ADMIN_DIR, 'sw.js'), 'utf8');
const adminManifestRaw = fs.readFileSync(path.join(ADMIN_DIR, 'manifest.webmanifest'), 'utf8');
const rootSw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const rootManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
const customerHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'); // storefront markup
const customerJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');       // storefront code (was inline in index.html)
// The inline Admin Studio and its two dialogs: markup that app.js inserts only once Admin Mode is revealed.
const adminSuiteHtml = customerAdminSuiteMarkup();

function loadAdminApi() {
  const sandbox = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Intl,
    RegExp,
    Error,
    Promise,
    URL,
    TextEncoder,
    TextDecoder,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(adminJs, sandbox, { filename: 'admin/app.js' });
  return sandbox.__ADMIN_PWA_API__;
}

// Returns the shipped <section id="admin-studio"> block (from app.js / the suite markup).
function studioSection(source) {
  const start = source.indexOf('<section id="admin-studio"');
  const end = start < 0 ? -1 : source.indexOf('</section>', start);
  return start >= 0 && end > start ? source.slice(start, end) : '';
}

test('1. Admin manifest is valid, independent from customer PWA, and references existing icons & views', () => {
  const manifest = JSON.parse(adminManifestRaw);
  assert.equal(manifest.short_name, 'SJ Admin');
  assert.notEqual(manifest.name, rootManifest.name);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './index.html');
  assert.equal(manifest.id, '/shop/admin/index.html');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

  const sizes = new Set(manifest.icons.map((i) => i.sizes));
  assert.ok(sizes.has('192x192'), 'Expected 192x192 icon');
  assert.ok(sizes.has('512x512'), 'Expected 512x512 icon');
  assert.ok(manifest.icons.some((i) => String(i.purpose || '').includes('maskable')), 'Expected maskable icon');

  for (const icon of manifest.icons) {
    const abs = path.join(ADMIN_DIR, icon.src);
    assert.ok(fs.existsSync(abs), `Missing icon file ${icon.src}`);
    assert.ok(fs.statSync(abs).size > 2000, `Icon file ${icon.src} unexpectedly small`);
  }
  assert.ok(fs.existsSync(path.join(ADMIN_DIR, 'icons/apple-touch-icon.png')));

  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 3);
  for (const sc of manifest.shortcuts) {
    const match = String(sc.url || '').match(/#([a-z]+)$/);
    assert.ok(match, `Shortcut ${sc.name} should target a view hash`);
    assert.ok(adminHtml.includes(`id="view-${match[1]}"`), `Missing view container for shortcut #${match[1]}`);
  }
});

test('2. Admin Service Worker and Customer Service Worker have isolated scopes and cache namespaces', () => {
  assert.doesNotThrow(() => new vm.Script(adminSw, { filename: 'admin/sw.js' }));
  assert.doesNotThrow(() => new vm.Script(rootSw, { filename: 'sw.js' }));

  assert.match(adminSw, /const CACHE = 'sj-admin-desk-v\d+'/);
  assert.match(adminSw, /self\.skipWaiting\(\)/, 'Admin SW install must skipWaiting so installed Admin PWAs upgrade immediately');
  assert.match(adminSw, /client\.navigate\(client\.url\)/, 'Admin SW activate must refresh open /admin/ windows');
  // admin/sw.js grew from a boolean test (isCoreShellAsset) to coreShellAssetKey(), which also names the
  // cache key. The contract is unchanged: the core shell is fetched network-first, bypassing the HTTP cache.
  assert.match(adminSw, /function coreShellAssetKey\(pathname\)/, 'Admin SW must identify the core shell files');
  assert.match(adminSw, /styles\.css/, 'Admin SW must treat styles.css as core shell');
  assert.match(adminSw, /'app\.js'/, 'Admin SW must treat app.js as core shell');
  assert.match(adminSw, /fetch\(req, \{ cache: 'no-cache' \}/, 'Admin SW must fetch its core shell network-first');
  assert.match(adminSw, /key\.startsWith\('sj-admin-desk-'\)/, 'Admin SW should only delete its own cache namespace');
  assert.match(adminSw, /SKIP_WAITING/, 'Admin SW should support controlled update reload');
  assert.match(adminSw, /catalog\/products\.json/);
  assert.match(adminSw, /catalog\/statutory-rates\.json/);
  assert.match(adminSw, /\/manifest\.webmanifest/);

  assert.match(rootSw, /url\.pathname\.includes\('\/admin\/'\)/, 'Customer SW must bypass /admin/ routes');
  assert.match(rootSw, /key\.startsWith\('sj-price-desk-'\)/, 'Customer SW must only delete its own caches');
  assert.match(rootSw, /\/manifest\.webmanifest/);
});

test('3. Admin HTML locks workspace behind auth gate by default and includes PWA + noindex metadata', () => {
  assert.match(adminHtml, /<meta name="robots" content="noindex, nofollow"/);
  assert.match(adminHtml, /<link rel="manifest" href="manifest\.webmanifest"/);
  assert.match(adminHtml, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png"/);
  assert.match(adminHtml, /<link rel="stylesheet" href="styles\.css"/);
  assert.match(adminHtml, /<script src="app\.js" defer><\/script>/);

  // Auth gate is visible by default; admin app shell is hidden until GitHub PAT verification.
  assert.match(adminHtml, /<section id="auth-gate" class="auth-gate"/);
  assert.match(adminHtml, /<div id="admin-app" class="hidden">/);

  // Every static DOM element referenced via $('...') in admin/app.js must exist in admin/index.html.
  const idsInHtml = new Set([...adminHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const idsInJs = new Set([...adminJs.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
  const missingIds = [...idsInJs].filter((id) => !idsInHtml.has(id));
  assert.deepEqual(missingIds, [], `DOM IDs referenced in admin/app.js missing from admin/index.html: ${missingIds.join(', ')}`);

  // All five workspace views exist.
  for (const view of ['desk', 'catalog', 'exchanges', 'accuracy', 'settings']) {
    assert.ok(adminHtml.includes(`id="view-${view}"`), `Missing #view-${view}`);
  }

  // Stylesheet is non-trivial and includes safe-area + print + reduced-motion rules.
  assert.ok(adminCss.includes('safe-area-inset-bottom'));
  assert.ok(adminCss.includes('@media print'));
  assert.ok(adminCss.includes('prefers-reduced-motion'));
});

test('4. Admin app.js parses cleanly and matches Customer Desk bullion pricing math exactly', () => {
  assert.doesNotThrow(() => new vm.Script(adminJs, { filename: 'admin/app.js' }));
  const api = loadAdminApi();
  assert.ok(api, 'Expected __ADMIN_PWA_API__ to be exposed');

  const prices = api.computeCityPrices('cuttack', 3200, 34.5, 86.5);
  const expectedGoldPerG = ((3200 * 86.5) / 31.1034768) * 1.15 * 1.016;
  assert.equal(prices.gold999ExGst, Math.round(expectedGoldPerG * 10));
  assert.equal(prices.gold999, Math.round(expectedGoldPerG * 10 * 1.03));
  assert.equal(prices.gold916ExGst, Math.round(expectedGoldPerG * 10 * (22 / 24)));
  assert.equal(prices.gold18ExGst, Math.round(expectedGoldPerG * 10 * (18 / 24)));

  const expectedSilverPerG = ((34.5 * 86.5) / 31.1034768) * 1.15;
  // Cuttack retail board spread on silver is +1.55% (matches the Customer Desk default).
  const expectedSilverRetailPerG = expectedSilverPerG * 1.0155;
  assert.equal(prices.silver999ExGst, Math.round(expectedSilverRetailPerG * 1000));
  assert.equal(prices.silver999, Math.round(expectedSilverRetailPerG * 1000 * 1.03));
  assert.equal(prices.silver925ExGst, Math.round(expectedSilverRetailPerG * 1000 * (925 / 999)));

  // Setting retailPremiumPct to 0% restores pure IBJA landed parity, and silver supports its own spread.
  const parity = api.computeCityPrices('cuttack', 3200, 34.5, 86.5, {
    statutory: {
      gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 0 },
      silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 2 }
    }
  });
  const landedGoldPerG = ((3200 * 86.5) / 31.1034768) * 1.15;
  assert.equal(parity.gold999ExGst, Math.round(landedGoldPerG * 10));
  assert.equal(parity.silver999ExGst, Math.round(expectedSilverPerG * 1000 * 1.02));
  assert.equal(parity.silverMCX, Math.round(expectedSilverPerG * 1000), 'Silver MCX stays at wholesale landed parity');

  // There is no admin-only spot calibration any more: an offset that the Customer PWA never
  // applies is exactly how the two desks ended up quoting different ₹. Passing one must be inert.
  const calPrices = api.computeCityPrices('cuttack', 3200, 34.5, 86.5, { calibPctGold: 1, calibPctSilver: 1 });
  assert.equal(calPrices.gold999ExGst, prices.gold999ExGst);
  assert.equal(calPrices.silver999ExGst, prices.silver999ExGst);
  assert.equal(api.state.accuracy.calibPctGold, undefined, 'Admin accuracy state must not hold a price multiplier');
});

test('5. Admin media resolver translates canonical catalog/media paths safely for /admin/ display', () => {
  const api = loadAdminApi();
  assert.equal(api.sanitizeCatalogMediaUrl('catalog/media/prod-1-0.webp'), 'catalog/media/prod-1-0.webp');
  assert.equal(api.toAdminMediaSrc('catalog/media/prod-1-0.webp'), '../catalog/media/prod-1-0.webp');
  assert.equal(api.toAdminMediaSrc('blob:https://satyanarayanjewellery.github.io/abc'), 'blob:https://satyanarayanjewellery.github.io/abc');

  // Block path traversal, XSS, or external URLs.
  assert.equal(api.toAdminMediaSrc('javascript:alert(1)'), '');
  assert.equal(api.toAdminMediaSrc('../etc/passwd'), '');
  assert.equal(api.toAdminMediaSrc('https://evil.example/img.jpg'), '');
  assert.equal(api.toAdminMediaSrc('catalog/media/../../secret.json'), '');
});

test('6. Statutory duty/GST validator enforces safe ranges & ISO dates and previews live impact', () => {
  const api = loadAdminApi();

  const ok = api.validateStatutoryDraft({
    gold: { importDutyPct: 6, gstPct: 3, effectiveFrom: '2026-12-01', verifiedOn: '2026-12-01', note: 'Test budget cut' },
    silver: { importDutyPct: 6, gstPct: 3, effectiveFrom: '2026-12-01', verifiedOn: '2026-12-01', note: 'Test budget cut' }
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.gold.importDutyPct, 6);

  const cur = api.computeCityPrices('cuttack', 3200, 34.5, 86.5);
  const cut = api.computeCityPrices('cuttack', 3200, 34.5, 86.5, { statutory: ok.payload });
  assert.ok(cut.gold999 < cur.gold999, 'Lower customs duty should reduce landed gold rate');

  const badDuty = api.validateStatutoryDraft({
    gold: { importDutyPct: 95, gstPct: 3, effectiveFrom: '2026-12-01', verifiedOn: '2026-12-01' },
    silver: { importDutyPct: 15, gstPct: 3, effectiveFrom: '2026-12-01', verifiedOn: '2026-12-01' }
  });
  assert.equal(badDuty.ok, false);

  const badDate = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, effectiveFrom: 'not-a-date', verifiedOn: '2026-12-01' },
    silver: { importDutyPct: 15, gstPct: 3, effectiveFrom: '2026-12-01', verifiedOn: '2026-12-01' }
  });
  assert.equal(badDate.ok, false);

  // Retail board spread accepts discounts & premiums within [-10%, +25%] for both Gold & Silver.
  const okSpread = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 2.25, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: -1.25, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
  });
  assert.equal(okSpread.ok, true);
  assert.equal(okSpread.payload.gold.retailPremiumPct, 2.25);
  assert.equal(okSpread.payload.silver.retailPremiumPct, -1.25);
  const spreadPrices = api.computeCityPrices('cuttack', 3200, 34.5, 86.5, { statutory: okSpread.payload });
  assert.ok(spreadPrices.gold999 > cur.gold999, 'Higher gold retail board spread should lift gold rate');
  assert.ok(spreadPrices.silver999 < cur.silver999, 'Negative silver spread (discount) should lower retail silver rate');

  const badSpreadHigh = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 30, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
  });
  assert.equal(badSpreadHigh.ok, false);

  const badSpreadLow = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.5, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: -15, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
  });
  assert.equal(badSpreadLow.ok, false);

  const badSpreadNan = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: NaN, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
  });
  assert.equal(badSpreadNan.ok, false);
});

test('7. Counter Quote, Old Exchange, Exchange Comparison & Share Broadcast formulas work accurately', () => {
  const api = loadAdminApi();
  const prices = api.computeCityPrices('cuttack', 3200, 34.5, 86.5);

  const quote = api.computeQuoteMath({
    metal: '22K', weight: 10, unit: 'g', makingVal: 12, makingType: 'pct', includeGst: true
  }, prices);
  assert.equal(quote.grams, 10);
  assert.equal(quote.baseValue, Math.round(prices.gold916ExGstGram * 10));
  assert.equal(quote.makingCharges, Math.round(quote.baseValue * 0.12));
  assert.equal(quote.gstAmount, Math.round((quote.baseValue + quote.makingCharges) * 0.03));
  assert.equal(quote.grandTotal, quote.baseValue + quote.makingCharges + quote.gstAmount);

  const exHallmarked = api.computeOldExchangeMath({
    metal: 'gold', purity: 91.6, weight: 10, stone: 1, hallmarked: true, newBill: 100000
  }, prices);
  assert.equal(exHallmarked.netGrams, 9);
  assert.equal(exHallmarked.deductPct, 0);
  assert.equal(exHallmarked.hasBill, true);

  const exNonHallmarked = api.computeOldExchangeMath({
    metal: 'gold', purity: 91.6, weight: 10, stone: 1, hallmarked: false, newBill: 0
  }, prices);
  assert.equal(exNonHallmarked.deductPct, 30);
  assert.ok(exNonHallmarked.netValue < exHallmarked.netValue);

  const rows = api.computeExchangeRows(prices, 'gold', 'diff');
  assert.ok(Array.isArray(rows) && rows.length >= 90);
  assert.equal(rows[0].isShop, true);
  assert.equal(rows[0].name, 'Satyanarayan Jewellers');
  assert.equal(rows[0].diffPct, 0);

  const shareText = api.buildRatesShareText(prices, 'cuttack');
  assert.match(shareText, /Satyanarayan Jewellers — Cuttack, Odisha/);
  assert.match(shareText, /916 \(22K\)/);
  assert.match(shareText, /21AFNPP7926E1ZC/);
});

test('8. GitHub token verification strictly enforces write permission to satyanarayanjewellery/shop', async () => {
  const api = loadAdminApi();

  // Rejects empty token
  await assert.rejects(() => api.verifyGitHubToken('   ', async () => { throw new Error('should not fetch'); }));

  // Rejects 401 unauthorized
  await assert.rejects(
    () => api.verifyGitHubToken('github_pat_bad', async () => ({ ok: false, status: 401 })),
    /invalid or expired/i
  );

  // Rejects read-only token
  await assert.rejects(
    () => api.verifyGitHubToken('github_pat_readonly', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ permissions: { pull: true, push: false } })
    })),
    /read-only/i
  );

  // Accepts write-capable token and reads user login
  const verified = await api.verifyGitHubToken('Bearer github_pat_valid_123', async (url) => {
    if (url.endsWith('/user')) {
      return { ok: true, status: 200, json: async () => ({ login: 'satyanarayan-admin' }) };
    }
    return { ok: true, status: 200, json: async () => ({ permissions: { pull: true, push: true } }) };
  });
  assert.equal(verified.token, 'github_pat_valid_123');
  assert.equal(verified.login, 'satyanarayan-admin');
});

test('9. Customer index.html keeps Admin PWA link strictly hidden inside #admin-studio', () => {
  const studio = studioSection(adminSuiteHtml);
  assert.ok(studio.includes('id="link-admin-pwa"'), 'Admin PWA link must remain strictly inside the hidden #admin-studio');
  // One copy of the link in the whole app, and it is the one inside the studio.
  assert.equal(customerJs.split('id="link-admin-pwa"').length - 1, 1, 'the Admin PWA link must exist exactly once');
  assert.equal(customerHtml.includes('id="link-admin-pwa"'), false, 'visitors receive no Admin PWA link in index.html');
  // No link to admin/ anywhere on the storefront page, and none in app.js outside the studio.
  assert.equal(customerHtml.includes('href="admin/"'), false, 'No customer-visible link to admin/ in index.html');
  assert.equal(customerJs.split(studioSection(customerJs)).join('').includes('href="admin/"'), false, 'No link to admin/ outside #admin-studio');
  // The studio itself is a <template> that app.js inserts only through mountAdminSuite(), never on plain boot.
  assert.equal(customerHtml.includes('id="admin-studio"'), false, 'visitors receive no Admin Studio markup in index.html');
  assert.match(customerJs, /function adminSuiteMarkup\(/);
  assert.match(customerJs, /template\.innerHTML = adminSuiteMarkup\(\)/);
  assert.ok(customerJs.includes('  mountAdminSuite();'), 'the suite is added only by an explicit mount call');
});

test('10. Customer PWA and Admin PWA have disjoint resolved IDs, non-overlapping scopes, and in-app install buttons', () => {
  const adminManifest = JSON.parse(adminManifestRaw);
  const origin = 'https://satyanarayanjewellery.github.io';
  const customerManifestUrl = `${origin}/shop/manifest.webmanifest`;
  const adminManifestUrl = `${origin}/shop/admin/manifest.webmanifest`;

  // Per W3C Web App Manifest spec: start_url & scope resolve against manifest URL; id resolves against origin.
  const customerStart = new URL(rootManifest.start_url, customerManifestUrl).href;
  const customerScope = new URL(rootManifest.scope, customerManifestUrl).href;
  const customerId = new URL(rootManifest.id, `${origin}/`).href;

  const adminStart = new URL(adminManifest.start_url, adminManifestUrl).href;
  const adminScope = new URL(adminManifest.scope, adminManifestUrl).href;
  const adminId = new URL(adminManifest.id, `${origin}/`).href;

  assert.notEqual(customerId, adminId, 'Customer and Admin PWAs must resolve to distinct manifest IDs');
  assert.ok(customerStart.startsWith(customerScope), 'Customer start_url must lie inside Customer scope');
  assert.ok(adminStart.startsWith(adminScope), 'Admin start_url must lie inside Admin scope');

  // Critical for Android Chrome WebAPK side-by-side install: neither app scope may cover the other's start_url.
  assert.equal(adminStart.startsWith(customerScope), false, 'Customer scope must not swallow Admin start_url');
  assert.equal(customerStart.startsWith(adminScope), false, 'Admin scope must not swallow Customer start_url');

  // Every Admin shortcut must stay inside Admin scope.
  for (const sc of adminManifest.shortcuts) {
    const scUrl = new URL(sc.url, adminManifestUrl).href;
    assert.ok(scUrl.startsWith(adminScope), `Shortcut ${sc.name} (${scUrl}) must be inside Admin scope (${adminScope})`);
  }

  // Both Customer and Admin PWAs expose in-app beforeinstallprompt handlers (avoids Android menu origin-conflict).
  assert.match(customerHtml, /id="btn-install-customer-pwa"/);
  assert.match(customerJs, /addEventListener\('beforeinstallprompt'/, 'the customer app (app.js) must handle beforeinstallprompt');
  assert.match(adminJs, /addEventListener\('beforeinstallprompt'/);
});

test('11. Admin Suite: Smart Inventory auto-pricing, stock status normalization, CSV formula-injection guard, and QR SVG generator', () => {
  const api = loadAdminApi();
  const prices = api.computeCityPrices('cuttack', 2900, 33.5, 86.5);

  // Metal inference & live auto-pricing math
  assert.equal(api.inferMetalCode('Gold', '916 Hallmarked'), '22K');
  assert.equal(api.inferMetalCode('Gold', '18K Rose'), '18K');
  assert.equal(api.inferMetalCode('Silver', '925 Sterling'), 'S925');

  const est = api.computeAutoItemPrice({ category: 'Gold', purity: '916', weight: 10, makingPct: 12 }, prices);
  assert.ok(est && est.grandTotal > 0);
  assert.equal(est.metal, '22K');
  assert.equal(est.grandTotal, est.baseValue + est.makingCharges + est.gstAmount);

  // Making charges as ₹ per gram: the upload/edit Making Type selector drives this mode.
  const perGram = api.computeAutoItemPrice({ category: 'Gold', purity: '916', weight: 10, makingType: 'per_g', makingPerGram: 450 }, prices);
  assert.ok(perGram && perGram.grandTotal > 0);
  assert.equal(perGram.makingType, 'per_g');
  assert.equal(perGram.makingCharges, 4500, '₹450/g × 10g must be the making charge');
  assert.equal(perGram.grandTotal, perGram.baseValue + perGram.makingCharges + perGram.gstAmount);
  // The single-value form shape (makingPct carries the ₹/g figure) prices per gram too.
  const perGramLegacyCall = api.computeAutoItemPrice({ category: 'Gold', purity: '916', weight: 10, makingType: 'per_g', makingPct: 450 }, prices);
  assert.equal(perGramLegacyCall.makingCharges, 4500);

  // Making resolution: legacy records (makingPct only) stay percent; per-gram zeroes the %.
  // (Field-by-field: the API object comes from a VM realm, so deepStrictEqual would also
  // compare prototypes and fail on structurally identical results.)
  const legacyMaking = api.resolveItemMaking({ makingPct: 12 });
  assert.equal(legacyMaking.makingType, 'pct');
  assert.equal(legacyMaking.makingPct, 12);
  assert.equal(legacyMaking.makingPerGram, 0);
  const perGramMaking = api.resolveItemMaking({ makingType: 'per_g', makingPerGram: 450, makingPct: 12 });
  assert.equal(perGramMaking.makingType, 'per_g');
  assert.equal(perGramMaking.makingPct, 0);
  assert.equal(perGramMaking.makingPerGram, 450);
  const bogusMaking = api.resolveItemMaking({ makingType: 'bogus', makingPct: 250 });
  assert.equal(bogusMaking.makingType, 'pct');
  assert.equal(bogusMaking.makingPct, 100);
  assert.equal(bogusMaking.makingPerGram, 0);
  assert.equal(api.itemMakingLabel({ makingPct: 12 }), '12%');
  assert.equal(api.itemMakingValue({ makingType: 'per_g', makingPerGram: 450 }), 450);
  assert.match(api.itemMakingLabel({ makingType: 'per_g', makingPerGram: 450 }), /450\/g/);

  // Backup restore keeps the per-gram making mode instead of dropping it back to %.
  const restored = api.sanitizeBackupDraft({ name: 'Per Gram Ring', category: 'Gold', purity: '22K', weight: 5, makingType: 'per_g', makingPerGram: 700, price: 50000 });
  assert.equal(restored.makingType, 'per_g');
  assert.equal(restored.makingPerGram, 700);
  assert.equal(restored.makingPct, 0);

  // Both upload surfaces ship the Making Type selector (% ⇄ ₹ per gram).
  assert.match(adminHtml, /id="f-making-type"/, 'Admin upload studio must offer % / ₹-per-gram making');
  assert.match(adminHtml, /id="edit-making-type"/, 'Admin edit dialog must offer % / ₹-per-gram making');
  assert.match(adminSuiteHtml, /id="product-making-type"/, 'Inline Admin Studio must offer % / ₹-per-gram making');
  assert.match(adminSuiteHtml, /id="oedit-mc-type"/, 'Inline Admin edit dialog must offer % / ₹-per-gram making');
  assert.match(adminSuiteHtml, /id="inline-bill-mc-type"/, 'Inline bill builder must offer % / ₹-per-gram making');

  // Stock status normalization & labels
  assert.equal(api.normalizeStockStatus('sold_out'), 'sold_out');
  assert.equal(api.normalizeStockStatus('made_to_order'), 'made_to_order');
  assert.equal(api.normalizeStockStatus('unexpected'), 'in_stock');
  assert.equal(api.stockStatusLabel('sold_out'), 'Sold Out');

  // CSV export escapes formula-injection characters (=, +, -, @) and quotes
  const csv = api.catalogItemsToCsv([
    { id: 'sj-1', name: '=CMD("bad")', category: 'Gold', purity: '22K', weight: 8.5, makingPct: 10, price: 78000, stockStatus: 'in_stock', featured: true, sku: 'SJ-916', note: 'Bridal, " Antique "' }
  ]);
  assert.match(csv, /'=CMD\(""bad""\)/);
  assert.match(csv, /"Bridal, "" Antique """/);

  // CSV export carries the making mode so a per-gram piece never reads back as a percent.
  const perGramCsv = api.catalogItemsToCsv([
    { id: 'sj-2', name: 'Ring', category: 'Gold', purity: '22K', weight: 5, makingType: 'per_g', makingPerGram: 700, price: 50000, stockStatus: 'in_stock' }
  ]);
  assert.match(perGramCsv, /^id,name,category,purity,weight_g,making_pct,making_type,making_per_gram_inr,price_inr/m);
  assert.match(perGramCsv, /sj-2,Ring,Gold,22K,5,0,per_g,700,50000/);

  // QR SVG generator produces deterministic valid Version-3 SVG with finder squares
  const svg = api.generateQrSvg('https://satyanarayanjewellery.github.io/shop/#products?sku=SJ-916', 120);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="120" height="120"/);
  assert.match(svg, /<path d="M/);
});

test('12. Admin Suite: GST Estimate & Bill Slip Maker and Customer Orders & Advance Rate-Lock Book', () => {
  const api = loadAdminApi();
  const prices = api.computeCityPrices('cuttack', 2900, 33.5, 86.5);

  // Multi-line GST Bill Slip calculation with CGST + SGST split, old gold exchange & advance paid
  const bill = {
    docType: 'GST Estimate',
    billNo: 'SJ-2026-007',
    customerName: 'Smt. Ananya Mohanty',
    customerPhone: '9861012345',
    includeGst: true,
    discount: 1000,
    oldExchange: 25000,
    advance: 10000,
    lines: [
      { id: 'l1', desc: '22K Bridal Necklace', metal: '22K', huid: 'AB12CD', weight: 15, ratePerGram: 0, makingVal: 12, makingType: 'pct' },
      { id: 'l2', desc: 'Silver Payal Pair', metal: 'S999', huid: '', weight: 50, ratePerGram: 0, makingVal: 15, makingType: 'per_g' }
    ]
  };
  const totals = api.computeBillTotals(bill, prices);
  assert.equal(totals.lines.length, 2);
  assert.equal(totals.cgst + totals.sgst, totals.gstTotal);
  assert.equal(totals.grossTotal, totals.taxableValue + totals.gstTotal);
  assert.equal(totals.netPayable, totals.grossTotal - 25000 - 10000);

  const billText = api.buildBillShareText(bill, totals);
  assert.match(billText, /SJ-2026-007/);
  assert.match(billText, /21AFNPP7926E1ZC/);
  assert.match(billText, /HUID:AB12CD/);
  assert.match(billText, /CGST/);
  assert.match(billText, /Net Balance Payable/);

  // Order book sanitization & WhatsApp follow-up text
  const order = api.sanitizeOrderRecord({
    customerName: 'Sri Rakesh Panda',
    phone: '+91 94370-11223',
    item: 'Custom Filigree Haram',
    metal: '22K',
    weight: 24.5,
    lockedRate: 8200,
    advance: 50000,
    dueDate: '2026-12-15',
    status: 'Ready'
  });
  assert.ok(order);
  assert.equal(order.status, 'Ready');
  assert.equal(order.advance, 50000);
  const waMsg = api.buildOrderWhatsAppText(order);
  assert.match(waMsg, /READY FOR PICKUP/);
  assert.match(waMsg, /Custom Filigree Haram/);
  assert.match(waMsg, /21AFNPP7926E1ZC/);
});

test('13. Customer Storefront syncs Featured Showroom Picks, Stock Status badges, and Inline Admin Suite tabs & modals', () => {
  // Inline Admin Studio exposes Upload, GST Bill Slip, and Order Book sub-tabs + Batch Reprice & Export
  // Inline Admin Studio exposes Upload, GST Bill Slip, and Order Book sub-tabs + Batch Reprice & Export.
  // The studio and its two dialogs are markup that app.js inserts on reveal, so they are read from there.
  for (const id of ['admin-tab-upload', 'admin-tab-bill', 'admin-tab-orders', 'btn-inline-reprice', 'btn-inline-export-csv', 'btn-inline-export-json']) {
    assert.ok(studioSection(adminSuiteHtml).includes('id="' + id + '"'), `Admin Studio must expose #${id}`);
  }
  for (const id of ['admin-edit-item-modal', 'admin-qr-tag-modal']) {
    assert.ok(adminSuiteHtml.includes('id="' + id + '"'), `Inline admin dialogs must expose #${id}`);
    assert.equal(customerHtml.includes('id="' + id + '"'), false, `#${id} is added on reveal, not shipped to visitors`);
  }
  // The print sheet stays on the page (app.js inserts the dialogs directly before it).
    assert.match(customerHtml, /id="admin-print-sheet"/);
  assert.ok(customerJs.includes("document.getElementById('admin-print-sheet')"), 'the suite mounts its dialogs next to #admin-print-sheet');

  // Shared localStorage keys so inline Admin Mode and standalone /admin/ share orders & bill sequence on same browser
  assert.match(customerJs, /satyanarayan_admin_orders_v1/);
  assert.match(adminJs, /satyanarayan_admin_orders_v1/);
  assert.match(customerJs, /satyanarayan_admin_bill_seq_v1/);
  assert.match(adminJs, /satyanarayan_admin_bill_seq_v1/);
});

test('14. Version numbers: Customer displays normal version (vX.Y.Z) and all Admin surfaces display Beta version (vX.Y.Z Beta)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const expectedNormal = `v${pkg.version}`;
  const expectedBeta = `v${pkg.version} Beta`;
  const escapedNormal = expectedNormal.replace(/\./g, '\\.');

  const api = loadAdminApi();
  assert.equal(api.ADMIN_APP_VERSION, expectedBeta);

  // Customer app constants & customer-visible header/footer version badges (normal version, never Beta)
  assert.ok(customerJs.includes(`const APP_VERSION = '${expectedNormal}';`));
  assert.ok(customerJs.includes(`const ADMIN_APP_VERSION = '${expectedBeta}';`));
  assert.equal(customerHtml.includes('const APP_VERSION'), false, 'index.html must not carry a second copy of the version constants');
  const customerBadges = [...customerHtml.matchAll(/<span[^>]*data-customer-version[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.ok(customerBadges.length >= 2, 'Customer header and footer must display version number');
  for (const text of customerBadges) {
    assert.equal(text, expectedNormal);
    assert.ok(!/beta/i.test(text), 'Customer version must be normal (non-Beta)');
  }
  assert.match(customerHtml, new RegExp(`id="customer-version-badge"[^>]*>${escapedNormal}<\\/span>`));
  assert.match(customerHtml, new RegExp(`id="customer-footer-version"[^>]*>${escapedNormal}<\\/span>`));

  // Inline Admin surfaces inside index.html must all show Beta version
  // Two badges sit in index.html (Admin Mode pill, login dialog); three more in the Admin Studio and its dialogs.
  const inlineAdminBadges = [...(customerHtml + '\n' + adminSuiteHtml).matchAll(/<span[^>]*data-admin-version[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.ok(inlineAdminBadges.length >= 5, 'All inline admin pills, studio, and modals must display Beta version');
  for (const text of inlineAdminBadges) {
    assert.equal(text, expectedBeta);
  }
  // Each container is looked up where it ships: the pill and login dialog in index.html, the studio and its
  // two dialogs in the markup app.js inserts. Every badge is also repainted from ADMIN_APP_VERSION at runtime.
  assert.ok(customerJs.includes('el.textContent = ADMIN_APP_VERSION'), 'app.js must repaint every [data-admin-version] badge from ADMIN_APP_VERSION');
  for (const [containerId, source] of [
    ['admin-mode-pill', customerHtml], ['admin-auth-modal', customerHtml],
    ['admin-studio', adminSuiteHtml], ['admin-edit-item-modal', adminSuiteHtml], ['admin-qr-tag-modal', adminSuiteHtml]
  ]) {
    const idx = source.indexOf(`id="${containerId}"`);
    assert.ok(idx > 0, `Expected #${containerId} in its shipped markup`);
    assert.ok(source.slice(idx, idx + 800).includes(expectedBeta), `#${containerId} must include ${expectedBeta}`);
  }

  // Standalone Admin PWA (/admin/) auth gate, header, footer, diagnostics, and modals must all show Beta version
  const adminBadges = [...adminHtml.matchAll(/<span[^>]*data-admin-version[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.ok(adminBadges.length >= 6, 'Admin auth gate, header, footer, diagnostics, and modals must display Beta version');
  for (const text of adminBadges) {
    assert.equal(text, expectedBeta);
  }
  for (const id of ['auth-version-pill', 'admin-version-pill', 'diag-version', 'admin-footer-version']) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Missing #${id} in admin/index.html`);
  }
});

test('15. Version bumper always adds +1 at the end across Customer (normal), Admin (Beta), and Service Workers', () => {
  assert.equal(incrementTrailingVersion('1.0.0'), '1.0.1');
  assert.equal(incrementTrailingVersion('v1.0.1'), '1.0.2');
  assert.equal(incrementTrailingVersion('v1.0.9 Beta'), '1.0.10');
  assert.equal(incrementTrailingVersion('1.0.100'), '1.1.00');
  assert.equal(incrementTrailingVersion('1.1.00'), '1.1.01');
  assert.equal(incrementTrailingVersion('v1.1.09 Beta'), '1.1.10');
  assert.equal(incrementTrailingVersion('1.1.99'), '1.2.00');

  const liveState = verifyRepoVersions(ROOT);
  assert.equal(liveState.normalLabel, `v${liveState.version}`);
  assert.equal(liveState.betaLabel, `v${liveState.version} Beta`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-version-bump-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'admin'), { recursive: true });
    for (const rel of ['package.json', 'index.html', 'app.js', 'sw.js', 'admin/index.html', 'admin/app.js', 'admin/sw.js']) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmpDir, rel));
    }

    const before = verifyRepoVersions(tmpDir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir });
    execFileSync('git', ['add', '.'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', 'base'], { cwd: tmpDir });
    execFileSync('git', ['checkout', '-b', 'update-branch'], { cwd: tmpDir });

    // Updating an app file without bumping must fail checkUpdatedAgainstBase
    fs.writeFileSync(path.join(tmpDir, 'notes.txt'), 'updated\n', 'utf8');
    execFileSync('git', ['add', 'notes.txt'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', 'update without bump'], { cwd: tmpDir });
    assert.throws(() => checkUpdatedAgainstBase(tmpDir, 'main'), /must add 1 at the end/);

    // Bumping (+1 at end) satisfies checkUpdatedAgainstBase
    const bumped1 = bumpRepoVersion(tmpDir);
    assert.equal(bumped1.version, incrementTrailingVersion(before.version));
    assert.equal(bumped1.normalLabel, `v${bumped1.version}`);
    assert.equal(bumped1.betaLabel, `v${bumped1.version} Beta`);
    assert.equal(bumped1.customerSwCache, before.customerSwCache + 1);
    assert.equal(bumped1.adminSwCache, before.adminSwCache + 1);
    execFileSync('git', ['add', '.'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', 'bump +1'], { cwd: tmpDir });
    const checked = checkUpdatedAgainstBase(tmpDir, 'main');
    assert.equal(checked.skipped, false);
    assert.equal(checked.current.version, bumped1.version);

    const bumped2 = bumpRepoVersion(tmpDir);
    assert.equal(bumped2.version, incrementTrailingVersion(bumped1.version));
    assert.equal(bumped2.customerSwCache, before.customerSwCache + 2);
    assert.equal(bumped2.adminSwCache, before.adminSwCache + 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('16. Version gate exempts CI/config/docs-only changes but still guards shipped app files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-version-gate-'));
  const commit = (message) => {
    execFileSync('git', ['add', '-A'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', message], { cwd: tmpDir });
  };
  try {
    fs.mkdirSync(path.join(tmpDir, 'admin'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.github', 'workflows'), { recursive: true });
    for (const rel of ['package.json', 'index.html', 'app.js', 'sw.js', 'admin/index.html', 'admin/app.js', 'admin/sw.js']) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmpDir, rel));
    }
    fs.writeFileSync(path.join(tmpDir, 'AGENTS.md'), '# docs\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.github/workflows/ci.yml'), 'name: CI\n', 'utf8');
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir });
    commit('base');
    execFileSync('git', ['checkout', '-b', 'update-branch'], { cwd: tmpDir });

    // Dependabot-style PR: workflows only -> no app version bump required
    fs.writeFileSync(path.join(tmpDir, '.github/workflows/ci.yml'), 'name: CI # bumped\n', 'utf8');
    commit('ci: bump actions');
    const ciOnly = checkUpdatedAgainstBase(tmpDir, 'main');
    assert.equal(ciOnly.skipped, true);
    assert.match(ciOnly.reason, /CI\/config, or docs/);

    // Docs-only PR -> no app version bump required
    fs.writeFileSync(path.join(tmpDir, 'AGENTS.md'), '# docs updated\n', 'utf8');
    commit('docs: update guidelines');
    assert.equal(checkUpdatedAgainstBase(tmpDir, 'main').skipped, true);

    // A shipped app file is still strict, even when bundled with docs changes
    fs.writeFileSync(path.join(tmpDir, 'AGENTS.md'), '# docs updated again\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'sw.js'), `${fs.readFileSync(path.join(tmpDir, 'sw.js'), 'utf8')}\n// touch\n`, 'utf8');
    commit('app change without bump');
    assert.throws(() => checkUpdatedAgainstBase(tmpDir, 'main'), /must add 1 at the end/);

    // The storefront ships as separate files; changing any one of them alone still demands a bump.
    execFileSync('git', ['checkout', 'main'], { cwd: tmpDir });
    execFileSync('git', ['branch', '-D', 'update-branch'], { cwd: tmpDir });
    execFileSync('git', ['checkout', '-b', 'shipped-files'], { cwd: tmpDir });
    for (const rel of ['app.js', 'index.html', 'sw.js']) {
      fs.appendFileSync(path.join(tmpDir, rel), '\n// touch\n');
      commit(`touch ${rel} without bump`);
      assert.throws(() => checkUpdatedAgainstBase(tmpDir, 'main'), /must add 1 at the end/, `${rel} alone must demand a version bump`);
      execFileSync('git', ['checkout', 'main'], { cwd: tmpDir });
      execFileSync('git', ['branch', '-D', 'shipped-files'], { cwd: tmpDir });
      execFileSync('git', ['checkout', '-b', 'shipped-files'], { cwd: tmpDir });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('17. Admin owner dashboard shows bid (buy) and ask (sell) prices with configurable buy spread', () => {
  assert.doesNotThrow(() => new vm.Script(adminJs, { filename: 'admin/app.js' }));
  const api = loadAdminApi();
  assert.ok(api, 'Expected __ADMIN_PWA_API__ to be exposed');

  // Default: buyPremiumPct 0 means bid = landed parity; ask = retail board.
  const prices = api.computeCityPrices('cuttack', 3200, 34.5, 86.5);
  assert.ok(Number.isFinite(prices.gold999BidExGst));
  assert.ok(Number.isFinite(prices.gold916BidExGst));
  assert.ok(Number.isFinite(prices.silver999BidExGst));
  assert.ok(prices.gold999BidExGst < prices.gold999ExGst, 'default bid (0% buy spread) should be below ask (+1.6% sell spread)');
  assert.ok(prices.silver999BidExGst < prices.silver999ExGst, 'default silver bid should be below ask');

  // Bid at 0% buy spread equals landed parity (no retail premium).
  const landedGoldPerG = ((3200 * 86.5) / 31.1034768) * 1.15; // duty only
  assert.equal(prices.gold999BidExGst, Math.round(landedGoldPerG * 10));
  assert.equal(prices.gold916BidExGst, Math.round(landedGoldPerG * 10 * (22 / 24)));
  assert.equal(prices.gold999Bid, Math.round(landedGoldPerG * 10 * 1.03));

  // Custom buy spread works and is independent from ask spread.
  const custom = api.computeCityPrices('cuttack', 3200, 34.5, 86.5, {
    statutory: {
      gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 2, buyPremiumPct: -1 },
      silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 3, buyPremiumPct: 0.5 }
    }
  });
  const landedSilverPerKg = ((34.5 * 86.5) / 31.1034768) * 1.15 * 1000;
  assert.equal(custom.gold999ExGst, Math.round(landedGoldPerG * 10 * 1.02), 'ask uses retailPremiumPct');
  assert.equal(custom.gold999BidExGst, Math.round(landedGoldPerG * 10 * 0.99), 'bid uses buyPremiumPct');
  assert.equal(custom.silver999ExGst, Math.round(landedSilverPerKg * 1.03), 'silver ask uses retailPremiumPct');
  assert.equal(custom.silver999BidExGst, Math.round(landedSilverPerKg * 1.005), 'silver bid uses buyPremiumPct');

  // Dashboard markup exposes bid+ask elements for gold and silver.
  for (const id of [
    'r-g916-bid-ex', 'r-g916-bid-gst', 'r-s999-bid-ex', 'r-s999-bid-gst',
    'r-g999-bid-ex', 'r-g995-bid-ex', 'r-g750-bid-ex', 'r-s925-bid-ex', 'r-s750-bid-ex',
    'r-g999-bid-gst', 'r-g995-bid-gst', 'r-g750-bid-gst', 'r-s925-bid-gst', 'r-s750-bid-gst'
  ]) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Missing bid element #${id} in admin/index.html`);
  }
  assert.match(adminHtml, /Ask\s*·\s*Sell/);
  assert.match(adminHtml, /Bid\s*·\s*Buy/);

  // Statutory form exposes buy-spread inputs and validator accepts them.
  for (const id of ['st-gold-buy-spread', 'st-silver-buy-spread']) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Missing statutory buy spread input #${id}`);
  }
  const ok = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.6, buyPremiumPct: -0.5, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.55, buyPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.gold.buyPremiumPct, -0.5);
  assert.equal(ok.payload.silver.buyPremiumPct, 0);

  const badBuy = api.validateStatutoryDraft({
    gold: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.6, buyPremiumPct: 99, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' },
    silver: { importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.55, buyPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28' }
  });
  assert.equal(badBuy.ok, false);
});

test('18. Statutory draft validator keeps quoted board spread in note synchronized with retailPremiumPct', () => {
  const api = loadAdminApi();
  const goldNote = '10% Basic Customs Duty + 5% AIDC (Customs Notification 16/2026, effective 13 May 2026); 3% GST unchanged after GST 2.0; +1.6% Cuttack retail board spread';
  const silverNote = '10% Basic Customs Duty + 5% AIDC (Customs Notification 16/2026, effective 13 May 2026); 3% GST unchanged after GST 2.0; +1.55% Cuttack retail board spread, aligned to the All India Bullion 999 silver board (landed cost × 1.0155)';

  const updated = api.validateStatutoryDraft({
    gold: {
      importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.55, buyPremiumPct: 0,
      effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28', note: goldNote
    },
    silver: {
      importDutyPct: 15, gstPct: 3, retailPremiumPct: 2, buyPremiumPct: 0,
      effectiveFrom: '2026-05-13', verifiedOn: '2026-11-29', note: silverNote
    }
  });
  assert.equal(updated.ok, true);
  assert.match(updated.payload.gold.note, /\+1\.55% Cuttack retail board spread/);
  assert.match(updated.payload.silver.note, /\+2% Cuttack retail board spread/);
  assert.match(updated.payload.silver.note, /\(landed cost × 1\.02\)$/);

  // Zero spread (landed parity) stays "+0%" and does not leave stale "+1.6%" behind.
  const parity = api.validateStatutoryDraft({
    gold: {
      importDutyPct: 15, gstPct: 3, retailPremiumPct: 0, buyPremiumPct: 0,
      effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28', note: goldNote
    },
    silver: {
      importDutyPct: 15, gstPct: 3, retailPremiumPct: 0, buyPremiumPct: 0,
      effectiveFrom: '2026-05-13', verifiedOn: '2026-11-29', note: silverNote
    }
  });
  assert.equal(parity.ok, true);
  assert.match(parity.payload.gold.note, /\+0% Cuttack retail board spread/);
  assert.match(parity.payload.silver.note, /\(landed cost × 1\)$/);

  // Note inputs allow at least 280 chars so the 230-char silver note is never clipped mid-sentence.
  assert.match(adminHtml, /id="st-gold-note"[^>]*maxlength="280"/);
  assert.match(adminHtml, /id="st-silver-note"[^>]*maxlength="280"/);
});

// A throwaway repo holding the versioned files, with its base commit published as origin/main.
function versionRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-version-base-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  for (const rel of ['package.json', 'index.html', 'app.js', 'sw.js', 'admin/index.html', 'admin/app.js', 'admin/sw.js', 'scripts/bump-version.mjs']) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  const commit = (message) => { git('add', '-A'); git('commit', '-m', message); };
  const publishMain = () => git('update-ref', 'refs/remotes/origin/main', 'main');
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  commit('base');
  publishMain();
  git('checkout', '-b', 'update-branch');
  return { dir, git, commit, publishMain };
}

test('19. Version bumper counts from origin/main: re-running stays at +1 and an overshot branch is brought back', (t) => {
  const { dir, git, commit, publishMain } = versionRepo(t);
  const base = verifyRepoVersions(dir);
  const assertLanded = (label, steps = 1) => {
    let version = base.version;
    for (let i = 0; i < steps; i += 1) version = incrementTrailingVersion(version);
    const now = verifyRepoVersions(dir);
    assert.deepEqual(
      { version: now.version, customerSwCache: now.customerSwCache, adminSwCache: now.adminSwCache },
      { version, customerSwCache: base.customerSwCache + steps, adminSwCache: base.adminSwCache + steps }, label);
    assert.equal(checkUpdatedAgainstBase(dir).skipped, false, `${label}: the CI gate must accept it`);
  };

  fs.appendFileSync(path.join(dir, 'admin/app.js'), '\n// app change\n');
  commit('app change');
  bumpRepoVersion(dir);
  commit('bump');
  assertLanded('first bump');
  bumpRepoVersion(dir);
  assertLanded('bumped again in the same PR');

  // A branch already two ahead: the gate rejects it, and the command it recommends must fix it.
  applyVersionToRepo(dir, incrementTrailingVersion(verifyRepoVersions(dir).version));
  commit('overshoot');
  assert.throws(() => checkUpdatedAgainstBase(dir), /must add 1 at the end.*npm run version:bump/);
  bumpRepoVersion(dir);
  commit('follow the gate');
  assertLanded('overshot branch');

  // Another PR lands the same number first: merge main, bump again, land on the next one.
  git('checkout', 'main');
  bumpRepoVersion(dir);
  commit('another PR');
  publishMain();
  git('checkout', 'update-branch');
  git('merge', 'main');
  assert.throws(() => checkUpdatedAgainstBase(dir), /still on/);
  bumpRepoVersion(dir);
  assertLanded('main moved', 2);
});

test('20. npm run check covers every CI step, so a missing version bump shows up before the push', (t) => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const steps = [...ci.matchAll(/^\s+run: (.+)$/gm)].map((m) => m[1].replace(' "origin/$BASE_BRANCH"', ''));
  assert.ok(steps.length >= 4, 'CI steps found');
  for (const step of steps) assert.ok(scripts.check.includes(step), `npm run check must also run: ${step}`);

  const { dir, git } = versionRepo(t);
  const cli = (...args) => spawnSync(process.execPath, ['scripts/bump-version.mjs', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(cli('--check-updated').status, 0, 'an untouched branch needs no bump');

  fs.appendFileSync(path.join(dir, 'admin/app.js'), '\n// not committed yet\n');
  const missing = cli('--check-updated');
  assert.equal(missing.status, 1, 'uncommitted edits count');
  assert.match(missing.stderr, /must add 1 at the end/);

  assert.equal(cli().status, 0);
  assert.equal(cli().status, 0);
  assert.equal(cli('--check-updated').status, 0, 'the bump command satisfies the gate, run once or twice');

  // A copy without the remote can still run the local checks; CI names its base, so there it must fail.
  git('update-ref', '-d', 'refs/remotes/origin/main');
  const local = cli('--check-updated');
  assert.equal(local.status, 0);
  assert.match(local.stdout, /skipped/i);
  assert.equal(cli('--check-updated', 'origin/main').status, 1);
});
