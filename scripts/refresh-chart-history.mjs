// Regenerates the bundled chart-history datasets:
//   data/chart-history-2000.json   — daily COMEX futures OHLC from 2000 (1d/1w/1M bars)
//   data/chart-history-hourly.json — hourly spot OHLC gold from 2004 (gold 1h..12h bars)
// Run before a release to keep the bundled history fresh; live candles always come from
// the exchanges and win overlaps. Usage:
//   node scripts/refresh-chart-history.mjs [goldDailyCsv silverDailyCsv goldHourlyCsv]
// With no arguments the CSVs are downloaded from their GitHub mirrors.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GOLD_URL = 'https://raw.githubusercontent.com/MOHAMED-EL-HADDIOUI/Gold-Futures-Historical-Data-Analysis-and-Prediction/main/Gold%20Futures%20Historical%20Data.csv';
const SILVER_URL = 'https://raw.githubusercontent.com/krupalpatel/Silver-Market-Intelligence/main/silver.csv';
const GOLD_HOURLY_URL = 'https://raw.githubusercontent.com/FeziweMelvin/XAUUSD-Gold-Price/main/XAU_1h_data.csv';
const SINCE = Date.UTC(2000, 0, 1); // bundled daily history starts in the year 2000

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
  }
  return rows;
}

function num(value) {
  const cleaned = String(value ?? '').trim().replace(/,/g, '');
  if (!cleaned || cleaned === '-') return NaN;
  const mult = /k$/i.test(cleaned) ? 1e3 : /m$/i.test(cleaned) ? 1e6 : 1;
  return Number(cleaned.replace(/[km]$/i, '')) * mult;
}

const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;

function columns(header) {
  const at = (name) => header.findIndex((h) => h.trim().toLowerCase() === name);
  return { date: at('date'), price: at('price'), open: at('open'), high: at('high'), low: at('low'), close: at('close'), vol: at('vol.') >= 0 ? at('vol.') : at('volume') };
}

// investing.com export: "Date","Price","Open","High","Low","Vol.","Change %" (newest first)
function goldRecords(text) {
  const [header, ...rows] = parseCsv(text);
  const col = columns(header);
  return rows.map((r) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((r[col.date] || '').trim());
    return m ? {
      t: Date.UTC(+m[3], +m[1] - 1, +m[2]),
      o: num(r[col.open]), h: num(r[col.high]), l: num(r[col.low]), c: num(r[col.price]), v: num(r[col.vol])
    } : null;
  }).filter(Boolean);
}

// Yahoo SI=F export kept by the mirror: Date,Open,High,Low,Close with DD-MM-YY dates.
function silverRecords(text) {
  const [header, ...rows] = parseCsv(text);
  const col = columns(header);
  return rows.map((r) => {
    const m = /^(\d{2})-(\d{2})-(\d{2})$/.exec((r[col.date] || '').trim());
    if (!m) return null;
    const yy = +m[3];
    return {
      t: Date.UTC(yy <= 49 ? 2000 + yy : 1900 + yy, +m[2] - 1, +m[1]),
      o: num(r[col.open]), h: num(r[col.high]), l: num(r[col.low]), c: num(r[col.close]), v: 0
    };
  }).filter(Boolean);
}

// Stooq-style hourly export: Date;Open;High;Low;Close;Volume with "YYYY.MM.DD HH:MM" UTC stamps.
function goldHourlyRecords(text) {
  const [header, ...lines] = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const col = columns(header.split(';'));
  return lines.map((line) => {
    const parts = line.split(';');
    const m = /^(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2})$/.exec((parts[col.date] || '').trim());
    return m ? {
      t: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]),
      o: num(parts[col.open]), h: num(parts[col.high]), l: num(parts[col.low]), c: num(parts[col.close]), v: num(parts[col.vol])
    } : null;
  }).filter(Boolean);
}

function validCandle(o, h, l, c) {
  return [o, h, l, c].every((n) => Number.isFinite(n) && n > 0) && h >= Math.max(o, c) && l <= Math.min(o, c);
}

function buildRows(records, round) {
  const byTime = new Map();
  let skipped = 0;
  for (const { t, o, h, l, c, v } of records) {
    const candle = { o: round(o), h: round(h), l: round(l), c: round(c) };
    if (t < SINCE || !validCandle(candle.o, candle.h, candle.l, candle.c)) { skipped++; continue; }
    byTime.set(t, [t, candle.o, candle.h, candle.l, candle.c, Number.isFinite(v) && v >= 0 ? Math.round(v) : 0]);
  }
  return { rows: [...byTime.values()].sort((a, b) => a[0] - b[0]), skipped };
}

