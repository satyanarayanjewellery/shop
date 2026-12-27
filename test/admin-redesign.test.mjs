// Admin (owner) app design system — "Studio Onyx" / "Showroom Ivory".
//
// Pins the pieces of the redesign that are cheap to break and expensive to notice:
//   * one token layer defining every semantic colour for BOTH themes (no half-dark widget),
//   * WCAG AA contrast for every text token on every surface it can sit on,
//   * a first-paint theme bootstrap (external script, so the CSP never blocks it),
//   * the desk dashboard (hero board, purity ladder, KPI strip, action rail) exists,
//   * the phone launcher replaces the 5-tab bar below 1024 px.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = (rel) => readFile(new URL(rel, root), 'utf8');

const adminHtml = await read('admin/index.html');
const adminCss = await read('admin/styles.css');
const adminJs = await read('admin/app.js');
const bootJs = await read('admin/boot.js');
const adminSw = await read('admin/sw.js');

// ---------- colour helpers (mirror the accessibility suite) ----------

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

/** Token block for one theme: :root { ... } or :root[data-theme='light'] { ... }. */
function themeBlock(selector) {
  const start = adminCss.indexOf(selector);
  assert.ok(start >= 0, `${selector} must exist in admin/styles.css`);
  const open = adminCss.indexOf('{', start);
  const close = adminCss.indexOf('\n}', open);
  return adminCss.slice(open, close);
}

function token(block, name) {
  const match = block.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`));
  return match ? match[1] : null;
}

// ---------- tokens ----------

test('both themes define the same colour tokens, so no widget can be half-themed', () => {
  const dark = themeBlock(':root');
  const light = themeBlock(":root[data-theme='light']");
  const names = (block) => new Set([...block.matchAll(/(--[a-z0-9-]+):/gi)].map((m) => m[1]));
  const darkNames = names(dark);
  const lightNames = names(light);
  // Non-colour tokens (radius, type, motion) legitimately live only in :root.
  const colourish = (name) => /--(bg|surface|border|text|gold|green|red|amber|blue|scrim|focus|grad|shadow|glow)/.test(name);
  for (const name of darkNames) {
    if (!colourish(name)) continue;
    assert.ok(lightNames.has(name), `light theme is missing ${name}`);
  }
});

test('both themes keep every text token ≥ 4.5:1 on every surface it sits on', () => {
  const themes = [
    {
      label: 'dark',
      block: themeBlock(':root'),
      surfaces: ['bg', 'surface', 'surface-2', 'surface-3', 'surface-inset']
    },
    {
      label: 'light',
      block: themeBlock(":root[data-theme='light']"),
      surfaces: ['bg', 'surface', 'surface-2', 'surface-3', 'surface-inset']
    }
  ];
  const textTokens = ['text', 'text-2', 'text-muted', 'text-dim', 'green-soft', 'red-soft', 'gold-soft'];
  for (const { label, block, surfaces } of themes) {
    for (const name of textTokens) {
      const fg = token(block, name);
      assert.ok(fg, `${label} theme must define --${name}`);
      for (const surfaceName of surfaces) {
        const bg = token(block, surfaceName);
        assert.ok(bg, `${label} theme must define --${surfaceName}`);
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `${label} --${name} ${fg} on --${surfaceName} ${bg} is ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
      }
    }
  }
});

