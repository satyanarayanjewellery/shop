// Reporter only: read Actions job metadata, not PR code, artifacts or logs.
const ciStep = (step, label, tip) => ({ job: 'test', step, label, tip });
const securityJob = (job, tip) => ({ job, label: job, tip });
const plans = {
  CI: {
    path: '.github/workflows/ci.yml',
    checks: [
      ciStep('Verify version sync across Customer and Admin apps', 'Version sync',
        'Run `npm run version:verify` to locate the version label that differs between the two apps.'),
      ciStep('Enforce +1 trailing version bump on pull requests', 'PR version increment',
        'Merge `origin/main` into the branch, then run `npm run version:bump`. It lands exactly one version above `origin/main` however often it runs. `npm run check` confirms the result before you push.'),
      ciStep('Validate app syntax', 'PWA script and JSON syntax',
        'Run `npm run check:syntax` with Node 22. Fix the first reported file and location before investigating runtime behaviour.'),
      ciStep('Run test suite', 'App regression tests',
        'Run `npm test` with Node 22. Start with the first failing assertion, then rerun its file with `node --test test/<file>.test.mjs`.')
    ]
  },
  Security: {
    path: '.github/workflows/security.yml',
    checks: [
      securityJob('CodeQL static analysis',
        'Check whether initialization, analysis or upload failed. Review actual findings under Security → Code scanning; a failed job alone is not a vulnerability.'),
      securityJob('Secret scan (gitleaks)',
        'Check the scan step and the redacted gitleaks report. If a committed credential is confirmed, revoke or rotate it before cleaning up the reference. Never paste the value into a PR.'),
      securityJob('Security regression tests',
        'Run `npm run test:security`. Use the first failing assertion to narrow the change to admin authentication, sessions or service-worker behaviour.'),
      securityJob('OWASP ZAP baseline (live site)',
        'Open the existing zap-baseline-reports artifact for the customer and admin pages. Distinguish a deployment or scanner error from a reported warning.')
    ]
  },
  'Site & Asset Audit Bot': {
    path: '.github/workflows/site-audit-bot.yml',
    checks: [
      { job: 'Asset integrity & headless PWA audit', label: 'Asset integrity & headless PWA audit',
        tip: 'Run `node .github/scripts/site-audit-bot.mjs` with Node 22 (REQUIRE_BROWSER=1 needs Playwright). Fix the first missing asset it reports: every shipped page and script must be listed in the SHELL precache in sw.js or admin/sw.js, manifest icons must exist, and catalog/media files must be present.' }
    ]
  }
};

const statuses = new Map(Object.entries({
  success: 'Passed', failure: 'Failed', skipped: 'Skipped', cancelled: 'Cancelled',
  timed_out: 'Timed out', action_required: 'Action required', startup_failure: 'Startup failure',
  stale: 'Stale', neutral: 'Neutral'
}));
const needsAttention = (state) => ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(state);
const status = (state) => statuses.get(state) ?? 'Not reported';

function collectChecks(plan, jobs, runUrl) {
  // Only the fixed labels and runbook entries above may enter a report/prompt.
  return plan.checks.map(({ job: name, step, label, tip }) => {
    const job = jobs.find((item) => item.name === name);
    const result = step ? job?.steps?.find((item) => item.name === step) : job;
    const url = result && Number.isSafeInteger(job.id) ? `${runUrl}/job/${job.id}` : null;
    const link = url && step && Number.isSafeInteger(result.number) ? `${url}#step:${result.number}:1` : url;
    return { label, tip, state: result?.conclusion, link };
  });
}

async function aiNote(failures, { apiKey, model, fetchImpl }) {
  if (!apiKey) return '_AI notes are off. The steps above do not require a key._';
  try {
    const response = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, store: false, max_completion_tokens: 300,
        messages: [
          { role: 'system', content: 'Help a maintainer triage failed checks on a Node 22 storefront and admin PWA. Given only check labels and their runbook steps, suggest what to investigate first and why, in at most three short sentences. You have not seen the code or logs. Do not claim a root cause, give attack instructions, or suggest bypassing checks. Plain text only.' },
          { role: 'user', content: JSON.stringify(failures.map(({ label, tip }) => ({ check: label, runbook: tip }))) }
        ]
      })
    });
    if (!response.ok) throw new Error('Provider unavailable');
    const note = (await response.json()).choices?.[0]?.message?.content;
    if (typeof note !== 'string' || !note.trim()) throw new Error('Empty response');
    // An indented Markdown code block keeps model text inert, including fences,
    // HTML, links and mentions. Never execute it or use it to set a check status.
    const text = note.trim().slice(0, 1600).split(/\r\n?|\n|\u2028|\u2029/).map((line) => `    ${line}`).join('\n');
    return `### AI triage (advisory)\n\n${text}`;
  } catch {
    return '_AI notes unavailable. Use the built-in steps above._';
  }
}

