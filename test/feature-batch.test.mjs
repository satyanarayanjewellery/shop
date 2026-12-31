// Feature batch: tola/bhori units, the shareable
// rate-card image, and WhatsApp visit booking and on-device price alerts. These pin the shared constants,
// and the wiring — the monoliths themselves are only
// exercised through vm/DOM shims in the older suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
// The storefront's markup is index.html; its code ships in app.js.
const page = await read('index.html');
const appJs = await read('app.js');

function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} must exist`);
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  assert.fail(`${name} has no closing brace`);
}

test('tola/bhori is one shared constant in both PWAs and converts exactly', async () => {
  const adminJs = await read('admin/app.js');
  const adminHtml = await read('admin/index.html');
  for (const [label, src] of [['customer', appJs], ['admin', adminJs]]) {
    assert.match(src, /const TOLA_TO_GRAMS = 11\.6638038;/, `${label} must define the exact tola constant`);
  }
  // Behavioural: run each app's own unitToGrams with its own constant.
  const custCtx = vm.createContext({});
  vm.runInContext(
    `const TOLA_TO_GRAMS = 11.6638038; const TROY_OZ_TO_GRAMS = 31.1034768;\n${extractFn(appJs, 'unitToGrams')}\nthis.f = unitToGrams;`,
    custCtx,
  );
  assert.equal(custCtx.f('tola'), 11.6638038);
  assert.equal(custCtx.f('bhori'), 11.6638038);
  assert.equal(2 * custCtx.f('tola'), 23.3276076);
  assert.equal(custCtx.f('g'), 1);

  const adminCtx = vm.createContext({});
  vm.runInContext(
    `const TOLA_TO_GRAMS = 11.6638038; const TROY_OZ_TO_GRAMS = 31.1034768;\n${extractFn(adminJs, 'unitToGrams')}\nthis.f = unitToGrams;`,
    adminCtx,
  );
  assert.equal(adminCtx.f(1, 'tola'), 11.6638038);
  assert.equal(adminCtx.f(2, 'bhori'), 23.3276076);
  assert.equal(adminCtx.f(10, 'g'), 10);

  // Every customer weight select offers tola, and so does the admin calculator.
  for (const id of ['calc-unit', 'og-unit', 'os-unit']) {
    const segStart = page.indexOf(`id="${id}"`);
    assert.ok(segStart >= 0, `${id} select must exist`);
    assert.ok(page.slice(segStart, segStart + 700).includes('<option value="tola">'), `${id} must offer the tola unit`);
  }
  const adminSeg = adminHtml.indexOf('id="calc-unit"');
  assert.ok(adminHtml.slice(adminSeg, adminSeg + 700).includes('<option value="tola">'), 'admin calculator must offer the tola unit');
  // Mintu understands "2 tola" in free text.
  assert.match(appJs, /ounce\|tola\|bhori/, 'Mintu weight regex must accept tola/bhori');
});

test('calculator popular-weight presets fill weight and unit', async () => {
  for (const [weight, unit] of [['5', 'g'], ['10', 'g'], ['20', 'g'], ['8', 'g'], ['1', 'tola']]) {
    assert.ok(
      page.includes(`data-calc-preset-weight="${weight}" data-calc-preset-unit="${unit}"`),
      `preset chip ${weight}${unit} must exist`,
    );
  }
  assert.match(appJs, /data-calc-preset-weight/, 'presets must be wired up');
  assert.ok(appJs.includes('initVisitBooking();'), 'tools init must wire the visit booking');
});

test('shareable rate-card image reuses the honest saved-rates stamp', async () => {
  assert.ok(page.includes('id="btn-share-rate-card"'), 'rate image button must exist in the share panel');
  const fn = extractFn(appJs, 'shareRatesImage');
  assert.match(fn, /createElement\('canvas'\)/, 'image must be drawn on canvas');
  assert.match(fn, /toBlob/, 'image must export via toBlob');
  assert.match(fn, /canShare\(\{ files: \[file\] \}\)/, 'native file share must be preferred when available');
  assert.match(fn, /\(saved rates\)/, 'a restored snapshot must be stamped "(saved rates)", never "now"');
  assert.match(fn, /gold916Gram \* TOLA_TO_GRAMS/, 'the card must show the per-tola gold price');
  assert.match(fn, /SHOP_GSTIN/, 'the card must carry the shop GSTIN');
  assert.ok(appJs.includes("getElementById('btn-share-rate-card')?.addEventListener('click', shareRatesImage);"),
    'the button must be wired in initToolsExtras');
});

test('visit booking validates against published hours and holidays, then uses WhatsApp', async () => {
  assert.ok(page.includes('data-tool-tab="visit"'), 'visit tab must exist');
  assert.ok(page.includes('id="panel-visit"'), 'visit panel must exist');
  assert.ok(page.includes('id="btn-book-visit"'), 'confirm button must exist');
  assert.ok(page.includes('id="showroom-strip-book"'), 'showroom strip must offer booking');
  assert.match(appJs, /tabs = \['calculator', 'old-gold', 'old-silver', 'history', 'wedding', 'mintu', 'visit', 'share'\]/,
    'switchToolTab must know the visit tab');
  const fn = extractFn(appJs, 'bookVisit');
  assert.match(fn, /holidayClosures|visitDayState/, 'booking must respect holiday closures');
  assert.match(fn, /whatsappHref/, 'booking must prefill the published WhatsApp number');
  assert.match(fn, /showToast/, 'invalid choices must be explained with a toast');
  const hint = extractFn(appJs, 'refreshVisitHint');
  assert.match(hint, /hoursFor/, 'the hint must read the published IST hours');
});

test('price alerts: pure crossed logic, storage validation and board wiring', async () => {
  for (const id of ['price-alert-panel', 'price-alert-status', 'price-alert-list',
    'alert-metal-select', 'alert-condition-select', 'alert-target-input',
    'btn-save-price-alert', 'btn-price-alert-notify']) {
    assert.ok(page.includes(`id="${id}"`), `alert markup #${id} must exist`);
  }
  assert.match(appJs, /renderPriceCards\(flashDirs, animateReveal\);\n  checkPriceAlerts\(\);/,
    'every board paint must evaluate alerts');
  assert.ok(appJs.includes('initPriceAlerts();'), 'boot must wire the alert form');
  assert.ok(page.includes('while the desk is open'), 'the card must honestly say alerts need the open desk');

  const store = {};
  const fakeStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }
  };
  const ctx = vm.createContext({ localStorage: fakeStorage });
  const keyLine = appJs.match(/const PRICE_ALERTS_KEY = '[^']+';/)[0];
  const metalsBlock = appJs.slice(
    appJs.indexOf('const PRICE_ALERT_METALS = {'),
    appJs.indexOf('\n};', appJs.indexOf('const PRICE_ALERT_METALS = {')) + '\n};'.length,
  );
  vm.runInContext([
    keyLine, metalsBlock,
    extractFn(appJs, 'loadPriceAlerts'),
    extractFn(appJs, 'savePriceAlerts'),
    extractFn(appJs, 'priceAlertCurrent'),
    extractFn(appJs, 'priceAlertCrossed'),
    'this.loadPriceAlerts = loadPriceAlerts; this.savePriceAlerts = savePriceAlerts;',
    'this.priceAlertCurrent = priceAlertCurrent; this.priceAlertCrossed = priceAlertCrossed;',
  ].join('\n'), ctx);

  assert.equal(ctx.loadPriceAlerts().length, 0);
  ctx.savePriceAlerts([{ id: 'a1', metal: 'gold916', condition: 'below', target: 15000, triggered: false, triggeredAt: 0, createdAt: 1 }]);
  const loaded = ctx.loadPriceAlerts();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].target, 15000);
  assert.equal(loaded[0].metal, 'gold916');

  // Corrupt/legacy entries are filtered, never resurrected.
  fakeStorage.setItem('satyanarayan-price-alerts-v2', JSON.stringify([
    { id: 'ok', metal: 'silver999', condition: 'above', target: '950', triggered: 1, triggeredAt: 'x' },
    { id: 'bad-metal', metal: 'platinum', condition: 'below', target: 10 },
    { id: 'bad-cond', metal: 'gold999', condition: 'sideways', target: 10 },
    { id: 'bad-target', metal: 'gold999', condition: 'below', target: -5 },
    null, 'junk'
  ]));
  const cleaned = ctx.loadPriceAlerts();
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].id, 'ok');
  assert.equal(cleaned[0].target, 950);
  assert.equal(cleaned[0].triggered, true);

  assert.equal(ctx.priceAlertCurrent('gold916', { gold916Gram: 14250.5 }), 14250.5);
  assert.equal(ctx.priceAlertCurrent('silver999', { silver999Gram: 0 }), null);
  assert.equal(ctx.priceAlertCurrent('platinum', {}), null);

  const below = { metal: 'gold916', condition: 'below', target: 14000 };
  assert.equal(ctx.priceAlertCrossed(below, 14000), true);
  assert.equal(ctx.priceAlertCrossed(below, 13990), true);
  assert.equal(ctx.priceAlertCrossed(below, 14001), false);
  const above = { metal: 'silver999', condition: 'above', target: 200 };
  assert.equal(ctx.priceAlertCrossed(above, 200), true);
  assert.equal(ctx.priceAlertCrossed(above, 199), false);
  assert.equal(ctx.priceAlertCrossed(below, NaN), false);
  assert.equal(ctx.priceAlertCrossed(null, 1), false);
});

