// Features 2 / 4 / 5 from docs/FEATURE-IDEAS.md (owner decision 30 Dec 2026:
// build 2, 4, 5 — not the EMI estimator #3, which was removed again):
//   2. Price-on-a-date + monthly-buying simulator (History tool)
//   4. Daily closing-rate archive bot (.github/scripts + workflow + History UI)
//   5. Wedding budget planner (device-local, Tools tab)
// Pure helpers are sliced out of app.js and run in a VM, like the calculator
// tests in app-improvements.test.mjs; the archive bot is imported directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const appUrl = new URL('../app.js', import.meta.url);
const pageUrl = new URL('../index.html', import.meta.url);
const swUrl = new URL('../sw.js', import.meta.url);
const workflowUrl = new URL('../.github/workflows/daily-rate-archive.yml', import.meta.url);
const archiveUrl = new URL('../data/rate-archive.json', import.meta.url);
const statutoryUrl = new URL('../catalog/statutory-rates.json', import.meta.url);

async function loadJs() { return readFile(appUrl, 'utf8'); }
async function loadPage() { return readFile(pageUrl, 'utf8'); }

const SAMPLE_SERIES = [
  { year: '2020', gold24: 48651, silver999: 63435 },
  { year: '2024', gold24: 60000, silver999: 100000 },
  { year: '2025', gold24: 120000, silver999: 200000 }
];