async function updatePr(github, repo, run, report) {
  // Use GitHub's association, not a PR number supplied by a branch or artifact.
  if (run.event !== 'pull_request' || run.pull_requests?.length !== 1) return;
  const number = run.pull_requests[0].number;
  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: number });
  if (pr.state !== 'open' || pr.head.sha !== run.head_sha || pr.head.repo?.id !== run.repository.id) return;

  const marker = `<!-- shop-app-check:${run.name} `;
  const body = `${marker}${run.run_number}/${run.run_attempt} -->\n${report}`;
  const issue = { ...repo, issue_number: number };
  for await (const { data } of github.paginate.iterator(github.rest.issues.listComments, { ...issue, per_page: 100 })) {
    const previous = data.find((c) => c.user?.login === 'github-actions[bot]' && c.body?.startsWith(marker));
    if (!previous) continue;
    const stamp = /^(\d+)\/(\d+) -->/.exec(previous.body.slice(marker.length));
    // Do not replace a newer run/attempt with an older completion for the same head.
    if (stamp && (+stamp[1] > run.run_number || (+stamp[1] === run.run_number && +stamp[2] > run.run_attempt))) return;
    if (previous.body !== body) await github.rest.issues.updateComment({ ...repo, comment_id: previous.id, body });
    return;
  }
  // A clean first run is already visible in PR checks; comment only on trouble or recovery.
  if (needsAttention(run.conclusion)) await github.rest.issues.createComment({ ...issue, body });
}

export async function reportRun({ github, context, core, apiKey = process.env.APP_CHECK_OPENAI_KEY,
  model = process.env.APP_CHECK_MODEL || 'gpt-4.1-mini', fetchImpl = fetch }) {
  const run = context.payload.workflow_run;
  if (!Object.hasOwn(plans, run.name) || plans[run.name].path !== run.path) return;
  const repo = context.repo;
  const runUrl = `${context.serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${run.id}`;
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt, {
    ...repo, run_id: run.id, attempt_number: run.run_attempt, per_page: 100
  });
  const checks = collectChecks(plans[run.name], jobs, runUrl);
  const failures = checks.filter((check) => needsAttention(check.state));
  const sameRepo = run.head_repository?.full_name === `${repo.owner}/${repo.repo}`;
  const lines = [
    `## App Check Bot · ${run.name}`, '',
    `[Run #${run.run_number}, attempt ${run.run_attempt}](${runUrl}/attempts/${run.run_attempt}) — **${status(run.conclusion)}**`, '',
    '| Check | Result |', '| --- | --- |',
    ...checks.map(({ label, state, link }) => `| ${link ? `[${label}](${link})` : label} | ${status(state)} |`)
  ];
  if (run.name === 'Security') lines.push('', 'A passing job means the check completed. Review Security → Code scanning and the scan artifacts for findings.');
  if (failures.length) {
    lines.push('', '### Next steps', '', ...failures.map(({ label, tip }) => `- **${label}:** ${tip}`));
    if (sameRepo && run.conclusion === 'failure') lines.push('', await aiNote(failures, { apiKey, model, fetchImpl }));
  } else if (needsAttention(run.conclusion)) {
    lines.push('', 'Open the linked run and inspect the first failed setup, runner or reporting step. No listed check reported a specific failure on this attempt.');
  }
  const report = lines.join('\n');
  await core.summary.addRaw(report).write();
  if (sameRepo && (needsAttention(run.conclusion) || run.conclusion === 'success')) {
    try {
      await updatePr(github, repo, run, report);
    } catch (error) {
      if (error.status !== 403 && error.status !== 404) throw error;
      core.warning('PR feedback is unavailable. The report is in this run summary.');
    }
  }
  // Main-branch (push) failures get a persistent tracking issue so they are not
  // lost in run summaries; a later success closes it as recovered.
  if (sameRepo && run.event === 'push') {
    try {
      if (needsAttention(run.conclusion)) {
        await upsertMarkerIssue(github, repo, MAIN_FAILURE_MARKER, '🤖 App Check Bot — Main branch failure', report);
      } else if (run.conclusion === 'success') {
        await closeMarkerIssue(github, repo, MAIN_FAILURE_MARKER, '✅ Main branch recovered — latest run passed. Closing this alert.',
          (existing) => existing.body?.includes(`## App Check Bot · ${run.name}`));
      }
    } catch (error) {
      if (error.status !== 403 && error.status !== 404) throw error;
      core.warning('Main-failure tracking is unavailable. The report is in this run summary.');
    }
  }
}

