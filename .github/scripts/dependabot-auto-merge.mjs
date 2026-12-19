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

const PR_STATE_QUERY = `query TriageState($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      state
      isDraft
      mergeable
      mergeStateStatus
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion }
                  ... on StatusContext { context state }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

const FAILED_CONCLUSIONS = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);
const PENDING_STATUS_STATES = new Set(['PENDING', 'EXPECTED']);
const FAILED_STATUS_STATES = new Set(['FAILURE', 'ERROR']);

/**
 * Normalises the rollup into check contexts. Both shapes are present in a real
 * repository: Actions jobs arrive as CheckRuns, third-party integrations as
 * StatusContexts.
 */
export function normalizeCheckContexts(nodes = []) {
  return nodes.map((node) => {
    if (node?.__typename === 'StatusContext' || node?.context) {
      return {
        name: String(node.context || 'unknown'),
        pending: PENDING_STATUS_STATES.has(node.state),
        failed: FAILED_STATUS_STATES.has(node.state)
      };
    }
    return {
      name: String(node?.name || 'unknown'),
      pending: node?.status !== 'COMPLETED',
      failed: FAILED_CONCLUSIONS.has(node?.conclusion)
    };
  });
}

/**
 * This workflow's own check run is part of the rollup, so a naive "wait until
 * every check is green" gate waits on itself and can never finish. Everything
 * except our own check has to settle.
 */
export function summarizeChecks(contexts = [], ownCheckName = '') {
  const others = contexts.filter((context) => context.name !== ownCheckName);
  return {
    pending: others.filter((context) => context.pending).map((context) => context.name),
    failed: others.filter((context) => context.failed).map((context) => context.name),
    own: contexts.filter((context) => context.name === ownCheckName).map((context) => context.name)
  };
}

export async function readPullState({ github, repo, number } = {}) {
  const { repository } = await github.graphql(PR_STATE_QUERY, {
    owner: repo.owner,
    repo: repo.repo,
    number
  });
  const pr = repository?.pullRequest;
  const nodes = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes || [];
  return {
    state: pr?.state || null,
    isDraft: Boolean(pr?.isDraft),
    mergeable: pr?.mergeable || null,
    mergeStateStatus: pr?.mergeStateStatus || null,
    contexts: normalizeCheckContexts(nodes)
  };
}

/**
 * Auto-merge cannot be queued reliably: GitHub refuses enablePullRequestAutoMerge
 * while checks run ("unstable status") and equally once they pass ("clean
 * status"). So wait for the checks this PR started, then squash-merge it.
 *
 * `mergeable` is used instead of `mergeStateStatus === CLEAN` because this job's
 * own pending check keeps the PR "unstable" from GitHub's point of view.
 */
export async function mergeWhenReady({
  github,
  repo,
  number,
  core,
  ownCheckName = process.env.GITHUB_JOB || 'triage',
  sleep = defaultSleep,
  attempts = 18,
  delayMs = 20000
} = {}) {
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await readPullState({ github, repo, number });
    if (last.state === 'MERGED') return { ok: true, action: 'already-merged', state: last };
    if (last.state !== 'OPEN') return { ok: false, reason: 'not-open', state: last };
    if (last.isDraft) return { ok: false, reason: 'draft', state: last };
    if (last.mergeable === 'CONFLICTING') return { ok: false, reason: 'conflict', state: last };

    const checks = summarizeChecks(last.contexts, ownCheckName);
    if (checks.failed.length) return { ok: false, reason: 'checks-failed', checks, state: last };
    if (checks.pending.length) {
      if (attempt < attempts) {
        core.info(`Waiting for ${checks.pending.length} check(s): ${checks.pending.join(', ')}`);
        await sleep(delayMs);
        continue;
      }
      return { ok: false, reason: 'checks-pending', checks, state: last };
    }

    try {
      const { data } = await github.rest.pulls.merge({ ...repo, pull_number: number, merge_method: 'squash' });
      return { ok: true, action: 'merged', sha: data?.sha, checks, state: last };
    } catch (error) {
      return { ok: false, reason: 'merge-refused', checks, state: last, error };
    }
  }
  return { ok: false, reason: 'checks-pending', state: last };
}

export async function triageDependabotPr({
  github,
  context,
  core,
  metadata = {},
  ownCheckName = process.env.GITHUB_JOB || 'triage',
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
      core.warning(
        'GitHub Actions is not permitted to approve pull requests in this repository ' +
        '(Settings -> Actions -> General -> "Allow GitHub Actions to create and approve pull requests"). ' +
        'Continuing without an approving review; the merge below does not depend on it.'
      );
    }
  }

  if (approval === 'approved') {
    core.info(`Approved PR #${pr.number} as github-actions[bot]: safe non-major update limited to workflow files.`);
  }

  const kind = updateType === 'version-update:semver-patch' ? 'patch' : 'minor';
  const approvalCaveat = approval === 'blocked-by-policy'
    ? 'Auto-approval was skipped: this repository does not permit GitHub Actions to approve pull requests ' +
      '(**Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**).'
    : null;

  const merge = await mergeWhenReady({
    github,
    repo,
    number: pr.number,
    core,
    ownCheckName: ownCheckName ?? (process.env.GITHUB_JOB || 'triage'),
    sleep,
    attempts: autoMergeAttempts,
    delayMs: autoMergeDelayMs
  });

  if (merge.ok) {
    const note = [
      '### Dependabot Triage — Merged', '',
      `Verified workflow-only ${kind} update(s) for ${names}.`,
      ...(approvalCaveat ? [approvalCaveat] : []),
      merge.action === 'already-merged'
        ? 'This PR had already been merged when the triage ran.'
        : 'Squash-merged once the PR checks settled (`CI`, `Security` and the audit bots all passed).'
    ].join('\n');
    await upsertTriageComment(github, repo, pr.number, note);
    await core.summary.addRaw(note).write();
    return { action: merge.action, approval };
  }

  core.warning(`Not merging this PR: ${merge.reason}`);
  const blockedNote = [
    '### Dependabot Triage — Verified (Merge Blocked)', '',
    `Verified workflow-only ${kind} update(s) for ${names}.`,
    ...(approvalCaveat ? [approvalCaveat] : []),
    `Merge did not happen: \`${merge.reason}\`` +
      (merge.checks?.pending?.length ? ` — still waiting on: ${merge.checks.pending.map((name) => `\`${name}\``).join(', ')}` : '') +
      (merge.checks?.failed?.length ? ` — failing: ${merge.checks.failed.map((name) => `\`${name}\``).join(', ')}` : '') +
      (merge.error ? ` — GitHub said: \`${String(merge.error.message || merge.error).slice(0, 200)}\`` : '') +
      '. Merge by hand once you are happy with it.'
  ].join('\n');
  await upsertTriageComment(github, repo, pr.number, blockedNote);
  await core.summary.addRaw(blockedNote).write();
  return { action: 'verified-awaiting-manual-merge', reason: merge.reason, approval };
}