async function alertHarness({ permission = 'granted', registration } = {}) {
  const customer = await read('app.js');
  const store = {};
  const toasts = [];
  const shown = [];
  const ctx = vm.createContext({
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    state: { prices: null, live: { goldLanded: true, silverLanded: true } },
    showToast: (msg) => toasts.push(msg),
    fmtINR: (v) => `₹${v}`,
    renderPriceAlerts: () => {},
    navigator: { serviceWorker: { getRegistration: async () => registration } },
    Notification: class {
      static permission = permission;
      constructor(title, options) { shown.push(['page', options]); }
    },
    shown
  });
  const start = customer.indexOf("const PRICE_ALERTS_KEY = '");
  const end = customer.indexOf("let priceAlertsRenderSignature = ''", start);
  vm.runInContext(`${customer.slice(start, end)}\nthis.api = { checkPriceAlerts, savePriceAlerts, loadPriceAlerts };`, ctx);
  const paint = (prices) => { ctx.state.prices = prices; ctx.api.checkPriceAlerts(); };
  return { ...ctx.api, ctx, paint, toasts, shown };
}

test('price alerts: a price hovering at the target alerts once, and re-arms after a clear move', async () => {
  for (const [condition, crossed, near, clear] of [['below', 13999, 14001, 14035], ['above', 14001, 13999, 13965]]) {
    const h = await alertHarness({ permission: 'default' });
    h.savePriceAlerts([{ id: 'x', metal: 'gold916', condition, target: 14000 }]);
    for (let i = 0; i < 10; i += 1) h.paint({ gold916Gram: i % 2 ? near : crossed });
    assert.equal(h.toasts.length, 1, `${condition}: hovering must not repeat the alert`);
    h.paint({ gold916Gram: NaN });
    h.paint({ gold916Gram: crossed });
    assert.equal(h.toasts.length, 1, `${condition}: a missing price must not re-arm the alert`);
    h.paint({ gold916Gram: clear });
    assert.equal(h.loadPriceAlerts()[0].triggered, false);
    h.paint({ gold916Gram: crossed });
    assert.equal(h.toasts.length, 2, `${condition}: a fresh crossing after a clear move alerts again`);
  }
});

