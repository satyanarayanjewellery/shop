// Where each app's shipped code lives.
//
// The pages carry markup; their code and stylesheets ship as separate classic files:
//
//   index.html        markup + head SEO/JSON-LD + the pre-paint theme line. The Admin Studio and
//                     its two dialogs are NOT in it: app.js adds them when Admin Mode is revealed
//   styles.css        customer stylesheet (tokens + both colour rooms)
//   app.js            customer code (classic script — classic scripts share one global
//                     lexical scope, so the code runs exactly as it did inline)
//   customer-theme.js customer theme toggle (see below)
//   admin/index.html  markup (Desk + the four counter sections + dialogs)
//   admin/app.js      admin code          admin/styles.css   admin tokens + all section styles
//
// The suites pin behaviour by slicing the shipped source. They used to slice index.html,
// where the code and CSS lived inline until v1.1.11; these helpers slice whichever file
// actually holds a needle, so every pinned rule keeps guarding the shipped bytes.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';

export const ROOT_DIR = fileURLToPath(new URL('../..', import.meta.url));

const abs = (rel) => new URL(`../../${rel}`, import.meta.url);

export function readRepoFile(rel) {
  return readFileSync(abs(rel), 'utf8');
}

export function repoFileExists(rel) {
  return existsSync(abs(rel));
}

// ---------------------------------------------------------------- customer desk

export const CUSTOMER_PAGE = 'index.html';
export const CUSTOMER_STYLE_FILES = ['styles.css'];
export const CUSTOMER_CODE_FILES = ['app.js', 'customer-theme.js'];

// The code still on the page: the tiny pre-paint theme line in <head> (it must run before
// the first paint, so it stays inline) and, in a pre-split copy, the whole inline script.
export function inlineScripts(html) {
  return [...String(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script[^>]*>/gi)]
    .filter((match) => !/\ssrc\s*=/i.test(match[1]))
    .map((match) => match[2]);
}

export function inlineStyles(html) {
  return [...String(html).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style[^>]*>/gi)].map((match) => match[1]);
}

/** Stylesheet + page: where every customer CSS rule may live. */
/**
 * The Admin Studio's markup (studio + edit dialog + QR dialog), which app.js adds to the page on
 * first reveal instead of shipping it hidden in every HTML response. Pure: app.js is run in a
 * bare VM context and stopped just before bootApp, so nothing on the page is touched.
 */
export function customerAdminSuiteMarkup() {
  const source = readRepoFile('app.js');
  const stop = source.indexOf('(function bootApp() {');
  if (stop < 0) throw new Error('app.js: bootApp not found, cannot load the customer app without a page');
  const noop = () => {};
  const elementStub = () => ({ style: {}, classList: { contains: () => false, add: noop, remove: noop, toggle: noop }, setAttribute: noop, appendChild: noop, addEventListener: noop });
  const storage = { getItem: () => null, setItem: noop, removeItem: noop };
  const windowStub = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: new URL('https://example.test/shop/'), navigator: { userAgent: 'test', language: 'en-IN' } };
  const documentStub = { addEventListener: noop, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: elementStub, documentElement: elementStub(), body: elementStub(), hidden: false };
  const sandbox = {
    console, Intl, Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, URL, URLSearchParams, WeakMap, Blob,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite, Boolean, Symbol, Promise, Error, TypeError, setTimeout: () => 1, clearTimeout: noop, setInterval: () => 1, clearInterval: noop,
    window: windowStub, document: documentStub, navigator: { userAgent: 'test', language: 'en-IN', onLine: true }, location: new URL('https://example.test/shop/'), localStorage: storage, sessionStorage: storage,
    fetch: () => new Promise(noop), performance: { now: () => 0 }
  };
  sandbox.globalThis = sandbox;
  createContext(sandbox);
  runInContext(source.slice(0, stop), sandbox, { filename: 'app.js' });
  const api = sandbox.__CUSTOMER_APP_API__;
  if (!api || typeof api.adminSuiteMarkup !== 'function') throw new Error('app.js must expose __CUSTOMER_APP_API__.adminSuiteMarkup');
  return api.adminSuiteMarkup();
}

