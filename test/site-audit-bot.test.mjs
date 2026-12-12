import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditRepoAssets,
  extractGitleaksVersion,
  checkPinnedBinaryUpdates,
  startShopStaticServer,
  runSiteAudit,
  launchAuditChrome,
  runBrowserAudit,
  waitForAuditDocument,
  collectPageMetrics,
  summarizeBrowserAudit
} from '../.github/scripts/site-audit-bot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('browser audit waits out about:blank instead of failing a healthy page', async () => {
  const expected = 'http://127.0.0.1:4321/shop/';
  const states = [
    { href: 'about:blank', readyState: 'complete' },
    { href: expected, readyState: 'loading' },
    { href: expected, readyState: 'complete' }
  ];
  const calls = [];
  const send = async (method, params) => {
    calls.push({ method, params });
    const state = states[Math.min(calls.length - 1, states.length - 1)];
    return { result: { value: JSON.stringify(state) } };
  };
  const res = await waitForAuditDocument(send, expected, { budgetMs: 2000, delayMs: 1, timeoutMs: 500 });
  assert.deepEqual(res, { navigated: true, href: expected, readyState: 'complete' });
  assert.equal(calls.length, 3, 'must keep polling until the real document commits');
  assert.equal(calls[0].method, 'Runtime.evaluate');

  // A hash-only difference is still the same document.
  const frag = await waitForAuditDocument(async () => ({
    result: { value: JSON.stringify({ href: `${expected}#rates`, readyState: 'complete' }) }
  }), expected, { budgetMs: 500, delayMs: 1, timeoutMs: 100 });
  assert.equal(frag.navigated, true);
});

test('page metrics are read synchronously so a frozen timer queue cannot hang the audit', async () => {
  const calls = [];
  const send = async (method, params, sessionId, timeoutMs) => {
    calls.push({ method, params, timeoutMs });
    const readyState = calls.length < 3 ? 'loading' : 'complete';
    return {
      result: {
        value: JSON.stringify({
          readyState,
          // While loading there is no title yet, which is what keeps the audit polling.
          title: readyState === 'complete' ? 'Satyanarayan Jewellers' : '',
          hasManifest: true,
          hasViewport: true,
          brokenLocalImages: []
        })
      }
    };
  };
  const res = await collectPageMetrics(send, { budgetMs: 2000, delayMs: 1, timeoutMs: 500 });
  assert.equal(res.error, null);
  assert.equal(res.metrics.readyState, 'complete');
  assert.equal(calls.length, 3, 'must keep polling until the document finishes loading');
  for (const call of calls) {
    assert.equal(call.method, 'Runtime.evaluate');
    assert.equal(call.params.awaitPromise, undefined, 'no in-page promise may be awaited');
    assert.equal(call.params.returnByValue, true);
    assert.equal(call.timeoutMs, 500, 'each probe stays bounded');
  }
});

test('a page stuck loading remote assets still yields usable metrics', async () => {
  // readyState can stay 'loading' forever when third-party fonts/images never answer; the
  // audit must not spin until its budget runs out in that case.
  const res = await collectPageMetrics(async () => ({
    result: {
      value: JSON.stringify({
        readyState: 'loading',
        title: 'Satyanarayan Jewellers',
        hasManifest: true,
        hasViewport: true,
        brokenLocalImages: []
      })
    }
  }), { budgetMs: 5000, delayMs: 1, timeoutMs: 100 });
  assert.equal(res.error, null);
  assert.equal(res.metrics.readyState, 'loading');
  assert.equal(res.metrics.title, 'Satyanarayan Jewellers');
});

test('page metrics report the failure instead of throwing when the renderer never answers', async () => {
  const res = await collectPageMetrics(async () => {
    throw new Error('CDP timeout on Runtime.evaluate');
  }, { budgetMs: 30, delayMs: 1, timeoutMs: 10 });
  assert.equal(res.metrics, null);
  assert.match(res.error, /CDP timeout/);
});

test('browser audit gives up with the last seen URL when navigation never lands', async () => {
  const res = await waitForAuditDocument(async () => {
    throw new Error('Cannot find context with specified id');
  }, 'http://127.0.0.1:4321/shop/admin/', { budgetMs: 30, delayMs: 1, timeoutMs: 10 });
  assert.deepEqual(res, { navigated: false, href: '', readyState: '' });
});

test('auditRepoAssets passes cleanly on the live repository with zero missing assets', () => {
  const res = auditRepoAssets(ROOT);
  assert.equal(res.ok, true);
  assert.ok(res.checkedCount >= 25);
  assert.deepEqual(res.missing, []);
});