// --- Advanced features: health checks, weekly digest, main-branch failure tracking ---

const DIGEST_MARKER = '<!-- shop-app-check:digest -->';
const HEALTH_MARKER = '<!-- shop-app-check:health -->';
const MAIN_FAILURE_MARKER = '<!-- shop-app-check:main-failure -->';

// Ladder mirrors the rate board's feed tiers in app.js: the board only goes
// stale when EVERY rung of a feed ladder dies, so alert wording must match (a
// single dead feed is "serving", not "down"). Sites have no ladder — any
// failure means customers see a dead page. HTTP 403 or 451 is a third state:
// access was refused or declared legally unavailable from THIS runner. Both are
// disclosed as restricted, never counted as a feed outage, and never routed around.
const HEALTH_LADDERS = [
  { id: 'gold', label: 'Gold spot ladder', kind: 'feed', rungs: [
    { id: 'swissquote', label: 'Swissquote XAU/USD',
      url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD',
      validate: (json) => { const bid = json?.[0]?.spreadProfilePrices?.[0]?.bid; return typeof bid === 'number' && bid > 0; } },
    { id: 'gold-api', label: 'gold-api XAU', url: 'https://api.gold-api.com/price/XAU',
      validate: (json) => typeof json?.price === 'number' && json.price > 0 },
    { id: 'coinbase', label: 'Coinbase XAU-USD', url: 'https://api.coinbase.com/v2/prices/XAU-USD/spot',
      validate: (json) => Number(json?.data?.amount) > 0 },
    { id: 'bybit', label: 'Bybit XAUUSDT',
      url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAUUSDT',
      validate: (json) => Number(json?.result?.list?.[0]?.bid1Price) > 0 },
    { id: 'okx', label: 'OKX XAU-USDT', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAU-USDT-SWAP',
      validate: (json) => Number(json?.data?.[0]?.bidPx) > 0 },
  ] },
  { id: 'silver', label: 'Silver spot ladder', kind: 'feed', rungs: [
    { id: 'swissquote', label: 'Swissquote XAG/USD',
      url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAG/USD',
      validate: (json) => { const bid = json?.[0]?.spreadProfilePrices?.[0]?.bid; return typeof bid === 'number' && bid > 0; } },
    { id: 'gold-api', label: 'gold-api XAG', url: 'https://api.gold-api.com/price/XAG',
      validate: (json) => typeof json?.price === 'number' && json.price > 0 },
    { id: 'coinbase', label: 'Coinbase XAG-USD', url: 'https://api.coinbase.com/v2/prices/XAG-USD/spot',
      validate: (json) => Number(json?.data?.amount) > 0 },
    { id: 'bybit', label: 'Bybit XAGUSDT',
      url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAGUSDT',
      validate: (json) => Number(json?.result?.list?.[0]?.bid1Price) > 0 },
    { id: 'okx', label: 'OKX XAG-USDT', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAG-USDT-SWAP',
      validate: (json) => Number(json?.data?.[0]?.bidPx) > 0 },
  ] },
  { id: 'fx', label: 'USD/INR FX ladder', kind: 'feed', rungs: [
    { id: 'currency-converter', label: 'currency-converter.live', url: 'https://currency-converter.live/api/v1/cross?base=USD&symbols=INR',
      validate: (json) => typeof json?.data?.rates?.INR === 'number' && json.data.rates.INR > 0 },
    { id: 'fxapi', label: 'fxapi.app', url: 'https://fxapi.app/api/USD/INR.json',
      validate: (json) => typeof json?.rate === 'number' && json.rate > 0 },
    { id: 'open-er-api', label: 'open.er-api.com', url: 'https://open.er-api.com/v6/latest/USD',
      validate: (json) => typeof json?.rates?.INR === 'number' && json.rates.INR > 0 },
    { id: 'exchangerate-api', label: 'exchangerate-api', url: 'https://api.exchangerate-api.com/v4/latest/USD',
      validate: (json) => Number(json?.rates?.INR) > 0 },
    { id: 'floatrates', label: 'floatrates', url: 'https://www.floatrates.com/daily/usd.json',
      validate: (json) => Number(json?.inr?.rate) > 0 },
    { id: 'jsdelivr', label: 'jsDelivr', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
      validate: (json) => Number(json?.usd?.inr) > 0 },
    { id: 'cloudflare', label: 'Cloudflare', url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.json',
      validate: (json) => Number(json?.usd?.inr) > 0 },
    { id: 'frankfurter', label: 'frankfurter.dev', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR',
      validate: (json) => typeof json?.rates?.INR === 'number' && json.rates.INR > 0 },
  ] },
  { id: 'site-customer', label: 'Customer storefront (live)', kind: 'site', rungs: [
    { id: 'page', label: 'Customer storefront (live)', url: 'https://satyanarayanjewellery.github.io/shop/', validate: null } ] },
  { id: 'site-admin', label: 'Admin desk (live)', kind: 'site', rungs: [
    { id: 'page', label: 'Admin desk (live)', url: 'https://satyanarayanjewellery.github.io/shop/admin/', validate: null } ] },
];

