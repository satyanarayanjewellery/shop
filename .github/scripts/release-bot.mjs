// Release Bot: creates a tagged GitHub Release whenever main advances to an unreleased version.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readRepoReleaseMetadata(rootDir) {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Invalid package.json version "${version}". Expected X.Y.Z.`);
  }
  const customerSw = readFileSync(join(rootDir, 'sw.js'), 'utf8');
  const adminSw = readFileSync(join(rootDir, 'admin', 'sw.js'), 'utf8');
  const customerCache = customerSw.match(/const CACHE = '(sj-price-desk-v\d+)';/)?.[1] || 'unknown';
  const adminCache = adminSw.match(/const CACHE = '(sj-admin-desk-v\d+)';/)?.[1] || 'unknown';
  return {
    version,
    tag: `v${version}`,
    customerCache,
    adminCache
  };
}

export function buildReleaseBody({ version, customerCache, adminCache, generatedNotes }) {
  const sections = [
    '## PWA Versions',
    `- **Customer Storefront:** \`v${version}\` (Service Worker \`${customerCache}\`)`,
    `- **Admin Desk:** \`v${version} Beta\` (Service Worker \`${adminCache}\`)`,
    '',
    '## Live URLs',
    '- Customer: https://satyanarayanjewellery.github.io/shop/',
    '- Admin: https://satyanarayanjewellery.github.io/shop/admin/'
  ];
  if (generatedNotes && generatedNotes.trim()) {
    sections.push('', '---', '', generatedNotes.trim());
  }
  return sections.join('\n');
}

export async function publishReleaseIfNeeded({ github, context, core, rootDir = process.cwd() }) {
  const repo = context.repo;
  const meta = readRepoReleaseMetadata(rootDir);

  try {
    await github.rest.repos.getReleaseByTag({ ...repo, tag: meta.tag });
    core.info(`Release ${meta.tag} already exists; skipping.`);
    await core.summary.addRaw(`Release \`${meta.tag}\` already exists — skipped.`).write();
    return { action: 'skipped', reason: 'release-exists', tag: meta.tag };
  } catch (err) {
    if (err.status !== 404) throw err;
  }

  let generatedNotes = '';
  try {
    const { data: notes } = await github.rest.repos.generateReleaseNotes({
      ...repo,
      tag_name: meta.tag,
      target_commitish: context.sha
    });
    generatedNotes = notes?.body || '';
  } catch {
    generatedNotes = `Release \`${meta.tag}\` from commit \`${String(context.sha || '').slice(0, 7)}\`.`;
  }

  const body = buildReleaseBody({ ...meta, generatedNotes });
  const { data: release } = await github.rest.repos.createRelease({
    ...repo,
    tag_name: meta.tag,
    target_commitish: context.sha,
    name: `${meta.tag} — Customer v${meta.version} · Admin v${meta.version} Beta`,
    body,
    draft: false,
    prerelease: false
  });

  await core.summary
    .addRaw(`## Release Bot\n\nPublished [${meta.tag}](${release.html_url || ''}) (Customer \`v${meta.version}\`, Admin \`v${meta.version} Beta\`).`)
    .write();

  return { action: 'created', tag: meta.tag, url: release.html_url || '' };
}