test('auditRepoAssets detects missing manifest icons, precache files, and catalog media', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shop-audit-'));
  try {
    mkdirSync(path.join(dir, 'admin'), { recursive: true });
    mkdirSync(path.join(dir, 'catalog'), { recursive: true });
    writeFileSync(path.join(dir, 'manifest.webmanifest'), JSON.stringify({ icons: [{ src: 'icons/missing.png' }] }));
    writeFileSync(path.join(dir, 'admin/manifest.webmanifest'), JSON.stringify({ icons: [] }));
    writeFileSync(path.join(dir, 'sw.js'), "const SHELL = ['./missing-shell.html'];");
    writeFileSync(path.join(dir, 'admin/sw.js'), 'const SHELL = [];');
    writeFileSync(path.join(dir, 'index.html'), '<img src="catalog/missing-photo.jpg">');
    writeFileSync(path.join(dir, 'admin/index.html'), '<html></html>');
    writeFileSync(path.join(dir, 'catalog/products.json'), JSON.stringify([{ image: 'catalog/missing-item.webp' }]));

    const res = auditRepoAssets(dir);
    assert.equal(res.ok, false);
    const refs = res.missing.map((m) => m.ref);
    assert.ok(refs.includes('icons/missing.png'));
    assert.ok(refs.includes('./missing-shell.html'));
    assert.ok(refs.includes('catalog/missing-photo.jpg'));
    assert.ok(refs.includes('catalog/missing-item.webp'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extractGitleaksVersion and checkPinnedBinaryUpdates compare against upstream release', async () => {
  assert.equal(
    extractGitleaksVersion('curl -sSfL "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz"'),
    'v8.30.1'
  );
  const upToDate = await checkPinnedBinaryUpdates({
    rootDir: ROOT,
    fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'v8.30.1' }) })
  });
  assert.equal(upToDate.upToDate, true);
  assert.equal(upToDate.status, 'up-to-date');

  const outdated = await checkPinnedBinaryUpdates({
    rootDir: ROOT,
    fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'v9.0.0' }) })
  });
  assert.equal(outdated.upToDate, false);
  assert.equal(outdated.latest, 'v9.0.0');
  assert.equal(outdated.status, 'update-available');
});

test('startShopStaticServer serves Customer & Admin PWAs and blocks path traversal', async () => {
  const server = await startShopStaticServer(ROOT);
  try {
    const customerRes = await fetch(`${server.baseUrl}/`);
    assert.equal(customerRes.status, 200);
    assert.match(await customerRes.text(), /Satyanarayan Jewellers/);

    const adminRes = await fetch(`${server.baseUrl}/admin/`);
    assert.equal(adminRes.status, 200);
    assert.match(await adminRes.text(), /Admin/);

    const traversalRes = await fetch(`${server.baseUrl}/../package.json`);
    assert.equal(traversalRes.status, 404);

    const badUriRes = await fetch(`${server.baseUrl}/%E0%A4%A`);
    assert.equal(badUriRes.status, 400, 'Malformed percent-encoding must return 400 instead of throwing URIError');

    const legalRes = await fetch(`${server.baseUrl}/legal.html`);
    assert.equal(legalRes.status, 200);
  } finally {
    await server.close();
  }
});

test('an unverified surface is reported as a warning, never as a pass', () => {
  const lines = summarizeBrowserAudit([
    { id: 'customer', label: 'Customer Storefront', ok: true, title: 'Satyanarayan Jewellers', hasManifest: true, brokenLocalImages: [], exceptions: [] },
    {
      id: 'admin',
      label: 'Admin Desk PWA',
      ok: false,
      unverified: true,
      reason: 'Could not read page metrics: CDP timeout on Runtime.evaluate',
      exceptions: []
    }
  ]).join('\n');
  assert.match(lines, /Customer Storefront \| ✅ Passed/);
  assert.match(lines, /Admin Desk PWA \| ⚠️ Not verified/);
  assert.doesNotMatch(lines, /Admin Desk PWA \| ❌ Failed/);
  assert.match(lines, /could not be measured on this run/);
  assert.match(lines, /CDP timeout/);
});

test('a failed surface still renders as a failure', () => {
  const lines = summarizeBrowserAudit([
    { id: 'customer', label: 'Customer Storefront', ok: false, title: '', hasManifest: false, brokenLocalImages: ['catalog/media/x.webp'], exceptions: ['boom'] }
  ]).join('\n');
  assert.match(lines, /Customer Storefront \| ❌ Failed/);
  assert.match(lines, /catalog\/media\/x\.webp/);
  assert.match(lines, /Exception on Customer Storefront: `boom`/);
});