const ladderLabel = (id) => HEALTH_LADDERS.find((ladder) => ladder.id === id)?.label ?? id;

function ladderSummaries(results) {
  return HEALTH_LADDERS.map((ladder) => {
    const rungs = results.filter((item) => item.ladder === ladder.id);
    const failing = rungs.filter((item) => !item.ok && !item.restricted);
    const restrictedItems = rungs.filter((item) => !item.ok && item.restricted);
    return { id: ladder.id, label: ladder.label, kind: ladder.kind, total: rungs.length,
      up: rungs.filter((item) => item.ok).length,
      // `down` counts only confirmed failures: a provider restriction is
      // disclosed, not treated as dead — customer access remains unverified.
      down: failing.length, restrictedCount: restrictedItems.length,
      failing, restrictedItems };
  });
}

// One bullet of the weekly digest's health snapshot. A rung a provider refuses
// for this runner (HTTP 403/451) is disclosed, never counted as a failure — so
// it must not paint a working ladder yellow week after week (a permanent ⚠️ is
// how real warnings get ignored). Two cases still keep the warning mark: a
// ladder where nothing answered is unverified, not healthy, and a restricted
// live page remains a customer-facing unknown.
function digestLadderLine(ladder) {
  const up = `${ladder.up}/${ladder.total}`;
  if (ladder.down === 0 && ladder.restrictedCount === 0) return `- ✅ ${ladder.label} — ${up}`;
  if (ladder.down === 0) {
    return ladder.up === 0
      ? `- ⚠️ ${ladder.label} — unverifiable from this runner (${ladder.restrictedCount}/${ladder.total} restricted)`
      : `- ✅ ${ladder.label} — ${up} up · ${ladder.restrictedCount} restricted from this runner (not a failure)`;
  }
  return `- ❌ ${ladder.label} — ${up} up${ladder.kind === 'feed' && ladder.down === ladder.total ? ' (board would go stale)' : ''}`;
}

// Probe one ladder rung. Each check is isolated: one dead feed must never mask
// the others, and no check may throw. Feeds reject redirects so a dead endpoint
// that 30x's to a marketing page still fails; sites follow redirects like a
// browser does. With debug, extra diagnostics (status code, body sample, raw
// error) ride along for the debug fetcher — detail strings stay identical.
// HTTP 403 and 451 are different in kind from a feed outage: 403 means the
// provider refused THIS vantage point (region/policy), while 451 explicitly
// reports legal unavailability. Both are flagged `restricted`, disclosed as
// evidence, never counted as outages, and never routed around.
const isRestrictedStatus = (status) => status === 403 || status === 451;

const restrictionDetail = (status) => status === 451
  ? 'HTTP 451 · unavailable for legal reasons'
  : `HTTP ${status}`;
