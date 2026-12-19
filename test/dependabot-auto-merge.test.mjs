import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import {
  TRIAGE_MARKER,
  isDependabotPr,
  isAllowedWorkflowFilesOnly,
  isApprovalForbiddenError,
  triageDependabotPr
} from '../.github/scripts/dependabot-auto-merge.mjs';

function makeFixture({
  pr = {},
  files = [{ filename: '.github/workflows/ci.yml' }],
  reviews = [],
  comments = [],
  allowAutoMerge = true,
  repoId = 9,
  reviewError = null,
  graphqlError = null,
  payload = null
} = {}) {
  const pull = {
    number: 88,
    node_id: 'PR_kwDO123',
    state: 'open',
    user: { login: 'dependabot[bot]' },
    head: { sha: 'abc123', repo: { id: repoId } },
    base: { repo: { id: repoId } },
    ...pr
  };
  const calls = {
    createdReviews: [],
    createdComments: [],
    updatedComments: [],
    graphql: [],
    summaries: [],
    info: [],
    warnings: [],
    sleeps: []
  };
  const core = {
    info: (msg) => calls.info.push(msg),
    warning: (msg) => calls.warnings.push(msg),
    summary: {
      addRaw: (text) => ({
        write: async () => {
          calls.summaries.push(text);
        }
      })
    }
  };
  const rest = {
    pulls: {
      list: async () => ({ data: [pull] }),
      get: async () => ({ data: pull }),
      listFiles: () => {},
      listReviews: () => {},
      createReview: async (params) => {
        calls.createdReviews.push(params);
        if (reviewError) throw reviewError;
        return { data: {} };
      }
    },
    repos: {
      get: async () => ({ data: { allow_auto_merge: allowAutoMerge } })
    },
    issues: {
      listComments: () => {},
      createComment: async (params) => {
        calls.createdComments.push(params);
        comments.push({ id: 900 + calls.createdComments.length, user: { login: 'github-actions[bot]' }, body: params.body });
        return { data: {} };
      },
      updateComment: async (params) => {
        calls.updatedComments.push(params);
        return { data: {} };
      }
    }
  };
  const paginate = async (method) => {
    if (method === rest.pulls.listFiles) return files;
    if (method === rest.pulls.listReviews) return reviews;
    throw new Error('Unexpected paginate target');
  };
  paginate.iterator = async function* (method) {
    assert.equal(method, rest.issues.listComments);
    yield { data: comments };
  };
  const graphql = async (query, variables) => {
    calls.graphql.push({ query, variables });
    // An array lets a test model "unstable, unstable, then mergeable".
    if (Array.isArray(graphqlError)) {
      const next = graphqlError.shift();
      if (next) throw next;
    } else if (graphqlError) {
      throw graphqlError;
    }
    return { enablePullRequestAutoMerge: { pullRequest: { number: pull.number } } };
  };
  const context = {
    repo: { owner: 'satyanarayanjewellery', repo: 'shop' },
    payload: payload ?? {
      pull_request: { number: pull.number },
      repository: { id: repoId }
    }
  };
  return {
    calls,
    core,
    run: (metadata, options = {}) => triageDependabotPr({
      github: { rest, paginate, graphql },
      context,
      core,
      metadata,
      sleep: async (ms) => { calls.sleeps.push(ms); },
      ...options
    })
  };
}

test('isDependabotPr rejects non-dependabot actors, closed PRs, and forks', () => {
  assert.equal(isDependabotPr({ state: 'open', user: { login: 'dependabot[bot]' }, head: { repo: { id: 9 } } }, 9), true);
  assert.equal(isDependabotPr({ state: 'closed', user: { login: 'dependabot[bot]' }, head: { repo: { id: 9 } } }, 9), false);
  assert.equal(isDependabotPr({ state: 'open', user: { login: 'someone' }, head: { repo: { id: 9 } } }, 9), false);
  assert.equal(isDependabotPr({ state: 'open', user: { login: 'dependabot[bot]' }, head: { repo: { id: 10 } } }, 9), false);
});

test('isAllowedWorkflowFilesOnly allows only .github/workflows/*.yml and .github/actions/*.yml', () => {
  assert.equal(isAllowedWorkflowFilesOnly([{ filename: '.github/workflows/ci.yml' }]), true);
  assert.equal(isAllowedWorkflowFilesOnly([{ filename: '.github/actions/setup/action.yaml' }]), true);
  assert.equal(isAllowedWorkflowFilesOnly([{ filename: '.github/scripts/app-check-bot.mjs' }]), false);
  assert.equal(isAllowedWorkflowFilesOnly([{ filename: 'index.html' }]), false);
  assert.equal(isAllowedWorkflowFilesOnly([]), false);
});

