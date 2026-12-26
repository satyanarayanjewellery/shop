import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reportRun, checkHealth, runHealth, runDigest, runDebug } from '../.github/scripts/app-check-bot.mjs';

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

test('checkHealth: every ladder rung is probed independently', async () => {
  const provider = (url) => {
    if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
    return siteOk(url);
  };
  const results = await checkHealth({ fetchImpl: async (url) => provider(url), confirm: false });
  const byId = Object.fromEntries(results.map((item) => [item.id, item]));
  assert.equal(results.length, 20, '6 gold + 6 silver + 8 FX + 2 site rungs (Binance removed)');
  assert.ok(byId['gold/gold-api'].ok);
  assert.match(byId['gold/gold-api'].detail, /^\d+ ms$/);
  assert.ok(!byId['silver/gold-api'].ok, 'silver feed down must be reported');
  // The board's primary feeds and live-FX tier must be probed, not just gold-api.
  assert.ok(byId['gold/swissquote'].ok, 'Swissquote XAU is probed');
  assert.ok(byId['silver/swissquote'].ok, 'Swissquote XAG is probed');
  assert.ok(byId['fx/currency-converter'].ok, 'the apps live-FX primary is probed');
  assert.ok(byId['fx/open-er-api'].ok, 'the apps live-FX tier is probed');
  assert.ok(byId['fx/frankfurter'].ok);
  assert.ok(byId['site-customer/page'].ok, 'live pages count as healthy on HTTP 200');
  assert.ok(byId['site-admin/page'].ok);
});

test('checkHealth: unreachable and bad-shaped responses are degraded without throwing', async () => {
  const results = await checkHealth({
    fetchImpl: async () => { throw new Error('network down'); },
    confirm: false
  });
  assert.equal(results.length, 20);
  assert.ok(results.every((item) => !item.ok && item.detail === 'Unreachable / timeout'));
});

// Shared harness for runHealth tests: issue sync + run summary capture.
function healthHarness() {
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
  const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' },
    payload: { workflow_run: { conclusion: 'success', event: 'schedule', repository: { id: 9 },
      head_repository: { full_name: 'owner/shop' } } } };
  return { github: { rest, paginate }, context, core, output };
}

// One response shape that satisfies every feed rung's validate() at once.
const healthyFeed = { ok: true, json: async () => ({
  price: 2000, bidPrice: '3700', askPrice: '3701', rate: 83, rates: { INR: 83 }, inr: { rate: 83 }, usd: { inr: 83 },
  data: { amount: '3700', rates: { INR: 83 }, 0: { bidPx: '3700' } },
  result: { list: [{ bid1Price: '3700' }] },
  0: { spreadProfilePrices: [{ bid: 3700 }] }
}) };
// Parsed-host equality, not substring matching: the CodeQL zips rule flags
// bare-domain includes() as incomplete URL sanitization (rightly or not).
const siteOk = (url) => (new URL(url).hostname === 'satyanarayanjewellery.github.io' ? { ok: true } : healthyFeed);

test('runHealth: partial feed outage opens an issue with severity-accurate wording, recovery closes it', async () => {
  const { github, context, core, output } = healthHarness();
  const provider = (url) => {
    if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
    return siteOk(url);
  };
  await runHealth({ github, context, core, fetchImpl: async (url) => provider(url), recheckDelayMs: 0 });
  assert.equal(output.issueWrites[0], 'create', 'first degraded run opens an issue');
  assert.match(output.summaries[0], /\*\*Degraded:\*\* 1\/20 checks failing/);
  // One dead silver rung while four others serve is NOT a full outage: the
  // report must describe fallback availability without promising live quotes.
  assert.match(output.summaries[0], /\| Silver spot ladder \| ⚠️ Serving \(4\/5 rungs up\) \|/);
  assert.match(output.summaries[0], /other rungs responded to the runner; fallback pricing may be available/);
  assert.match(output.summaries[0], /gold-api XAG — HTTP 502 · still failing on recheck/);
  assert.doesNotMatch(output.summaries[0], /stale\/cached rates/);

  // Recovery run: every rung healthy → the issue gets closed.
  await runHealth({ github, context, core, fetchImpl: async (url) => siteOk(url) });
  assert.ok(output.issueWrites.some((item) => item === 'close:7'));
  assert.ok(output.summaries[output.summaries.length - 1].includes('**Healthy:** 20/20 checks passing'));
});