// Hourly rows store whole hours since the epoch ([tHours, o, h, l, c, v]) to stay compact.
function buildHourlyRows(records) {
  const byTime = new Map();
  let skipped = 0;
  for (const { t, o, h, l, c, v } of records) {
    const candle = { o: round2(o), h: round2(h), l: round2(l), c: round2(c) };
    if (t % 3600000 !== 0 || !validCandle(candle.o, candle.h, candle.l, candle.c)) { skipped++; continue; }
    const th = t / 3600000;
    byTime.set(th, [th, candle.o, candle.h, candle.l, candle.c, Number.isFinite(v) && v >= 0 ? Math.round(v) : 0]);
  }
  return { rows: [...byTime.values()].sort((a, b) => a[0] - b[0]), skipped };
}

async function loadText(arg, url) {
  if (arg) return readFileSync(arg, 'utf8');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed (${res.status}): ${url}`);
  return res.text();
}

const [goldArg, silverArg, hourlyArg] = process.argv.slice(2);
const gold = buildRows(goldRecords(await loadText(goldArg, GOLD_URL)), round2);
const silver = buildRows(silverRecords(await loadText(silverArg, SILVER_URL)), round3);
const goldHourly = buildHourlyRows(goldHourlyRecords(await loadText(hourlyArg, GOLD_HOURLY_URL)));
for (const [name, series] of [['gold daily', gold], ['silver daily', silver]]) {
  if (series.rows.length < 1000) throw new Error(`${name}: only ${series.rows.length} usable rows — refusing to publish a truncated history`);
}
if (goldHourly.rows.length < 10000) throw new Error(`gold hourly: only ${goldHourly.rows.length} usable rows — refusing to publish a truncated history`);

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const isoHour = (th) => new Date(th * 3600000).toISOString().slice(0, 13).replace('T', ' ') + ':00 UTC';
const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(outDir, { recursive: true });

const daily = {
  asOf: iso(Math.max(gold.rows.at(-1)[0], silver.rows.at(-1)[0])),
  note: 'Daily COMEX futures OHLC in US$ per troy oz, bundled so the 1d/1w/1M candlestick bars reach back to 2000 beneath the live exchange candles; live candles always win overlaps. Refresh with scripts/refresh-chart-history.mjs.',
  gold: { source: 'COMEX gold futures daily history (GitHub mirror of investing.com data)', from: iso(gold.rows[0][0]), to: iso(gold.rows.at(-1)[0]), rows: gold.rows },
  silver: { source: 'COMEX silver futures daily history (GitHub mirror of Yahoo SI=F data)', from: iso(silver.rows[0][0]), to: iso(silver.rows.at(-1)[0]), rows: silver.rows }
};
writeFileSync(join(outDir, 'chart-history-2000.json'), JSON.stringify(daily));
console.log(`data/chart-history-2000.json: gold ${gold.rows.length} rows ${daily.gold.from}..${daily.gold.to} (${gold.skipped} skipped), silver ${silver.rows.length} rows ${daily.silver.from}..${daily.silver.to} (${silver.skipped} skipped), asOf ${daily.asOf}`);

const hourly = {
  asOf: isoHour(goldHourly.rows.at(-1)[0]),
  note: 'Hourly spot gold OHLC in US$ per troy oz (t = whole hours since the Unix epoch, UTC), bundled so gold 1h/2h/4h/6h/12h candlestick bars reach back to 2004 beneath the live exchange candles; live candles always win overlaps. Refresh with scripts/refresh-chart-history.mjs.',
  gold: { source: 'Hourly XAU/USD spot history (GitHub mirror of Stooq data)', from: isoHour(goldHourly.rows[0][0]), to: isoHour(goldHourly.rows.at(-1)[0]), rows: goldHourly.rows }
};
writeFileSync(join(outDir, 'chart-history-hourly.json'), JSON.stringify(hourly));
console.log(`data/chart-history-hourly.json: gold ${goldHourly.rows.length} rows ${hourly.gold.from}..${hourly.gold.to} (${goldHourly.skipped} skipped)`);
