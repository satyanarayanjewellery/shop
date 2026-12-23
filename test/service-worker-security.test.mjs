import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

function response(overrides = {}) {
  return { ok: true, type: 'basic', redirected: false,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    clone() { return this; }, ...overrides };
}

async function worker(file, networkResponse, clients = {}) {
  const listeners = {};
  const writes = [];
  const deleted = [];
  const base = `https://example.test/shop/${file}`;
  const ctx = vm.createContext({
    URL, Response, Request, console,
    self: { location: new URL(base),
      addEventListener: (name, fn) => { listeners[name] = fn; },
      clients: { claim: async () => {}, matchAll: async () => [], ...clients } },
    fetch: async () => networkResponse,
    caches: {
      open: async () => ({ put: async (key) => writes.push(key) }),
      match: async () => undefined,
      keys: async () => ['unrelated-cache', 'sj-price-desk-v0', 'sj-admin-desk-v0'],
      delete: async (key) => { deleted.push(key); }
    }
  });
  vm.runInContext(await readFile(new URL(`../${file}`, import.meta.url), 'utf8'), ctx);
  return { listeners, writes, deleted, base };
}

for (const file of ['sw.js', 'admin/sw.js']) {
  test(`${file}: only canonical HTML navigations update the offline shell`, async () => {
    for (const [path, res, shouldCache] of [
      ['./', response(), true],
      ['./index.html', response(), true],
      ['./other.html', response(), false],
      ['./index.html?preview=1', response(), false],
      ['./index.html', response({ redirected: true }), false],
      ['./index.html', response({ headers: new Headers({ 'content-type': 'image/svg+xml' }) }), false]
    ]) {
      const w = await worker(file, res);
      let result;
      w.listeners.fetch({ request: { method: 'GET', mode: 'navigate', url: new URL(path, w.base).href },
        respondWith: (promise) => { result = promise; } });
      assert.equal(await result, res, `${path} returns its network response`);
      // Flush the asynchronous cache write.
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(w.writes.includes('./index.html'), shouldCache, path);
    }
  });

  test(`${file}: activation preserves other applications' caches`, async () => {
    const w = await worker(file, response());
    let done;
    w.listeners.activate({ waitUntil: (promise) => { done = promise; } });
    await done;
    assert.deepEqual(w.deleted, [file === 'sw.js' ? 'sj-price-desk-v0' : 'sj-admin-desk-v0']);
  });
}

test('sw.js: tapping a price alert focuses the customer app, never the admin desk', async () => {
  for (const [urls, focused, opened] of [
    [['https://example.test/shop/admin/', 'https://example.test/shop/index.html'], ['https://example.test/shop/index.html'], []],
    [['https://example.test/shop/admin/'], [], ['https://example.test/shop/']]
  ]) {
    const seen = { focused: [], opened: [], closed: 0 };
    const w = await worker('sw.js', response(), {
      matchAll: async () => urls.map((url) => ({ url, focus: async () => { seen.focused.push(url); } })),
      openWindow: async (url) => { seen.opened.push(url); }
    });
    let done;
    w.listeners.notificationclick({ notification: { close: () => { seen.closed += 1; } }, waitUntil: (promise) => { done = promise; } });
    await done;
    assert.deepEqual(seen, { focused, opened, closed: 1 });
  }
});
