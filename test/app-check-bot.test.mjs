import test from 'node:test';
import assert from 'node:assert/strict';
import { reportRun } from '../.github/scripts/app-check-bot.mjs';

// Exercise the event-to-report flow without network access or credentials.
function fixture({ event = {}, jobs = [], comments = [], pr = {}, apiKey = '', provider, commentError } = {}) {
  const run = {
    path: '.github/workflows/ci.yml', name: 'CI', conclusion: 'failure', id: 101,
    run_number: 12, run_attempt: 1, event: 'pull_request', pull_requests: [{ number: 7 }],
    head_sha: 'current', repository: { id: 9 }, head_repository: { full_name: 'owner/shop' }, ...event
  };
  const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' }, payload: { workflow_run: run } };
  const output = { summaries: [], writes: [], requests: [], warnings: [] };
  const core = {
    summary: { addRaw: (text) => ({ write: async () => { output.summaries.push(text); } }) },
    warning: (message) => output.warnings.push(message)
  };
  const rest = {
    actions: { listJobsForWorkflowRunAttempt: () => {} },
    pulls: { get: async ({ pull_number }) => {
      assert.equal(pull_number, 7);
      return { data: { state: 'open', head: { sha: 'current', repo: { id: 9 } }, ...pr } };
    } },
    issues: {
      listComments: () => {},
      createComment: async ({ body, issue_number }) => {
        assert.equal(issue_number, 7);
        if (commentError) throw commentError;
        comments.push({ body, id: 42, user: { login: 'github-actions[bot]' } });
        output.writes.push('create');
      },
      updateComment: async ({ body, comment_id }) => {
        comments.find((item) => item.id === comment_id).body = body;
        output.writes.push(`update:${comment_id}`);
      }
    }
  };
  const paginate = async (method, params) => {
    assert.equal(method, rest.actions.listJobsForWorkflowRunAttempt);
    assert.equal(params.run_id, run.id);
    assert.equal(params.attempt_number, run.run_attempt);
    return jobs;
  };
  paginate.iterator = async function* (method) {
    assert.equal(method, rest.issues.listComments);
    yield { data: comments };
  };
  const fetchImpl = async (url, init) => {
    output.requests.push({ url, init });
    return provider?.();
  };
  return { run, output, report: () => reportRun({ github: { rest, paginate }, context, core, apiKey, fetchImpl }) };
}

const failedTests = () => [{ id: 22, name: 'test', steps: [{ name: 'Run test suite', number: 6, conclusion: 'failure' }] }];

