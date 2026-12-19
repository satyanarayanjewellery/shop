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
  payload = null,
  // Sequence of PR states the triage observes; the last one repeats.
  prStates = [{ state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', rollup: 'SUCCESS' }],
  mergeError = null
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
    merges: [],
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
      },
      merge: async (params) => {
        calls.merges.push(params);
        if (mergeError) throw mergeError;
        return { data: { sha: 'merged-sha' } };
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
  let stateIndex = 0;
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
    if (!query.includes('statusCheckRollup')) {
      throw new Error(`Unexpected GraphQL query: ${query.slice(0, 40)}`);
    }
    const index = Math.min(stateIndex, prStates.length - 1);
    stateIndex += 1;
    const state = prStates[index];
    return {
      repository: {
        pullRequest: {
          state: state.state ?? 'OPEN',
          isDraft: Boolean(state.isDraft),
          mergeable: state.mergeable ?? 'MERGEABLE',
          mergeStateStatus: state.mergeStateStatus ?? 'CLEAN',
          commits: { nodes: [{ commit: { statusCheckRollup: state.rollup ? { state: state.rollup } : null } }] }
        }
      }
    };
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

test('approves and squash-merges a minor/patch update once the checks settle', async () => {
  const fixture = makeFixture({
    prStates: [
      { state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE', rollup: 'PENDING' },
      { state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', rollup: 'SUCCESS' }
    ]
  });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' });
  assert.equal(res.action, 'merged');
  assert.equal(fixture.calls.createdReviews.length, 1);
  assert.equal(fixture.calls.createdReviews[0].event, 'APPROVE');
  assert.equal(fixture.calls.merges.length, 1);
  assert.equal(fixture.calls.merges[0].merge_method, 'squash');
  assert.equal(fixture.calls.sleeps.length, 1, 'must wait while checks are pending');
  assert.match(fixture.calls.createdComments[0].body, /Dependabot Triage — Merged/);
  assert.match(fixture.calls.createdComments[0].body, /`actions\/checkout`/);
});

test('a pending check blocks the merge, a failing one stops it', async () => {
  const pending = makeFixture({
    prStates: [{ state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE', rollup: 'PENDING' }]
  });
  const exhausted = await pending.run(
    { updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' },
    { autoMergeAttempts: 2 }
  );
  assert.equal(exhausted.action, 'verified-awaiting-manual-merge');
  assert.equal(exhausted.reason, 'checks-pending');
  assert.equal(pending.calls.merges.length, 0);

  const failing = makeFixture({
    prStates: [{ state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE', rollup: 'FAILURE' }]
  });
  const failed = await failing.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' });
  assert.equal(failed.action, 'verified-awaiting-manual-merge');
  assert.equal(failed.reason, 'checks-failed');
  assert.equal(failing.calls.merges.length, 0);
  assert.equal(failing.calls.sleeps.length, 0, 'a failing check needs no waiting');
  assert.match(failing.calls.createdComments[0].body, /Merge Blocked/);
});

test('conflicts, drafts and blocked PRs are never merged', async () => {
  const conflict = makeFixture({ prStates: [{ state: 'OPEN', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }] });
  assert.equal((await conflict.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' })).reason, 'conflict');
  assert.equal(conflict.calls.merges.length, 0);

  const draft = makeFixture({ prStates: [{ state: 'OPEN', isDraft: true, mergeStateStatus: 'DRAFT' }] });
  assert.equal((await draft.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' })).reason, 'draft');
  assert.equal(draft.calls.merges.length, 0);

  const blocked = makeFixture({ prStates: [{ state: 'OPEN', mergeStateStatus: 'BLOCKED', rollup: 'SUCCESS' }] });
  assert.equal((await blocked.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' })).reason, 'blocked');
  assert.equal(blocked.calls.merges.length, 0);
});

test('a PR that is already merged is left alone', async () => {
  const fixture = makeFixture({ prStates: [{ state: 'MERGED', mergeStateStatus: 'CLEAN', rollup: 'SUCCESS' }] });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' });
  assert.equal(res.action, 'already-merged');
  assert.equal(fixture.calls.merges.length, 0);
});

test('skips duplicate approval and still merges', async () => {
  const fixture = makeFixture({
    reviews: [{ user: { login: 'github-actions[bot]' }, state: 'APPROVED', commit_id: 'abc123' }],
    comments: [{ id: 55, user: { login: 'github-actions[bot]' }, body: `${TRIAGE_MARKER}\nold` }]
  });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/upload-artifact' });
  assert.equal(res.action, 'merged');
  assert.equal(res.approval, 'already-approved');
  assert.equal(fixture.calls.createdReviews.length, 0);
  assert.equal(fixture.calls.createdComments.length, 0);
  assert.equal(fixture.calls.updatedComments.length, 1);
  assert.equal(fixture.calls.updatedComments[0].comment_id, 55);
  assert.match(fixture.calls.updatedComments[0].body, /Merged/);
});

test('a repository that forbids Actions approvals still merges, with the caveat posted', async () => {
  // This is the exact 422 GitHub returns when "Allow GitHub Actions to create and
  // approve pull requests" is off; it aborted the whole triage before.
  const forbidden = new Error('Unprocessable Entity: "GitHub Actions is not permitted to approve pull requests."');
  forbidden.status = 422;
  const fixture = makeFixture({ reviewError: forbidden });
  const res = await fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'github/codeql-action' });
  assert.equal(res.action, 'merged');
  assert.equal(res.approval, 'blocked-by-policy');
  assert.equal(fixture.calls.merges.length, 1, 'the merge must still happen');
  assert.equal(fixture.calls.warnings.length, 1);
  const body = fixture.calls.createdComments[0].body;
  assert.match(body, /Merged/);
  assert.match(body, /does not permit GitHub Actions to approve pull requests/);
  assert.match(body, /Settings → Actions → General/);
});

test('an unexpected approval failure is not swallowed', async () => {
  const fixture = makeFixture({ reviewError: new Error('Server Error') });
  await assert.rejects(fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' }), /Server Error/);
  assert.equal(fixture.calls.merges.length, 0);
  assert.equal(fixture.calls.createdComments.length, 0);
});

test('a failing merge call is not reported as a merge', async () => {
  const fixture = makeFixture({ mergeError: new Error('Merge conflict') });
  await assert.rejects(fixture.run({ updateType: 'version-update:semver-patch', dependencyNames: 'actions/checkout' }), /Merge conflict/);
  assert.equal(fixture.calls.createdComments.length, 0);
});

test('isApprovalForbiddenError only matches the policy rejection', () => {
  assert.equal(isApprovalForbiddenError(new Error('Unprocessable Entity: "GitHub Actions is not permitted to approve pull requests."')), true);
  assert.equal(isApprovalForbiddenError(new Error('Resource not accessible by integration')), false);
  assert.equal(isApprovalForbiddenError(null), false);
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
