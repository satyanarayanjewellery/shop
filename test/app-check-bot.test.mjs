import test from 'node:test';
import assert from 'node:assert/strict';
import { reportRun, checkHealth, runHealth, runDigest } from '../.github/scripts/app-check-bot.mjs';

// Exercise the event-to-report flow without network access or credentials.
function fixture({ event = {}, jobs = [], comments = [], issueList = [], pr = {}, apiKey = '', provider, commentError } = {}) {
  const run = {
    path: '.github/workflows/ci.yml', name: 'CI', conclusion: 'failure', id: 101,
    run_number: 12, run_attempt: 1, event: 'pull_request', pull_requests: [{ number: 7 }],
    head_sha: 'current', repository: { id: 9 }, head_repository: { full_name: 'owner/shop' }, ...event
  };
  const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' }, payload: { workflow_run: run } };
  const output = { summaries: [], writes: [], issueWrites: [], requests: [], warnings: [] };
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
      listForRepo: () => {},
      create: async ({ title, body }) => {
        const issue = { number: 7, title, body, user: { login: 'github-actions[bot]' } };
        issueList.push(issue);
        output.issueWrites.push('create');
        return { data: issue };
      },
      update: async ({ issue_number, body, state }) => {
        const issue = issueList.find((item) => item.number === issue_number);
        if (body) issue.body = body;
        if (state) issue.state = state;
        output.issueWrites.push(state ? `close:${issue_number}` : `update:${issue_number}`);
        return { data: issue };
      },
      createComment: async ({ body, issue_number }) => {
        if (issue_number === 7 && !issueList.length) {
          if (commentError) throw commentError;
          comments.push({ body, id: 42, user: { login: 'github-actions[bot]' } });
          output.writes.push('create');
        } else {
          output.issueWrites.push(`comment:${issue_number}`);
        }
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
    if (method === rest.issues.listForRepo) {
      yield { data: issueList };
      return;
    }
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

// --- Advanced feature tests ---

test('checkHealth: price feeds and live pages are checked independently', async () => {
  const provider = (url) => {
    if (url.includes('gold-api.com/price/XAU')) return { ok: true, json: async () => ({ price: 2000 }) };
    if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
    if (url.includes('frankfurter.dev')) return { ok: true, json: async () => ({ rates: { INR: 83 } }) };
    return { ok: true };
  };
  const results = await checkHealth({ fetchImpl: async (url) => provider(url) });
  const byId = Object.fromEntries(results.map((item) => [item.id, item]));
  assert.equal(results.length, 5);
  assert.ok(byId['gold-xau'].ok);
  assert.match(byId['gold-xau'].detail, /^\d+ ms$/);
  assert.ok(!byId['silver-xag'].ok, 'silver feed down must be reported');
  assert.ok(byId['fx-usd-inr'].ok);
  assert.ok(byId['site-customer'].ok, 'live pages count as healthy on HTTP 200');
  assert.ok(byId['site-admin'].ok);
});

test('checkHealth: unreachable and bad-shaped responses are degraded without throwing', async () => {
  const results = await checkHealth({
    fetchImpl: async () => { throw new Error('network down'); }
  });
  assert.equal(results.length, 5);
  assert.ok(results.every((item) => !item.ok && item.detail === 'Unreachable / timeout'));
});

test('runHealth: degrades an issue on failure and closes it on recovery', async () => {
  const feedJson = { price: 2000 };
  const fxJson = { rates: { INR: 83 } };
  const provider = (url) => {
    if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
    if (url.includes('gold-api.com/price/XAU')) return { ok: true, json: async () => feedJson };
    if (url.includes('frankfurter.dev')) return { ok: true, json: async () => fxJson };
    return { ok: true };
  };
  const run = { conclusion: 'success', event: 'schedule', repository: { id: 9 },
    head_repository: { full_name: 'owner/shop' } };
  const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' },
    payload: { workflow_run: run } };
  const issueList = [];
  const output = { summaries: [], writes: [], issueWrites: [], requests: [], warnings: [] };
  const core = {
    summary: { addRaw: (text) => ({ write: async () => { output.summaries.push(text); } }) },
    warning: (message) => output.warnings.push(message)
  };
  const rest = {
    issues: {
      listForRepo: () => {}, create: async ({ title, body }) => {
        issueList.push({ number: 7, title, body, user: { login: 'github-actions[bot]' } });
        output.issueWrites.push('create');
        return { data: { number: 7 } };
      },
      update: async ({ issue_number, state }) => {
        const issue = issueList.find((item) => item.number === issue_number);
        if (state) issue.state = state;
        output.issueWrites.push(state ? `close:${issue_number}` : `update:${issue_number}`);
        return { data: issue };
      },
      createComment: async ({ issue_number, body }) => {
        output.issueWrites.push(`comment:${issue_number}`);
      },
      updateComment: async () => {}
    }
  };
  const paginate = { iterator: async function* (method) { yield { data: issueList }; } };
  const github = { rest, paginate };
  await runHealth({ github, context, core, fetchImpl: async (url) => provider(url) });
  assert.equal(output.issueWrites[0], 'create', 'first degraded run opens an issue');
  assert.match(output.summaries[0], /\*\*Degraded:\*\* 1\/5 checks failing/);

  // Recovery run: same feed now healthy → issue gets closed.
  const recoveryProvider = (url) => {
    if (url.includes('gold-api.com/price/XAU')) return { ok: true, json: async () => ({ price: 2000 }) };
    if (url.includes('gold-api.com/price/XAG')) return { ok: true, json: async () => ({ price: 25 }) };
    if (url.includes('frankfurter.dev')) return { ok: true, json: async () => ({ rates: { INR: 83 } }) };
    return { ok: true };
  };
  await runHealth({ github, context, core, fetchImpl: async (url) => recoveryProvider(url) });
  assert.ok(output.issueWrites.some((item) => item === 'close:7'));
  assert.ok(output.summaries[output.summaries.length - 1].includes('**Healthy:** 5/5 checks passing'));
});

test('runDigest: counts passes/failures, lists PRs by number-only, snapshots health', async () => {
  // Pin "now" so synthetic runs/PRs land inside (or outside) the 7-day window deterministically.
  const now = new Date(Date.UTC(2026, 0, 5)); // Monday
  const OriginalDate = globalThis.Date;
  class StubDate extends OriginalDate {
    constructor(...args) { return args.length ? new OriginalDate(...args) : new OriginalDate(now); }
    static now() { return now.getTime(); }
  }
  globalThis.Date = StubDate;
  try {
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const oldRun = { conclusion: 'success', created_at: new Date(Date.UTC(2025, 11, 20)).toISOString() };
    const ciRuns = [
      { conclusion: 'success', created_at: new Date(now.getTime() - 86400000).toISOString() },
      { conclusion: 'failure', created_at: new Date(now.getTime() - 172800000).toISOString() },
      oldRun
    ];
    const secRuns = [ { conclusion: 'success', created_at: new Date(now.getTime() - 43200000).toISOString() } ];
    const prs = [ { number: 11, created_at: new Date(now.getTime() - 10 * 86400000).toISOString() },
      { number: 12, created_at: new Date(now.getTime() - 2 * 86400000).toISOString() } ];

    let issueList;
    const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' },
      payload: { schedule: '0 4 * * 1' } };
    const output = { summaries: [], writes: [], issueWrites: [], requests: [], warnings: [] };
    const core = {
      summary: { addRaw: (text) => ({ write: async () => { output.summaries.push(text); } }) },
      warning: (message) => output.warnings.push(message)
    };
    const rest = {
      actions: { listWorkflowRunsForRepo: async ({ workflow_id }) =>
        (workflow_id === 'ci.yml' ? ciRuns : secRuns) },
      pulls: { list: async () => ({ data: prs }) },
      issues: {
        listForRepo: () => {}, create: async ({ title, body }) => {
          issueList = [ { number: 3, title, body, user: { login: 'github-actions[bot]' } } ];
          output.issueWrites.push('create');
          return { data: issueList[0] };
        },
        update: async ({ issue_number, body }) => {
          output.issueWrites.push(`update:${issue_number}`);
        },
        createComment: async () => {}, updateComment: async () => {}
      }
    };
    const paginate = async (method, params) => {
      if (method === rest.actions.listWorkflowRunsForRepo) {
        return params.workflow_id === 'ci.yml' ? ciRuns : secRuns;
      }
      const result = await method(params);
      return Array.isArray(result) ? result : (result?.data ?? []);
    };
    paginate.iterator = async function* (method) { yield { data: [] }; };
    const github = { rest, paginate };
    await runDigest({ github, context, core, fetchImpl: async (url) => {
      if (url.includes('gold-api.com/price/XAU')) return { ok: true, json: async () => ({ price: 2000 }) };
      if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
      if (url.includes('frankfurter.dev')) return { ok: true, json: async () => ({ rates: { INR: 83 } }) };
      return { ok: true };
    } });

    const [summary] = output.summaries;
    assert.match(summary, /Weekly Digest/);
    assert.match(summary, new RegExp(`Week of ${weekAgo} → ${now.toISOString().slice(0, 10)}`));
    assert.match(summary, /CI \\| 2 \\| 1 \\| 1 \\|/);
    assert.match(summary, /Security \\| 1 \\| 1 \\| 0 \\|/);
    // PRs listed by number only — titles never leaked.
    assert.match(summary, /#11 \(10d old\)/);
    assert.match(summary, /#12 \(2d old\)/);
    assert.doesNotMatch(summary, /title|untrusted/);
    // Stale PR flagged (>7 days).
    assert.match(summary, /Stale.*#11/);
    // Health snapshot flags the degraded feed.
    assert.match(summary, /Silver spot \(XAG\).*HTTP 502/);
    assert.equal(output.issueWrites[0], 'create');
  } finally {
    globalThis.Date = OriginalDate;
  }
});

test('runDigest: existing marker issue is updated, not duplicated', async () => {
  const seeded = { number: 8, body: '<!-- shop-app-check:digest -->old', user: { login: 'github-actions[bot]' } };
  const issueList = [ seeded ];
  const output = { issueWrites: [], warnings: [] };
  const core = {
    summary: { addRaw: (text) => ({ write: async () => {} }) },
    warning: (m) => output.warnings.push(m)
  };
  const rest = {
    actions: { listWorkflowRunsForRepo: async () => [] },
    pulls: { list: async () => ({ data: [] }) },
    issues: {
      listForRepo: async () => ({ data: issueList }),
      create: async () => { output.issueWrites.push('create'); return { data: {} }; },
      update: async ({ issue_number, body }) => {
        output.issueWrites.push(`update:${issue_number}`);
        if (body) seeded.body = body;
        return { data: seeded };
      },
      createComment: async () => {}, updateComment: async () => {}
    }
  };
  const paginate = async () => [];
  paginate.iterator = async function* () { yield { data: issueList }; };
  const github = { rest, paginate };
  const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' },
    payload: { schedule: '0 4 * * 1' } };
  await runDigest({ github, context, core, fetchImpl: async () => ({ ok: true }) });
  assert.ok(output.issueWrites.some((item) => item === 'update:8'));
  assert.ok(!output.issueWrites.some((item) => item === 'create'));
  assert.match(seeded.body, /Weekly Digest/);
});