test('failed CI: link to the failing step, send only allowlisted guidance, render AI as text', async () => {
  const jobs = failedTests();
  jobs[0].steps.push({ name: 'untrusted step title', conclusion: 'failure' });
  const { output, report } = fixture({ jobs, apiKey: 'test-only', event: { head_branch: 'untrusted branch title' },
    provider: () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'Check the first assertion.\r\n```\n@someone' } }] }) }) });
  await report();
  assert.deepEqual(output.writes, ['create']);
  const [summary] = output.summaries;
  assert.match(summary, /App regression tests\]\(https:\/\/github.com\/owner\/shop\/actions\/runs\/101\/job\/22#step:6:1\) \| Failed/);
  assert.match(summary, /Version sync \| Not reported/);
  assert.match(summary, /Run `npm test`/);
  assert.match(summary, /AI triage \(advisory\)\n\n    Check the first assertion\.\n    ```\n    @someone/);
  assert.equal(output.requests.length, 1);
  const [{ url, init }] = output.requests;
  assert.equal(url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(init.redirect, 'error');
  assert.doesNotMatch(init.body + summary, /untrusted|test-only/);
  const body = JSON.parse(init.body);
  assert.equal(body.store, false);
  assert.deepEqual(JSON.parse(body.messages[1].content).map((item) => item.check), ['App regression tests']);
});

test('failed security scan: keyless guidance, skipped is not passed, update only the bot comment on recovery', async () => {
  const jobs = [{ name: 'Secret scan (gitleaks)', conclusion: 'failure' }, { name: 'OWASP ZAP baseline (live site)', conclusion: 'skipped' }];
  const imitation = { id: 33, user: { login: 'someone' }, body: '<!-- shop-app-check:Security 50/1 -->' };
  const comments = [imitation];
  const { run, report, output } = fixture({ event: { name: 'Security', path: '.github/workflows/security.yml' }, jobs, comments });
  await report();
  assert.match(output.summaries[0], /revoke or rotate/);
  assert.match(output.summaries[0], /OWASP ZAP baseline \(live site\) \| Skipped/);
  assert.match(output.summaries[0], /AI notes are off/);
  run.conclusion = jobs[0].conclusion = 'success';
  run.run_attempt++;
  await report();
  await report(); // identical completion is idempotent
  assert.deepEqual(output.writes, ['create', 'update:42']);
  assert.equal(imitation.body, '<!-- shop-app-check:Security 50/1 -->');
  assert.match(comments[1].body, /attempt 2.*\*\*Passed\*\*/);
  assert.doesNotMatch(comments[1].body, /Next steps|AI triage|revoke or rotate/);
  assert.equal(output.requests.length, 0);
});

test('provider failures do not hide a failed check or publish provider errors', async () => {
  for (const provider of [() => ({ ok: false, status: 429 }), () => { throw Error('private error detail'); },
    () => ({ ok: true, json: async () => ({ choices: [] }) })]) {
    const { output, report } = fixture({ jobs: failedTests(), apiKey: 'test-only', provider });
    await report();
    assert.deepEqual(output.writes, ['create']);
    assert.match(output.summaries[0], /\*\*Failed\*\*/);
    assert.match(output.summaries[0], /AI notes unavailable/);
    assert.doesNotMatch(output.summaries[0], /private error detail/);
  }
});

test('success and cancellation do not create comments or call AI; an unknown failure points back to the run', async () => {
  for (const conclusion of ['success', 'cancelled', 'failure']) {
    const { output, report } = fixture({ event: { conclusion }, apiKey: 'test-only' });
    await report();
    assert.equal(output.requests.length, 0);
    assert.equal(output.summaries.length, 1);
    if (conclusion === 'failure') assert.match(output.summaries[0], /first failed setup, runner or reporting step/);
    else assert.deepEqual(output.writes, []);
  }
});

test('forks are summary-only, with no model request even if a key is supplied', async () => {
  const { output, report } = fixture({ jobs: failedTests(), apiKey: 'test-only', event: { head_repository: { full_name: 'fork/shop' } } });
  await report();
  assert.match(output.summaries[0], /Run `npm test`/);
  assert.equal(output.writes.length + output.requests.length, 0);
});

test('never comment on ambiguous, closed, stale or unrelated PRs; respect newer attempts', async () => {
  for (const options of [
    { event: { pull_requests: [] } }, { event: { pull_requests: [{ number: 7 }, { number: 8 }] } },
    { event: { event: 'push' } }, { pr: { state: 'closed' } }, { pr: { head: { sha: 'newer', repo: { id: 9 } } } },
    { pr: { head: { sha: 'current', repo: { id: 88 } } } },
    { comments: [{ body: '<!-- shop-app-check:CI 12/2 -->', user: { login: 'github-actions[bot]' } }] }
  ]) {
    const { output, report } = fixture({ jobs: failedTests(), ...options });
    await report();
    assert.equal(output.summaries.length, 1);
    assert.deepEqual(output.writes, []);
  }
});

test('unrelated workflows are ignored and a read-only PR still gets a run summary', async () => {
  const ignored = fixture({ event: { path: '.github/workflows/other.yml' } });
  await ignored.report();
  assert.deepEqual(ignored.output.summaries, []);
  const denied = fixture({ jobs: failedTests(), commentError: Object.assign(new Error(), { status: 403 }) });
  await denied.report();
  assert.equal(denied.output.summaries.length, 1);
  assert.match(denied.output.warnings[0], /report is in this run summary/);
});
