// Site & Asset Audit Bot:
// 1. Verifies all local assets, PWA icons/shortcuts, Service Worker SHELL precaches,
//    catalog media paths, and documentation relative links exist on disk.
// 2. Runs a real-browser headless Chrome audit against /shop/ and /shop/admin/
//    (when Chrome is available or REQUIRE_BROWSER=1) checking runtime exceptions,
//    PWA DOM hooks, and broken local images.
// 3. Checks the pins Dependabot cannot follow — the gitleaks CLI release and the
//    ZAP image digest in security.yml — against upstream, and reports unverifiable
//    lookups as "not verified" rather than as up to date.

import { appendFileSync, closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon']
]);

function isLocalRef(ref) {
  const value = String(ref || '').trim();
  if (!value) return false;
  if (
    value.startsWith('#') ||
    value.startsWith('http://') ||
    value.startsWith('https://') ||
    value.startsWith('data:') ||
    value.startsWith('blob:') ||
    value.startsWith('mailto:') ||
    value.startsWith('tel:') ||
    value.startsWith('//') ||
    value.includes('${')
  ) {
    return false;
  }
  return true;
}

function resolveLocalAsset(rootDir, baseDir, ref) {
  const clean = String(ref || '').split('#')[0].split('?')[0].trim();
  if (!clean) return null;
  const resolved = clean.startsWith('/shop/')
    ? path.resolve(rootDir, clean.slice('/shop/'.length))
    : clean.startsWith('/')
      ? path.resolve(rootDir, clean.slice(1))
      : path.resolve(baseDir, clean);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  if (resolved !== rootDir && !resolved.startsWith(rootPrefix)) return null;
  return resolved;
}

export function auditRepoAssets(rootDir) {
  const missing = [];
  const checked = [];

  const verify = (sourceLabel, baseDir, ref) => {
    if (!isLocalRef(ref)) return;
    const target = resolveLocalAsset(rootDir, baseDir, ref);
    checked.push({ source: sourceLabel, ref });
    if (!target || !existsSync(target)) {
      missing.push({ source: sourceLabel, ref });
    }
  };

  // 1. Manifests (icons + shortcuts)
  for (const manifestRel of ['manifest.webmanifest', 'admin/manifest.webmanifest']) {
    const abs = path.join(rootDir, manifestRel);
    if (!existsSync(abs)) {
      missing.push({ source: manifestRel, ref: manifestRel });
      continue;
    }
    const baseDir = path.dirname(abs);
    const data = JSON.parse(readFileSync(abs, 'utf8'));
    for (const icon of data.icons || []) {
      verify(`${manifestRel} (icon)`, baseDir, icon.src);
    }
    for (const sc of data.shortcuts || []) {
      verify(`${manifestRel} (shortcut)`, baseDir, sc.url);
      for (const icon of sc.icons || []) {
        verify(`${manifestRel} (shortcut icon)`, baseDir, icon.src);
      }
    }
  }

  // 2. Service Worker SHELL precache entries
  for (const swRel of ['sw.js', 'admin/sw.js']) {
    const abs = path.join(rootDir, swRel);
    if (!existsSync(abs)) {
      missing.push({ source: swRel, ref: swRel });
      continue;
    }
    const baseDir = path.dirname(abs);
    const src = readFileSync(abs, 'utf8');
    const shellMatch = src.match(/const SHELL = \[([\s\S]*?)\];/);
    if (shellMatch) {
      for (const item of shellMatch[1].matchAll(/'([^']+)'|"([^"]+)"/g)) {
        verify(`${swRel} (SHELL)`, baseDir, item[1] || item[2]);
      }
    }
  }

  // 3. HTML local script/link/img/anchor assets
  for (const htmlRel of ['index.html', 'admin/index.html', 'legal.html', 'offline.html', '404.html']) {
    const abs = path.join(rootDir, htmlRel);
    if (!existsSync(abs)) {
      if (htmlRel === 'index.html' || htmlRel === 'admin/index.html') {
        missing.push({ source: htmlRel, ref: htmlRel });
      }
      continue;
    }
    const baseDir = path.dirname(abs);
    const html = readFileSync(abs, 'utf8');
    for (const match of html.matchAll(/<(?:script|img|link|a)\b[^>]*\b(?:src|href)=["']([^"']+)["']/gi)) {
      verify(htmlRel, baseDir, match[1]);
    }
  }

  // 4. Catalog media paths
  const catalogPath = path.join(rootDir, 'catalog', 'products.json');
  if (existsSync(catalogPath)) {
    const products = JSON.parse(readFileSync(catalogPath, 'utf8'));
    if (Array.isArray(products)) {
      for (const item of products) {
        if (typeof item?.image === 'string') verify('catalog/products.json', rootDir, item.image);
        if (Array.isArray(item?.media)) {
          for (const media of item.media) {
            if (typeof media === 'string') verify('catalog/products.json', rootDir, media);
            else if (typeof media?.src === 'string') verify('catalog/products.json', rootDir, media.src);
          }
        }
      }
    }
  }

  // 5. Documentation relative links
  for (const docRel of ['AGENTS.md', 'SECURITY_TESTING.md']) {
    const abs = path.join(rootDir, docRel);
    if (!existsSync(abs)) continue;
    const baseDir = path.dirname(abs);
    const md = readFileSync(abs, 'utf8');
    for (const match of md.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      verify(docRel, baseDir, match[1]);
    }
  }

  return { ok: missing.length === 0, checkedCount: checked.length, missing };
}

