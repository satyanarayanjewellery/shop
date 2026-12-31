// Accessibility contract for both PWAs.
//
// These tests pin the parts of the accessibility layer that are easy to regress and cheap to
// verify statically: dialog focus management, tab/panel wiring, live regions, landmark targets,
// and WCAG AA contrast for the muted text tokens. Behavioural pieces (the dialog engine itself)
// are executed from the shipped source in a VM so the tests fail if the real code drifts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = (rel) => readFile(new URL(rel, root), 'utf8');
// The storefront ships as three files: markup in index.html, colour rules in styles.css, code in
// app.js. The Admin Studio and its two dialogs are added by app.js on first reveal, so their
// markup is read from there (customerAdminSuiteMarkup) rather than from the page.
const { customerAdminSuiteMarkup } = await import('../scripts/lib/app-source.mjs');
const suiteMarkup = customerAdminSuiteMarkup();

// ---------- colour helpers ----------

function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(fg, bg) {
  const [a, b] = [relativeLuminance(fg), relativeLuminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const SURFACES = ['#070506', '#130B0E', '#24151A'];

// ---------- customer desk ----------

test('customer muted text tokens clear WCAG AA (4.5:1) on every surface they sit on', async () => {
  const html = await read('styles.css');
  const tokens = {
    'slate-500 utility': /\.text-slate-500\{color:(#[0-9A-Fa-f]{6})\}/,
    'slate-600 utility': /\.text-slate-600\{color:(#[0-9A-Fa-f]{6})\}/,
    'shop muted grey': /\.shop-results-count\{[^}]*color:(#[0-9A-Fa-f]{6})/
  };
  for (const [label, re] of Object.entries(tokens)) {
    const match = html.match(re);
    assert.ok(match, `${label} token must exist`);
    for (const surface of SURFACES) {
      const ratio = contrastRatio(match[1], surface);
      assert.ok(ratio >= 4.5, `${label} ${match[1]} on ${surface} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
    }
  }
  // The old near-invisible values must not creep back.
  for (const retired of ['#6E5B60', '#9A8B8E']) {
    assert.ok(!html.includes(retired), `${retired} was below AA and must not return`);
  }
});

test('both rooms keep their small text above WCAG AA after the luxury rework', async () => {
  const html = await read('styles.css');

  // Light (cream) room sits on white cards and the cream page; dark room sits on near-black plates.
  const LIGHT_SURFACES = ['#FFFFFF', '#F7F6F2'];
  const DARK_SURFACES = ['#070506', '#130B0E', '#24151A', '#0B0709'];

  const lightChecks = [
    [/\.shop-search input::placeholder\{color:(#[0-9A-Fa-f]{6})!important/, 'light search placeholder', LIGHT_SURFACES],
    [/\.shop-eyebrow,\.shop-cat-tag\{color:(#[0-9A-Fa-f]{6})!important/, 'light eyebrow / category tag', LIGHT_SURFACES],
    [/\.shop-search svg,\.shop-results-count,\.shop-price-now \.shop-price-unit,\.shop-price-note\{color:(#[0-9A-Fa-f]{6})!important/, 'light muted shop text', LIGHT_SURFACES]
  ];
  for (const [re, label, surfaces] of lightChecks) {
    const m = html.match(re);
    assert.ok(m, `${label} must exist in the light room`);
    for (const surface of surfaces) {
      const ratio = contrastRatio(m[1], surface);
      assert.ok(ratio >= 4.5, `${label} ${m[1]} on ${surface} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
    }
  }

  // The dark room's search placeholder.
  const darkChecks = [
    [/html\.theme-dark \.shop-search input::placeholder\{color:(#[0-9A-Fa-f]{6})!important/, 'dark search placeholder', DARK_SURFACES]
  ];
  for (const [re, label, surfaces] of darkChecks) {
    const m = html.match(re);
    assert.ok(m, `${label} must exist in the dark room`);
    for (const surface of surfaces) {
      const ratio = contrastRatio(m[1], surface);
      assert.ok(ratio >= 4.5, `${label} ${m[1]} on ${surface} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
    }
  }

  // Values that genuinely failed AA must not creep back. (#A33A42 stays: it is 6.48:1 on white,
  // it was only ever wrong for the dark room, which now uses its own rose.)
  for (const retired of ['#89877F', '#77756D']) {
    assert.ok(!html.includes(retired), `${retired} was below AA and must not return`);
  }
});

test('dark-room active segments keep their solid gold fill and inked label', async () => {
  const html = await read('styles.css');
  // The dark theme floods every element whose class list *contains* bg-amber- with a 15% gold
  // wash. That rule carries an extra type selector from :not(body), so it outranked the
  // `[class~="bg-amber-500"]` fill and turned every active segment (Area, All-Time, Growth %,
  // Calculator, All, primary buttons) into dark olive behind its own near-black label.
  const wash = 'html.theme-dark :not(body)[class*="bg-amber-"]{background-color:rgba(212,175,55,.15)!important}';
  const solid = 'html.theme-dark :not(body)[class~="bg-amber-500"]{background-color:#D4AF37!important}';
  assert.ok(html.includes(wash), 'the translucent amber wash must stay for bg-amber-500/15 style utilities');
  assert.ok(html.includes(solid), 'active segments need an opaque gold fill in the dark room');
  // Both rules are !important with the same specificity, so document order decides the winner.
  assert.ok(html.indexOf(solid) > html.indexOf(wash), 'the solid gold fill must be declared after the wash');
  // Hovering a gold button must not flash back to the wash.
  assert.ok(html.includes('html.theme-dark :not(body)[class~="hover:bg-amber-400"]:hover{background-color:#E5C55B!important}'),
    'hover fills must outrank the wash too');

  // The label utility in the dark room is text-slate-950 -> #070506 on the gold fill.
  const ink = html.match(/html\.theme-dark \[class~="text-slate-950"\]\{color:(#[0-9A-Fa-f]{6})!important\}/);
  assert.ok(ink, 'the dark room must pin text-slate-950 to ink');
  const fill = solid.slice(solid.indexOf('#'));
  const ratio = contrastRatio(ink[1], fill.slice(0, 7));
  assert.ok(ratio >= 4.5, `active segment label ${ink[1]} on ${fill} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
});

test('showroom strip keeps AA contrast and honours [hidden] in both rooms', async () => {
  const html = await read('styles.css');
  // Each surface the strip paints on: the light cream card and the dark card plate.
  const LIGHT = '#FFFFFF';
  const DARK = '#130B0E';
  const lightChecks = [
    [/\.showroom-strip-head\{color:(#[0-9A-Fa-f]{6})!important/, 'light strip heading'],
    [/\.showroom-strip-address\{color:(#[0-9A-Fa-f]{6})!important/, 'light strip address'],
    [/\.showroom-strip-open\{background:(#[0-9A-Fa-f]{6})!important;border-color:#[0-9A-Fa-f]{6}!important;color:(#[0-9A-Fa-f]{6})!important/, 'light open pill'],
    [/\.showroom-strip-open\[data-open-state='closed'\]\{background:(#[0-9A-Fa-f]{6})!important;border-color:#[0-9A-Fa-f]{6}!important;color:(#[0-9A-Fa-f]{6})!important/, 'light closed pill'],
    [/\.showroom-action\{background:(#[0-9A-Fa-f]{6})!important;border-color:#[0-9A-Fa-f]{6}!important;color:(#[0-9A-Fa-f]{6})!important/, 'light action'],
    [/\.showroom-action\.is-call\{background:(#[0-9A-Fa-f]{6})!important;border-color:#[0-9A-Fa-f]{6}!important;color:(#[0-9A-Fa-f]{6})!important/, 'light call action']
  ];
  for (const [re, label] of lightChecks) {
    const m = html.match(re);
    assert.ok(m, `${label} must exist in the light room`);
    // Text-only rules (heading, address) capture one colour and sit on the card surface;
    // pill/action rules capture [background, foreground] and paint the text on their own fill.
    const colors = m.slice(1).filter(Boolean);
    const fg = colors[colors.length - 1];
    const bg = colors.length > 1 ? colors[0] : LIGHT;
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `${label} ${fg} on ${bg} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
  }

  const darkChecks = [
    [/html\.theme-dark \.showroom-strip-head\{color:(#[0-9A-Fa-f]{6})!important/, 'dark strip heading'],
    [/html\.theme-dark \.showroom-strip-address\{color:(#[0-9A-Fa-f]{6})!important/, 'dark strip address'],
    [/html\.theme-dark \.showroom-strip-open\{background:[^}]*color:(#[0-9A-Fa-f]{6})!important/, 'dark open pill'],
    [/html\.theme-dark \.showroom-action\{background:[^}]*color:(#[0-9A-Fa-f]{6})!important/, 'dark action']
  ];
  for (const [re, label] of darkChecks) {
    const m = html.match(re);
    assert.ok(m, `${label} must exist in the dark room`);
    const ratio = contrastRatio(m[1], DARK);
    assert.ok(ratio >= 4.5, `${label} ${m[1]} on ${DARK} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
  }

  // The strip's display utilities outrank the UA [hidden] rule, so the sheet must say so —
  // otherwise an unpublished phone number would still render a live-looking "Call" button.
  assert.ok(html.includes('.showroom-strip-open[hidden],.showroom-action[hidden]{display:none}'),
    'hidden showroom controls must be forced out of the layout');
});

test('admin desk --text-dim clears WCAG AA on all admin surfaces', async () => {
  const css = await read('admin/styles.css');
  const match = css.match(/--text-dim:\s*(#[0-9A-Fa-f]{6})/);
  assert.ok(match, '--text-dim token must exist');
  const surfaces = ['#070506', '#130B0E', '#1C1014', '#24151A'];
  for (const surface of surfaces) {
    const ratio = contrastRatio(match[1], surface);
    assert.ok(ratio >= 4.5, `--text-dim ${match[1]} on ${surface} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
  }
});

test('skip link targets the main landmark, which is focusable', async () => {
  const html = await read('index.html');
  assert.ok(html.includes('class="skip-link" href="#main-content"'), 'skip link must point at #main-content');
  assert.ok(/<main\s+id="main-content"[^>]*tabindex="-1"/.test(html), 'main landmark must accept focus');
});

test('every dialog is announced as a modal dialog with a label', async () => {
  // The customer app's dialogs span two sources: the page (lightbox, token sign-in) and the Admin
  // Studio that app.js adds on reveal (item editor, QR tag).
  const sources = [
    ['index.html', await read('index.html')],
    ['Admin Studio in app.js', suiteMarkup],
    ['admin/index.html', await read('admin/index.html')]
  ];
  for (const [rel, html] of sources) {
    const dialogs = [...html.matchAll(/<div id="([^"]+)"[^>]*role="dialog"[^>]*>/g)];
    assert.ok(dialogs.length >= 2, `${rel} should ship its dialogs`);
    for (const [tag, id] of dialogs) {
      assert.match(tag, /aria-modal="true"/, `${id} must be aria-modal`);
      assert.match(tag, /aria-labelledby="[^"]+"/, `${id} must reference a label`);
    }
  }
});

test('toasts are announced through a live region', async () => {
  const customer = await read('index.html');
  const customerJs = await read('app.js');
  assert.ok(/id="toast-container"[^>]*aria-live="polite"/.test(customer), 'customer toast container must be a live region');
  assert.ok(/toast\.setAttribute\('role', 'status'\)/.test(customerJs), 'each customer toast must be a status message');
  const admin = await read('admin/index.html');
  assert.ok(/id="toast-stack"[^>]*aria-live="polite"/.test(admin), 'admin toast stack must be a live region');
});

test('tool tabs control real panels and keep exactly one in the tab order', async () => {
  const html = await read('index.html');
  const tabs = [...html.matchAll(/<button data-tool-tab="([^"]+)"[^>]*>/g)];
  assert.equal(tabs.length, 8, 'eight bullion tool tabs (calculator, old gold, old silver, history, wedding, mintu, visit, share)');
  for (const [tag, key] of tabs) {
    assert.match(tag, new RegExp(`aria-controls="panel-${key}"`), `${key} tab must control panel-${key}`);
    const panel = html.match(new RegExp(`<div id="panel-${key}"[^>]*>`));
    assert.ok(panel, `panel-${key} must exist`);
    assert.match(panel[0], new RegExp(`aria-labelledby="tool-tab-${key}"`), `panel-${key} must be labelled by its tab`);
    assert.match(panel[0], /role="tabpanel"/);
    assert.match(panel[0], /tabindex="0"/);
  }
  const tabstopZero = tabs.filter(([tag]) => tag.includes('tabindex="0"'));
  assert.equal(tabstopZero.length, 1, 'exactly one tool tab is a Tab stop (roving tabindex)');
});

test('admin suite tabs in the customer app control real panels', async () => {
  // The suite's markup lives in app.js and is added to the page when Admin Mode is revealed.
  const html = suiteMarkup;
  assert.ok(!(await read('index.html')).includes('id="admin-tab-upload"'), 'the studio must not ship in the page markup');
  for (const key of ['upload', 'bill', 'orders']) {
    const tab = html.match(new RegExp(`<button[^>]*data-admin-tab="${key}"[^>]*>`));
    assert.ok(tab, `${key} tab must exist`);
    assert.match(tab[0], new RegExp(`aria-controls="admin-tab-${key}"`));
    assert.match(tab[0], /tabindex="(0|-1)"/);
    const panel = html.match(new RegExp(`<div id="admin-tab-${key}"[^>]*>`));
    assert.ok(panel, `admin-tab-${key} must exist`);
    assert.match(panel[0], /role="tabpanel"/);
    assert.match(panel[0], new RegExp(`aria-labelledby="admin-suite-tab-${key}"`));
  }
});

test('admin settings tabs control real panels', async () => {
  const html = await read('admin/index.html');
  const tabs = [...html.matchAll(/<button[^>]*data-subtab="([^"]+)"[^>]*>/g)];
  assert.equal(tabs.length, 5);
  for (const [tag, key] of tabs) {
    assert.match(tag, new RegExp(`aria-controls="subpanel-${key}"`));
    const panel = html.match(new RegExp(`<div id="subpanel-${key}"[^>]*>`));
    assert.ok(panel, `subpanel-${key} must exist`);
    assert.match(panel[0], /role="tabpanel"/);
    assert.match(panel[0], new RegExp(`aria-labelledby="subtab-${key}"`));
  }
});

test('switchToolTab keeps panel aria state and roving tabindex in sync', async () => {
  const html = await read('app.js');
  const start = html.indexOf('function switchToolTab(');
  const end = html.indexOf('function setOldGoldHallmark(', start);
  assert.ok(start >= 0 && end > start);
  const src = html.slice(start, end);
  assert.ok(src.includes("btn.setAttribute('tabindex', active ? '0' : '-1')"), 'tabs must move the Tab stop');
  assert.ok(src.includes("panel.removeAttribute('aria-hidden')"), 'the open panel must be exposed');
  assert.ok(src.includes("panel.setAttribute('aria-hidden', 'true')"), 'closed panels must be hidden from AT');
});

test('tools tab bar is one scrollable row on phones, not a wrapping 3x2 grid', async () => {
  const page = await read('index.html');
  const list = page.match(/<div id="tools-subtab-list" class="([^"]+)"/);
  assert.ok(list, 'the tools tab list must exist');
  assert.match(list[1], /(^|\s)flex(\s|$)/, 'tabs must lay out in one flex row');
  assert.match(list[1], /overflow-x-auto/, 'the row must scroll horizontally on narrow screens');
  assert.match(list[1], /sm:grid/, 'the equal 8-column grid remains from sm up');
  assert.doesNotMatch(list[1], /grid-cols-3/, 'tabs must not wrap into a 3-column grid');
  const tabs = [...page.matchAll(/<button data-tool-tab="[^"]+"[^>]*class="([^"]*)"/g)];
  assert.equal(tabs.length, 8);
  for (const [, cls] of tabs) assert.match(cls, /(^|\s)shrink-0(\s|$)/, 'each tab keeps its natural width in the row');
  // switchToolTab repaints every tab's className, so shrink-0 must survive the
  // repaint, and the active tab must be scrolled into view in the row.
  const js = await read('app.js');
  const start = js.indexOf('function switchToolTab(');
  const src = js.slice(start, js.indexOf('function setOldGoldHallmark(', start));
  assert.match(src, /tool-tab-btn shrink-0/, 'repainted tabs must keep shrink-0');
  assert.ok(src.includes("inline: 'nearest'"), 'the active tab must scroll into view (nearest)');
  // The horizontal scrollbar itself is hidden; the row still scrolls by touch.
  const css = await read('styles.css');
  assert.match(css, /#tools-subtab-list\{scrollbar-width:none/);
  assert.match(css, /#tools-subtab-list::-webkit-scrollbar\{display:none\}/);
});

// ---------- dialog engine behaviour ----------

function makeDialogDom() {
  const listeners = new Map();
  const makeNode = (id) => {
    const attrs = new Map();
    const classes = new Set(id.endsWith('-modal') ? ['hidden'] : []);
    const node = {
      id,
      dataset: {},
      style: {},
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : force ? classes.add(c) : classes.delete(c))
      },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      focus() { doc.activeElement = node; },
      contains(other) { return other === node || node.children.includes(other); },
      getClientRects: () => [{ width: 1, height: 1 }],
      querySelectorAll: () => node.children,
      children: []
    };
    return node;
  };

  const nodes = new Map();
  const register = (id) => { const n = makeNode(id); nodes.set(id, n); return n; };
  const trigger = register('trigger-button');
  const field = register('dialog-field');
  const closeBtn = register('dialog-close');
  const aboutLink = register('about-link');
  const outside = register('page-background');
  const modal = register('test-modal');
  modal.children = [field, closeBtn, aboutLink];
  [trigger, field, closeBtn, aboutLink, outside].forEach((n) => { n.children = []; });

  const all = [...nodes.values()];
  const doc = {
    body: makeNode('body'),
    activeElement: trigger,
    getElementById: (id) => nodes.get(id) || null,
    querySelectorAll: (sel) => (sel === '[data-dialog-open="true"]'
      ? all.filter((n) => n.dataset.dialogOpen === 'true')
      : []),
    contains: (n) => all.includes(n),
    addEventListener: (type, fn) => listeners.set(type, fn)
  };
  return { doc, listeners, trigger, modal, field, closeBtn, aboutLink, outside };
}

async function loadDialogEngine() {
  const html = await read('app.js');
  const start = html.indexOf('const FOCUSABLE_SELECTOR');
  const end = html.indexOf('function setInlineError(');
  assert.ok(start >= 0 && end > start, 'dialog engine must be locatable');
  return html.slice(start, end);
}

test('openDialog traps focus, marks the dialog open, and locks page scroll', async () => {
  const src = await loadDialogEngine();
  const { doc, trigger, modal, field } = makeDialogDom();
  const api = vm.runInNewContext(
    `${src}\n({ openDialog, closeDialog, openDialogStack })`,
    { document: doc, WeakMap, Array, Boolean, String }
  );
  assert.ok(modal.classList.contains('hidden'), 'dialog starts hidden');
  api.openDialog('test-modal');
  assert.ok(!modal.classList.contains('hidden'), 'dialog becomes visible');
  assert.equal(modal.dataset.dialogOpen, 'true', 'open dialog is tracked');
  assert.equal(doc.body.style.overflow, 'hidden', 'background scroll is locked');
  assert.equal(doc.activeElement, field, 'focus moves to the first focusable control');
  assert.equal(api.openDialogStack().length, 1);
  assert.equal(trigger === doc.activeElement, false, 'focus left the trigger');
});

test('closeDialog restores focus to the element that opened it', async () => {
  const src = await loadDialogEngine();
  const { doc, trigger, modal } = makeDialogDom();
  const api = vm.runInNewContext(
    `${src}\n({ openDialog, closeDialog })`,
    { document: doc, WeakMap, Array, Boolean, String }
  );
  api.openDialog('test-modal');
  api.closeDialog('test-modal');
  assert.ok(modal.classList.contains('hidden'), 'dialog closes');
  assert.equal(modal.dataset.dialogOpen, undefined);
  assert.equal(doc.body.style.overflow, '', 'page scroll is restored');
  assert.equal(doc.activeElement, trigger, 'focus returns to the trigger');
});

test('Tab wraps inside the dialog and can never reach the page behind it', async () => {
  const src = await loadDialogEngine();
  const { doc, field, closeBtn, aboutLink, outside } = makeDialogDom();
  const api = vm.runInNewContext(
    `${src}\n({ openDialog, trapDialogFocus })`,
    { document: doc, WeakMap, Array, Boolean, String }
  );
  api.openDialog('test-modal');
  const key = (target, shiftKey = false) => {
    let prevented = false;
    doc.activeElement = target;
    api.trapDialogFocus({ shiftKey, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  // Last -> next wraps to the first control.
  assert.equal(key(aboutLink), true);
  assert.equal(doc.activeElement, field);
  // Shift+Tab on the first control wraps to the last.
  assert.equal(key(field, true), true);
  assert.equal(doc.activeElement, aboutLink);
  // Middle of the dialog: the browser default is left alone.
  assert.equal(key(closeBtn), false);
  // Focus that escaped to the page is pulled straight back in.
  assert.equal(key(outside), true);
  assert.equal(doc.activeElement, field);
});

test('Escape and Tab handlers exist in both apps and unwind one dialog at a time', async () => {
  // The customer app's keyboard handlers ship in app.js, the admin desk's in admin/app.js.
  for (const rel of ['app.js', 'admin/app.js']) {
    const src = await read(rel);
    assert.ok(src.includes("if (e.key === 'Escape')"), `${rel} must handle Escape`);
    assert.ok(src.includes("if (e.key === 'Tab') trapDialogFocus(e)"), `${rel} must trap Tab inside dialogs`);
    assert.ok(src.includes('openDialogStack()'), `${rel} must track the open dialog stack`);
  }
  const admin = await read('admin/app.js');
  assert.ok(!admin.includes('{ closeEdit(); closeLb(); closeConfirm(); closeTag(); }'),
    'Escape must not slam every admin dialog shut at once');
});