async function loadHistoryApi() {
  const js = await loadJs();
  const start = js.indexOf('function fullHistoricalSeries(');
  const end = js.indexOf('const CHART_JS_SRC', start);
  assert.ok(start >= 0 && end > start, 'price-history helpers must exist as one block');
  const sandbox = {
    state: { prices: null },
    HISTORICAL_ANNUAL_RATES: SAMPLE_SERIES,
    fmtINR: (n, d = 0) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }),
    showToast: () => {}
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${js.slice(start, end)}\nglobalThis.__hist = { fullHistoricalSeries, annualRateForYear, priceOnDate, simulateMonthlyBuy };`,
    sandbox
  );
  return sandbox.__hist;
}

test('price-on-date resolves to the nearest annual INR rate', async () => {
  const api = await loadHistoryApi();
  const gold = api.priceOnDate('2024-06-14', 'gold', SAMPLE_SERIES);
  assert.equal(gold.year, 2024);
  assert.equal(gold.unitRate, 60000);
  assert.equal(gold.perGram, 6000);
  assert.equal(gold.unitLabel, '10 g');

  const silver = api.priceOnDate('2024-01-01', 'silver', SAMPLE_SERIES);
  assert.equal(silver.perGram, 100);
  assert.equal(silver.unitLabel, 'kg');

  // Dates outside the series clamp to the nearest year instead of inventing a rate.
  assert.equal(api.priceOnDate('1999-01-01', 'gold', SAMPLE_SERIES).year, 2020);
  assert.equal(api.priceOnDate('not-a-date', 'gold', SAMPLE_SERIES), null);
  assert.equal(api.priceOnDate('2024-01-01', 'gold', []), null);
});

test('monthly-buying simulator accumulates grams at each year rate', async () => {
  const api = await loadHistoryApi();
  const sim = api.simulateMonthlyBuy({
    monthly: 6000,
    startISO: '2024-01-15',
    metal: 'gold',
    series: SAMPLE_SERIES,
    endDate: '2025-06-01'
  });
  // 2024: ₹6,000 at ₹6,000/g = 1 g × 12. 2025: ₹6,000 at ₹12,000/g = 0.5 g × 6.
  assert.equal(sim.months, 18);
  assert.equal(sim.invested, 108000);
  assert.equal(sim.grams, 15);
  assert.equal(sim.value, 180000);
  assert.equal(sim.gain, 72000);
  assert.equal(api.simulateMonthlyBuy({ monthly: 0, startISO: '2024-01-01', series: SAMPLE_SERIES }), null);
  assert.equal(api.simulateMonthlyBuy({ monthly: 5000, startISO: '', series: SAMPLE_SERIES }), null);
});

test('history and wedding tools are wired as real tabs with panels', async () => {
  const page = await loadPage();
  const js = await loadJs();
  for (const key of ['history', 'wedding']) {
    assert.ok(page.includes(`data-tool-tab="${key}"`), `${key} tab exists`);
    assert.ok(page.includes(`id="tool-tab-${key}"`), `${key} tab button id`);
    assert.ok(page.includes(`id="panel-${key}"`), `${key} panel exists`);
    assert.ok(page.includes(`data-goto-tool="${key}"`), `${key} goto tile exists`);
    assert.ok(js.includes(`'${key}'`), `switchToolTab knows ${key}`);
  }
  assert.match(js, /const tabs = \['calculator', 'old-gold', 'old-silver', 'history', 'wedding', 'mintu', 'visit', 'share'\]/);
  assert.ok(js.includes('computeHistoryTool();'), 'updateAllTools refreshes the history tool');
  assert.ok(js.includes('computeWeddingPlan();'), 'updateAllTools refreshes the wedding totals');
  assert.ok(page.includes('not financial advice'), 'simulator must carry its disclaimer');
  assert.ok(page.includes('yearly-rate illustration'), 'price-on-date must label the annual-rate basis');
});

test('EMI estimator stays removed (owner chose features 2, 4, 5)', async () => {
  const page = await loadPage();
  const js = await loadJs();
  assert.ok(!page.includes('calc-emi-months'), 'no EMI tenure control in the calculator');
  assert.ok(!page.includes('quote-emi-monthly'), 'no EMI result rows in the quote card');
  assert.ok(!js.includes('emiEstimate'), 'no EMI helper in the customer app');
  assert.ok(!js.includes('emiLine'), 'no EMI line on catalogue cards');
});

test('archive bot prices the Cuttack board exactly like the desk formula', async () => {
  const bot = await import('../.github/scripts/daily-rate-archive.mjs');
  const policy = JSON.parse(await readFile(statutoryUrl, 'utf8'));
  // Spot ₹ inputs × the published statutory file (15% duty, +1.863% gold spread,
  // +13% silver spread, 3% GST at the time of writing): if the policy file is
  // re-verified with new spreads, recompute these pins with the bot itself.
  const board = bot.computeBoardRates({ spotGold: 4100, spotSilver: 48, usdInr: 85, policy });
  assert.equal(board.gold999Per10gInclGst, 135190);
  assert.equal(board.gold916Per10gInclGst, 123924);
  assert.equal(board.silver999PerKgInclGst, 175576);
  assert.equal(board.statutory.goldDutyPct, policy.gold.importDutyPct);
  assert.equal(board.statutory.silverSpreadPct, policy.silver.retailPremiumPct);
});

test('archive bot validates prints against the desk bands and stamps IST dates', async () => {
  const bot = await import('../.github/scripts/daily-rate-archive.mjs');
  const policy = JSON.parse(await readFile(statutoryUrl, 'utf8'));
  assert.equal(bot.validateSnapshot({ spotGold: 4100, spotSilver: 48, usdInr: 85 }).ok, true);
  assert.equal(bot.validateSnapshot({ spotGold: 10, spotSilver: 48, usdInr: 85 }).ok, false);
  assert.equal(bot.validateSnapshot({ spotGold: 4100, spotSilver: 48, usdInr: 200 }).ok, false);
  assert.throws(
    () => bot.buildArchiveEntry({ spotGold: 10, spotSilver: 48, usdInr: 85, policy }),
    /Snapshot validation failed/
  );
  const entry = bot.buildArchiveEntry({
    spotGold: 4100, spotSilver: 48, usdInr: 85, policy,
    capturedAt: new Date('2026-12-30T13:00:00Z') // 18:30 IST
  });
  assert.equal(entry.date, '2026-12-30');
  assert.equal(entry.gold916Per10gInclGst, 123924);
  assert.match(entry.source, /statutory-rates\.json/);
});

test('archive upsert replaces a same-day entry and keeps dates sorted', async () => {
  const bot = await import('../.github/scripts/daily-rate-archive.mjs');
  const mk = (date, gold) => ({ date, capturedAt: `${date}T13:00:00.000Z`, gold916Per10gInclGst: gold });
  let archive = bot.upsertArchiveEntry({ entries: [] }, mk('2026-12-30', 100));
  archive = bot.upsertArchiveEntry(archive, mk('2026-12-29', 90));
  archive = bot.upsertArchiveEntry(archive, mk('2026-12-30', 110));
  assert.deepEqual(archive.entries.map((e) => e.date), ['2026-12-29', '2026-12-30']);
  assert.equal(archive.entries[1].gold916Per10gInclGst, 110);
  assert.equal(archive.updated, '2026-12-30T13:00:00.000Z');
  assert.throws(() => bot.upsertArchiveEntry(archive, { date: '30/12/2026' }), /YYYY-MM-DD/);
});

test('daily archive workflow is scheduled, pinned, and commits only the archive', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  assert.match(workflow, /cron: '0 13 \* \* \*'/, '18:30 IST daily snapshot');
  assert.ok(workflow.includes('workflow_dispatch'), 'manual runs stay possible');
  assert.ok(workflow.includes('node .github/scripts/daily-rate-archive.mjs'), 'bot entry point');
  assert.ok(workflow.includes('git add data/rate-archive.json'), 'only the archive is committed');
  assert.match(workflow, /contents: write/, 'the job may push the archive commit');
  const uses = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 2, 'checkout + setup-node present');
  for (const ref of uses) assert.match(ref, /@[0-9a-f]{40}$/, `action ${ref} must be SHA-pinned`);
});

test('rate archive file and History UI are wired network-first', async () => {
  const archive = JSON.parse(await readFile(archiveUrl, 'utf8'));
  assert.ok(Array.isArray(archive.entries), 'archive stores an entries array');
  for (const item of archive.entries) {
    assert.match(item.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isFinite(Number(item.gold916Per10gInclGst)), 'gold 916 archived');
    assert.ok(Number.isFinite(Number(item.silver999PerKgInclGst)), 'silver 999 archived');
  }
  const page = await loadPage();
  const js = await loadJs();
  const sw = await readFile(swUrl, 'utf8');
  assert.ok(page.includes('id="hist-archive-list"'), 'archive list mounts in the History tab');
  assert.ok(js.includes("fetch('data/rate-archive.json'"), 'History tab fetches the archive');
  assert.ok(js.includes('function loadRateArchive()'), 'archive loader exists');
  assert.ok(sw.includes("'/data/rate-archive.json'") || sw.includes('"/data/rate-archive.json"') || sw.includes('/data/rate-archive.json'), 'service worker keeps the archive network-first');
});

test('wedding planner persists on-device and shares a WhatsApp checklist', async () => {
  const page = await loadPage();
  const js = await loadJs();
  for (const id of ['wed-name', 'wed-date', 'wed-budget', 'wed-items', 'wed-total', 'wed-budget-left', 'wed-countdown', 'wed-progress', 'btn-wed-add-manual', 'btn-wed-add-saved', 'btn-share-wedding', 'btn-clear-wedding']) {
    assert.ok(page.includes(`id="${id}"`), `wedding markup: ${id}`);
  }
  assert.ok(js.includes("const WEDDING_PLAN_KEY = 'satyanarayan_wedding_plan_v1';"), 'plan storage key');
  assert.ok(js.includes('function shareWeddingPlan()'), 'share builder exists');
  assert.ok(js.includes('function addSavedToWeddingPlan()'), 'saved pieces can join the plan');
  assert.ok(js.includes('initWeddingPlanner();'), 'planner initialises with the tools');
  assert.ok(page.includes('Your plan stays on this device'), 'privacy note must ship with the planner');
});