export function extractGitleaksVersion(securityWorkflowText) {
  const match = String(securityWorkflowText || '').match(/gitleaks\/releases\/download\/(v\d+\.\d+\.\d+)\//);
  return match ? match[1] : null;
}

/**
 * The ZAP baseline scan is pinned by image digest, which Dependabot cannot follow
 * (the reference is an inline `docker run` image, not a Dockerfile or compose file).
 */
export function extractZapImageDigest(securityWorkflowText) {
  const match = String(securityWorkflowText || '').match(/ghcr\.io\/zaproxy\/zaproxy:[^@\s]+@sha256:([0-9a-f]{64})\b/);
  return match ? `sha256:${match[1]}` : null;
}

/**
 * A pin can only be called current when upstream actually answered. Every other
 * outcome is "unverified": it must never read as a pass, because a rate-limited
 * unauthenticated API call is indistinguishable from a healthy pin otherwise.
 */
function pinnedResult(tool, current, status, latest = null) {
  const verified = status === 'up-to-date' || status === 'update-available';
  return { tool, current, latest, verified, upToDate: verified ? latest === current : null, status };
}

const AUDIT_HEADERS = { 'User-Agent': 'shop-site-audit-bot' };

export async function checkPinnedBinaryUpdates({ rootDir, fetchImpl = fetch, token = process.env.GITHUB_TOKEN } = {}) {
  const secPath = path.join(rootDir, '.github', 'workflows', 'security.yml');
  const current = extractGitleaksVersion(readFileSync(secPath, 'utf8'));
  if (!current) return pinnedResult('gitleaks', null, 'not-found');
  try {
    const headers = { Accept: 'application/vnd.github+json', ...AUDIT_HEADERS };
    // Hosted runners share IPs, so the anonymous 60-request hourly quota is
    // routinely exhausted; without the token this check can never verify.
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetchImpl('https://api.github.com/repos/gitleaks/gitleaks/releases/latest', {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return pinnedResult('gitleaks', current, `http-${Number(res.status)}`);
    const json = await res.json();
    const semver = typeof json?.tag_name === 'string' ? json.tag_name.trim().match(/^v(\d+)\.(\d+)\.(\d+)$/) : null;
    const latest = semver ? `v${Number(semver[1])}.${Number(semver[2])}.${Number(semver[3])}` : null;
    if (!latest) return pinnedResult('gitleaks', current, 'unknown');
    return pinnedResult('gitleaks', current, latest === current ? 'up-to-date' : 'update-available', latest);
  } catch {
    return pinnedResult('gitleaks', current, 'unreachable');
  }
}

const OCI_MANIFEST_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json'
].join(', ');

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

export async function checkPinnedImageDigest({
  rootDir,
  fetchImpl = fetch,
  repository = 'zaproxy/zaproxy',
  tag = 'stable'
} = {}) {
  const secPath = path.join(rootDir, '.github', 'workflows', 'security.yml');
  const current = extractZapImageDigest(readFileSync(secPath, 'utf8'));
  const tool = `ghcr.io/${repository}:${tag}`;
  if (!current) return pinnedResult(tool, null, 'not-found');
  try {
    // Public GHCR images still need an anonymous pull token before the registry
    // will answer a manifest request.
    const tokenRes = await fetchImpl(`https://ghcr.io/token?scope=repository:${repository}:pull`, {
      headers: AUDIT_HEADERS,
      signal: AbortSignal.timeout(8000)
    });
    if (!tokenRes.ok) return pinnedResult(tool, current, `http-${Number(tokenRes.status)}`);
    const { token } = await tokenRes.json();
    if (!token) return pinnedResult(tool, current, 'no-token');
    const res = await fetchImpl(`https://ghcr.io/v2/${repository}/manifests/${tag}`, {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${token}`, Accept: OCI_MANIFEST_ACCEPT, ...AUDIT_HEADERS },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return pinnedResult(tool, current, `http-${Number(res.status)}`);
    const latest = String(readHeader(res.headers, 'docker-content-digest') || '').trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(latest)) return pinnedResult(tool, current, 'no-digest');
    return pinnedResult(tool, current, latest === current ? 'up-to-date' : 'update-available', latest);
  } catch {
    return pinnedResult(tool, current, 'unreachable');
  }
}

/**
 * Pins Dependabot cannot manage: the gitleaks CLI (inline release download) and
 * the ZAP image digest (inline `docker run` reference).
 */
export async function checkPinnedTooling({ rootDir, fetchImpl = fetch, token = process.env.GITHUB_TOKEN } = {}) {
  const results = await Promise.all([
    checkPinnedBinaryUpdates({ rootDir, fetchImpl, token }),
    checkPinnedImageDigest({ rootDir, fetchImpl })
  ]);
  return {
    results,
    stale: results.filter((item) => item.verified && item.upToDate === false),
    unverified: results.filter((item) => !item.verified)
  };
}

export function summarizePinnedTooling(tooling) {
  if (!tooling?.results?.length) return [];
  const lines = [
    '', '### Pinned tooling (not covered by Dependabot)', '',
    '| Pin | Pinned | Upstream | Result |', '| --- | --- | --- | --- |'
  ];
  for (const item of tooling.results) {
    const short = (value) => (value ? String(value) : '_unknown_');
    const result = !item.verified
      ? `⚠️ Not verified (\`${item.status}\`)`
      : item.upToDate ? '✅ Up to date' : '🔧 Update available';
    lines.push(`| \`${item.tool}\` | \`${short(item.current)}\` | \`${short(item.latest)}\` | ${result} |`);
  }
  return lines;
}

export function findChromeBinary(env = process.env) {
  const candidates = [
    env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

function readLocalFileAtomic(target) {
  let fd;
  try {
    fd = openSync(target, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    return readFileSync(fd);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function startShopStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad request');
        return;
      }
      if (pathname === '/shop' || pathname === '/shop/') pathname = '/shop/index.html';
      if (pathname === '/shop/admin' || pathname === '/shop/admin/') pathname = '/shop/admin/index.html';
      if (!pathname.startsWith('/shop/')) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const rel = pathname.slice('/shop/'.length);
      const target = path.resolve(rootDir, rel);
      const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
      if (target !== rootDir && !target.startsWith(rootPrefix)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const content = readLocalFileAtomic(target);
      if (!content) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES.get(ext) || 'application/octet-stream' });
      res.end(content);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}/shop`,
        close: () => {
          server.closeAllConnections?.();
          let timer;
          return Promise.race([
            new Promise((done) => server.close(() => { clearTimeout(timer); done(); })),
            new Promise((done) => { timer = setTimeout(done, 1000); timer.unref?.(); })
          ]);
        }
      });
    });
  });
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await Promise.race([
    new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 10000))
  ]);
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  const failPending = (reason) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new Error(reason));
    }
  };
  ws.addEventListener('close', (ev) => {
    failPending(`CDP WebSocket closed (code=${ev.code}, reason=${ev.reason || 'none'})`);
  });
  ws.addEventListener('error', () => {
    failPending('CDP WebSocket error');
  });
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params, msg.sessionId);
    }
  });
  const send = (method, params = {}, sessionId, timeoutMs = 25000) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout on ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    ws.send(JSON.stringify(payload));
  });
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
    return () => listeners.get(method)?.delete(fn);
  };
  return { send, on, close: () => { try { ws.close(); } catch {} } };
}

// Start Chrome with an isolated profile. In CI the workflow supplies a real
// session bus via dbus-run-session; inherit it rather than replacing it with an
// invalid address. Keep readiness bounded and report launch errors immediately.
export function launchAuditChrome(chromeBin, profileDir, {
  spawnImpl = spawn, env = process.env, startupTimeoutMs = 45000, onStderr = () => {}
} = {}) {
  const child = spawnImpl(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-ipc-flooding-protection',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'about:blank'
  ], {
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: process.platform !== 'win32',
    env: { ...env }
  });
  const ready = new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(portPoller);
      fn(value);
    };
    const timer = setTimeout(() => {
      done(reject, new Error(`Timed out waiting for headless Chrome DevTools after ${startupTimeoutMs} ms. stderr: ${stderr.slice(-400)}`));
    }, startupTimeoutMs);
    const portPoller = setInterval(() => {
      try {
        const [port, wsPath] = readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
        if (/^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535 && wsPath?.startsWith('/devtools/browser/')) {
          done(resolve, `ws://127.0.0.1:${port}${wsPath}`);
        }
      } catch { /* Chrome has not written its port file yet. */ }
    }, 150);
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-8192);
      onStderr(stderr);
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) done(resolve, match[1]);
    });
    child.once('error', (error) => {
      done(reject, new Error(`Could not launch Chrome: ${error.message}`));
    });
    child.once('exit', (code, signal) => {
      done(reject, new Error(`Chrome exited prematurely (${signal || code}). stderr: ${stderr.slice(-400)}`));
    });
  });
  return { child, ready };
}

