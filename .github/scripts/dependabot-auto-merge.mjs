// Triage and auto-approve safe Dependabot GitHub Actions PRs.
// Runs under pull_request_target using default-branch code only; never checks out PR code.

export const TRIAGE_MARKER = '<!-- shop-dependabot-triage -->';
const SAFE_AUTO_UPDATE_TYPES = new Set([
  'version-update:semver-patch',
  'version-update:semver-minor'
]);
const ALLOWED_PATH_RE = /^\.github\/(?:workflows|actions)\/.+\.ya?ml$/;

// Repositories that leave "Allow GitHub Actions to create and approve pull
// requests" off reject the approval review with a 422. That is a policy, not a
// bug: the triage still has to enable auto-merge and say what happened.
export function isApprovalForbiddenError(error) {
  return /not permitted to approve pull requests/i.test(String(error?.message || error || ''));
}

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

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const AUTO_MERGE_RETRYABLE = /unstable status|not mergeable|mergeable state is being checked|being (?:checked|tested)/i;
const AUTO_MERGE_ALREADY_ENABLED = /already enabled|auto[- ]merge is already/i;

/**
 * Auto-merge cannot be armed while checks are still running ("Pull request is in
 * unstable status"), and this workflow fires the moment the PR is opened. The
 * repository's Actions policy does not permit the `workflow_run` event needed to
 * re-run after CI, so wait for the PR to settle inside this run instead.
 */
export async function enableAutoMerge({
  github,
  pr,
  core,
  sleep = defaultSleep,
  attempts = 18,
  delayMs = 25000
} = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await github.graphql(
        `mutation EnableAutoMerge($pullRequestId: ID!) {
          enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, mergeMethod: SQUASH }) {
            pullRequest { number }
          }
        }`,
        { pullRequestId: pr.node_id }
      );
      return { ok: true, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (AUTO_MERGE_ALREADY_ENABLED.test(String(error?.message || ''))) return { ok: true, attempts: attempt };
      if (!AUTO_MERGE_RETRYABLE.test(String(error?.message || '')) || attempt === attempts) break;
      core.info(`Auto-merge not available yet (attempt ${attempt}/${attempts}); retrying in ${Math.round(delayMs / 1000)}s.`);
      await sleep(delayMs);
    }
  }
  return { ok: false, attempts, error: lastError };
}

export async function triageDependabotPr({
  github,
  context,
  core,
  metadata = {},
  sleep = defaultSleep,
  autoMergeAttempts = 18,
  autoMergeDelayMs = 25000
}) {
  const repo = context.repo;
  const pullNumber = context.payload.pull_request?.number;
  if (!Number.isInteger(pullNumber)) return { action: 'ignored', reason: 'missing-pr' };

  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: pullNumber });
  const repoId = context.payload.repository?.id ?? context.payload.workflow_run?.repository?.id ?? pr.base?.repo?.id;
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
  let approval = alreadyApproved ? 'already-approved' : 'approved';
  if (!alreadyApproved) {
    try {
      await github.rest.pulls.createReview({
        ...repo,
        pull_number: pr.number,
        commit_id: pr.head.sha,
        event: 'APPROVE',
        body: `Auto-approved non-major GitHub Actions update (${updateType}) restricted to workflow/action files.`
      });
    } catch (error) {
      if (!isApprovalForbiddenError(error)) throw error;
      approval = 'blocked-by-policy';
      core.warning('GitHub Actions is not permitted to approve pull requests in this repository; continuing without an approving review.');
    }
  }

  const kind = updateType === 'version-update:semver-patch' ? 'patch' : 'minor';
  const approvalCaveat = approval === 'blocked-by-policy'
    ? 'Auto-approval was skipped: this repository does not permit GitHub Actions to approve pull requests ' +
      '(**Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**).'
    : null;

  const { data: repoInfo } = await github.rest.repos.get({ ...repo });
  if (repoInfo?.allow_auto_merge) {
    const merge = await enableAutoMerge({
      github,
      pr,
      core,
      sleep,
      attempts: autoMergeAttempts,
      delayMs: autoMergeDelayMs
    });
    if (!merge.ok) {
      // Auto-merge can still be refused (draft, conflicting). The triage is
      // useful either way: report it instead of failing the whole run.
      const message = String(merge.error?.message || merge.error || 'unknown error');
      core.warning(`Could not enable auto-merge: ${message}`);
      const blockedNote = [
        '### Dependabot Triage — Verified (Auto-Merge Unavailable)', '',
        `Verified workflow-only ${kind} update(s) for ${names}.`,
        ...(approvalCaveat ? [approvalCaveat] : []),
        `Enabling auto-merge failed after ${merge.attempts} attempt(s): \`${message.slice(0, 300)}\`. Merge once \`CI\` and \`Security\` pass.`
      ].join('\n');
      await upsertTriageComment(github, repo, pr.number, blockedNote);
      await core.summary.addRaw(blockedNote).write();
      return { action: 'verified-awaiting-manual-merge', reason: 'auto-merge-unavailable', approval };
    }
    const note = [
      '### Dependabot Triage — Auto-Merge Enabled', '',
      `Verified workflow-only ${kind} update(s) for ${names}.`,
      ...(approvalCaveat ? [approvalCaveat] : []),
      'PR is queued for **squash auto-merge** once `CI` and `Security` pass.'
    ].join('\n');
    await upsertTriageComment(github, repo, pr.number, note);
    await core.summary.addRaw(note).write();
    return { action: 'auto-merge-enabled', approval };
  }

  const note = [
    '### Dependabot Triage — Auto-Approved', '',
    `Verified workflow-only ${kind} update(s) for ${names}.`,
    ...(approvalCaveat ? [approvalCaveat] : []),
    'Auto-merge is currently **disabled** in repository settings (**Settings → General → Allow auto-merge**), so this PR is ready to squash-merge once `CI` and `Security` pass.'
  ].join('\n');
  await upsertTriageComment(github, repo, pr.number, note);
  await core.summary.addRaw(note).write();
  return { action: 'approved-awaiting-merge', approval };
}