/** Markup + stylesheets + code + the Admin Studio markup: every shipped byte of the customer app. */
export function customerEverything() {
  return `${customerSource()}\n${customerAdminSuiteMarkup()}`;
}

export function customerStyleSource() {
  return [
    ...CUSTOMER_STYLE_FILES.filter(repoFileExists).map(readRepoFile),
    ...inlineStyles(readRepoFile(CUSTOMER_PAGE))
  ].join('\n');
}

/** Classic scripts in document order, then the inline code still on the page. */
export function customerScriptSource() {
  return [
    ...CUSTOMER_CODE_FILES.filter(repoFileExists).map(readRepoFile),
    ...inlineScripts(readRepoFile(CUSTOMER_PAGE))
  ].join('\n');
}

/** Markup + stylesheets + code — what `read('index.html')` meant to the suites before the split. */
export function customerSource() {
  return [readRepoFile(CUSTOMER_PAGE), customerStyleSource(), customerScriptSource()].join('\n');
}

/** Inline scripts + classic files in document order: what one page load executes. */
export function customerExecutableSource() {
  return [
    ...inlineScripts(readRepoFile(CUSTOMER_PAGE)),
    ...CUSTOMER_CODE_FILES.filter(repoFileExists).map(readRepoFile)
  ].join('\n');
}

// ------------------------------------------------------------------ admin desk

export const ADMIN_PAGE = 'admin/index.html';
export const ADMIN_CODE_FILE = 'admin/app.js';
export const ADMIN_STYLE_FILES = ['admin/styles.css'];

/** Stylesheets + page: where every admin CSS rule may live. */
export function adminStyleSource() {
  return [
    ...ADMIN_STYLE_FILES.filter(repoFileExists).map(readRepoFile),
    ...inlineStyles(readRepoFile(ADMIN_PAGE))
  ].join('\n');
}

/** Markup + stylesheets + code. */
export function adminSource() {
  return [readRepoFile(ADMIN_PAGE), adminStyleSource(), readRepoFile(ADMIN_CODE_FILE)].join('\n');
}

// -------------------------------------------------------------------- slicing

/** `source.slice(indexOf(startNeedle), indexOf(endNeedle, start))`, asserting both exist in order. */
export function sliceBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  const end = start >= 0 ? source.indexOf(endNeedle, start + startNeedle.length) : -1;
  if (start < 0 || end < 0) {
    throw new Error(`Could not slice ${JSON.stringify(startNeedle)} .. ${JSON.stringify(endNeedle)}`);
  }
  return source.slice(start, end);
}

/**
 * The window around a needle in whichever of `sources` holds it, or null when none does.
 * `endNeedle` defaults to a window of `window` characters after the start.
 */
export function windowAround(sources, startNeedle, endNeedle = null, window = 4000) {
  const list = Array.isArray(sources) ? sources : [sources];
  for (const source of list) {
    const start = source.indexOf(startNeedle);
    if (start < 0) continue;
    if (!endNeedle) return source.slice(start, start + window);
    const end = source.indexOf(endNeedle, start + startNeedle.length);
    if (end > start) return source.slice(start, end);
  }
  return null;
}

/**
 * `sliceBetween` across several files: the first file that holds both needles, in order, wins.
 * The needle should be unique in the shipped app (the suites' needles are).
 */
export function sliceAcross(sources, startNeedle, endNeedle) {
  const list = Array.isArray(sources) ? sources : [sources];
  const found = windowAround(list, startNeedle, endNeedle);
  if (found === null) {
    throw new Error(`Could not slice ${JSON.stringify(startNeedle)} .. ${JSON.stringify(endNeedle)}`);
  }
  return found;
}