test('runSiteAudit renders clean Markdown summary', async () => {
  const res = await runSiteAudit({
    rootDir: ROOT,
    enableBrowser: false,
    fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'v8.30.1' }) })
  });
  assert.equal(res.ok, true);
  assert.match(res.summaryMarkdown, /Local Asset & Link Integrity.*Passed/);
  assert.match(res.summaryMarkdown, /Pinned Tooling Check.*gitleaks/);
});


function fakeChrome(profileDir, options = {}) {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  let invocation;
  const launched = launchAuditChrome('/fake/chrome', profileDir, {
    ...options,
    spawnImpl: (binary, args, opts) => {
      invocation = { binary, args, opts };
      return child;
    }
  });
  return { ...launched, invocation };
}

test('Chrome launcher inherits the session bus and resolves fragmented DevTools stderr', async () => {
  const env = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/test-bus', PATH: '/usr/bin' };
  const { child, ready, invocation } = fakeChrome('/fake/profile', { env });
  assert.deepEqual(invocation.opts.env, env);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/tmp/test-bus', 'caller environment untouched');
  assert.ok(invocation.args.includes('--password-store=basic'));
  assert.ok(invocation.args.includes('--disable-background-networking'));
  assert.ok(invocation.args.includes('--user-data-dir=/fake/profile'));
  child.stderr.emit('data', Buffer.from('D-Bus diagnostic\nDevTools listen'));
  child.stderr.emit('data', Buffer.from('ing on ws://127.0.0.1:9222/devtools/browser/test\n'));
  assert.equal(await ready, 'ws://127.0.0.1:9222/devtools/browser/test');
  child.emit('exit', 0, null); // Late exit cannot change the settled readiness result.
});

test('Chrome launcher falls back to DevToolsActivePort without stderr announcement', async () => {
  const profileDir = mkdtempSync(path.join(tmpdir(), 'shop-chrome-test-'));
  try {
    const { ready } = fakeChrome(profileDir);
    writeFileSync(path.join(profileDir, 'DevToolsActivePort'), '0\ninvalid\n');
    // Chrome may write the port file in stages; only complete valid data wins.
    const writer = setTimeout(() => writeFileSync(path.join(profileDir, 'DevToolsActivePort'),
      '9223\n/devtools/browser/from-file\n'), 200);
    try {
      assert.equal(await ready, 'ws://127.0.0.1:9223/devtools/browser/from-file');
    } finally {
      clearTimeout(writer);
    }
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
});

test('Chrome launcher rejects spawn failure, early exit, and startup timeout', async () => {
  for (const failure of ['error', 'exit', 'timeout']) {
    const profileDir = mkdtempSync(path.join(tmpdir(), 'shop-chrome-test-'));
    try {
      const { child, ready } = fakeChrome(profileDir, { startupTimeoutMs: 30 });
      const rejection = assert.rejects(ready, failure === 'error' ? /Could not launch Chrome: missing binary/
        : failure === 'exit' ? /Chrome exited prematurely \(SIGTERM\)/
          : /Timed out waiting for headless Chrome DevTools after 30 ms/);
      if (failure === 'error') child.emit('error', new Error('missing binary'));
      if (failure === 'exit') child.emit('exit', null, 'SIGTERM');
      await rejection;
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  }
});

test('Chrome startup diagnostics are bounded and required-browser failures stay fatal', async () => {
  let captured;
  const { child, ready } = fakeChrome('/fake/profile', { onStderr: (text) => { captured = text; } });
  const rejection = assert.rejects(ready, /Chrome exited prematurely \(1\).*final diagnostic/);
  child.stderr.emit('data', Buffer.from('x'.repeat(20000) + 'final diagnostic'));
  child.emit('exit', 1, null);
  await rejection;
  assert.equal(captured.length, 8192);
  await assert.rejects(runBrowserAudit(ROOT, { chromeBin: null, requireBrowser: true }), /Chrome binary not found/);
  const workflow = readFileSync(path.join(ROOT, '.github/workflows/site-audit-bot.yml'), 'utf8');
  assert.match(workflow, /REQUIRE_BROWSER: '1'/);
  assert.match(workflow, /run: dbus-run-session -- node \.github\/scripts\/site-audit-bot\.mjs/);
});
