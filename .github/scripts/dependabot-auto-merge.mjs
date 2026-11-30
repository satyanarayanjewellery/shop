// Triage and auto-approve safe Dependabot GitHub Actions PRs.
// Runs under pull_request_target using default-branch code only; never checks out PR code.

export const TRIAGE_MARKER = '<!-- shop-dependabot-triage -->';
const SAFE_AUTO_UPDATE_TYPES = new Set([
  'version-update:semver-patch',
  'version-update:semver-minor'
]);
const ALLOWED_PATH_RE = /^\.github\/(?:workflows|actions)\/.+\.ya?ml$/;

export function isDependabotPr(pr, repoId) {
  return Boolean(
    pr &&
    pr.state === 'open' &&
    pr.user?.login === 'dependabot[bot]' &&
    Number.isInteger(repoId) &&
    pr.head?.repo?.id === repoId
  );
}

export function isAllowedWorkflowFilesOnly(files) {
  return Array.isArray(files) && files.length > 0 && files.every((file) => ALLOWED_PATH_RE.test(file?.filename || ''));
}

function sanitizeNames(dependencyNames) {
  const cleaned = String(dependencyNames || '')
    .split(',')
    .map((part) => part.trim().replace(/[^a-zA-Z0-9._/@-]/g, ''))
    .filter(Boolean);
  return cleaned.length ? cleaned.map((name) => `\`${name}\``).join(', ') : '_unspecified_';
}

async function upsertTriageComment(github, repo, pullNumber, body) {
  const full = `${TRIAGE_MARKER}\n${body}`;
  const issue = { ...repo, issue_number: pullNumber };
  for await (const { data } of github.paginate.iterator(github.rest.issues.listComments, { ...issue, per_page: 100 })) {
    const existing = data.find((comment) => comment.user?.login === 'github-actions[bot]' && comment.body?.startsWith(TRIAGE_MARKER));
    if (!existing) continue;
    if (existing.body !== full) {
      await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body: full });
    }
    return 'updated';
  }
  await github.rest.issues.createComment({ ...issue, body: full });
  return 'created';
}

export async function triageDependabotPr({ github, context, core, metadata = {} }) {
  const repo = context.repo;
  const payloadPr = context.payload.pull_request;
  if (!payloadPr?.number) return { action: 'ignored', reason: 'missing-pr' };

  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: payloadPr.number });
  const repoId = context.payload.repository?.id ?? pr.base?.repo?.id;
  if (!isDependabotPr(pr, repoId)) {
    core.info('Skipping: PR is not an open same-repository Dependabot PR.');
    return { action: 'ignored', reason: 'not-dependabot-pr' };
  }

  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...repo,
    pull_number: pr.number,
    per_page: 100
  });
  if (!isAllowedWorkflowFilesOnly(files)) {
    const note = [
      '### Dependabot Triage — Manual Review Required', '',
      'Auto-approval was **blocked** because this PR touches files outside `.github/workflows/` or `.github/actions/`.',
      'Review the changed files carefully before approving or merging.'
    ].join('\n');
    await upsertTriageComment(github, repo, pr.number, note);
    await core.summary.addRaw(note).write();
    return { action: 'blocked', reason: 'disallowed-files' };
  }

  const updateType = String(metadata.updateType || '').trim();
  const names = sanitizeNames(metadata.dependencyNames);

  if (updateType === 'version-update:semver-major') {
    const note = [
      '### Dependabot Triage — Major Update (Manual Review)', '',
      `Includes **major** update(s) for ${names}.`,
      'Major releases can introduce breaking workflow changes, so auto-approval and auto-merge are skipped. Review the release notes and merge manually once `CI` and `Security` pass.'
    ].join('\n');
    await upsertTriageComment(github, repo, pr.number, note);
    await core.summary.addRaw(note).write();
    return { action: 'manual-review', reason: 'major-update' };
  }

  if (!SAFE_AUTO_UPDATE_TYPES.has(updateType)) {
    const note = [
      '### Dependabot Triage — Manual Review', '',
      `Update type \`${updateType || 'unknown'}\` for ${names} is not eligible for automatic approval.`
    ].join('\n');
    await upsertTriageComment(github, repo, pr.number, note);
    await core.summary.addRaw(note).write();
    return { action: 'manual-review', reason: 'unknown-update-type' };
  }

  const reviews = await github.paginate(github.rest.pulls.listReviews, {
    ...repo,
    pull_number: pr.number,
    per_page: 100
  });
  const alreadyApproved = reviews.some(
    (review) => review.user?.login === 'github-actions[bot]' && review.state === 'APPROVED' && review.commit_id === pr.head.sha
  );
  if (!alreadyApproved) {
    await github.rest.pulls.createReview({
      ...repo,
      pull_number: pr.number,
      commit_id: pr.head.sha,
      event: 'APPROVE',
      body: `Auto-approved non-major GitHub Actions update (${updateType}) restricted to workflow/action files.`
    });
  }

  const { data: repoInfo } = await github.rest.repos.get({ ...repo });
  if (repoInfo?.allow_auto_merge) {
    await github.graphql(
      `mutation EnableAutoMerge($pullRequestId: ID!) {
        enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, mergeMethod: SQUASH }) {
          pullRequest { number }
        }
      }`,
      { pullRequestId: pr.node_id }
    );
    const note = [
      '### Dependabot Triage — Auto-Merge Enabled', '',
      `Verified workflow-only ${updateType === 'version-update:semver-patch' ? 'patch' : 'minor'} update(s) for ${names}.`,
      'PR is approved and queued for **squash auto-merge** once `CI` and `Security` pass.'
    ].join('\n');
    await upsertTriageComment(github, repo, pr.number, note);
    await core.summary.addRaw(note).write();
    return { action: 'auto-merge-enabled' };
  }

  const note = [
    '### Dependabot Triage — Auto-Approved', '',
    `Verified workflow-only ${updateType === 'version-update:semver-patch' ? 'patch' : 'minor'} update(s) for ${names}.`,
    'Auto-merge is currently **disabled** in repository settings (**Settings → General → Allow auto-merge**), so this PR is approved and ready to squash-merge once `CI` and `Security` pass.'
  ].join('\n');
  await upsertTriageComment(github, repo, pr.number, note);
  await core.summary.addRaw(note).write();
  return { action: 'approved-awaiting-merge' };
}
