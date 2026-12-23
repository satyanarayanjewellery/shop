// Feature batch: tola/bhori units, the on-device rate diary, the shareable
// rate-card image, and WhatsApp visit booking. These pin the shared constants,
// the pure diary helpers, and the wiring — the monoliths themselves are only
// exercised through vm/DOM shims in the older suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');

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
  const customer = await read('index.html');
  const adminJs = await read('admin/app.js');
  const adminHtml = await read('admin/index.html');
  for (const [label, src] of [['customer', customer], ['admin', adminJs]]) {
    assert.match(src, /const TOLA_TO_GRAMS = 11\.6638038;/, `${label} must define the exact tola constant`);
  }
  // Behavioural: run each app's own unitToGrams with its own constant.
  const custCtx = vm.createContext({});
  vm.runInContext(
    `const TOLA_TO_GRAMS = 11.6638038; const TROY_OZ_TO_GRAMS = 31.1034768;\n${extractFn(customer, 'unitToGrams')}\nthis.f = unitToGrams;`,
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
    const segStart = customer.indexOf(`id="${id}"`);
    assert.ok(segStart >= 0, `${id} select must exist`);
    assert.ok(customer.slice(segStart, segStart + 700).includes('<option value="tola">'), `${id} must offer the tola unit`);
  }
  const adminSeg = adminHtml.indexOf('id="calc-unit"');
  assert.ok(adminHtml.slice(adminSeg, adminSeg + 700).includes('<option value="tola">'), 'admin calculator must offer the tola unit');
  // Mintu understands "2 tola" in free text.
  assert.match(customer, /ounce\|tola\|bhori/, 'Mintu weight regex must accept tola/bhori');
});

test('calculator popular-weight presets fill weight and unit', async () => {
  const customer = await read('index.html');
  for (const [weight, unit] of [['5', 'g'], ['10', 'g'], ['20', 'g'], ['8', 'g'], ['1', 'tola']]) {
    assert.ok(
      customer.includes(`data-calc-preset-weight="${weight}" data-calc-preset-unit="${unit}"`),
      `preset chip ${weight}${unit} must exist`,
    );
  }
  assert.match(customer, /data-calc-preset-weight/, 'presets must be wired up');
  assert.ok(customer.includes('initVisitBooking();'), 'tools init must wire the visit booking');
});

test('rate diary helpers are pure, honest about horizons, and prune by IST day', async () => {
  const customer = await read('index.html');
  const ctx = vm.createContext({});
  vm.runInContext([
    extractFn(customer, 'istDateKeyOf'),
    extractFn(customer, 'diaryKeyMinusDays'),
    extractFn(customer, 'diaryEntryOnOrBefore'),
    extractFn(customer, 'diaryDelta'),
    'this.istDateKeyOf = istDateKeyOf; this.diaryKeyMinusDays = diaryKeyMinusDays;',
    'this.diaryEntryOnOrBefore = diaryEntryOnOrBefore; this.diaryDelta = diaryDelta;',
  ].join('\n'), ctx);

  assert.equal(ctx.diaryKeyMinusDays('2026-03-01', 1), '2026-02-28');
  assert.equal(ctx.diaryKeyMinusDays('2026-01-01', 1), '2025-12-31');
  assert.equal(ctx.diaryKeyMinusDays('not-a-date', 1), null);

  const entry = (gold) => ({ gold916InclGstGram: gold, silver999InclGstGram: 100, ts: 0 });
  const diary = { '2026-12-20': entry(10000), '2026-12-22': entry(10100), '2026-12-23': entry(10200) };
  assert.equal(ctx.diaryEntryOnOrBefore(diary, '2026-12-22').entry.gold916InclGstGram, 10100);
  assert.equal(ctx.diaryEntryOnOrBefore(diary, '2026-12-21').date, '2026-12-20');
  assert.equal(ctx.diaryEntryOnOrBefore(diary, '2026-12-19'), null);
  assert.equal(ctx.diaryEntryOnOrBefore(null, '2026-12-23'), null);

  const up = ctx.diaryDelta(10200, 10000);
  assert.equal(up.diff, 200); assert.equal(up.pct, 2);
  const down = ctx.diaryDelta(9900, 10000);
  assert.equal(down.diff, -100); assert.equal(down.pct, -1);
  assert.equal(ctx.diaryDelta(100, 0), null);
  assert.equal(ctx.diaryDelta(NaN, 100), null);

  // Recording is guarded to genuinely-live boards and hooked into every paint.
  assert.match(customer, /satyanarayan-rate-diary-v1/, 'diary storage key must be versioned');
  assert.ok(customer.includes('recordRateDiary(state.prices);'), 'renderAllViews must record the diary');
  assert.ok(customer.includes('renderRateDiary();'), 'renderAllViews must paint the diary');
  assert.match(customer, /lastLiveTs > 10 \* 60 \* 1000/, 'offline/restored snapshots must never enter the diary');
  // Markup ids the painter writes to.
  for (const id of ['diary-gold-today', 'diary-gold-tola', 'diary-gold-1d', 'diary-gold-7d', 'diary-gold-30d',
    'diary-silver-today', 'diary-silver-kg', 'diary-silver-1d', 'diary-note']) {
    assert.ok(customer.includes(`id="${id}"`), `diary markup #${id} must exist`);
  }
});

test('shareable rate-card image reuses the honest saved-rates stamp', async () => {
  const customer = await read('index.html');
  assert.ok(customer.includes('id="btn-share-rate-card"'), 'rate image button must exist in the share panel');
  const fn = extractFn(customer, 'shareRatesImage');
  assert.match(fn, /createElement\('canvas'\)/, 'image must be drawn on canvas');
  assert.match(fn, /toBlob/, 'image must export via toBlob');
  assert.match(fn, /canShare\(\{ files: \[file\] \}\)/, 'native file share must be preferred when available');
  assert.match(fn, /\(saved rates\)/, 'a restored snapshot must be stamped "(saved rates)", never "now"');
  assert.match(fn, /gold916Gram \* TOLA_TO_GRAMS/, 'the card must show the per-tola gold price');
  assert.match(fn, /SHOP_GSTIN/, 'the card must carry the shop GSTIN');
  assert.ok(customer.includes("getElementById('btn-share-rate-card')?.addEventListener('click', shareRatesImage);"),
    'the button must be wired in initToolsExtras');
});

test('visit booking validates against published hours and holidays, then uses WhatsApp', async () => {
  const customer = await read('index.html');
  assert.ok(customer.includes('data-tool-tab="visit"'), 'visit tab must exist');
  assert.ok(customer.includes('id="panel-visit"'), 'visit panel must exist');
  assert.ok(customer.includes('id="btn-book-visit"'), 'confirm button must exist');
  assert.ok(customer.includes('id="showroom-strip-book"'), 'showroom strip must offer booking');
  assert.match(customer, /tabs = \['calculator', 'old-gold', 'old-silver', 'mintu', 'visit', 'share'\]/,
    'switchToolTab must know the visit tab');
  const fn = extractFn(customer, 'bookVisit');
  assert.match(fn, /holidayClosures|visitDayState/, 'booking must respect holiday closures');
  assert.match(fn, /whatsappHref/, 'booking must prefill the published WhatsApp number');
  assert.match(fn, /showToast/, 'invalid choices must be explained with a toast');
  const hint = extractFn(customer, 'refreshVisitHint');
  assert.match(hint, /hoursFor/, 'the hint must read the published IST hours');
});
