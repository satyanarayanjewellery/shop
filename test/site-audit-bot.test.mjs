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
  extractZapImageDigest,
  checkPinnedBinaryUpdates,
  checkPinnedImageDigest,
  checkPinnedTooling,
  summarizePinnedTooling,
  startShopStaticServer,
  runSiteAudit,
  launchAuditChrome,
  runBrowserAudit,
  waitForAuditDocument,
  collectPageMetrics,
  summarizeBrowserAudit
} from '../.github/scripts/site-audit-bot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Exact request targets: matching upstream URLs by hostname substring is the
// incomplete-URL-sanitization pattern CodeQL reports, and it would also answer
// a lookalike host such as https://evil.test/?api.github.com.
const GITLEAKS_RELEASE_URL = 'https://api.github.com/repos/gitleaks/gitleaks/releases/latest';
const GHCR_TOKEN_URL = 'https://ghcr.io/token?scope=repository:zaproxy/zaproxy:pull';
const GHCR_MANIFEST_URL = 'https://ghcr.io/v2/zaproxy/zaproxy/manifests/stable';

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
  assert.equal(upToDate.verified, true);
  assert.equal(upToDate.status, 'up-to-date');

  const outdated = await checkPinnedBinaryUpdates({
    rootDir: ROOT,
    fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'v9.0.0' }) })
  });
  assert.equal(outdated.upToDate, false);
  assert.equal(outdated.latest, 'v9.0.0');
  assert.equal(outdated.status, 'update-available');
});