test('gold buttons keep readable ink in both themes', () => {
  for (const [label, block] of [['dark', themeBlock(':root')], ['light', themeBlock(":root[data-theme='light']")]]) {
    const ink = token(block, 'gold-ink');
    const stops = [...block.matchAll(/--grad-gold-btn:[^;]*?(#[0-9A-Fa-f]{6})[^;]*?(#[0-9A-Fa-f]{6})[^;]*?(#[0-9A-Fa-f]{6})/g)];
    assert.ok(stops.length === 1, `${label} --grad-gold-btn must be a three-stop gradient`);
    for (const stop of stops[0].slice(1)) {
      const ratio = contrastRatio(ink, stop);
      assert.ok(ratio >= 4.4, `${label} gold button ink ${ink} on ${stop} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test('the stylesheet paints nothing with a raw palette colour outside the token layers', () => {
  // Everything from the first component rule onwards should speak tokens.
  const firstComponent = adminCss.indexOf('*, *::before, *::after {');
  assert.ok(firstComponent > 0);
  let componentCss = adminCss.slice(firstComponent);
  // Printed matter (bill slip, QR tag) is deliberately fixed on warm paper in every theme,
  // and @media print is always black on white. Blank those blocks before auditing.
  componentCss = componentCss.replace(/\n\.bill-preview-paper[\s\S]*?(?=\n\.admin-footer)/, '\n/* printed matter: fixed paper palette */');
  // Slice only the @media print block (balanced) so the rules after it are still audited.
  const printAt = componentCss.indexOf('@media print {');
  if (printAt >= 0) {
    let depth = 0;
    let end = printAt;
    for (let i = componentCss.indexOf('{', printAt); i < componentCss.length; i += 1) {
      if (componentCss[i] === '{') depth += 1;
      else if (componentCss[i] === '}') {
        depth -= 1;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    componentCss = componentCss.slice(0, printAt) + '/* print stylesheet: fixed paper palette */' + componentCss.slice(end);
  }
  const offences = [];
  for (const line of componentCss.split('\n')) {
    if (!/#[0-9A-Fa-f]{3,6}\b/.test(line)) continue;
    offences.push(line.trim());
  }
  assert.deepEqual(offences, [], `hard-coded colours outside the token layer:\n${offences.join('\n')}`);
});

// ---------- theme controller ----------

test('boot.js applies the saved theme and defaults to dark before first paint, staying CSP-safe', () => {
  assert.doesNotThrow(() => new vm.Script(bootJs, { filename: 'admin/boot.js' }));
  assert.match(bootJs, /sj_admin_theme_v1/, 'boot must read the saved theme key');
  assert.match(bootJs, /: 'dark'/, 'boot must default to the dark (Studio Onyx) theme when no preference is saved');
  assert.match(bootJs, /setAttribute\('data-theme', theme\)/, 'boot must paint the theme on <html>');
  // External script: the CSP allows 'self' but blocking an inline block would silently drop it.
  assert.match(adminHtml, /<script src="boot\.js"><\/script>/);
  assert.ok(!adminHtml.includes('localStorage.getItem(\'sj_admin_theme_v1\')'), 'theme bootstrap must live in boot.js, not inline');
  assert.match(adminSw, /'\.\/boot\.js'/, 'boot.js must be precached with the admin shell');
});

test('the header toggle flips themes, updates theme-color and is announced', async () => {
  const attrs = new Map();
  const toggles = [];
  const metaAttrs = new Map();
  const store = new Map();
  const classes = new Set(['hidden']);
  const sun = { classList: { toggle: (c, force) => toggles.push([c, force]) } };
  const moon = { classList: { toggle: (c, force) => toggles.push([c, force]) } };
  const label = { textContent: '' };
  const gateLabel = { textContent: '' };
  const gateBtn = {
    setAttribute: (k, v) => attrs.set(`gate:${k}`, String(v)),
    getAttribute: (k) => attrs.get(`gate:${k}`) ?? null
  };
  const btn = {
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    querySelector: (sel) => (sel === '.theme-icon-sun' ? sun : sel === '.theme-icon-moon' ? moon : null),
    classList: { toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) }
  };
  const document = {
    documentElement: {
      setAttribute: (k, v) => attrs.set(`html:${k}`, v),
      getAttribute: (k) => attrs.get(`html:${k}`) ?? 'dark'
    },
    querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? { setAttribute: (k, v) => metaAttrs.set(k, v) } : null),
    querySelectorAll: () => [],
    getElementById: (id) => (
      id === 'btn-theme-toggle' ? btn
        : id === 'theme-toggle-label' ? label
          : id === 'btn-theme-gate' ? gateBtn
            : id === 'theme-gate-label' ? gateLabel
              : null
    )
  };
  const start = adminJs.indexOf('  function currentTheme() {');
  const end = adminJs.indexOf('  function initTheme() {');
  assert.ok(start > 0 && end > start, 'theme controller must be locatable in admin/app.js');
  const source = adminJs.slice(adminJs.indexOf("  const ADMIN_THEME_KEY = 'sj_admin_theme_v1';"), end);
  // The controller's only outside helpers are $(), lsSet() and showToast().
  const ctx = vm.createContext({
    document,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    $: (id) => document.getElementById(id),
    lsSet: (k, v) => store.set(k, String(v)),
    showToast: () => {},
    console
  });
  const api = vm.runInContext(`${source}\n({ currentTheme, applyTheme, renderThemeToggle, THEME_META_COLORS, ADMIN_THEME_KEY })`, ctx, { filename: 'theme-controller.js' });
  assert.equal(api.currentTheme(), 'dark', 'unknown attribute must read as the dark default');

  api.applyTheme('light');
  assert.equal(attrs.get('html:data-theme'), 'light');
  assert.equal(metaAttrs.get('content'), api.THEME_META_COLORS.light);
  assert.equal(store.get('sj_admin_theme_v1'), 'light', 'choice must persist on the device');
  assert.equal(attrs.get('aria-pressed'), 'true');
  assert.ok(/dark onyx/i.test(attrs.get('aria-label')), 'the button must announce what tapping it does');

  api.applyTheme('dark');
  assert.equal(attrs.get('html:data-theme'), 'dark');
  assert.equal(metaAttrs.get('content'), api.THEME_META_COLORS.dark);
  assert.equal(attrs.get('aria-pressed'), 'false');

  // The sign-in gate renders before the header exists, so it carries its own switch.
  assert.equal(attrs.get('gate:aria-pressed'), 'false');
  assert.equal(gateLabel.textContent, 'Bright theme');
  assert.ok(/bright showroom/i.test(attrs.get('gate:aria-label')));
  assert.match(adminHtml, /id="btn-theme-gate"/);
  assert.match(adminJs, /\$\('btn-theme-gate'\)\?\.addEventListener\('click', toggleTheme\)/);
});

test('small-caps label gold is legible in both themes', () => {
  // .eyebrow, .auth-eyebrow, .item-cat, the gate switch and the launcher icon all paint
  // --gold-label; the plain --gold/--gold-hi pair is decorative-only (rules, borders, glows).
  const themeBlock = (start) => {
    const from = adminCss.indexOf(start);
    assert.ok(from > 0, `${start} must exist`);
    return adminCss.slice(from, adminCss.indexOf('}', from));
  };
  const token = (block, name) => {
    const m = block.match(new RegExp(`${name}\\s*:\\s*(#[0-9A-Fa-f]{3,6})`));
    assert.ok(m, `${name} must be a plain hex so it can be measured`);
    return m[1];
  };
  const lum = (hex) => {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const dark = themeBlock(':root {');
  const light = themeBlock(":root[data-theme='light'] {");
  for (const [name, block] of [['dark', dark], ['light', light]]) {
    const label = token(block, '--gold-label');
    for (const surf of ['--bg', '--surface', '--surface-2', '--surface-3', '--surface-inset']) {
      const bg = token(block, surf);
      assert.ok(ratio(label, bg) >= 4.5, `${name}: --gold-label ${label} on ${surf} ${bg} = ${ratio(label, bg).toFixed(2)}:1`);
    }
  }
  // The labels must actually use it rather than falling back to decorative gold.
  for (const sel of ['.eyebrow', '.auth-eyebrow', '.item-cat', '.theme-gate-icon']) {
    const at = adminCss.indexOf(`${sel} {`) > 0 ? adminCss.indexOf(`${sel} {`) : adminCss.indexOf(`${sel}`);
    const rule = adminCss.slice(at, adminCss.indexOf('}', at));
    assert.match(rule, /var\(--gold-label\)/, `${sel} must paint --gold-label`);
  }
});

// ---------- desk dashboard ----------

test('desk home is a dashboard: hero board, purity ladder, KPI strip, action rail', () => {
  const desk = adminHtml.slice(adminHtml.indexOf('id="view-desk"'), adminHtml.indexOf('<!-- VIEW 2: JEWELLERY CATALOGUE'));
  for (const cls of ['desk-hero', 'rate-board', 'hero-metals', 'hero-metal', 'purity-grid', 'kpi-strip', 'action-rail', 'board-strip']) {
    assert.ok(desk.includes(`class="${cls}`) || desk.includes(` ${cls}"`) || desk.includes(` ${cls} `), `desk view must use .${cls}`);
  }
  // The two prices a counter quotes all day come first.
  assert.match(desk, /id="r-g916-ex"/);
  assert.match(desk, /id="r-s999-ex"/);
  // Every purity tile the renderer paints still exists exactly once.
  for (const id of ['r-g999-ex', 'r-g995-ex', 'r-g750-ex', 'r-s925-ex', 'r-s750-ex', 'r-g999-gst', 'r-s999-gst']) {
    assert.equal(desk.split(`id="${id}"`).length - 1, 1, `#${id} must appear exactly once`);
  }
  // The broadcast controls moved into the rail but keep their handlers.
  for (const id of ['btn-share-wa', 'btn-copy-rates', 'btn-native-share', 'btn-print-rates', 'btn-desk-publish-drafts']) {
    assert.equal((desk.split(`id="${id}"`).length - 1), 1, `#${id} must appear exactly once in the desk view`);
  }
});

test('phones get the owner launcher instead of a squeezed five-tab bar', () => {
  assert.match(adminHtml, /<nav class="desktop-nav desktop-only"/);
  assert.match(adminHtml, /<nav class="mobile-only card no-print" aria-label="Owner app sections"/);
  const launcher = adminHtml.slice(adminHtml.indexOf('aria-label="Owner app sections"'), adminHtml.indexOf('id="parity-card"'));
  for (const hash of ['#catalog', '#exchanges', '#accuracy', '#settings']) {
    assert.ok(launcher.includes(`href="${hash}"`), `launcher must link ${hash}`);
  }
  assert.ok(launcher.includes('class="launch-grid"'));
  assert.match(adminCss, /\.mobile-only \{ display: block; \}/);
  assert.match(adminCss, /@media \(min-width: 1024px\) \{\s*\.mobile-only \{ display: none !important; \}/);
  assert.match(adminCss, /\.mobile-nav \{ display: none !important; \}/);
});

test('sign-in gate, skip link and focus styling survive the redesign', () => {
  assert.match(adminHtml, /<a class="skip-link" href="#main-content">/);
  assert.match(adminHtml, /<main class="main-wrap" id="main-content" tabindex="-1">/);
  assert.match(adminHtml, /class="auth-brand-panel"/);
  assert.match(adminHtml, /class="auth-form-panel"/);
  assert.match(adminCss, /\.skip-link:focus \{/);
  // The gate keeps the same ids app.js drives.
  for (const id of ['auth-token-input', 'auth-error', 'btn-auth-submit', 'btn-auth-toggle-vis', 'btn-install-auth']) {
    assert.ok(adminHtml.includes(`id="${id}"`), `#${id} must stay in the gate`);
  }
  assert.match(adminHtml, /token is kept in this tab only/);
});

test('the sign-in gate shows only what signing in needs', () => {
  const gate = adminHtml.slice(
    adminHtml.indexOf('id="auth-gate"'),
    adminHtml.indexOf('AUTHENTICATED ADMIN DESK SHELL')
  );
  // Anything on this screen can be read over the counter, so the owner asked for
  // less of it: no trade identity, no feature pitch, no token essay.
  assert.doesNotMatch(gate, /GSTIN/);
  assert.doesNotMatch(gate, /The counter, in one place/);
  assert.doesNotMatch(gate, /Nothing is stored on a server/);
  assert.doesNotMatch(gate, /auth-panel-note|auth-version-row|auth-install-help/);
  // No pointer to where a token comes from either: only the owner knows that.
  // The field is a plain "Personal access token" - no provider name, no
  // create-a-token link, no permission essay, no github_pat placeholder.
  assert.doesNotMatch(gate, /GitHub/);
  assert.doesNotMatch(gate, /github_pat/);
  assert.doesNotMatch(gate, /personal-access-tokens/);
  assert.doesNotMatch(gate, /Contents: Read and write/);
  assert.doesNotMatch(gate, /auth-token-help/);
  assert.match(gate, /<label for="auth-token-input" class="field-label">Personal access token<\/label>/);
  // The essentials stay: brand, version, and every id app.js drives.
  assert.match(gate, /Private Owner App/);
  assert.match(gate, /data-admin-version/);
  for (const id of ['auth-token-input', 'auth-error', 'btn-auth-submit', 'btn-auth-toggle-vis', 'btn-install-auth']) {
    assert.ok(gate.includes(`id="${id}"`), `#${id} must stay in the gate`);
  }
  // Readable text, not markup: keep the whole gate under one short paragraph's
  // worth of words so nothing essays at whoever walks up to the counter.
  const visible = gate
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  assert.ok(visible.length <= 600, `sign-in gate shows ${visible.length} characters of text`);
});

test('the owner app titles itself as the owner app', () => {
  assert.match(adminHtml, /Private Owner App/);
  assert.match(adminHtml, /Owner sign-in/);
  assert.match(adminHtml, /Admin suite/);
});