test('runHealth: a transient failure that recovers on recheck never opens an issue', async () => {
  const { github, context, core, output } = healthHarness();
  let xauCalls = 0;
  const provider = (url) => {
    if (url.includes('gold-api.com/price/XAU')) {
      xauCalls += 1;
      return xauCalls === 1 ? { ok: false, status: 503 } : healthyFeed;
    }
    return siteOk(url);
  };
  await runHealth({ github, context, core, fetchImpl: async (url) => provider(url), recheckDelayMs: 0 });
  assert.equal(xauCalls, 2, 'the failed rung is re-probed once before any alert');
  assert.ok(!output.issueWrites.includes('create'), 'a flap must not open an issue');
  assert.match(output.summaries[0], /\*\*Healthy:\*\* 20\/20 checks passing/);
  assert.match(output.summaries[0], /recovered on recheck/, 'the flap is visible in the summary');
});

test('runHealth: a fully dead feed ladder reports stale board rates, not a vague outage', async () => {
  const { github, context, core, output } = healthHarness();
  const provider = (url) => {
    if (url.includes('instrument/XAU/USD') || url.includes('price/XAU') || url.includes('XAU-USD/spot')
      || url.includes('XAUUSDT') || url.includes('XAU-USDT')) return { ok: false, status: 503 };
    return siteOk(url);
  };
  await runHealth({ github, context, core, fetchImpl: async (url) => provider(url), recheckDelayMs: 0 });
  assert.equal(output.issueWrites[0], 'create');
  assert.match(output.summaries[0], /\*\*Degraded:\*\* 5\/20 checks failing/);
  assert.match(output.summaries[0], /\| Gold spot ladder \| ❌ Down \(0\/5\) \| board would show stale\/cached rates \|/);
  assert.match(output.summaries[0], /Gold spot ladder is fully down — the board will show stale\/cached rates/);
  assert.match(output.summaries[0], /Swissquote XAU\/USD/, 'the previously blind primary feed is named');
  assert.doesNotMatch(output.summaries[0], /other rungs still serve/);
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
      { conclusion: 'success', event: 'push', head_branch: 'main', created_at: new Date(now.getTime() - 86400000).toISOString() },
      { conclusion: 'failure', event: 'pull_request', head_branch: 'feature', created_at: new Date(now.getTime() - 172800000).toISOString() },
      // A fork's PR branch can be called main too; it is still a pull request.
      { conclusion: 'timed_out', event: 'pull_request', head_branch: 'main', created_at: new Date(now.getTime() - 172800000).toISOString() },
      { conclusion: 'cancelled', event: 'pull_request', head_branch: 'feature', created_at: new Date(now.getTime() - 172800000).toISOString() },
      { conclusion: null, event: 'pull_request', head_branch: 'feature', created_at: new Date(now.getTime() - 60000).toISOString() },
      { conclusion: 'success', created_at: new Date(now.getTime() - 7 * 86400000 - 1000).toISOString() },
      oldRun
    ];
    const secRuns = [ { conclusion: 'success', created_at: new Date(now.getTime() - 43200000).toISOString() } ];
    const auditRuns = [ { conclusion: 'failure', event: 'schedule', head_branch: 'main', created_at: new Date(now.getTime() - 21600000).toISOString() } ];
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
      actions: { listWorkflowRuns: async ({ workflow_id }) =>
        (workflow_id === 'ci.yml' ? ciRuns : workflow_id === 'security.yml' ? secRuns : auditRuns) },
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
      if (method === rest.actions.listWorkflowRuns) {
        assert.equal(params.created, `>=${new Date(now.getTime() - 7 * 86400000).toISOString()}`);
        return params.workflow_id === 'ci.yml' ? ciRuns
          : params.workflow_id === 'security.yml' ? secRuns : auditRuns;
      }
      const result = await method(params);
      return Array.isArray(result) ? result : (result?.data ?? []);
    };
    paginate.iterator = async function* (method) { yield { data: [] }; };
    const github = { rest, paginate };
    await runDigest({ github, context, core, fetchImpl: async (url) => {
      if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
      if (url.includes('gold-api.com/price/XAU')) return { ok: false, status: 451 };
      return siteOk(url);
    } });

    const [summary] = output.summaries;
    assert.match(summary, /Weekly Digest/);
    assert.match(summary, new RegExp(`Week of ${weekAgo} → ${now.toISOString().slice(0, 10)}`));
    // Failures say whether main or a PR broke, and every run lands in a column so rows add up.
    assert.ok(summary.includes('| Workflow | Runs | Passed | Failed on main | Failed on PRs | Other |'), 'stats header');
    assert.ok(summary.includes('| CI | 5 | 1 | 0 | 2 | 2 |'), 'CI stats row');
    assert.ok(summary.includes('| Security | 1 | 1 | 0 | 0 | 0 |'), 'Security stats row');
    assert.ok(summary.includes('| Site audit | 1 | 0 | 1 | 0 | 0 |'), 'Site audit stats row');
    // PRs listed by number only — titles never leaked.
    assert.match(summary, /#11 \(10d old\)/);
    assert.match(summary, /#12 \(2d old\)/);
    assert.doesNotMatch(summary, /title|untrusted/);
    // Stale PR flagged (>7 days).
    assert.match(summary, /Stale.*#11/);
    // Health snapshot flags the degraded feed with ladder context.
    assert.match(summary, /Degraded: 1 of 20 checks failing/);
    assert.match(summary, /❌ Silver spot ladder — 4\/5 up/);
    assert.match(summary, /gold-api XAG — HTTP 502/);
    assert.match(summary, /Restricted from this runner \(not counted as failures\)/);
    assert.match(summary, /gold-api XAU — HTTP 451/);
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
    actions: { listWorkflowRuns: async () => [] },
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

// Digest harness: no Actions history, one seeded digest issue whose body the
// run rewrites. Kept separate from healthHarness (which owns alert issues).
function digestHarness() {
  const seeded = { number: 8, body: '<!-- shop-app-check:digest -->old', user: { login: 'github-actions[bot]' } };
  const issueList = [seeded];
  const output = { summaries: [], issueWrites: [], warnings: [] };
  const core = {
    summary: { addRaw: (text) => ({ write: async () => { output.summaries.push(text); } }) },
    warning: (message) => output.warnings.push(message)
  };
  const rest = {
    actions: { listWorkflowRuns: async () => ({ data: [] }) },
    pulls: { list: async () => ({ data: [] }) },
    issues: {
      listForRepo: async () => ({ data: issueList }),
      create: async () => { output.issueWrites.push('create'); return { data: {} }; },
      update: async ({ body }) => { if (body) seeded.body = body; output.issueWrites.push('update:8'); return { data: seeded }; },
      createComment: async () => {}, updateComment: async () => {}
    }
  };
  const paginate = async () => [];
  paginate.iterator = async function* () { yield { data: issueList }; };
  const github = { rest, paginate };
  const context = { serverUrl: 'https://github.com', repo: { owner: 'owner', repo: 'shop' },
    payload: { schedule: '0 4 * * 1' } };
  return { github, context, core, output, seeded };
}

const bybitGeoBlock = () => ({ ok: false, status: 403,
  text: async () => JSON.stringify({ error: 'The Amazon CloudFront distribution is configured to block access from your country' }) });

test('runDigest: a rung restricted from the runner never paints a serving ladder as a warning', async () => {
  const { github, context, core, output, seeded } = digestHarness();
  const provider = (url) => (new URL(url).hostname === 'api.bybit.com' ? bybitGeoBlock() : siteOk(url));
  await runDigest({ github, context, core, fetchImpl: async (url) => provider(url) });
  const report = output.summaries[0];
  // The summary line already says "no failing checks": the ladder bullets must agree.
  assert.match(report, /✅ No failing checks · 2 of 20 restricted from this runner/);
  assert.match(report, /- ✅ Gold spot ladder — 4\/5 up · 1 restricted from this runner \(not a failure\)/);
  assert.match(report, /- ✅ Silver spot ladder — 4\/5 up · 1 restricted from this runner \(not a failure\)/);
  assert.match(report, /- ✅ USD\/INR FX ladder — 8\/8/);
  assert.match(report, /- ✅ Customer storefront \(live\) — 1\/1/);
  assert.doesNotMatch(report, /- ⚠️ Gold spot ladder/, 'a permanent provider geo-block must not read as a ladder warning');
  assert.doesNotMatch(report, /- ❌/);
  // The restriction is still disclosed, in the health report's wording and with its reason.
  assert.match(report, /Restricted from this runner \(not counted as failures\):/);
  assert.match(report, /- Gold spot ladder · Bybit XAUUSDT — HTTP 403/);
  assert.match(seeded.body, /Weekly Digest/, 'the seeded digest issue is rewritten');
});

test('runDigest: a ladder with nothing verified stays a warning, and a real failure stays ❌', async () => {
  const { github, context, core, output } = digestHarness();
  // Both metals' Bybit rungs restricted on top of a genuine gold-api outage.
  const withOutage = (url) => {
    const host = new URL(url).hostname;
    if (host === 'api.bybit.com') return bybitGeoBlock();
    if (url.includes('gold-api.com/price/XAU')) return { ok: false, status: 502 };
    return siteOk(url);
  };
  await runDigest({ github, context, core, fetchImpl: async (url) => withOutage(url) });
  const report = output.summaries[0];
  assert.match(report, /❌ Degraded: 1 of 20 checks failing · 2 restricted from this runner/);
  assert.match(report, /- ❌ Gold spot ladder — 3\/5 up/);
  assert.match(report, /- ❌ gold-api XAU — HTTP 502/);
  assert.match(report, /- ✅ Silver spot ladder — 4\/5 up · 1 restricted from this runner \(not a failure\)/);

  // A live page the provider refuses cannot be called healthy: customers may not reach it either.
  await runDigest({ github, context, core, fetchImpl: async (url) => (
    url === 'https://satyanarayanjewellery.github.io/shop/' ? { ok: false, status: 403 } : siteOk(url)) });
  const pageReport = output.summaries[1];
  assert.match(pageReport, /✅ No failing checks · 1 of 20 restricted from this runner/);
  assert.match(pageReport, /- ⚠️ Customer storefront \(live\) — unverifiable from this runner \(1\/1 restricted\)/);
  assert.match(pageReport, /- ✅ Admin desk \(live\) — 1\/1/);
});

test('site & asset audit bot: a failed audit gets job-level guidance and a PR comment', async () => {
  const { output, report } = fixture({
    event: { name: 'Site & Asset Audit Bot', path: '.github/workflows/site-audit-bot.yml', conclusion: 'failure' },
    jobs: [{ name: 'Asset integrity & headless PWA audit', conclusion: 'failure' }]
  });
  await report();
  assert.deepEqual(output.writes, ['create']);
  assert.match(output.summaries[0], /\| Asset integrity & headless PWA audit \| Failed \|/);
  assert.match(output.summaries[0], /node \.github\/scripts\/site-audit-bot\.mjs/, 'runbook tip is included');
  assert.match(output.summaries[0], /SHELL precache in sw\.js/, 'points at the first fix place');
});

test('main failure marker: another workflow success must not close a different workflow alert', async () => {
  const markerBody = '<!-- shop-app-check:main-failure -->\n## App Check Bot · CI\nFailure details';
  const issueList = [{ number: 9, body: markerBody, user: { login: 'github-actions[bot]' } }];
  // security.yml also runs on push: its green run must leave CI's red alert open.
  const security = fixture({ event: { name: 'Security', path: '.github/workflows/security.yml',
    event: 'push', conclusion: 'success' }, issueList });
  await security.report();
  assert.ok(!security.output.issueWrites.some((item) => item.startsWith('close')),
    'Security success must not close CI\'s main-failure alert');
  // CI's own success closes the alert it opened.
  const ci = fixture({ event: { conclusion: 'success', event: 'push' }, issueList });
  await ci.report();
  assert.ok(ci.output.issueWrites.some((item) => item === 'close:9'),
    'CI success closes CI\'s main-failure alert');
});

test('runDebug: verbose per-rung diagnostics, never touches issues', async () => {
  const { github, context, core, output } = healthHarness();
  const provider = (url) => {
    if (url.includes('gold-api.com/price/XAG')) return { ok: false, status: 502 };
    if (new URL(url).hostname === 'open.er-api.com') throw new Error('dns fail');
    return siteOk(url);
  };
  await runDebug({ core, fetchImpl: async (url) => provider(url) });
  const [summary] = output.summaries;
  assert.match(summary, /## App Check Bot · Debug fetch/);
  assert.match(summary, /Probed 20 rungs in parallel/);
  // Healthy rung: status + latency + body sample + exact URL.
  assert.match(summary, /Swissquote XAU\/USD — HTTP 200 · \d+ ms/);
  assert.ok(summary.includes('forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD'), 'exact URL surfaced');
  // Failing rung: HTTP status surfaced.
  assert.match(summary, /gold-api XAG — HTTP 502/);
  // Unreachable rung: raw error and URL surfaced for diagnosis.
  assert.match(summary, /Error: dns fail/);
  assert.ok(summary.includes('open.er-api.com/v6/latest/USD'), 'failing URL surfaced');
  assert.equal(output.issueWrites.length, 0, 'debug must never create or close issues');
});


test('health probes stay aligned with every Customer and Admin feed URL', async () => {
  const urls = [];
  const results = await checkHealth({ confirm: false, fetchImpl: async (url) => {
    urls.push(url);
    return siteOk(url);
  } });
  for (const file of ['app.js', 'admin/app.js']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const [ladder, name] of [['gold', 'GOLD_TIERS'], ['silver', 'SILVER_TIERS'], ['fx', 'FX_TIERS']]) {
      const block = source.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)^\\s*\\];`, 'm'));
      assert.ok(block, `${file}: ${name} definition found`);
      const expected = [...block[1].matchAll(/url:\s*'([^']+)'/g)].map((match) => match[1]);
      const actual = urls.filter((_, i) => results[i].ladder === ladder);
      assert.deepEqual(actual, expected, `${file}: ${name} exact URLs and fallback coverage`);
    }
  }
});

test('runHealth: persistent Bybit 403s are disclosed as runner restrictions, never as outages', async () => {
  const { github, context, core, output } = healthHarness();
  let denied = 0;
  await runHealth({ github, context, core, recheckDelayMs: 0, fetchImpl: async (url) => {
    if (new URL(url).hostname === 'api.bybit.com') {
      denied += 1;
      // Real Bybit 403s carry CloudFront's geo-block wording in the body.
      return { ok: false, status: 403,
        text: async () => JSON.stringify({ error: 'The Amazon CloudFront distribution is configured to block access from your country' }) };
    }
    return siteOk(url);
  } });
  assert.equal(denied, 4, 'both metals have Bybit rungs checked; each is still probed on recheck');
  assert.ok(!output.issueWrites.includes('create'), 'a provider refusal of the runner is not an outage');
  const [summary] = output.summaries;
  // Every actionable check passes; the two Bybit rungs are disclosed separately.
  assert.match(summary, /\*\*Healthy:\*\* 18\/18 checks passing · 2 restricted from this runner/);
  assert.doesNotMatch(summary, /\*\*Degraded:\*\*/);
  // The health table must agree with the "Healthy" headline and the weekly
  // digest: a ladder whose only non-up rungs are runner restrictions is
  // serving, not a warning (a permanent ⚠️ trains readers to ignore real ones).
  assert.match(summary, /\| Gold spot ladder \| ✅ Serving \(4\/5 rungs up · 1 restricted from this runner\)/);
  assert.match(summary, /\| Silver spot ladder \| ✅ Serving \(4\/5 rungs up · 1 restricted from this runner\)/);
  assert.doesNotMatch(summary, /\| (?:Gold|Silver) spot ladder \| ⚠️ Serving/, 'a geo-blocked rung must not paint a serving ladder as a warning');
  assert.match(summary, /Bybit XAUUSDT: HTTP 403 · still failing on recheck · restricted from this runner/);
  assert.match(summary, /### Restricted from this runner/);
  assert.match(summary, /The Amazon CloudFront distribution is configured to block access from your country/,
    'the provider\'s own reason is quoted as evidence');
  assert.match(summary, /HTTP 403 means this runner was denied access/);
  assert.match(summary, /do not bypass provider restrictions/);
  assert.match(summary, /not a browser\/CORS or quote-freshness test/);
  assert.doesNotMatch(summary, /is fully down/);
  assert.doesNotMatch(summary, /Partial outage/);
  assert.doesNotMatch(summary, /so live pricing continues/);
});

test('runHealth: HTTP 451 legal-unavailability responses are disclosed, not misreported as feed outages', async () => {
  const { github, context, core, output } = healthHarness();
  // Binance is no longer in the health ladders — the symbol was delisted.
  await runHealth({ github, context, core, recheckDelayMs: 0, fetchImpl: async (url) => siteOk(url) });
  assert.ok(!output.issueWrites.includes('create'), 'a healthy run does not create an issue');
  const [summary] = output.summaries;
  assert.match(summary, /\*\*Healthy:\*\* 20\/20 checks passing/);
  assert.doesNotMatch(summary, /\*\*Degraded:\*\*/);
  // Binance is no longer checked — no provider should be mentioned with 451.
  assert.doesNotMatch(summary, /Binance/);
  assert.doesNotMatch(summary, /HTTP 451/);
});

test('runHealth: a confirmed failure still alerts alongside disclosed restrictions', async () => {
  const { github, context, core, output } = healthHarness();
  await runHealth({ github, context, core, recheckDelayMs: 0, fetchImpl: async (url) => {
    if (new URL(url).hostname === 'api.bybit.com') return { ok: false, status: 403 };
    if (url.includes('price/XAU')) return { ok: false, status: 502 };
    return siteOk(url);
  } });
  assert.equal(output.issueWrites[0], 'create', 'a confirmed failure still opens the alert');
  const [summary] = output.summaries;
  assert.match(summary, /\*\*Degraded:\*\* 1\/18 checks failing · 2 restricted from this runner/);
  assert.match(summary, /### Failing checks/);
  assert.match(summary, /gold-api XAU — HTTP 502 · still failing on recheck/);
  assert.match(summary, /### Restricted from this runner/);
  assert.match(summary, /Bybit XAUUSDT — HTTP 403 · still failing on recheck/);
});

test('health FX fallbacks validate their own payloads and reject bad shapes', async () => {
  const payloads = new Map([
    ['api.exchangerate-api.com', { rates: { INR: 83 } }],
    ['www.floatrates.com', { inr: { rate: 83 } }],
    ['cdn.jsdelivr.net', { usd: { inr: 83 } }],
    ['latest.currency-api.pages.dev', { usd: { inr: 83 } }]
  ]);
  for (const valid of [true, false]) {
    const results = await checkHealth({ confirm: false, fetchImpl: async (url) => {
      const payload = payloads.get(new URL(url).hostname);
      return payload ? { ok: true, json: async () => valid ? payload : {} } : siteOk(url);
    } });
    for (const id of ['exchangerate-api', 'floatrates', 'jsdelivr', 'cloudflare']) {
      const result = results.find((item) => item.id === `fx/${id}`);
      assert.equal(result.ok, valid, `${id}: payload validation`);
      if (!valid) assert.equal(result.detail, 'Unexpected response shape');
    }
  }
});