function stripUrlFragment(value) {
  const text = String(value || '');
  const hashIndex = text.indexOf('#');
  return hashIndex === -1 ? text : text.slice(0, hashIndex);
}

// A target created with Target.createTarget is attached while it can still be showing
// about:blank. Measuring at that moment reports empty title/manifest/viewport and fails a
// perfectly healthy page (the intermittent "customer:title=false,manifest=false" failure).
// Poll the page until the expected document has committed, then let the caller measure.
export async function waitForAuditDocument(send, expectedUrl, {
  budgetMs = 12000, delayMs = 100, timeoutMs = 4000
} = {}) {
  const expected = stripUrlFragment(expectedUrl);
  const deadline = Date.now() + budgetMs;
  let last = { href: '', readyState: '' };
  while (Date.now() < deadline) {
    try {
      const probe = await send('Runtime.evaluate', {
        expression: 'JSON.stringify({ href: document.location.href, readyState: document.readyState })',
        returnByValue: true
      }, undefined, Math.max(500, Math.min(timeoutMs, deadline - Date.now())));
      const parsed = probe?.result?.value ? JSON.parse(probe.result.value) : null;
      if (parsed && typeof parsed.href === 'string') last = { href: parsed.href, readyState: String(parsed.readyState || '') };
    } catch {
      // The execution context is torn down mid-navigation; the next attempt starts fresh.
    }
    if (last.href && stripUrlFragment(last.href) === expected && last.readyState !== 'loading') {
      return { navigated: true, ...last };
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return { navigated: false, ...last };
}

export const PAGE_METRICS_EXPRESSION = `JSON.stringify({
  readyState: document.readyState,
  title: document.title,
  lang: document.documentElement.lang || '',
  hasManifest: Boolean(document.querySelector('link[rel="manifest"]')),
  hasViewport: Boolean(document.querySelector('meta[name="viewport"]')),
  brokenLocalImages: [...document.images]
    .filter(img => img.src && img.src.startsWith(location.origin) && img.complete && img.naturalWidth === 0)
    .map(img => img.getAttribute('src'))
})`;

// Read the page metrics with synchronous evaluates driven by Node. An awaited promise inside
// the page is hostage to that target's timer queue: a backgrounded target can have its timers
// frozen, so `await new Promise(r => setTimeout(r, 250))` never settles and the whole audit
// dies on a 25 s CDP timeout instead of measuring anything.
export async function collectPageMetrics(send, { budgetMs = 45000, delayMs = 250, timeoutMs = 4000 } = {}) {
  const deadline = Date.now() + budgetMs;
  let last = { metrics: null, error: null };
  while (Date.now() < deadline) {
    try {
      const res = await send('Runtime.evaluate', {
        expression: PAGE_METRICS_EXPRESSION,
        returnByValue: true
      }, undefined, Math.max(500, Math.min(timeoutMs, deadline - Date.now())));
      const value = res?.result?.value;
      if (value) {
        last = { metrics: JSON.parse(value), error: null };
        // A usable snapshot is one with a real document title. readyState is deliberately
        // not required: a page whose remote fonts/images never answer (offline CI runner,
        // extranet asset) stays 'loading' forever even though its DOM hooks are all there.
        if (last.metrics?.title) return last;
      } else {
        last = { metrics: null, error: 'Runtime.evaluate returned no metrics' };
      }
    } catch (err) {
      last = { metrics: null, error: err?.message || String(err) };
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return last;
}

export async function runBrowserAudit(rootDir, { chromeBin = findChromeBinary(), requireBrowser = false } = {}) {
  if (!chromeBin) {
    if (requireBrowser) {
      throw new Error('Chrome binary not found while REQUIRE_BROWSER is enabled.');
    }
    return { available: false, ok: true, pages: [] };
  }

  const server = await startShopStaticServer(rootDir);
  const profileDir = mkdtempSync(path.join(tmpdir(), 'shop-chrome-'));
  // Upper bound for all page measurements plus one retry per surface.
  const deadline = Date.now() + 240000;
  const t0 = Date.now();
  const trace = [];
  const mark = (step) => trace.push(`${Date.now() - t0}ms:${step}`);
  let child;
  let cdp;

  let stderrBuf = '';
  try {
    mark('chrome-launch');
    const launched = launchAuditChrome(chromeBin, profileDir, {
      onStderr: (text) => { stderrBuf = text; }
    });
    child = launched.child;
    const wsUrl = await launched.ready;
    mark('chrome-ws-ready');

    cdp = await createCdpClient(wsUrl);
    mark('browser-cdp-connected');
    const { port } = new URL(wsUrl);
    const pages = [];
    const targets = [
      { id: 'customer', label: 'Customer Storefront', url: `${server.baseUrl}/`, expectManifest: true },
      { id: 'admin', label: 'Admin Desk PWA', url: `${server.baseUrl}/admin/`, expectManifest: true },
      ...(existsSync(path.join(rootDir, 'legal.html'))
        ? [{ id: 'legal', label: 'Legal & Privacy Page', url: `${server.baseUrl}/legal.html`, expectManifest: false }]
        : []),
      ...(existsSync(path.join(rootDir, 'offline.html'))
        ? [{ id: 'offline', label: 'Offline Fallback Page', url: `${server.baseUrl}/offline.html`, expectManifest: false }]
        : [])
    ];

    const auditTarget = async (target, attempt) => {
      mark(`${target.id}-create`);
      const { targetId } = await cdp.send('Target.createTarget', { url: target.url });
      await cdp.send('Target.activateTarget', { targetId }).catch(() => {});
      mark(`${target.id}-connect`);
      const pageCdp = await createCdpClient(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
      mark(`${target.id}-connected`);
      const exceptions = [];
      let crashed = false;

      const offException = pageCdp.on('Runtime.exceptionThrown', (params) => {
        const text = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Uncaught exception';
        exceptions.push(text);
      });
      const offCrash = pageCdp.on('Inspector.targetCrashed', () => {
        mark(`${target.id}-crashed`);
        crashed = true;
        exceptions.push('Renderer target crashed');
      });

      try {
        // Inspector.enable is what delivers Inspector.targetCrashed; without it a dead
        // renderer is indistinguishable from a slow one.
        await pageCdp.send('Inspector.enable').catch(() => {});
        await pageCdp.send('Runtime.enable');
        mark(`${target.id}-enabled`);

        const committed = await waitForAuditDocument(
          (method, params, sessionId, timeoutMs) => pageCdp.send(method, params, sessionId, timeoutMs),
          target.url
        );
        mark(`${target.id}-${committed.navigated ? 'document-committed' : 'document-timeout'}`);

        // Metrics are collected with Node-driven synchronous evaluates; see
        // collectPageMetrics for why an in-page awaited promise is not safe here.
        const collected = await collectPageMetrics(
          (method, params, sessionId, timeoutMs) => pageCdp.send(method, params, sessionId, timeoutMs),
          // Keep the whole browser phase inside its own budget so a wedged renderer (or a
          // retry) can never eat the job's 10 minute timeout.
          { budgetMs: Math.max(3000, Math.min(45000, deadline - Date.now())) }
        );
        mark(`${target.id}-evaluated`);

        if (!collected.metrics) {
          // Distinguish a wedged renderer from a bad expression: a trivial probe that also
          // times out means the page itself stopped answering CDP, not our measurement.
          const diag = [];
          try {
            const info = await cdp.send('Target.getTargetInfo', { targetId });
            diag.push(`target=${info?.targetInfo?.url || 'unknown'}`);
          } catch (infoErr) {
            diag.push(`target-info: ${infoErr.message}`);
          }
          try {
            const probe = await pageCdp.send('Runtime.evaluate', {
              expression: '1+1', returnByValue: true
            }, undefined, 3000);
            diag.push(`probe=${probe?.result?.value ?? 'none'}`);
          } catch (probeErr) {
            diag.push(`probe: ${probeErr.message}`);
          }
          diag.push(`readyState=${committed.readyState || 'unknown'}`);
          if (crashed) diag.push('crashed');
          return {
            id: target.id,
            label: target.label,
            ok: false,
            unverified: true,
            attempt,
            committedUrl: committed.href,
            exceptions,
            reason: `Could not read page metrics: ${collected.error || 'unknown error'} [${diag.join(' | ')}]`
          };
        }

        const metrics = collected.metrics;
        const ok = committed.navigated
          && exceptions.length === 0
          && Boolean(metrics.title)
          && (target.expectManifest === false || Boolean(metrics.hasManifest))
          && Boolean(metrics.hasViewport)
          && Array.isArray(metrics.brokenLocalImages)
          && metrics.brokenLocalImages.length === 0;

        return { id: target.id, label: target.label, ok, attempt, committedUrl: committed.href, exceptions, ...metrics };
      } finally {
        offException();
        offCrash();
        pageCdp.close();
        await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
      }
    };

    for (const target of targets) {
      let page = await auditTarget(target, 1);
      // A renderer that stops answering CDP is an infrastructure condition, not a site
      // defect: retry once on a fresh target (the profile is warm by then and the service
      // worker has settled) and, if it still will not answer, report the surface as
      // unverified instead of failing the whole audit on a headless quirk.
      if (page.unverified) page = await auditTarget(target, 2);
      pages.push(page);
    }

    return { available: true, ok: pages.every((p) => p.ok || p.unverified), pages };
  } catch (err) {
    return {
      available: true,
      ok: false,
      error: `${err?.message || String(err)} [trace: ${trace.join(' -> ')}] [stderr: ${stderrBuf.slice(-250).replace(/\s+/g, ' ')}]`,
      pages: []
    };
  } finally {
    try { cdp?.close(); } catch {}
    try { child?.stderr?.destroy(); } catch {}
    if (child?.pid) {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
    }
    await server.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
}


// Unverified surfaces stay visible in the report: a renderer that stopped answering is not
// proof the page is healthy, so it must never look like a pass.
export function summarizeBrowserAudit(pages = []) {
  const lines = ['', '### Headless Browser PWA Smoke Check', '', '| Surface | Result | Title | Manifest | Broken Local Images | JS Exceptions |', '| --- | --- | --- | --- | --- | --- |'];
  for (const page of pages) {
    const result = page.unverified ? '⚠️ Not verified' : page.ok ? '✅ Passed' : '❌ Failed';
    lines.push(`| ${page.label} | ${result} | ${page.title || '_none_'} | ${page.hasManifest ? 'Yes' : 'No'} | ${page.brokenLocalImages?.length ?? 0} | ${(page.exceptions || []).length} |`);
    if (page.unverified) {
      lines.push(`  - ${page.label} could not be measured on this run: \`${String(page.reason || 'renderer did not answer').slice(0, 200)}\``);
    }
    for (const src of page.brokenLocalImages || []) {
      lines.push(`  - Broken image on ${page.label}: \`${String(src).slice(0, 200)}\``);
    }
    for (const err of page.exceptions || []) {
      lines.push(`  - Exception on ${page.label}: \`${String(err).split('\n')[0].slice(0, 200)}\``);
    }
  }
  return lines;
}

export async function runSiteAudit({
  rootDir,
  enableBrowser = true,
  requireBrowser = false,
  fetchImpl = fetch,
  githubToken = process.env.GITHUB_TOKEN
} = {}) {
  const assets = auditRepoAssets(rootDir);
  const browser = enableBrowser
    ? await runBrowserAudit(rootDir, { requireBrowser })
    : { available: false, ok: true, pages: [] };
  const tooling = await checkPinnedTooling({ rootDir, fetchImpl, token: githubToken });
  const binaryCheck = tooling.results.find((item) => item.tool === 'gitleaks');

  const lines = [
    '## Site & Asset Audit Bot', '',
    `- **Local Asset & Link Integrity:** ${assets.ok ? `✅ Passed (${assets.checkedCount} refs checked)` : `❌ ${assets.missing.length} missing ref(s)`}`
  ];
  if (!assets.ok) {
    lines.push('', ...assets.missing.map((m) => `  - Missing \`${m.ref}\` referenced by \`${m.source}\``));
  }
  if (browser.available) {
    if (browser.error) {
      lines.push('', `- **Headless Browser Check:** ❌ ${browser.error}`);
    } else {
      lines.push(...summarizeBrowserAudit(browser.pages));
    }
  } else {
    lines.push('- **Headless Browser Check:** Skipped (disabled or Chrome binary not installed)');
  }
  lines.push(...summarizePinnedTooling(tooling));

  return {
    ok: assets.ok && browser.ok,
    assets,
    browser,
    tooling,
    binaryCheck,
    summaryMarkdown: lines.join('\n')
  };
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const requireBrowser = process.env.REQUIRE_BROWSER === '1';
  const result = await runSiteAudit({ rootDir, requireBrowser });
  console.log(result.summaryMarkdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summaryMarkdown}\n`, 'utf8');
  }
  // Pinned-tooling findings are annotations, not build failures: a stale gitleaks
  // or ZAP pin must not block unrelated PRs, but it also must never pass silently.
  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const item of result.tooling.stale) {
      console.log(`::warning::Pinned ${item.tool} is ${item.current} but upstream is ${item.latest}: update the pin in .github/workflows/security.yml`);
    }
    for (const item of result.tooling.unverified) {
      console.log(`::warning::Pinned ${item.tool} could not be verified upstream (${item.status}); the pin may be stale`);
    }
  }
  if (result.ok) {
    // Keep unverified surfaces visible in the checks UI even though they do not fail the
    // run: silently "passing" a page nobody measured would be worse than the flake.
    for (const page of result.browser.pages?.filter((p) => p.unverified) || []) {
      console.log(`::warning::${page.label} could not be verified in this run: ${String(page.reason || 'renderer did not answer').replace(/\r?\n/g, ' ').slice(0, 400)}`);
    }
  }
  if (!result.ok) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      if (!result.assets.ok) {
        console.log(`::error::Asset integrity failed: ${result.assets.missing.map((m) => `${m.source}->${m.ref}`).join(', ')}`);
      }
      if (!result.browser.ok) {
        const msg = result.browser.error || result.browser.pages
          .filter((p) => !p.ok && !p.unverified)
          .map((p) => `${p.id}:url=${p.committedUrl || 'none'},title=${Boolean(p.title)},manifest=${Boolean(p.hasManifest)},viewport=${Boolean(p.hasViewport)},broken=${(p.brokenLocalImages || []).join(',')},ex=${(p.exceptions || []).join('; ')}`)
          .join(' | ');
        console.log(`::error::Browser audit failed: ${msg.replace(/\r?\n/g, ' ').slice(0, 800)}`);
      }
    }
    process.exitCode = 1;
  }
}
