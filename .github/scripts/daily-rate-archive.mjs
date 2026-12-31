// Daily Rate Archive bot — one evening snapshot of the Cuttack board per day.
//
// Runs on a GitHub Actions schedule (see .github/workflows/daily-rate-archive.yml):
// fetches USD spot mids for gold/silver plus USD/INR, prices the board with the
// SAME formula and policy file as the customer app (`catalog/statutory-rates.json`
// — duty, Cuttack retail spread, GST), validates the prints against the desk's own
// sanity bands, and upserts one entry per IST date into `data/rate-archive.json`.
// The workflow commits that file; this script never writes anything else and
// refuses to write (exit 1) when a feed or the policy file fails validation, so a
// bad print can never become "the archived rate".
//
// The History tab reads the archive at runtime (network-first, see sw.js), so the
// file is deliberately NOT service-worker precached: it grows daily and a precached
// copy would go stale between app releases.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TROY_OZ_TO_GRAMS = 31.1034768; // same constant as app.js
// Same sanity bands the live desk accepts (SPOT_BANDS / USD_INR_MIN/MAX in app.js).
export const SPOT_BANDS = { gold: { min: 200, max: 30000 }, silver: { min: 2, max: 1000 } };
export const USD_INR_BAND = { min: 60, max: 120 };
export const ARCHIVE_NOTE =
  'Evening snapshot (18:30 IST) of the Cuttack retail board, computed from USD spot mids and USD/INR with the statutory duty/GST/spread in catalog/statutory-rates.json. Indicative rates incl. GST, excludes making charges — not firm quotes.';
export const ARCHIVE_SOURCE =
  'Swissquote BBO spot mid (OKX swap mid fallback); USD/INR open.er-api (exchangerate-api fallback); catalog/statutory-rates.json';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ARCHIVE_PATH = join(ROOT, 'data', 'rate-archive.json');
export const STATUTORY_PATH = join(ROOT, 'catalog', 'statutory-rates.json');

export function istDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
}

function policyForMetal(policy, metal) {
  const raw = policy && typeof policy === 'object' ? policy[metal] : null;
  if (!raw || typeof raw !== 'object') throw new Error(`statutory-rates.json: missing "${metal}" policy`);
  const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const resolved = {
    importDutyPct: num(raw.importDutyPct, 15),
    gstPct: num(raw.gstPct, 3),
    retailPremiumPct: num(raw.retailPremiumPct, metal === 'silver' ? 1.55 : 1.6)
  };
  // Same acceptance ranges the apps enforce at runtime (sanitizeStatutoryPayload).
  if (resolved.importDutyPct < 0 || resolved.importDutyPct > 50) throw new Error(`statutory-rates.json: ${metal} duty out of range`);
  if (resolved.gstPct < 0 || resolved.gstPct > 28) throw new Error(`statutory-rates.json: ${metal} GST out of range`);
  if (resolved.retailPremiumPct < -10 || resolved.retailPremiumPct > 25) throw new Error(`statutory-rates.json: ${metal} spread out of range`);
  return resolved;
}

export function validateSnapshot(input) {
  const { spotGold, spotSilver, usdInr } = input || {};
  const reasons = [];
  const gold = Number(spotGold);
  const silver = Number(spotSilver);
  const fx = Number(usdInr);
  if (!Number.isFinite(gold) || gold < SPOT_BANDS.gold.min || gold > SPOT_BANDS.gold.max) reasons.push(`gold spot ${spotGold} outside band`);
  if (!Number.isFinite(silver) || silver < SPOT_BANDS.silver.min || silver > SPOT_BANDS.silver.max) reasons.push(`silver spot ${spotSilver} outside band`);
  if (!Number.isFinite(fx) || fx < USD_INR_BAND.min || fx > USD_INR_BAND.max) reasons.push(`USD/INR ${usdInr} outside band`);
  return { ok: reasons.length === 0, reasons };
}

// Mirrors computeCityPrices() in app.js for the Cuttack board (city factor 1):
// landed ₹/g = spot × USD/INR ÷ troy-oz grams × (1 + duty), then the retail
// spread, then GST. Gold 916 is 22/24 of the 999 figure.
export function computeBoardRates(input) {
  const { spotGold, spotSilver, usdInr, policy, cityFactor = 1 } = input || {};
  const goldPolicy = policyForMetal(policy, 'gold');
  const silverPolicy = policyForMetal(policy, 'silver');
  const goldPerGramLanded = (Number(spotGold) * Number(usdInr) / TROY_OZ_TO_GRAMS) * (1 + goldPolicy.importDutyPct / 100);
  const gold999InclGst = goldPerGramLanded * 10 * (1 + goldPolicy.retailPremiumPct / 100) * cityFactor * (1 + goldPolicy.gstPct / 100);
  const silverPerGramLanded = (Number(spotSilver) * Number(usdInr) / TROY_OZ_TO_GRAMS) * (1 + silverPolicy.importDutyPct / 100);
  const silver999InclGst = silverPerGramLanded * 1000 * (1 + silverPolicy.retailPremiumPct / 100) * cityFactor * (1 + silverPolicy.gstPct / 100);
  return {
    gold999Per10gInclGst: Math.round(gold999InclGst),
    gold916Per10gInclGst: Math.round(gold999InclGst * (22 / 24)),
    silver999PerKgInclGst: Math.round(silver999InclGst),
    statutory: {
      goldDutyPct: goldPolicy.importDutyPct,
      goldSpreadPct: goldPolicy.retailPremiumPct,
      silverDutyPct: silverPolicy.importDutyPct,
      silverSpreadPct: silverPolicy.retailPremiumPct,
      gstPct: goldPolicy.gstPct
    }
  };
}