test('price alerts: a saved price never alerts before that metal has a live quote', async () => {
  const h = await alertHarness({ permission: 'default' });
  h.ctx.state.live = { goldLanded: true };
  h.savePriceAlerts([{ id: 's', metal: 'silver999', condition: 'below', target: 200 }]);
  h.paint({ silver999Gram: 150 });
  assert.equal(h.toasts.length, 0);
  h.ctx.state.live.silverLanded = true;
  h.paint({ silver999Gram: 150 });
  assert.equal(h.toasts.length, 1);
});

test('price alerts: notifications go through the service worker, with a page fallback', async () => {
  const alerts = [{ id: 'n', metal: 'gold916', condition: 'below', target: 14000 }];
  const viaWorker = [];
  const registration = { active: {}, showNotification: async (title, options) => { viaWorker.push({ title, ...options }); } };
  for (const [options, worker, page] of [
    [{ registration }, 1, 0], [{}, 0, 1], [{ registration, permission: 'denied' }, 0, 0]
  ]) {
    viaWorker.length = 0;
    const h = await alertHarness(options);
    h.savePriceAlerts(alerts);
    h.paint({ gold916Gram: 13900 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([viaWorker.length, h.shown.length, h.toasts.length], [worker, page, 1]);
    if (worker) {
      const { title, body, tag, badge } = viaWorker[0];
      assert.deepEqual([title, body, tag], ['Gold 22K is now ₹13900/g', 'Your target was ₹14000', 'price-alert-gold916']);
      assert.ok((await read('sw.js')).includes(`'${badge}'`), 'the badge must be available offline');
    }
  }
});

// When the phone cannot post the system notification (permission never asked / blocked), the
// toast — the only other sign the alert fired — must say so, instead of leaving the customer
// waiting for a buzz that silently never comes.
test('price alerts: a swallowed phone alert turns the toast into a hint', async () => {
  const dflt = await alertHarness({ permission: 'default' });
  dflt.savePriceAlerts([{ id: 'hint-default', metal: 'gold916', condition: 'below', target: 14000 }]);
  dflt.paint({ gold916Gram: 13900 });
  assert.match(dflt.toasts[0], /Tap "Notify me"/);
  assert.equal(dflt.toasts.length, 1, 'the hint rides along on the alert toast, never a second toast');
  const denied = await alertHarness({ permission: 'denied' });
  denied.savePriceAlerts([{ id: 'hint-denied', metal: 'gold916', condition: 'below', target: 14000 }]);
  denied.paint({ gold916Gram: 13900 });
  assert.match(denied.toasts[0], /blocked/i);
  assert.equal(denied.toasts.length, 1);
  const granted = await alertHarness({ permission: 'granted' });
  granted.savePriceAlerts([{ id: 'hint-granted', metal: 'gold916', condition: 'below', target: 14000 }]);
  granted.paint({ gold916Gram: 13900 });
  assert.doesNotMatch(granted.toasts[0], /blocked|Notify me/);
});

test('price alerts: several alerts for one metal share one message; other metals keep their own', async () => {
  const sent = [];
  const h = await alertHarness({ registration: { active: {}, showNotification: async (title, options) => { sent.push([title, options.body, options.tag]); } } });
  h.savePriceAlerts([
    { id: 'a', metal: 'gold916', condition: 'below', target: 11761 },
    { id: 'b', metal: 'gold916', condition: 'below', target: 11762 },
    { id: 'c', metal: 'gold916', condition: 'below', target: 11760 },
    { id: 'd', metal: 'silver999', condition: 'below', target: 147.5 }
  ]);
  h.paint({ gold916Gram: 11760.5, silver999Gram: 150 });
  h.paint({ gold916Gram: 11759, silver999Gram: 150 });
  h.paint({ gold916Gram: 11759, silver999Gram: 147 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [
    ['Gold 22K is now ₹11760.5/g', '2 of your price alerts were reached', 'price-alert-gold916'],
    ['Gold 22K is now ₹11759/g', '3 of your price alerts were reached', 'price-alert-gold916'],
    ['Silver 999 is now ₹147/g', 'Your target was ₹147.5', 'price-alert-silver999']
  ]);
  assert.equal(h.toasts.length, 3);
});

test('shareSingleProduct supports Android native share, Web Share, and clipboard fallback', async () => {
  const styles = await read('styles.css');
  const toastZ = /#toast-container\{[^}]*z-index:(\d+)/.exec(styles);
  const modalZ = /\.jewel-modal-backdrop\{[^}]*z-index:(\d+)/.exec(styles);
  assert.ok(toastZ && modalZ, 'both #toast-container and .jewel-modal-backdrop must declare z-index');
  assert.ok(Number(toastZ[1]) > Number(modalZ[1]), 'toasts must render above the fullscreen product lightbox');

  const src = [
    extractFn(appJs, 'nativeShareBridge'),
    `async ${extractFn(appJs, 'copyTextWithFallback')}`,
    `async ${extractFn(appJs, 'shareSingleProduct')}`
  ].join('\n');

  async function runShare({ native, navigatorShare, clipboardWrite, execCopy }) {
    const toasts = [];
    const copied = [];
    const item = { id: 'p-1', sku: 'SJ-01', name: 'Temple Necklace' };
    const ctx = vm.createContext({
      window: native ? { SJNative: native } : {},
      navigator: {
        share: navigatorShare,
        clipboard: clipboardWrite ? { writeText: clipboardWrite } : undefined
      },
      document: {
        createElement: () => ({
          value: '',
          style: {},
          setAttribute() {},
          select() {},
          setSelectionRange() {},
          remove() {}
        }),
        body: { appendChild(el) { this.last = el; } },
        execCommand(cmd) {
          if (cmd === 'copy') copied.push(this.body.last.value);
          return execCopy ? execCopy(cmd, this.body.last.value) : false;
        }
      },
      findCatalogItem: () => item,
      showToast: (msg, type) => toasts.push([msg, type]),
      encodeURIComponent
    });
    vm.runInContext(src, ctx);
    await ctx.shareSingleProduct('p-1', 'published');
    return { toasts, copied };
  }

  // 1. Android WebView native share bridge wins when present.
  const nativeCalls = [];
  let res = await runShare({ native: { shareText: (t, txt) => { nativeCalls.push([t, txt]); return true; } } });
  assert.deepEqual(nativeCalls, [['Temple Necklace', 'Temple Necklace\nhttps://satyanarayanjewellery.github.io/shop/#products?sku=SJ-01']]);
  assert.equal(res.toasts.length, 0);

  // 2. Native share returning false falls back to Web Share API.
  const webShareCalls = [];
  res = await runShare({
    native: { shareText: () => false },
    navigatorShare: async (data) => { webShareCalls.push({ ...data }); }
  });
  assert.deepEqual(webShareCalls, [{ title: 'Temple Necklace', url: 'https://satyanarayanjewellery.github.io/shop/#products?sku=SJ-01' }]);
  assert.equal(res.toasts.length, 0);

  // 3. Cancelling the Web Share sheet (AbortError) stays quiet and does not copy.
  res = await runShare({
    navigatorShare: async () => { const e = new Error('cancel'); e.name = 'AbortError'; throw e; },
    clipboardWrite: async () => { throw new Error('must not copy'); }
  });
  assert.equal(res.toasts.length, 0);

  // 4. Non-AbortError from navigator.share falls back to clipboard.writeText.
  const clipCalls = [];
  res = await runShare({
    navigatorShare: async () => { throw new Error('blocked'); },
    clipboardWrite: async (text) => { clipCalls.push(text); }
  });
  assert.deepEqual(clipCalls, ['https://satyanarayanjewellery.github.io/shop/#products?sku=SJ-01']);
  assert.deepEqual(res.toasts, [['Product link copied.', 'success']]);

  // 5. Missing/rejecting clipboard API falls back to execCommand('copy') and checks return value.
  res = await runShare({
    clipboardWrite: async () => { throw new Error('denied'); },
    execCopy: () => true
  });
  assert.deepEqual(res.copied, ['https://satyanarayanjewellery.github.io/shop/#products?sku=SJ-01']);
  assert.deepEqual(res.toasts, [['Product link copied.', 'success']]);

  // 6. Total failure shows a visible alert toast (matching showToast's styled types).
  res = await runShare({ execCopy: () => false });
  assert.deepEqual(res.toasts, [['Could not share this piece.', 'alert']]);
});

test('product upload and edit forms offer video recording/selection and classify videos without MIME', async () => {
  const adminHtml = await read('admin/index.html');
  const adminJs = await read('admin/app.js');

  // Storefront inline studio + edit modal + PDP button
  assert.match(appJs, /id="product-video-input"[^>]*accept="video\/mp4,video\/webm,video\/quicktime"[^>]*capture="environment"/);
  assert.match(appJs, /id="btn-product-add-video"[^>]*>Record \/ Add Video</);
  assert.match(appJs, /id="oedit-video-input"[^>]*accept="video\/mp4,video\/webm,video\/quicktime"[^>]*capture="environment"/);
  assert.match(appJs, /id="btn-oedit-add-video"/);
  assert.match(appJs, /Add or remove photos \/ videos/);

  // Standalone Admin Desk PWA upload form + edit modal
  assert.match(adminHtml, /id="upload-video-input"[^>]*accept="video\/mp4,video\/webm,video\/quicktime"[^>]*capture="environment"/);
  assert.match(adminHtml, /id="btn-record-video"[^>]*>Record \/ Add Video</);
  assert.match(adminHtml, /id="edit-video-input"[^>]*accept="video\/mp4,video\/webm,video\/quicktime"[^>]*capture="environment"/);
  assert.match(adminHtml, /id="btn-edit-record-video"/);
  assert.match(adminJs, /btn-record-video/);
  assert.match(adminJs, /btn-edit-record-video/);

  // Behavioural: classifyProductMediaFile and classifyMediaFile accept videos even with empty/octet-stream MIME.
  for (const [label, src, fnName] of [
    ['customer', appJs, 'classifyProductMediaFile'],
    ['admin', adminJs, 'classifyMediaFile']
  ]) {
    const ctx = vm.createContext({
      ALLOWED_IMAGE_MIME: /^image\/(jpeg|jpg|png|webp|gif)$/i,
      ALLOWED_VIDEO_MIME: /^video\/(mp4|webm|quicktime)$/i
    });
    vm.runInContext(`${extractFn(src, fnName)}\nthis.f = ${fnName};`, ctx);
    assert.deepEqual({ ...ctx.f({ type: 'video/mp4', name: 'clip.mp4' }) }, { type: 'video', mime: 'video/mp4' }, label);
    assert.deepEqual({ ...ctx.f({ type: '', name: 'necklace.MOV' }) }, { type: 'video', mime: 'video/quicktime' }, label);
    assert.deepEqual({ ...ctx.f({ type: 'application/octet-stream', name: 'bangle.webm' }) }, { type: 'video', mime: 'video/webm' }, label);
    assert.deepEqual({ ...ctx.f({ type: 'image/jpg', name: 'ring.jpg' }) }, { type: 'image', mime: 'image/jpeg' }, label);
    assert.equal(ctx.f({ type: 'application/pdf', name: 'doc.pdf' }), null, label);
    assert.equal(ctx.f({ type: '', name: 'script.exe' }), null, label);
  }
});

test('product cards support YouTube-style hover and touch video previews', async () => {
  const styles = await read('styles.css');
  assert.match(styles, /\.shop-hover-video\{[^}]*opacity:0;pointer-events:none/);
  assert.match(styles, /\.shop-card\.is-previewing \.shop-hover-video\{opacity:1\}/);
  assert.match(appJs, /data-preview-src=/);
  assert.match(appJs, /preload="none"/);
  assert.match(appJs, /attachShopVideoPreviewHandlers/);
  assert.match(appJs, /stopAllProductVideoPreviews\(\);[\s\S]{0,120}const pool = source === 'local'/);

  // Behavioural: lazy-loads video src on start, pauses/resets on stop, keeps only one card previewing, respects reduced motion.
  function makeCard(hasVideo, src) {
    const classes = new Set();
    const listeners = {};
    const video = {
      srcAttr: '',
      dataset: { previewSrc: src },
      muted: false,
      loop: false,
      playsInline: false,
      readyState: 0,
      paused: true,
      currentTime: 5,
      getAttribute(name) { return name === 'src' ? this.srcAttr : ''; },
      setAttribute(name, val) { if (name === 'src') this.srcAttr = val; },
      addEventListener(ev, fn) { listeners[ev] = fn; },
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; }
    };
    return {
      dataset: hasVideo ? { hasVideo: 'true' } : {},
      video,
      listeners,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c)
      },
      querySelector: (sel) => (sel === 'video.shop-preview-video' ? video : null)
    };
  }

  let reducedMotion = false;
  const ctx = vm.createContext({
    window: { matchMedia: () => ({ matches: reducedMotion }) },
    document: { querySelectorAll: () => [] }
  });
  vm.runInContext(
    [
      'let activePreviewCard = null;',
      extractFn(appJs, 'stopProductVideoPreview'),
      extractFn(appJs, 'stopAllProductVideoPreviews'),
      extractFn(appJs, 'startProductVideoPreview')
    ].join('\n'),
    ctx
  );

  const cardA = makeCard(true, 'catalog/media/a-1.mp4');
  const cardB = makeCard(true, 'catalog/media/b-0.mp4');
  ctx.startProductVideoPreview(cardA);
  await new Promise((r) => setImmediate(r));
  assert.equal(cardA.video.srcAttr, 'catalog/media/a-1.mp4');
  assert.equal(cardA.video.muted, true);
  assert.equal(cardA.video.loop, true);
  assert.equal(cardA.video.paused, false);
  assert.equal(cardA.classList.contains('is-previewing'), true);

  // Starting cardB stops and resets cardA so only one preview plays at once.
  ctx.startProductVideoPreview(cardB);
  await new Promise((r) => setImmediate(r));
  assert.equal(cardA.video.paused, true);
  assert.equal(cardA.video.currentTime, 0);
  assert.equal(cardA.classList.contains('is-previewing'), false);
  assert.equal(cardB.classList.contains('is-previewing'), true);

  // Reduced motion prevents auto-playing preview.
  ctx.stopAllProductVideoPreviews();
  reducedMotion = true;
  const cardC = makeCard(true, 'catalog/media/c-0.mp4');
  ctx.startProductVideoPreview(cardC);
  await new Promise((r) => setImmediate(r));
  assert.equal(cardC.video.paused, true);
  assert.equal(cardC.video.srcAttr, '');
});
