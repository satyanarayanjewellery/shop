import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { Script, createContext } from 'node:vm';

// The seasonal ornament is decided by the calendar, so the test pins every month
// of the year against the real shipped file, plus the promise that it is quiet:
// aria-hidden, no network, no storage, and nothing at all in the plain months.

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const source = read('seasonal-garnish.js');

function fakeElement(name) {
  const attrs = {};
  const classes = new Set();
  return {
    name,
    attrs,
    children: [],
    style: {},
    id: '',
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value)
    },
    setAttribute(key, value) { attrs[key] = String(value); },
    getAttribute(key) { return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null; },
    appendChild(child) { this.children.push(child); return child; },
    remove() { this.removed = true; },
    addEventListener(type, fn) { (this.listeners = this.listeners || {}); (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    fire(type, event) { ((this.listeners || {})[type] || []).slice().forEach((fn) => fn(event || {})); }
  };
}

function runScript({ year, month, day, forced = null, search = '', withToast = true }) {
  const toasts = [];
  const timers = [];
  const anchor = fakeElement('logo');
  anchor.getBoundingClientRect = () => ({ left: 16, top: 10, width: 40, height: 40, right: 56, bottom: 50 });
  const parent = fakeElement('brand');
  parent.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 60, right: 200, bottom: 60 });
  anchor.parentElement = parent;

  const toastHost = fakeElement('toast-container');
  toastHost.id = 'toast-container';
  const root = fakeElement('html');
  root.getAttribute = (key) => (key === 'data-season' ? forced : null);

  const doc = {
    readyState: 'complete',
    documentElement: root,
    getElementById: (id) => (withToast && id === toastHost.id ? toastHost : null),
    createElement: (tag) => fakeElement(tag),
    createElementNS: (ns, tag) => fakeElement(tag),
    querySelectorAll: (selector) => (selector === '[data-season-garnish]' ? [anchor] : []),
    addEventListener() {}
  };

  const FixedDate = class extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(year, month, day, 12, 0, 0);
    }
  };

  const window = {
    getComputedStyle: () => ({ position: 'static' }),
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    location: { search }
  };

  const context = createContext({
    document: doc,
    window,
    Date: FixedDate,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    Number,
    Math,
    URLSearchParams,
    Array,
    Object,
    console
  });

  new Script(source, { filename: 'seasonal-garnish.js' }).runInContext(context);

  const garnish = parent.children.find((child) => child.attrs['data-season'] !== undefined);
  return { garnish, parent, anchor, toasts, toastHost, timers, window };
}

const months = [
  { month: 11, day: 10, season: 'santa', note: 'December wears the Santa hat' },
  { month: 0, day: 3, season: 'santa', note: 'the hat lingers into the first week of January' },
  { month: 0, day: 20, season: 'newyear', note: 'January turns into a sparkler' },
  { month: 2, day: 14, season: 'holi', note: 'March gets Holi colour' },
  { month: 3, day: 1, season: 'utkal', note: 'April is Utkal Dibasa' },
  { month: 5, day: 15, season: 'raja', note: 'June gets the Raja swing' },
  { month: 7, day: 15, season: 'tricolour', note: 'August gets the tricolour' },
  { month: 9, day: 20, season: 'diya', note: 'October lights a diya' },
  { month: 10, day: 5, season: 'diya', note: 'November keeps the diya' }
];

for (const { month, day, season, note } of months) {
  test(`the logo wears the right ornament: ${note}`, () => {
    const { garnish } = runScript({ year: 2026, month, day });
    assert.ok(garnish, 'an ornament is mounted');
    assert.equal(garnish.attrs['data-season'], season);
    assert.equal(garnish.attrs['aria-hidden'], 'true');
    const svg = garnish.children[0];
    assert.equal(svg.name, 'svg');
    assert.ok(svg.children.length >= 1, 'the drawing has shapes');
    assert.equal(svg.attrs['aria-hidden'], 'true');
  });
}

test('quiet months stay bare', () => {
  for (const [month, day] of [[1, 14], [4, 14], [6, 14], [8, 14]]) {
    const { garnish } = runScript({ year: 2026, month, day });
    assert.equal(garnish, undefined, `month ${month + 1} should not decorate`);
  }
});

test('data-season on <html> previews a season out of turn', () => {
  const { garnish } = runScript({ year: 2026, month: 6, day: 14, forced: 'santa' });
  assert.ok(garnish);
  assert.equal(garnish.attrs['data-season'], 'santa');
  // An unknown value is ignored rather than mounting nothing at all.
  const { garnish: fallback } = runScript({ year: 2026, month: 6, day: 14, forced: 'nonsense' });
  assert.equal(fallback, undefined);
});

test('?season= in the URL previews a season, which is how to check every ornament', () => {
  const { garnish } = runScript({ year: 2026, month: 6, day: 14, search: '?season=diya' });
  assert.ok(garnish);
  assert.equal(garnish.attrs['data-season'], 'diya');
  // A nonsense value falls back to the calendar (June is Raja).
  const { garnish: fromCalendar } = runScript({ year: 2026, month: 5, day: 14, search: '?season=xyz' });
  assert.equal(fromCalendar.attrs['data-season'], 'raja');
});