const round2 = (n) => Math.round(Number(n) * 100) / 100;

export function buildArchiveEntry(input) {
  const { spotGold, spotSilver, usdInr, policy, capturedAt = new Date(), cityFactor = 1 } = input || {};
  const verdict = validateSnapshot({ spotGold, spotSilver, usdInr });
  if (!verdict.ok) throw new Error(`Snapshot validation failed: ${verdict.reasons.join('; ')}`);
  const board = computeBoardRates({ spotGold, spotSilver, usdInr, policy, cityFactor });
  const when = capturedAt instanceof Date ? capturedAt : new Date(capturedAt);
  return {
    date: istDateKey(when),
    capturedAt: when.toISOString(),
    spotGoldUsd: round2(spotGold),
    spotSilverUsd: round2(spotSilver),
    usdInr: Math.round(Number(usdInr) * 10000) / 10000,
    gold999Per10gInclGst: board.gold999Per10gInclGst,
    gold916Per10gInclGst: board.gold916Per10gInclGst,
    silver999PerKgInclGst: board.silver999PerKgInclGst,
    statutory: board.statutory,
    source: ARCHIVE_SOURCE
  };
}

export function upsertArchiveEntry(archive, entry) {
  if (!entry || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date || '')) {
    throw new Error('Archive entry needs a YYYY-MM-DD date');
  }
  const existing = archive && Array.isArray(archive.entries) ? archive.entries : [];
  const byDate = new Map();
  existing.forEach((item) => {
    if (item && /^\d{4}-\d{2}-\d{2}$/.test(item.date || '') && !byDate.has(item.date)) byDate.set(item.date, item);
  });
  byDate.set(entry.date, entry); // same-day re-runs replace, never duplicate
  const entries = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    updated: entry.capturedAt || null,
    note: archive && typeof archive.note === 'string' && archive.note ? archive.note : ARCHIVE_NOTE,
    entries
  };
}

// Same mid parsers as the customer desk (app.js), so the archive prices the
// instruments the board itself follows.
export function parseSwissquoteMid(json) {
  if (!Array.isArray(json)) return NaN;
  for (const item of json) {
    const list = item && item.spreadProfilePrices;
    if (Array.isArray(list)) {
      for (const row of list) {
        const bid = Number(row && row.bid);
        const ask = Number(row && row.ask);
        if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) return (bid + ask) / 2;
      }
    }
  }
  return NaN;
}

export function parseOkxMid(json) {
  const row = json && json.data && json.data[0];
  return row ? (Number(row.bidPx) + Number(row.askPx)) / 2 : NaN;
}

async function fetchJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: { 'user-agent': 'SJ-Daily-Rate-Archive/1.0', accept: 'application/json' }
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function fetchSpotUsd(symbol) {
  const errors = [];
  try {
    const mid = parseSwissquoteMid(await fetchJson(`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${symbol}`));
    if (Number.isFinite(mid)) return { value: mid, source: 'Swissquote BBO mid' };
    errors.push('Swissquote payload had no usable bid/ask');
  } catch (err) { errors.push(err.message); }
  const instId = symbol === 'XAU/USD' ? 'XAU-USDT-SWAP' : 'XAG-USDT-SWAP';
  try {
    const mid = parseOkxMid(await fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${instId}`));
    if (Number.isFinite(mid)) return { value: mid, source: 'OKX swap mid' };
    errors.push('OKX payload had no usable bid/ask');
  } catch (err) { errors.push(err.message); }
  throw new Error(`No usable spot for ${symbol}: ${errors.join('; ')}`);
}

async function fetchUsdInr() {
  const attempts = [
    { url: 'https://open.er-api.com/v6/latest/USD', parse: (j) => Number(j && j.rates && j.rates.INR), source: 'open.er-api USD/INR' },
    { url: 'https://api.exchangerate-api.com/v4/latest/USD', parse: (j) => Number(j && j.rates && j.rates.INR), source: 'exchangerate-api USD/INR' }
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      const value = attempt.parse(await fetchJson(attempt.url));
      if (Number.isFinite(value)) return { value, source: attempt.source };
      errors.push(`${attempt.source}: no INR rate in payload`);
    } catch (err) { errors.push(`${attempt.source}: ${err.message}`); }
  }
  throw new Error(`No usable USD/INR: ${errors.join('; ')}`);
}

export async function main() {
  const policy = JSON.parse(readFileSync(STATUTORY_PATH, 'utf8'));
  const [gold, silver, fx] = await Promise.all([
    fetchSpotUsd('XAU/USD'),
    fetchSpotUsd('XAG/USD'),
    fetchUsdInr()
  ]);
  const entry = buildArchiveEntry({
    spotGold: gold.value,
    spotSilver: silver.value,
    usdInr: fx.value,
    policy
  });
  entry.source = `${gold.source}; ${silver.source}; ${fx.source}; catalog/statutory-rates.json (Cuttack board)`;

  let archive = { entries: [] };
  if (existsSync(ARCHIVE_PATH)) archive = JSON.parse(readFileSync(ARCHIVE_PATH, 'utf8'));
  const next = upsertArchiveEntry(archive, entry);
  writeFileSync(ARCHIVE_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(
    `Archived ${entry.date}: gold 916 ₹${entry.gold916Per10gInclGst.toLocaleString('en-IN')}/10g, ` +
    `silver 999 ₹${entry.silver999PerKgInclGst.toLocaleString('en-IN')}/kg (incl. GST)`
  );
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
