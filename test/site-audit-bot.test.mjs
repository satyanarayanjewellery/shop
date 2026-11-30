import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditRepoAssets,
  extractGitleaksVersion,
  checkPinnedBinaryUpdates,
  startShopStaticServer,
  runSiteAudit
} from '../.github/scripts/site-audit-bot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
