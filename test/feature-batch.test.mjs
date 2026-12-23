// Feature batch: tola/bhori units, the shareable
// rate-card image, and WhatsApp visit booking. These pin the shared constants,
// and the wiring — the monoliths themselves are only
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
