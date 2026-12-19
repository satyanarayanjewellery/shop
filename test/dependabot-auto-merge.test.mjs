import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import {
  TRIAGE_MARKER,
  isDependabotPr,
  isAllowedWorkflowFilesOnly,
  triageDependabotPr
} from '../.github/scripts/dependabot-auto-merge.mjs';

function makeFixture({
  pr = {},
  files = [{ filename: '.github/workflows/ci.yml' }],
  reviews = [],
  comments = [],
  allowAutoMerge = true,
  repoId = 9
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
    info: []
  };
  const core = {
    info: (msg) => calls.info.push(msg),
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
      get: async () => ({ data: pull }),
      listFiles: () => {},
      listReviews: () => {},
      createReview: async (params) => {
        calls.createdReviews.push(params);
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
    return { enablePullRequestAutoMerge: { pullRequest: { number: pull.number } } };
  };
  const context = {
    repo: { owner: 'satyanarayanjewellery', repo: 'shop' },
    payload: {
      pull_request: { number: pull.number },
      repository: { id: repoId }
    }
  };
  return {
    calls,
    run: (metadata) => triageDependabotPr({ github: { rest, paginate, graphql }, context, core, metadata })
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
