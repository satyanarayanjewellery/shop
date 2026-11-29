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
        'Fetch the base branch and run `node scripts/bump-version.mjs --check-updated origin/main` (substitute the actual base). Follow the reported version or cache mismatch; do not bump twice.'),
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
}
