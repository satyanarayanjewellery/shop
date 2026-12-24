// PR Labeler Bot: applies and maintains area labels from changed PR paths.
// Runs on pull_request_target using default-branch code only; never checks out PR code.

export const AREA_RULES = [
  {
    name: 'customer-pwa',
    color: 'd4af37',
    description: 'Customer storefront PWA, manifest, or service worker',
    pattern: /^(index\.html|styles\.css|app\.js|customer-theme\.js|shop-config\.js|legal\.html|legal\.js|offline\.html|offline\.js|404\.html|robots\.txt|sitemap\.xml|sw\.js|manifest\.webmanifest|icons\/|\.well-known\/)/
  },
  {
    name: 'admin-pwa',
    color: '6f42c1',
    description: 'Admin Desk PWA',
    pattern: /^admin\//
  },
  {
    name: 'catalog',
    color: '0e8a16',
    description: 'Product catalogue or statutory rates',
    pattern: /^catalog\//
  },
  {
    name: 'android-fdroid',
    color: 'fbca04',
    description: 'Android wrapper or F-Droid/store metadata',
    pattern: /^(android|fastlane)\//
  },
  {
    name: 'tests',
    color: '1d76db',
    description: 'Tests or build/version scripts',
    pattern: /^(test|scripts)\//
  },
  {
    name: 'documentation',
    color: '0075ca',
    description: 'Improvements or additions to documentation',
    pattern: /^(?:[^/]+\.md|docs\/)/i
  },
  {
    name: 'github_actions',
    color: '000000',
    description: 'Pull requests that update GitHub Actions code',
    pattern: /^\.github\//
  }
];

const MANAGED_LABEL_NAMES = new Set(AREA_RULES.map((rule) => rule.name));

export function computeAreaLabels(files) {
  const matched = new Set();
  for (const file of files || []) {
    const filename = String(file?.filename || '');
    for (const rule of AREA_RULES) {
      if (rule.pattern.test(filename)) {
        matched.add(rule.name);
      }
    }
  }
  return [...matched];
}

async function ensureRepoLabels(github, repo, neededLabels) {
  if (!neededLabels.length) return;
  const existing = await github.paginate(github.rest.issues.listLabelsForRepo, { ...repo, per_page: 100 });
  const existingNames = new Set(existing.map((label) => label.name));
  for (const name of neededLabels) {
    if (existingNames.has(name)) continue;
    const rule = AREA_RULES.find((item) => item.name === name);
    if (!rule) continue;
    try {
      await github.rest.issues.createLabel({
        ...repo,
        name: rule.name,
        color: rule.color,
        description: rule.description
      });
    } catch (err) {
      if (err.status !== 422) throw err;
    }
  }
}

export async function labelPullRequest({ github, context, core }) {
  const repo = context.repo;
  const payloadPr = context.payload.pull_request;
  if (!payloadPr?.number) return { action: 'ignored', reason: 'missing-pr' };

  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: payloadPr.number });
  if (pr.state !== 'open') {
    core.info('Skipping closed PR.');
    return { action: 'ignored', reason: 'closed-pr' };
  }

  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...repo,
    pull_number: pr.number,
    per_page: 100
  });

  const desired = computeAreaLabels(files);
  const current = new Set((pr.labels || []).map((label) => label.name));
  const toAdd = desired.filter((name) => !current.has(name));
  const toRemove = [...current].filter((name) => MANAGED_LABEL_NAMES.has(name) && !desired.includes(name));

  if (toAdd.length) {
    await ensureRepoLabels(github, repo, toAdd);
    await github.rest.issues.addLabels({ ...repo, issue_number: pr.number, labels: toAdd });
  }

  for (const name of toRemove) {
    try {
      await github.rest.issues.removeLabel({ ...repo, issue_number: pr.number, name });
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }

  const summary = `PR #${pr.number} area labels: ${desired.length ? desired.map((l) => `\`${l}\``).join(', ') : '_none_'}`;
  await core.summary.addRaw(summary).write();
  return { action: 'synced', added: toAdd, removed: toRemove, labels: desired };
}