test('blocks auto-approval if any file outside workflows/actions is touched', async () => {
  const fixture = makeFixture({
    files: [{ filename: '.github/workflows/ci.yml' }, { filename: 'package.json' }]
  });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' });
  assert.equal(res.action, 'blocked');
  assert.equal(fixture.calls.createdReviews.length, 0);
  assert.equal(fixture.calls.graphql.length, 0);
  assert.equal(fixture.calls.createdComments.length, 1);
  assert.match(fixture.calls.createdComments[0].body, /Manual Review Required/);
});

test('requires manual review for major updates without approving or merging', async () => {
  const fixture = makeFixture();
  const res = await fixture.run({ updateType: 'version-update:semver-major', dependencyNames: 'actions/checkout' });
  assert.equal(res.action, 'manual-review');
  assert.equal(res.reason, 'major-update');
  assert.equal(fixture.calls.createdReviews.length, 0);
  assert.equal(fixture.calls.graphql.length, 0);
  assert.match(fixture.calls.createdComments[0].body, /Major Update \(Manual Review\)/);
  assert.match(fixture.calls.createdComments[0].body, /`actions\/checkout`/);
});

test('approves and enables squash auto-merge for minor/patch updates when repo allows auto-merge', async () => {
  const fixture = makeFixture({ allowAutoMerge: true });
  const res = await fixture.run({ updateType: 'version-update:semver-minor', dependencyNames: 'actions/setup-node, actions/checkout' });
  assert.equal(res.action, 'auto-merge-enabled');
  assert.equal(fixture.calls.createdReviews.length, 1);
  assert.equal(fixture.calls.createdReviews[0].event, 'APPROVE');
  assert.equal(fixture.calls.graphql.length, 1);
  assert.equal(fixture.calls.graphql[0].variables.pullRequestId, 'PR_kwDO123');
  assert.match(fixture.calls.createdComments[0].body, /Auto-Merge Enabled/);
});

test('skips duplicate approval and notes disabled auto-merge gracefully', async () => {
  const fixture = makeFixture({
    allowAutoMerge: false,
    reviews: [{ user: { login: 'github-actions[bot]' }, state: 'APPROVED', commit_id: 'abc123' }],
    comments: [{ id: 55, user: { login: 'github-actions[bot]' }, body: `${TRIAGE_MARKER}\nold` }]
  });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/upload-artifact' });
  assert.equal(res.action, 'approved-awaiting-merge');
  assert.equal(fixture.calls.createdReviews.length, 0);
  assert.equal(fixture.calls.graphql.length, 0);
  assert.equal(fixture.calls.createdComments.length, 0);
  assert.equal(fixture.calls.updatedComments.length, 1);
  assert.equal(fixture.calls.updatedComments[0].comment_id, 55);
  assert.match(fixture.calls.updatedComments[0].body, /Auto-Approved/);
});

test('the triage workflow can write the PR comment it upserts', () => {
  const workflow = readFileSync(new URL('../.github/workflows/dependabot-auto-merge.yml', import.meta.url), 'utf8');
  const jobPermissions = workflow.slice(workflow.indexOf('permissions:', workflow.indexOf('jobs:')));
  assert.match(jobPermissions, /pull-requests:\s*write/);
  // The triage report goes through the Issues API, which needs its own grant;
  // every sibling bot that comments (pr-labeler, app-check-bot) declares it too.
  assert.match(jobPermissions, /issues:\s*write/);
  assert.match(workflow, /pull_request_target:/);
  // pull_request_target is privileged: it may only load default-branch code.
  assert.match(workflow, /ref:\s*\$\{\{\s*github\.sha\s*\}\}/);
  assert.doesNotMatch(workflow, /pull_request\.head\.(?:sha|ref)/);
});

test('a repository that forbids Actions approvals still gets auto-merge, with the caveat posted', async () => {
  // This is the exact 422 GitHub returns when "Allow GitHub Actions to create and
  // approve pull requests" is off; it aborted the whole triage before.
  const forbidden = new Error('Unprocessable Entity: "GitHub Actions is not permitted to approve pull requests."');
  forbidden.status = 422;
  const fixture = makeFixture({ reviewError: forbidden });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'github/codeql-action' });
  assert.equal(res.action, 'auto-merge-enabled');
  assert.equal(res.approval, 'blocked-by-policy');
  assert.equal(fixture.calls.graphql.length, 1, 'auto-merge must still be enabled');
  assert.equal(fixture.calls.warnings.length, 1);
  const body = fixture.calls.createdComments[0].body;
  assert.match(body, /Auto-Merge Enabled/);
  assert.match(body, /does not permit GitHub Actions to approve pull requests/);
  assert.match(body, /Settings → Actions → General/);
});