test('the ornament sits on the logo corner and is sized to it', () => {
  const { garnish, parent } = runScript({ year: 2026, month: 11, day: 10 });
  assert.equal(parent.style.position, 'relative', 'the anchor row becomes a positioning context');
  assert.match(garnish.style.width, /^\d+px$/);
  assert.match(garnish.style.height, /^\d+px$/);
  assert.match(garnish.style.left, /-?\d+(\.\d+)?px$/);
  assert.match(garnish.style.top, /-?\d+(\.\d+)?px$/);
  // A 40px logo gets a hat around 26px wide, tucked over its top-right corner.
  const width = parseInt(garnish.style.width, 10);
  assert.ok(width >= 20 && width <= 40, `width ${width}px stays within the clamp`);
});

test('tapping the ornament says one seasonal line, once', () => {
  const { garnish, toastHost } = runScript({ year: 2026, month: 11, day: 10 });
  garnish.fire('click', { stopPropagation() {} });
  assert.equal(toastHost.children.length, 1, 'a toast lands in the app stack');
  const toast = toastHost.children[0];
  assert.match(toast.textContent, /Christmas/);
  assert.equal(toast.attrs.role, 'status');
});

test('the garnish is decoration only: no network, no storage, no DOM injection', () => {
  assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|sendBeacon/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|eval\s*\(/);
  assert.match(source, /aria-hidden/);
});

test('both apps load the garnish and precache it for offline use', () => {
  const html = read('index.html');
  assert.match(html, /data-season-garnish/);
  assert.match(html, /<script src="seasonal-garnish\.js" defer><\/script>/);

  const adminHtml = read('admin/index.html');
  assert.match(adminHtml, /<div class="auth-logo" data-season-garnish>/);
  assert.match(adminHtml, /<script src="\.\.\/seasonal-garnish\.js" defer><\/script>/);

  assert.match(read('sw.js'), /'\.\/seasonal-garnish\.js'/);
  assert.match(read('sw.js'), /'seasonal-garnish\.js'/);
  assert.match(read('admin/sw.js'), /'\.\.\/seasonal-garnish\.js'/);
  assert.match(read('android/app/build.gradle'), /include 'seasonal-garnish\.js'/);
  assert.match(read('scripts/check-syntax.mjs'), /'seasonal-garnish\.js'/);
});

test('the launcher icons wear the same calendar as the header ornament', () => {
  const drinks = ['santa', 'newyear', 'holi', 'utkal', 'raja', 'tricolour', 'diya'];
  const aliases = {
    santa: 'LauncherSanta',
    newyear: 'LauncherNewYear',
    holi: 'LauncherHoli',
    utkal: 'LauncherUtkal',
    raja: 'LauncherRaja',
    tricolour: 'LauncherTricolour',
    diya: 'LauncherDiya'
  };

  for (const [manifestPath, javaPath, res] of [
    ['android/app/src/main/AndroidManifest.xml',
      'android/app/src/main/java/io/github/satyanarayanjewellery/pricedesk/MainActivity.java',
      'android/app/src/main/res'],
    ['android/admin/src/main/AndroidManifest.xml',
      'android/admin/src/main/java/io/github/satyanarayanjewellery/pricedesk/admin/MainActivity.java',
      'android/admin/src/main/res']
  ]) {
    const manifest = read(manifestPath);
    assert.match(manifest, /android:name="\.LauncherDefault"/, `${manifestPath}: default entry`);
    for (const season of drinks) {
      const alias = aliases[season];
      assert.match(manifest, new RegExp(`android:name="\\.${alias}"[\\s\\S]{0,220}?android:icon="@mipmap/ic_launcher_${season}"`),
        `${manifestPath}: ${alias} points at its icon`);
      // the icon resources an alias needs, on both sides of API 26
      assert.match(read(`${res}/mipmap-anydpi-v26/ic_launcher_${season}.xml`),
        new RegExp(`@drawable/ic_launcher_foreground_${season}`));
      assert.match(read(`${res}/mipmap-anydpi-v26/ic_launcher_${season}.xml`),
        /@color\/ic_launcher_background/);
      const painted = new URL(`../${res}/drawable-nodpi/ic_launcher_foreground_${season}.webp`, import.meta.url);
      assert.ok(existsSync(painted) && statSync(painted).size > 8000,
        `${res}: painted ${season} foreground`);
      assert.ok(existsSync(new URL(`../${res}/mipmap-xxxhdpi/ic_launcher_${season}.png`, import.meta.url)),
        `${res}: legacy PNG for API 24-25`);
    }
    // A plain month falls back to the shop's own launcher artwork, untouched.
    assert.match(read(`${res}/mipmap-anydpi-v26/ic_launcher.xml`),
      /@drawable\/ic_launcher_foreground"/);
    assert.ok(!existsSync(new URL(`../${res}/drawable-nodpi/ic_launcher_foreground_plain.webp`, import.meta.url)),
      `${res}: no repainted default icon`);

    assert.equal((manifest.match(/android:enabled="true"/g) || []).length, 1,
      `${manifestPath}: exactly one launcher entry is enabled`);
    assert.equal((manifest.match(/<activity-alias/g) || []).length, drinks.length + 1,
      `${manifestPath}: one alias per season plus the plain one`);

    // The Java side decides the icon before the first frame, from the same months.
    const java = read(javaPath);
    assert.match(java, /syncLauncherIcon\(\);/, `${javaPath}: switches on start`);
    for (const month of ['JANUARY', 'MARCH', 'APRIL', 'JUNE', 'AUGUST', 'OCTOBER', 'NOVEMBER', 'DECEMBER']) {
      assert.match(java, new RegExp(`Calendar\\.${month}`), `${javaPath}: ${month}`);
    }
    for (const alias of Object.values(aliases)) {
      assert.match(java, new RegExp(`"${alias}"`), `${javaPath}: ${alias} is reachable`);
    }
  }
});
