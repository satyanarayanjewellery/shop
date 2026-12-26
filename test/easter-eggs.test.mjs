import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';

// The easter eggs are decoration, so they must be provably harmless: no network,
// no storage, nothing fired while somebody types into a field, and nothing at all
// drawn when the visitor asked for reduced motion. These tests run the real
// shipped script against a tiny fake DOM rather than trusting the source shape.

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const source = read('easter-eggs.js');

function fakeElement(name) {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  return {
    name,
    attrs,
    children: [],
    style: {},
    textContent: '',
    offsetWidth: 0,
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value)
    },
    setAttribute: (key, value) => { attrs[key] = value; },
    appendChild(child) { this.children.push(child); return child; },
    remove() { this.removed = true; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    fire(type, event) { (listeners[type] || []).slice().forEach((fn) => fn(event || {})); }
  };
}

function runScript({ reducedMotion = false } = {}) {
  const toasts = [];
  const timers = [];
  const badges = {
    'customer-version-badge': fakeElement('customer-version-badge'),
    'customer-footer-version': fakeElement('customer-footer-version')
  };
  const body = fakeElement('body');
  const root = fakeElement('html');
  const docListeners = {};
  const document = {
    readyState: 'complete',
    documentElement: root,
    body,
    // Like the real DOM, an appended node is findable by its id afterwards.
    getElementById: (id) => badges[id] || body.children.find((child) => child.id === id) || null,
    createElement: (tag) => fakeElement(tag),
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); }
  };
  const window = {
    showToast: (message, tone) => toasts.push({ message, tone }),
    matchMedia: () => ({ matches: reducedMotion })
  };
  const context = createContext({
    document,
    window,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    console
  });

  new Script(source, { filename: 'easter-eggs.js' }).runInContext(context);

  const press = (key, extra = {}) => {
    const event = {
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: { tagName: 'BODY' },
      ...extra
    };
    (docListeners.keydown || []).slice().forEach((fn) => fn(event));
  };
  const tapBadge = (id) => badges[id].fire('click');
  const fireDoc = (type, event = {}) => (docListeners[type] || []).slice().forEach((fn) => fn(event));
  return { toasts, timers, badges, body, root, press, tapBadge, fireDoc };
}

test('seven taps on a version badge shower gold, once per burst', () => {
  const { toasts, body, tapBadge } = runScript();
  for (let i = 0; i < 6; i += 1) tapBadge('customer-version-badge');
  assert.equal(toasts.length, 0, 'six taps stay quiet');
  assert.equal(body.children.length, 0);

  tapBadge('customer-version-badge');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].message, /Seven taps/);
  assert.equal(body.children.length, 1, 'one decoration layer is added');
  const layer = body.children[0];
  assert.equal(layer.attrs['aria-hidden'], 'true', 'the shower is never announced');
  assert.equal(layer.children.length, 28, 'each burst carries 28 flecks');
  assert.ok(layer.classList.contains('sj-gold-shower--on'));

  // A second burst reuses the layer instead of stacking another one.
  for (let i = 0; i < 7; i += 1) tapBadge('customer-footer-version');
  assert.equal(body.children.length, 1);
  assert.equal(toasts.length, 2);
});

test('reduced motion keeps the wink and drops the animation', () => {
  const { toasts, body, tapBadge } = runScript({ reducedMotion: true });
  for (let i = 0; i < 7; i += 1) tapBadge('customer-version-badge');
  assert.equal(body.children.length, 0, 'no flecks are created');
  assert.equal(toasts.length, 1, 'the message still lands');
});

test('the Konami code lights 24K mode for 15 seconds, and a tap turns it off', () => {
  const { toasts, root, timers, press, fireDoc } = runScript();
  ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']
    .forEach((key) => press(key));
  assert.ok(root.classList.contains('sj-24k'));
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].message, /24K mode/);
  assert.ok(timers.some((timer) => timer.ms === 15000), 'it times out on its own');

  // A stray key press leaves it alone; the next pointer press anywhere ends it.
  press('a');
  assert.ok(root.classList.contains('sj-24k'));
  fireDoc('pointerdown');
  assert.equal(root.classList.contains('sj-24k'), false);
});

test('a wrong Konami prefix does not arm the code', () => {
  const { toasts, root, press } = runScript();
  ['ArrowUp', 'ArrowDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']
    .forEach((key) => press(key));
  assert.equal(root.classList.contains('sj-24k'), false);
  assert.equal(toasts.length, 0);
});

test('secret words answer outside form fields only', () => {
  const { toasts, press } = runScript();
  ['g', 'o', 'l', 'd'].forEach((key) => press(key));
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].message, /five thousand years/);
  assert.equal(toasts[0].tone, 'info');

  const before = toasts.length;
  ['m', 'i', 'n', 't', 'u'].forEach((key) => press(key, { target: { tagName: 'INPUT' } }));
  assert.equal(toasts.length, before, 'typing in a field never trips an egg');

  ['m', 'i', 'n', 't', 'u'].forEach((key) => press(key));
  assert.equal(toasts.length, before + 1);
  assert.match(toasts[toasts.length - 1].message, /never sleep/);
});

test('the eggs file is decorative only: no network, no storage, no inline handlers', () => {
  assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|navigator\.sendBeacon/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(source, /javascript:|onclick\s*=/);
  assert.match(source, /prefers-reduced-motion: reduce/, 'motion is opt-out');
  assert.match(source, /isContentEditable/);
  // It must reach the app the same way every other shell file does.
  const html = read('index.html');
  assert.match(html, /<script src="easter-eggs\.js" defer><\/script>/);
  const sw = read('sw.js');
  assert.match(sw, /'\.\/easter-eggs\.js'/);
  assert.match(sw, /'easter-eggs\.js'/);
  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /include 'easter-eggs\.js'/);
  const syntax = read('scripts/check-syntax.mjs');
  assert.match(syntax, /'easter-eggs\.js'/);
});

test('the Admin Desk has its own pair of winks and nothing heavier', () => {
  const admin = read('admin/app.js');
  const start = admin.indexOf('function initEasterEggs()');
  assert.ok(start > 0, 'initEasterEggs must exist');
  const eggs = admin.slice(start, admin.indexOf('if (typeof document !== \'undefined\') {', start));
  assert.match(eggs, /taps\.length >= 5/);
  assert.match(eggs, /endsWith\('mintu'\)/);
  assert.match(eggs, /isContentEditable/);
  assert.match(eggs, /showToast\(/);
  assert.doesNotMatch(eggs, /\bfetch\s*\(|localStorage|sessionStorage/);
  assert.match(admin, /tryAutoRestoreSession\(\);\s*\n\s*initEasterEggs\(\);/);
});