async function probeRung(rung, { fetchImpl = fetch, timeoutMs = 10000, debug = false } = {}) {
  const started = Date.now();
  try {
    const res = await fetchImpl(rung.url, {
      method: 'GET',
      redirect: rung.validate ? 'error' : 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
    const ms = Date.now() - started;
    const status = res.status ?? 200; // a real Response always has status; test doubles may omit it
    if (!res.ok) {
      if (!isRestrictedStatus(status)) return { ok: false, detail: `HTTP ${status}`, ms, status, restricted: false };
      // Keep the provider's own words (bounded) so the report can show WHY the
      // runner was refused or the resource is legally unavailable. Test doubles may omit text().
      let sample;
      if (typeof res.text === 'function') {
        const body = await res.text().catch(() => null);
        if (body) { try { sample = safeSample(JSON.parse(body)); } catch { sample = safeSample(body); } }
      }
      return { ok: false, detail: restrictionDetail(status), ms, status, restricted: true, sample };
    }
    if (rung.validate) {
      const json = await res.json().catch(() => null);
      if (!rung.validate(json)) {
        return { ok: false, detail: 'Unexpected response shape', ms, status, restricted: false,
          sample: debug ? safeSample(json) : undefined };
      }
      return { ok: true, detail: `${ms} ms`, ms, status, restricted: false,
        sample: debug ? safeSample(json) : undefined };
    }
    return { ok: true, detail: `${ms} ms`, ms, status, restricted: false };
  } catch (error) {
    return { ok: false, detail: 'Unreachable / timeout', ms: Date.now() - started, restricted: false,
      error: `${error?.name ?? 'Error'}: ${String(error?.message ?? error).slice(0, 160)}` };
  }
}

// One line of response body for the debug report — bounded and backtick-safe.
const safeSample = (value) => JSON.stringify(value)?.slice(0, 160).replace(/`/g, "'");

// Debug fetcher: manual, verbose probe of every rung for diagnosing a feed
// (which URL, what status, how fast, what body, what error). Run summary only —
// never opens or closes issues, and no flap recheck: you asked for the raw truth.
export async function runDebug({ core, fetchImpl = fetch }) {
  const started = Date.now();
  const results = await Promise.all(HEALTH_LADDERS.flatMap((ladder) => ladder.rungs.map(async (rung) => {
    const probe = await probeRung(rung, { fetchImpl, debug: true });
    return { ladder: ladder.id, label: rung.label, url: rung.url, ...probe };
  })));
  const lines = [
    '## App Check Bot · Debug fetch', '',
    `Probed ${results.length} rungs in parallel in ${Date.now() - started} ms. Debug mode never opens or closes issues.`, ''
  ];
  for (const ladder of HEALTH_LADDERS) {
    lines.push(`### ${ladder.label}`, '');
    for (const rung of results.filter((item) => item.ladder === ladder.id)) {
      const facts = [
        rung.status ? `HTTP ${rung.status}` : null,
        `${rung.ms} ms`,
        rung.error ?? null,
        rung.sample ? `body: \`${rung.sample}\`` : null
      ].filter(Boolean);
      lines.push(`- ${rung.ok ? '✅' : '❌'} ${rung.label} — ${facts.join(' · ')} — \`${rung.url}\``);
    }
    lines.push('');
  }
  await core.summary.addRaw(lines.join('\n')).write();
}

// Probe every rung of every ladder in parallel (10 s cap each).
// Flap protection: with confirm, any failing rung is re-probed once after a
// short delay so one transient failure (a dropped packet, a cold CDN edge)
// never opens an issue on its own. A rung that recovers reports ok with a
// "· recovered on recheck" note; confirm:false skips the delay entirely.
export async function checkHealth({ fetchImpl = fetch, confirm = true, recheckDelayMs = 30000 } = {}) {
  const first = await Promise.all(HEALTH_LADDERS.flatMap((ladder) => ladder.rungs.map(async (rung) => {
    const probe = await probeRung(rung, { fetchImpl });
    return { id: `${ladder.id}/${rung.id}`, label: rung.label, ladder: ladder.id, ...probe };
  })));
  if (!confirm || first.every((item) => item.ok)) return first;
  await new Promise((resolve) => setTimeout(resolve, recheckDelayMs));
  const recheck = new Map(await Promise.all(first.filter((item) => !item.ok).map(async (item) => {
    const rung = HEALTH_LADDERS.find((ladder) => ladder.id === item.ladder)
      ?.rungs.find((rung) => `${item.ladder}/${rung.id}` === item.id);
    const probe = await probeRung(rung, { fetchImpl });
    // The recheck is the final observation: it decides both the detail string
    // and whether the rung is a confirmed failure or a runner restriction.
    return [item.id, probe.ok
      ? { ...item, ok: true, restricted: false, status: probe.status, detail: `${probe.detail} · recovered on recheck` }
      : { ...item, restricted: probe.restricted, status: probe.status, detail: `${probe.detail} · still failing on recheck` }];
  })));
  return first.map((item) => recheck.get(item.id) ?? item);
}

async function findMarkerIssue(github, repo, marker) {
  for await (const { data } of github.paginate.iterator(github.rest.issues.listForRepo, { ...repo, state: 'open', per_page: 100 })) {
    const found = data.find((item) => !item.pull_request && item.user?.login === 'github-actions[bot]' && item.body?.startsWith(marker));
    if (found) return found;
  }
  return null;
}

async function upsertMarkerIssue(github, repo, marker, title, body) {
  const existing = await findMarkerIssue(github, repo, marker);
  const full = `${marker}\n${body}`;
  if (existing) {
    if (existing.body !== full) await github.rest.issues.update({ ...repo, issue_number: existing.number, body: full });
    return existing;
  }
  const { data } = await github.rest.issues.create({ ...repo, title, body: full });
  return data;
}

async function closeMarkerIssue(github, repo, marker, note, matches = () => true) {
  const existing = await findMarkerIssue(github, repo, marker);
  if (!existing) return null;
  // A success must only close alerts this same workflow owns: Security runs on
  // push too, so its green run must not close a still-failing CI alert.
  if (!matches(existing)) return null;
  await github.rest.issues.createComment({ ...repo, issue_number: existing.number, body: note });
  await github.rest.issues.update({ ...repo, issue_number: existing.number, state: 'closed' });
  return existing;
}

export async function runHealth({ github, context, core, fetchImpl = fetch, recheckDelayMs = 30000 }) {
  const repo = context.repo;
  const results = await checkHealth({ fetchImpl, confirm: true, recheckDelayMs });
  // Confirmed failures vs rungs restricted for this runner (HTTP 403/451).
  // Only confirmed failures open the alert; restrictions are always disclosed.
  const degraded = results.filter((item) => !item.ok && !item.restricted);
  const restrictedItems = results.filter((item) => !item.ok && item.restricted);
  const ladders = ladderSummaries(results);
  const passing = results.length - degraded.length - restrictedItems.length;
  const restrictedNote = restrictedItems.length
    ? ` · ${restrictedItems.length} restricted from this runner` : '';
  const lines = [
    '## App Check Bot · Health Check', '',
    degraded.length
      ? `**Degraded:** ${degraded.length}/${results.length - restrictedItems.length} checks failing${restrictedNote}`
      : restrictedItems.length
        ? `**Healthy:** ${passing}/${passing} checks passing${restrictedNote}`
        : `**Healthy:** ${results.length}/${results.length} checks passing`, '',
    'Server-side snapshot from the GitHub Actions runner, not a browser/CORS or quote-freshness test. FX fallbacks may be daily reference rates.', '',
    '| Ladder | Status | Detail |', '| --- | --- | --- |',
    ...ladders.map((ladder) => {
      const detail = [
        ...ladder.failing.map((item) => `${item.label}: ${item.detail}`),
        ...ladder.restrictedItems.map((item) => `${item.label}: ${item.detail} · restricted from this runner`)
      ].join('; ');
      if (ladder.down === 0 && ladder.restrictedCount === 0) {
        return `| ${ladder.label} | ✅ Healthy (${ladder.total}/${ladder.total}) | |`;
      }
      if (ladder.kind === 'site') {
        return ladder.down > 0
          ? `| ${ladder.label} | ❌ Down | ${detail} |`
          : `| ${ladder.label} | ⚠️ Restricted from this runner | ${detail} |`;
      }
      if (ladder.up === 0 && ladder.down === 0) {
        return `| ${ladder.label} | ⚠️ Unverifiable from this runner (${ladder.restrictedCount}/${ladder.total} restricted) | ${detail} |`;
      }
      // Mirror digestLadderLine: a feed ladder whose only non-up rungs are
      // runner restrictions (e.g. Bybit geo-blocking US runners) is serving —
      // painting it ⚠️ every hour contradicts the "Healthy" headline above
      // and trains readers to ignore real warnings. A genuine partial outage
      // (down > 0) still reads ⚠️ Serving below.
      if (ladder.down === 0 && ladder.up > 0) {
        return `| ${ladder.label} | ✅ Serving (${ladder.up}/${ladder.total} rungs up · ${ladder.restrictedCount} restricted from this runner) | ${detail} |`;
      }
      if (ladder.up > 0) return `| ${ladder.label} | ⚠️ Serving (${ladder.up}/${ladder.total} rungs up) | ${detail} |`;
      return ladder.restrictedCount === 0
        ? `| ${ladder.label} | ❌ Down (0/${ladder.total}) | board would show stale/cached rates |`
        : `| ${ladder.label} | ❌ Down (0/${ladder.total} · ${ladder.restrictedCount} restricted from runner) | ${detail} |`;
    })
  ];
  // A rung that failed once and passed on the in-run recheck is visible but
  // must not read as an outage — it is why flap protection exists.
  const recovered = results.filter((item) => item.ok && item.detail.includes('recovered on recheck'));
  if (recovered.length) {
    lines.push('', '### Transient — recovered on recheck', '',
      ...recovered.map((item) => `- ${ladderLabel(item.ladder)} · ${item.label} — ${item.detail}`));
  }
  if (degraded.length) {
    // Severity must match reality: a fully-dead feed ladder means stale board
    // rates, a partially-dead one means other rungs still serve (the board the
    // customer sees keeps updating) — say so instead of crying wolf.
    const deadFeeds = ladders.filter((ladder) => ladder.kind === 'feed' && ladder.down === ladder.total);
    const partial = ladders.filter((ladder) => ladder.down > 0 && ladder.up > 0);
    const deadSites = ladders.filter((ladder) => ladder.kind === 'site' && ladder.down === ladder.total);
    lines.push('', '### Failing checks', '',
      ...degraded.map((item) => `- ${ladderLabel(item.ladder)} · ${item.label} — ${item.detail}`),
      '', '### Action', '');
    if (deadFeeds.length) lines.push(`- 🔴 ${deadFeeds.map((ladder) => ladder.label).join(', ')} is fully down — the board will show stale/cached rates until a rung recovers.`);
    if (partial.length) lines.push(`- ⚠️ Partial outage in ${partial.map((ladder) => ladder.label).join(', ')} — other rungs responded to the runner; fallback pricing may be available, but browser access and quote freshness still need verification.`);
    if (deadSites.length) lines.push(`- ❌ ${deadSites.map((ladder) => ladder.label).join(', ')} is unreachable — customers cannot load the live page.`);
  }
  // A provider restriction (403) or legal-unavailability response (451) is
  // disclosed with the provider's own words, but never opens an outage alert:
  // this runner cannot establish whether customers see the same restriction.
  if (restrictedItems.length) {
    lines.push('', '### Restricted from this runner — disclosed, not counted as outages', '',
      ...restrictedItems.map((item) => `- ${ladderLabel(item.ladder)} · ${item.label} — ${item.detail}${item.sample ? ` · ${item.sample}` : ''}`),
      '',
      '- HTTP 403 means this runner was denied access; HTTP 451 means the provider reports legal unavailability. Either result is specific to this probe and does not prove the same customer impact. Check customer access through an authorized route; do not bypass provider restrictions.');
  }
  const report = lines.join('\n');
  await core.summary.addRaw(report).write();
  try {
    if (degraded.length) {
      await upsertMarkerIssue(github, repo, HEALTH_MARKER, '🤖 App Check Bot — Health Alert', report);
    } else {
      await closeMarkerIssue(github, repo, HEALTH_MARKER, restrictedItems.length
        ? `✅ Health recovered — no failing checks. ${restrictedItems.length} rung(s) remain restricted from this runner (provider policy, disclosed in every report). Closing this alert.`
        : '✅ Health recovered — all checks passing. Closing this alert.');
    }
  } catch (error) {
    if (error.status !== 403 && error.status !== 404) throw error;
    core.warning('Health issue sync is unavailable. The report is in this run summary.');
  }
}

export async function runDigest({ github, context, core, fetchImpl = fetch }) {
  const repo = context.repo;
  const now = new Date();
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const weekAgo = cutoff.slice(0, 10);
  const stats = {};
  for (const workflow of ['ci.yml', 'security.yml', 'site-audit-bot.yml']) {
    const runs = await github.paginate(github.rest.actions.listWorkflowRuns, { ...repo, workflow_id: workflow, created: `>=${cutoff}`, per_page: 100 });
    const recent = runs.filter((item) => item.created_at >= cutoff && item.created_at <= now.toISOString());
    const passed = recent.filter((item) => item.conclusion === 'success').length;
    const failed = recent.filter((item) => needsAttention(item.conclusion));
    // Only main is live. A fork's PR branch can be called main too, so check the event as well.
    const failedOnMain = failed.filter((item) => item.event !== 'pull_request' && item.head_branch === 'main').length;
    stats[workflow] = {
      total: recent.length, passed, failedOnMain, failedOnPrs: failed.length - failedOnMain,
      other: recent.length - passed - failed.length
    };
  }
  let version = 'unknown';
  try {
    const { data } = await github.rest.repos.getContent({ ...repo, path: 'package.json' });
    version = `v${JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')).version}`;
  } catch { /* keep unknown; the digest is still useful without it */ }
  const prs = await github.paginate(github.rest.pulls.list, { ...repo, state: 'open', per_page: 100 });
  // PR titles are untrusted input: list number + age only, never the title.
  const ageDays = (pr) => Math.floor((now - new Date(pr.created_at)) / 86400000);
  const stale = prs.filter((pr) => ageDays(pr) > 7);
  // confirm:false — the weekly digest reports the snapshot as-is; the 30 s
  // recheck delay belongs to the on-demand health run only.
  const health = await checkHealth({ fetchImpl, confirm: false });
  const healthDown = health.filter((item) => !item.ok && !item.restricted);
  const healthRestricted = health.filter((item) => !item.ok && item.restricted);
  const healthLadders = ladderSummaries(health);
  const statsRow = (label, { total, passed, failedOnMain, failedOnPrs, other }) =>
    `| ${label} | ${total} | ${passed} | ${failedOnMain} | ${failedOnPrs} | ${other} |`;
  const lines = [
    '## App Check Bot · Weekly Digest', '',
    `Week of ${weekAgo} → ${now.toISOString().slice(0, 10)} · Version ${version}`, '',
    '### CI, Security & site audit (last 7 days)', '',
    '| Workflow | Runs | Passed | Failed on main | Failed on PRs | Other |', '| --- | --- | --- | --- | --- | --- |',
    statsRow('CI', stats['ci.yml']),
    statsRow('Security', stats['security.yml']),
    statsRow('Site audit', stats['site-audit-bot.yml']), '',
    'Only failures on `main` concern the live site; pull requests are checked before they merge. Other = cancelled, skipped or still running.', '',
    '### Open pull requests', '',
    prs.length ? prs.map((pr) => `- #${pr.number} (${ageDays(pr)}d old)`).join('\n') : 'None open.', '',
    stale.length ? `⚠️ Stale (>7 days): ${stale.map((pr) => `#${pr.number}`).join(', ')}` : 'No stale PRs.', '',
    '### Health snapshot', '',
    healthDown.length ? `❌ Degraded: ${healthDown.length} of ${health.length} checks failing${healthRestricted.length
      ? ` · ${healthRestricted.length} restricted from this runner` : ''}`
      : healthRestricted.length ? `✅ No failing checks · ${healthRestricted.length} of ${health.length} restricted from this runner`
        : '✅ All price feeds and live pages healthy.', '',
    ...healthLadders.map(digestLadderLine),
    ...(healthDown.length ? ['', ...healthDown.map((item) => `- ❌ ${item.label} — ${item.detail}`)] : []),
    ...(healthRestricted.length ? ['', 'Restricted from this runner (not counted as failures):', '',
      ...healthRestricted.map((item) => `- ${ladderLabel(item.ladder)} · ${item.label} — ${item.detail}`)] : [])
  ];
  const report = lines.join('\n');
  await core.summary.addRaw(report).write();
  try {
    await upsertMarkerIssue(github, repo, DIGEST_MARKER, '🤖 App Check Bot — Weekly Digest', report);
  } catch (error) {
    if (error.status !== 403 && error.status !== 404) throw error;
    core.warning('Digest issue sync is unavailable. The report is in this run summary.');
  }
}
