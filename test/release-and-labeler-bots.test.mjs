import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  readRepoReleaseMetadata,
  buildReleaseBody,
  publishReleaseIfNeeded
} from '../.github/scripts/release-bot.mjs';
import {
  computeAreaLabels,
  labelPullRequest
} from '../.github/scripts/pr-labeler.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('readRepoReleaseMetadata reads package.json and both Service Worker caches', () => {
  const meta = readRepoReleaseMetadata(ROOT);
  assert.match(meta.version, /^\d+\.\d+\.\d+$/);
  assert.equal(meta.tag, `v${meta.version}`);
  assert.match(meta.customerCache, /^sj-price-desk-v\d+$/);
  assert.match(meta.adminCache, /^sj-admin-desk-v\d+$/);
});

test('publishReleaseIfNeeded skips cleanly when release tag already exists', async () => {
  let created = 0;
  const summaries = [];
  const github = {
    rest: {
      repos: {
        getReleaseByTag: async () => ({ data: { id: 1 } }),
        generateReleaseNotes: async () => { throw new Error('should not run'); },
        createRelease: async () => { created++; return { data: {} }; }
      }
    }
  };
  const core = {
    info: () => {},
    summary: { addRaw: (text) => ({ write: async () => { summaries.push(text); } }) }
  };
  const res = await publishReleaseIfNeeded({
    github,
    context: { repo: { owner: 'satyanarayanjewellery', repo: 'shop' }, sha: 'abcdef123' },
    core,
    rootDir: ROOT
  });
  assert.equal(res.action, 'skipped');
  assert.equal(created, 0);
  assert.match(summaries[0], /already exists/);
});

test('publishReleaseIfNeeded creates GitHub release with PWA & SW details when tag is new', async () => {
  const createdReleases = [];
  const summaries = [];
  const github = {
    rest: {
      repos: {
        getReleaseByTag: async () => {
          const err = new Error('Not Found');
          err.status = 404;
          throw err;
        },
        generateReleaseNotes: async () => ({ data: { body: '## What Changed\n- Fixed pricing' } }),
        createRelease: async (params) => {
          createdReleases.push(params);
          return { data: { html_url: 'https://github.com/satyanarayanjewellery/shop/releases/tag/v1' } };
        }
      }
    }
  };
  const core = {
    info: () => {},
    summary: { addRaw: (text) => ({ write: async () => { summaries.push(text); } }) }
  };
  const res = await publishReleaseIfNeeded({
    github,
    context: { repo: { owner: 'satyanarayanjewellery', repo: 'shop' }, sha: 'abcdef1234567' },
    core,
    rootDir: ROOT
  });
  assert.equal(res.action, 'created');
  assert.equal(createdReleases.length, 1);
  assert.match(createdReleases[0].name, /Customer v\d+\.\d+\.\d+ · Admin v\d+\.\d+\.\d+ Beta/);
  assert.match(createdReleases[0].body, /sj-price-desk-v\d+/);
  assert.match(createdReleases[0].body, /sj-admin-desk-v\d+/);
  assert.match(createdReleases[0].body, /Fixed pricing/);
  assert.match(summaries[0], /Published/);
});

test('buildReleaseBody includes both live URLs and generated notes', () => {
  const body = buildReleaseBody({
    version: '1.0.99',
    customerCache: 'sj-price-desk-v99',
    adminCache: 'sj-admin-desk-v88',
    generatedNotes: '* Example change'
  });
  assert.match(body, /Customer Storefront.*`v1\.0\.99`/);
  assert.match(body, /Admin Desk.*`v1\.0\.99 Beta`/);
  assert.ok(body.includes('- Customer: https://satyanarayanjewellery.github.io/shop/'));
  assert.ok(body.includes('- Admin: https://satyanarayanjewellery.github.io/shop/admin/'));
  assert.match(body, /\* Example change/);
});

test('computeAreaLabels maps changed files accurately across all repo areas', () => {
  const labels = computeAreaLabels([
    { filename: 'index.html' },
    { filename: 'admin/app.js' },
    { filename: 'catalog/products.json' },
    { filename: 'test/admin-pwa.test.mjs' },
    { filename: 'AGENTS.md' },
    { filename: '.github/workflows/ci.yml' }
  ]);
  assert.deepEqual(labels.sort(), [
    'admin-pwa',
    'catalog',
    'customer-pwa',
    'documentation',
    'github_actions',
    'tests'
  ]);
  for (const rootFile of ['shop-config.js', 'legal.html', 'offline.html', '404.html', 'robots.txt', 'sitemap.xml', '.well-known/security.txt']) {
    assert.deepEqual(computeAreaLabels([{ filename: rootFile }]), ['customer-pwa'], `${rootFile} should label as customer-pwa`);
  }
});

test('labelPullRequest creates missing area labels, adds matched ones, removes stale area labels, preserves manual labels', async () => {
  const createdLabels = [];
  const addedLabels = [];
  const removedLabels = [];
  const summaries = [];
  const github = {
    rest: {
      pulls: {
        get: async () => ({
          data: {
            number: 42,
            state: 'open',
            labels: [{ name: 'bug' }, { name: 'catalog' }, { name: 'customer-pwa' }]
          }
        }),
        listFiles: () => {}
      },
      issues: {
        listLabelsForRepo: () => {},
        createLabel: async (params) => { createdLabels.push(params.name); },
        addLabels: async ({ labels }) => { addedLabels.push(...labels); },
        removeLabel: async ({ name }) => { removedLabels.push(name); }
      }
    },
    paginate: async (method) => {
      if (method === github.rest.pulls.listFiles) {
        return [{ filename: 'index.html' }, { filename: 'admin/index.html' }];
      }
      if (method === github.rest.issues.listLabelsForRepo) {
        return [{ name: 'customer-pwa' }, { name: 'bug' }];
      }
      throw new Error('Unexpected paginate');
    }
  };
  const core = {
    info: () => {},
    summary: { addRaw: (text) => ({ write: async () => { summaries.push(text); } }) }
  };
  const res = await labelPullRequest({
    github,
    context: { repo: { owner: 'satyanarayanjewellery', repo: 'shop' }, payload: { pull_request: { number: 42 } } },
    core
  });
  assert.equal(res.action, 'synced');
  assert.deepEqual(createdLabels, ['admin-pwa']);
  assert.deepEqual(addedLabels, ['admin-pwa']);
  assert.deepEqual(removedLabels, ['catalog']);
  assert.match(summaries[0], /`customer-pwa`/);
  assert.match(summaries[0], /`admin-pwa`/);
});