test('an unexpected approval failure is not swallowed', async () => {
  const fixture = makeFixture({ reviewError: new Error('Server Error') });
  await assert.rejects(fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' }), /Server Error/);
  assert.equal(fixture.calls.createdComments.length, 0);
});

test('a refused auto-merge request is reported instead of failing the run', async () => {
  const fixture = makeFixture({ graphqlError: new Error('Pull request is in conflicting state') });
  const res = await fixture.run({ updateType: 'version-update:semver-minor', dependencyNames: 'actions/setup-node' });
  assert.equal(res.action, 'verified-awaiting-manual-merge');
  assert.equal(res.reason, 'auto-merge-unavailable');
  const body = fixture.calls.createdComments[0].body;
  assert.match(body, /Verified \(Auto-Merge Unavailable\)/);
  assert.match(body, /conflicting state/);
});

test('isApprovalForbiddenError only matches the policy rejection', () => {
  assert.equal(isApprovalForbiddenError(new Error('Unprocessable Entity: "GitHub Actions is not permitted to approve pull requests."')), true);
  assert.equal(isApprovalForbiddenError(new Error('Resource not accessible by integration')), false);
  assert.equal(isApprovalForbiddenError(null), false);
});

test('auto-merge is retried while the PR is still unstable', async () => {
  // pull_request_target fires before checks finish, where GitHub refuses to arm
  // auto-merge; the triage has to wait for the PR to settle.
  const unstable = () => new Error('Pull request is in unstable status');
  const fixture = makeFixture({ graphqlError: [unstable(), unstable()] });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'github/codeql-action' });
  assert.equal(res.action, 'auto-merge-enabled');
  assert.equal(fixture.calls.graphql.length, 3);
  assert.equal(fixture.calls.sleeps.length, 2, 'must back off between attempts');
  assert.equal(fixture.calls.sleeps[0], 25000, 'backoff must cover the check window');
  assert.equal(fixture.calls.info.some((line) => /not available yet/.test(line)), true);
});

test('a non-retryable auto-merge refusal is reported at once', async () => {
  const fixture = makeFixture({ graphqlError: new Error('Pull request is in conflicting state') });
  const res = await fixture.run({ updateType: 'version-update:semver-minor', dependencyNames: 'actions/setup-node' });
  assert.equal(res.action, 'verified-awaiting-manual-merge');
  assert.equal(fixture.calls.graphql.length, 1, 'conflicts must not be retried');
  assert.equal(fixture.calls.sleeps.length, 0);
  const body = fixture.calls.createdComments[0].body;
  assert.match(body, /Verified \(Auto-Merge Unavailable\)/);
  assert.match(body, /conflicting state/);
});

test('exhausting the retries reports the last refusal', async () => {
  const fixture = makeFixture({ graphqlError: Array.from({ length: 5 }, () => new Error('Pull request is in unstable status')) });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' }, { autoMergeAttempts: 2 });
  assert.equal(res.action, 'verified-awaiting-manual-merge');
  assert.equal(fixture.calls.graphql.length, 2);
  assert.match(fixture.calls.createdComments[0].body, /failed after 2 attempt\(s\)/);
});

test('an already-queued auto-merge counts as success', async () => {
  const fixture = makeFixture({ graphqlError: new Error('Pull request auto merge is already enabled') });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' });
  assert.equal(res.action, 'auto-merge-enabled');
  assert.equal(fixture.calls.sleeps.length, 0);
});

test('the triage waits inside its own run instead of relying on workflow_run', () => {
  const workflow = readFileSync(new URL('../.github/workflows/dependabot-auto-merge.yml', import.meta.url), 'utf8');
  // This repository's Actions policy rejects workflow_run here: every such run
  // was a startup_failure with zero jobs.
  assert.doesNotMatch(workflow, /^\s{2}workflow_run:/m);
  assert.match(workflow, /timeout-minutes: 12/);
  assert.match(workflow, /concurrency:\n\s+group: dependabot-triage-\$\{\{ github\.event\.pull_request\.number \}\}/);
});

test('dependabot.yml and workflow files follow advanced security configuration', () => {
  const dependabotYml = readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.match(dependabotYml, /timezone:\s*Asia\/Kolkata/);
  assert.match(dependabotYml, /cooldown:\s*\n\s+default-days:\s*7/);
  assert.match(dependabotYml, /actions-minor-and-patch:/);
  assert.match(dependabotYml, /actions-major:/);

  const workflowsDir = new URL('../.github/workflows/', import.meta.url);
  const workflows = readdirSync(workflowsDir).filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'));
  assert.ok(workflows.length >= 4, 'Expected workflow files');
  for (const wf of workflows) {
    const content = readFileSync(new URL(wf, workflowsDir), 'utf8');
    const usesMatches = [...content.matchAll(/^[ \t]*(?!#)(?:-\s*)?uses:\s*([^\s#]+)/gm)].map((m) => m[1]);
    assert.ok(usesMatches.length > 0, `${wf} should define uses: entries`);
    for (const ref of usesMatches) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${wf} action "${ref}" must be pinned to a 40-char commit SHA`);
    }
  }
});