test('an unverifiable pin is never reported as up to date', async () => {
  // A rate-limited anonymous API call on a hosted runner used to look exactly
  // like a current pin; it must now read as unverified instead.
  const rateLimited = await checkPinnedBinaryUpdates({ rootDir: ROOT, fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.equal(rateLimited.verified, false);
  assert.equal(rateLimited.upToDate, null);
  assert.equal(rateLimited.status, 'http-403');

  const unparseable = await checkPinnedBinaryUpdates({ rootDir: ROOT, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.equal(unparseable.verified, false);
  assert.equal(unparseable.upToDate, null);
  assert.equal(unparseable.status, 'unknown');

  const offline = await checkPinnedBinaryUpdates({ rootDir: ROOT, fetchImpl: async () => { throw new Error('ENETUNREACH'); } });
  assert.equal(offline.verified, false);
  assert.equal(offline.upToDate, null);
  assert.equal(offline.status, 'unreachable');

  const lines = summarizePinnedTooling({ results: [rateLimited], stale: [], unverified: [rateLimited] }).join('\n');
  assert.match(lines, /Not verified \(`http-403`\)/);
  assert.doesNotMatch(lines, /Up to date/);
});

test('checkPinnedBinaryUpdates sends the workflow token so the lookup is not rate limited', async () => {
  const seen = [];
  const fetchImpl = async (url, options = {}) => {
    seen.push(options.headers);
    return { ok: true, json: async () => ({ tag_name: 'v8.30.1' }) };
  };
  await checkPinnedBinaryUpdates({ rootDir: ROOT, fetchImpl, token: 'ghs_test_token' });
  await checkPinnedBinaryUpdates({ rootDir: ROOT, fetchImpl, token: '' });
  assert.equal(seen[0].Authorization, 'Bearer ghs_test_token');
  assert.equal(seen[1].Authorization, undefined, 'no Authorization header without a token');
});

test('extractZapImageDigest and checkPinnedImageDigest follow the ZAP image digest', async () => {
  const pinned = 'sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c';
  assert.equal(
    extractZapImageDigest(`docker run --rm ghcr.io/zaproxy/zaproxy:stable@${pinned} zap-baseline.py -t https://example.test/`),
    pinned
  );
  assert.equal(extractZapImageDigest('docker run --rm ghcr.io/zaproxy/zaproxy:stable zap-baseline.py'), null);
  assert.equal(extractZapImageDigest('uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'), null);

  const makeFetch = (digest) => async (url) => {
    assert.ok(url === GHCR_TOKEN_URL || url === GHCR_MANIFEST_URL, `unexpected request: ${url}`);
    return url === GHCR_TOKEN_URL
      ? { ok: true, json: async () => ({ token: 'anonymous-pull-token' }) }
      : { ok: true, headers: new Map([['docker-content-digest', digest]]) };
  };

  const current = await checkPinnedImageDigest({ rootDir: ROOT, fetchImpl: makeFetch(pinned) });
  assert.equal(current.verified, true);
  assert.equal(current.upToDate, true);
  assert.equal(current.latest, pinned);

  const moved = await checkPinnedImageDigest({ rootDir: ROOT, fetchImpl: makeFetch(`sha256:${'a'.repeat(64)}`) });
  assert.equal(moved.verified, true);
  assert.equal(moved.upToDate, false);
  assert.equal(moved.status, 'update-available');

  const denied = await checkPinnedImageDigest({ rootDir: ROOT, fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.equal(denied.verified, false);
  assert.equal(denied.upToDate, null);
  assert.equal(denied.status, 'http-403');

  const noDigestHeader = await checkPinnedImageDigest({
    rootDir: ROOT,
    fetchImpl: async (url) => (url === GHCR_TOKEN_URL
      ? { ok: true, json: async () => ({ token: 'anonymous-pull-token' }) }
      : { ok: true, headers: new Map() })
  });
  assert.equal(noDigestHeader.verified, false);
  assert.equal(noDigestHeader.status, 'no-digest');
});

test('checkPinnedTooling separates stale pins from unverifiable lookups', async () => {
  const fetchImpl = async (url) => {
    if (url === GITLEAKS_RELEASE_URL) return { ok: true, json: async () => ({ tag_name: 'v8.31.0' }) };
    if (url === GHCR_TOKEN_URL) return { ok: true, json: async () => ({ token: 't' }) };
    assert.equal(url, GHCR_MANIFEST_URL);
    return { ok: true, headers: new Map([['docker-content-digest', `sha256:${'b'.repeat(64)}`]]) };
  };
  const tooling = await checkPinnedTooling({ rootDir: ROOT, fetchImpl, token: 'x' });
  assert.equal(tooling.results.length, 2);
  assert.deepEqual(tooling.stale.map((item) => item.tool), ['gitleaks', 'ghcr.io/zaproxy/zaproxy:stable']);
  assert.equal(tooling.unverified.length, 0);
  const lines = summarizePinnedTooling(tooling).join('\n');
  assert.match(lines, /Pinned tooling \(not covered by Dependabot\)/);
  assert.match(lines, /`gitleaks` \| `v8\.30\.1` \| `v8\.31\.0` \| 🔧 Update available/);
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
  const zapDigest = 'sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c';
  const res = await runSiteAudit({
    rootDir: ROOT,
    enableBrowser: false,
    githubToken: 'ghs_test',
    fetchImpl: async (url) => {
      if (url === GITLEAKS_RELEASE_URL) return { ok: true, json: async () => ({ tag_name: 'v8.30.1' }) };
      if (url === GHCR_TOKEN_URL) return { ok: true, json: async () => ({ token: 'anonymous-pull-token' }) };
      assert.equal(url, GHCR_MANIFEST_URL);
      return { ok: true, headers: new Map([['docker-content-digest', zapDigest]]) };
    }
  });
  assert.equal(res.ok, true);
  assert.match(res.summaryMarkdown, /Local Asset & Link Integrity.*Passed/);
  assert.match(res.summaryMarkdown, /Pinned tooling \(not covered by Dependabot\)/);
  assert.match(res.summaryMarkdown, /`gitleaks` \| `v8\.30\.1` \| `v8\.30\.1` \| ✅ Up to date/);
  assert.match(res.summaryMarkdown, /`ghcr\.io\/zaproxy\/zaproxy:stable` \| `sha256:d0fa/);
  assert.equal(res.tooling.unverified.length, 0);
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
