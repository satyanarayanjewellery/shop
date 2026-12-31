// =========================================================================
// CONFIGURATION & FAST PARALLEL MULTI-PROVIDER TIERS (KEYLESS + CORS)
// =========================================================================
const SHOP_GSTIN = '21AFNPP7926E1ZC';
const APP_VERSION = 'v1.1.48';
const ADMIN_APP_VERSION = 'v1.1.48 Beta';
const TROY_OZ_TO_GRAMS = 31.1034768;
const TOLA_TO_GRAMS = 11.6638038; // 1 tola (bhori in Odisha/Bengal homes) = 11.6638038 g exactly
const GOLD_22K_FACTOR = 22 / 24; // 22K is exactly 22 of 24 parts: 91.666…%
const GOLD_18K_FACTOR = 18 / 24; // 18K is exactly 18 of 24 parts: 75%
// -------------------------------------------------------------------------
// STATUTORY LANDING COSTS — the single source of truth for every ₹ price.
// Gold & silver bullion: 15% effective import duty (10% BCD + 5% AIDC,
// effective 13 May 2026 under Customs Notification 16/2026) plus 3% GST
// (unchanged by the GST 2.0 rationalisation). Any duty/GST change is a data
// edit in `catalog/statutory-rates.json`, not a code edit: the desk loads it
// at boot, caches it offline, and warns while a regime looks stale.
// Each constant/helper is written self-contained (no shared dependencies) so
// the pricing math can be unit-tested in isolation.
// -------------------------------------------------------------------------
// `effectiveFrom` is when the law took effect (legal provenance); `verifiedOn` is when these
// numbers were last checked against a primary source (freshness of our data).
const DEFAULT_STATUTORY_RATES = {
  gold: {
    importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.6, buyPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28',
    note: '10% Basic Customs Duty + 5% AIDC (Customs Notification 16/2026); 3% GST; +1.6% Cuttack retail board spread'
  },
  silver: {
    importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.55, buyPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-29',
    note: '10% Basic Customs Duty + 5% AIDC (Customs Notification 16/2026); 3% GST; +1.55% retail board spread (AIB-aligned)'
  }
};
const STATUTORY_REVIEW_DAYS = 180; // Flag a duty/GST regime older than this for re-verification
const INDIA_IMPORT_DUTY_MULTIPLIER = 1 + DEFAULT_STATUTORY_RATES.gold.importDutyPct / 100; // 1.15 — bullion landing factor
const INDIA_GST_MULTIPLIER = 1 + DEFAULT_STATUTORY_RATES.gold.gstPct / 100; // 1.03 — bullion GST
// Serialization precisions. Every spot/FX value that is persisted or exported is rounded to
// these decimals, so a snapshot that round-tripped through JSON compares EXACTLY equal to the
// live value. Without this a cache restore looks like a live tick and flashes the board on
// every cold load.
const SPOT_SERIALIZE_DECIMALS = 4;
const FX_SERIALIZE_DECIMALS = 6;
const roundSpot = (v) => (Number.isFinite(v) ? Number(v.toFixed(SPOT_SERIALIZE_DECIMALS)) : NaN);
const roundFxRate = (v) => (Number.isFinite(v) ? Number(v.toFixed(FX_SERIALIZE_DECIMALS)) : NaN);
// Domains that keep a corrupt/garbage feed off the board (USD per troy oz).
const SPOT_BANDS = { gold: { min: 200, max: 30000 }, silver: { min: 2, max: 1000 } };
// Largest believable single-tick move for a metal; anything bigger is a bad print, not a rally.
const MAX_SPOT_MOVE_PCT = 0.12;
// How long a restored offline snapshot may be presented as a current quote before the desk
// labels it a last-known reference rate instead.
const CACHED_TRUST_MS = 10 * 60 * 1000;
// A "live" label is only honest while the last accepted tick is this recent.
const LIVE_TICK_FRESH_MS = 90 * 1000;

// How old an FX quote stamped "live" may be before the board stops calling it live.
// A feed's `live: true` flag only promises an intraday cadence; the payload carries the real
// as-of moment. currency-converter.live was observed self-reporting status "delayed" with a
// 34-hour-old quote while still being labelled live, so freshness is judged on the timestamp
// the provider itself published — never on the tier it sits in.
const FX_LIVE_MAX_AGE_MS = 10 * 60 * 1000;

// Honest freshness verdict for the USD/INR quote: { live, asOf, ageMs }.
// `live` requires BOTH the provider's intraday flag AND a published as-of inside
// FX_LIVE_MAX_AGE_MS. A provider that publishes no timestamp at all cannot be called live,
// but an age in the future (clock skew on the phone) is treated as fresh, not stale.
function fxFreshness(asOfTs, isLiveFeed, now = Date.now()) {
  const t = Number(asOfTs);
  const hasTs = Number.isFinite(t) && t > 0;
  const age = hasTs ? now - t : null;
  const fresh = hasTs && age <= FX_LIVE_MAX_AGE_MS;
  return { live: Boolean(isLiveFeed) && fresh, asOf: hasTs ? t : null, ageMs: hasTs ? Math.max(age, 0) : null };
}

function spotInBand(value, metal) {
  const band = SPOT_BANDS[metal === 'silver' ? 'silver' : 'gold'];
  const n = Number(value);
  return Number.isFinite(n) && n >= band.min && n <= band.max;
}

// Accept a new spot print only if it lands inside the metal's domain AND is not a wild jump
// from the last good value, so a blocked/garbled feed or a bad vendor print is dropped instead
// of repricing the whole shop board off garbage.
function acceptSpot(value, metal, prev) {
  if (!spotInBand(value, metal)) return { ok: false, reason: 'band', value: Number(value) };
  const n = Number(value);
  const p = Number(prev);
  if (Number.isFinite(p) && p > 0 && Math.abs(n - p) / p > MAX_SPOT_MOVE_PCT) {
    return { ok: false, reason: 'move', value: n };
  }
  return { ok: true, value: roundSpot(n) };
}

// XAUUSDT/XAGUSDT perpetuals are useful for fast ticks, but they are not physical spot.
// Keep their stream aligned to the last accepted physical quote with an explicit basis.
// `0` is a valid basis; `null` means the stream has not been safely calibrated and must not
// move the customer-facing spot board.
function calibrateWsBasis(restSpot, rawWs, metal) {
  if (!spotInBand(restSpot, metal) || !spotInBand(rawWs, metal)) return null;
  const maxPct = metal === 'silver' ? 0.08 : 0.05;
  const diff = roundSpot(restSpot) - roundSpot(rawWs);
  return Math.abs(diff) < restSpot * maxPct ? roundSpot(diff) : null;
}

// Effective statutory rates & Cuttack retail board spread for a metal: data overrides (when
// loaded from catalog/statutory-rates.json and in range) win, otherwise the compiled defaults.
function statutoryRatesFor(metal) {
  const key = metal === 'silver' ? 'silver' : 'gold';
  const fallback = DEFAULT_STATUTORY_RATES[key];
  const found = (typeof state !== 'undefined' && state && state.statutory) ? state.statutory[key] : null;
  // Number(null) === 0, so an absent override must be treated as "no data", never as 0%.
  const duty = found ? Number(found.importDutyPct) : NaN;
  const gst = found ? Number(found.gstPct) : NaN;
  const rawPrem = (found && found.retailPremiumPct !== undefined && found.retailPremiumPct !== null && found.retailPremiumPct !== '')
    ? Number(found.retailPremiumPct)
    : NaN;
  const rawBuyPrem = (found && found.buyPremiumPct !== undefined && found.buyPremiumPct !== null && found.buyPremiumPct !== '')
    ? Number(found.buyPremiumPct)
    : NaN;
  return {
    // India has never had a nil duty on gold/silver bullion, so 0 is treated as missing data
    // rather than a valid rate: a silent 0% would undercut every price by the full duty.
    importDutyPct: Number.isFinite(duty) && duty > 0 && duty <= 60 ? duty : fallback.importDutyPct,
    gstPct: Number.isFinite(gst) && gst >= 0 && gst <= 50 ? gst : fallback.gstPct,
    // Cuttack retail/association board spread over landed parity (-10% discount to +25% premium).
    retailPremiumPct: Number.isFinite(rawPrem) && rawPrem >= -10 && rawPrem <= 25 ? rawPrem : fallback.retailPremiumPct,
    buyPremiumPct: Number.isFinite(rawBuyPrem) && rawBuyPrem >= -10 && rawBuyPrem <= 25 ? rawBuyPrem : (Number(fallback.buyPremiumPct) || 0),
    effectiveFrom: (found && typeof found.effectiveFrom === 'string' && found.effectiveFrom) || fallback.effectiveFrom,
    verifiedOn: (found && typeof found.verifiedOn === 'string' && found.verifiedOn) || fallback.verifiedOn,
    note: (found && typeof found.note === 'string' && found.note) || fallback.note
  };
}
// 1 + duty% (e.g. 1.15) — used directly as the landing multiplier in the price math.
function importDutyMultiplier(metal) {
  const found = (typeof state !== 'undefined' && state && state.statutory) ? state.statutory[metal === 'silver' ? 'silver' : 'gold'] : null;
  const duty = found ? Number(found.importDutyPct) : NaN;
  if (Number.isFinite(duty) && duty > 0 && duty <= 60) return 1 + duty / 100;
  return metal === 'silver' ? 1 + DEFAULT_STATUTORY_RATES.silver.importDutyPct / 100 : INDIA_IMPORT_DUTY_MULTIPLIER;
}
function gstMultiplier(metal) {
  const found = (typeof state !== 'undefined' && state && state.statutory) ? state.statutory[metal === 'silver' ? 'silver' : 'gold'] : null;
  const gst = found ? Number(found.gstPct) : NaN;
  if (Number.isFinite(gst) && gst >= 0 && gst <= 50) return 1 + gst / 100;
  return metal === 'silver' ? 1 + DEFAULT_STATUTORY_RATES.silver.gstPct / 100 : INDIA_GST_MULTIPLIER;
}
// 1 + retailPremiumPct/100 (e.g. 1.016 for +1.6% Cuttack retail board spread over landed parity).
function retailPremiumMultiplier(metal) {
  const key = metal === 'silver' ? 'silver' : 'gold';
  const found = (typeof state !== 'undefined' && state && state.statutory) ? state.statutory[key] : null;
  const pct = (found && found.retailPremiumPct !== undefined && found.retailPremiumPct !== null && found.retailPremiumPct !== '')
    ? Number(found.retailPremiumPct)
    : NaN;
  if (Number.isFinite(pct) && pct >= -10 && pct <= 25) return 1 + pct / 100;
  return 1 + DEFAULT_STATUTORY_RATES[key].retailPremiumPct / 100;
}
function statutoryLabel(metal) {
  const r = statutoryRatesFor(metal);
  if (!r.retailPremiumPct) return `${r.importDutyPct}% duty + ${r.gstPct}% GST`;
  const sign = r.retailPremiumPct > 0 ? '+' : '−';
  const abs = Number(Math.abs(r.retailPremiumPct).toFixed(2));
  return `${r.importDutyPct}% duty ${sign} ${abs}% retail board + ${r.gstPct}% GST`;
}
// True once the compiled/overridden regime has not been re-verified for too long — the desk
// then shows a re-verify prompt instead of silently trusting a possibly superseded duty.
function statutoryIsStale(now = Date.now()) {
  // Staleness is about when we last VERIFIED the law, not when the law took effect.
  const ts = Date.parse(`${statutoryRatesFor('gold').verifiedOn}T00:00:00Z`);
  return Number.isFinite(ts) ? (now - ts) > STATUTORY_REVIEW_DAYS * 86400000 : true;
}

const GOLD_RETAIL_PREMIUM = 1.0160; // Default Cuttack retail board spread (+1.6%; data-overridable via catalog/statutory-rates.json)
const SILVER_MCX_PREMIUM = 1.0000; // Official landed parity (MCX wholesale benchmark)
const SILVER_RETAIL_PREMIUM = 1.0155; // Default Cuttack retail board spread (+1.55%, AIB-aligned; data-overridable via catalog/statutory-rates.json)
const FX_REFRESH_MS = 15 * 60 * 1000; // Daily-reference FX: refresh at most every 15 minutes
const FX_LIVE_REFRESH_MS = 1; // Target 1 ms; browser and provider latency limit actual updates
const FX_DAILY_HEDGE_MS = 700; // On a cold load, start the daily FX backstop this soon if live FX is silent
const WS_PROVIDERS = [
  {
    name: 'OKX',
    url: 'wss://ws.okx.com:8443/ws/v5/public',
    type: 'okx',
    hasBoth: true
  },
  {
    name: 'Bybit',
    url: 'wss://stream.bybit.com/v5/public/linear',
    type: 'bybit',
    hasBoth: false
  }
];
const BASIS_SYNC_MS = 30000; // Recalibrate spot basis against Swissquote every 30s while WS is live
const REST_FALLBACK_MS = 1; // Target 1 ms while markets are open; back off on failures
const REST_MAX_BACKOFF_MS = 60000;

function parseSwissquoteMid(json) {
  if (!Array.isArray(json)) return NaN;
  for (const item of json) {
    const list = item && item.spreadProfilePrices;
    if (Array.isArray(list)) {
      for (const row of list) {
        const bid = Number(row && row.bid);
        const ask = Number(row && row.ask);
        if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) {
          return (bid + ask) / 2;
        }
      }
    }
  }
  return NaN;
}

// Tier-1 metal backup parsers: exchange bid/ask mids for the same XAU/XAG instruments the
// WebSocket tick stream already follows (Bybit linear, OKX swap), plus Coinbase's spot price.
function parseBybitMid(json) {
  const row = json && json.result && json.result.list && json.result.list[0];
  return row ? (Number(row.bid1Price) + Number(row.ask1Price)) / 2 : NaN;
}
function parseOkxMid(json) {
  const row = json && json.data && json.data[0];
  return row ? (Number(row.bidPx) + Number(row.askPx)) / 2 : NaN;
}

// Global spot must come from intraday quote providers. The currency-api CDN endpoints below
// publish daily reference conversions, not live XAU/XAG quotes; they caused stale spot prints
// to be presented as live. If the intraday feeds fail, keep the last saved snapshot visibly
// marked as saved rather than silently substituting yesterday's conversion rate.
// Two rungs: tier 0 races the physical/BBO spot feeds; tier 1 hedges them with intraday
// exchange quotes (Coinbase spot, Bybit & OKX ticker mids — the same instruments the
// WebSocket tick stream follows) so one blocked host can never freeze the board.
const GOLD_TIERS = [
  [
    { name: 'Swissquote', url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD', parse: parseSwissquoteMid },
    { name: 'gold-api', url: 'https://api.gold-api.com/price/XAU', parse: (j) => Number(j && j.price) }
  ],
  [
    { name: 'Coinbase', url: 'https://api.coinbase.com/v2/prices/XAU-USD/spot', parse: (j) => Number(j && j.data && j.data.amount) },
    { name: 'Bybit', url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAUUSDT', parse: parseBybitMid },
    { name: 'OKX', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAU-USDT-SWAP', parse: parseOkxMid }
  ]
];

const SILVER_TIERS = [
  [
    { name: 'Swissquote', url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAG/USD', parse: parseSwissquoteMid },
    { name: 'gold-api', url: 'https://api.gold-api.com/price/XAG', parse: (j) => Number(j && j.price) }
  ],
  [
    { name: 'Coinbase', url: 'https://api.coinbase.com/v2/prices/XAG-USD/spot', parse: (j) => Number(j && j.data && j.data.amount) },
    { name: 'Bybit', url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAGUSDT', parse: parseBybitMid },
    { name: 'OKX', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAG-USDT-SWAP', parse: parseOkxMid }
  ]
];

// USD/INR plausibility band and max single-refresh move. The rupee has traded roughly
// 83–93 in 2024–26; anything far outside this is a corrupt/garbage feed, not a rate.
const USD_INR_MIN = 60;
const USD_INR_MAX = 120;
const USD_INR_MAX_MOVE_PCT = 0.02; // Reject a >2% jump vs the previous rate in one refresh

// FX feeds are tiered by freshness: tier 0 is genuinely live (seconds / ~5-min cadence mid-market
// quotes, browser-fetchable per their published CORS policy); tiers 1–3 are daily reference rates used
// as fallback. Each provider carries parseAsOf so the UI can show the rate's true "as of" moment, and
// `live: true` marks providers whose data ticks intraday. Tiers are ordered — freshest first — so the
// result is deterministic (no coin-flip between providers of the same tier).
const parseIsoDateAsOf = (d) => {
  const s = typeof d === 'string' ? d.trim() : '';
  if (!s) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  return Number.isFinite(t) ? t : null;
};
const FX_TIERS = [
  [
    // Tier 0: LIVE mid-market quotes (per-second / 5-min cadence), no API key, CORS enabled.
    // Reference data, not an executable quote; attribution shown in the footer.
    { name: 'currency-converter.live', url: 'https://currency-converter.live/api/v1/cross?base=USD&symbols=INR',
      parse: (j) => Number(j && j.data && j.data.rates && j.data.rates.INR),
      parseAsOf: (j) => {
        const q = j && j.data && j.data.quotes && j.data.quotes.INR;
        return parseIsoDateAsOf((q && q.as_of) || (j && j.data && j.data.generated_at));
      },
      live: true },
    { name: 'fxapi.app', url: 'https://fxapi.app/api/USD/INR.json',
      parse: (j) => Number(j && j.rate),
      parseAsOf: (j) => parseIsoDateAsOf(j && j.timestamp),
      live: true }
  ],
  [
    // Tier 1 (fallback): same-day daily sources, freshest first — open.er-api (~00:02 UTC),
    // exchangerate-api.com (same data on its own hostname), and floatrates (often re-stamped
    // intraday). All three publish a real as-of, so a held rate is never older than it looks.
    { name: 'open.er-api', url: 'https://open.er-api.com/v6/latest/USD', parse: (j) => Number(j && j.rates && j.rates.INR),
      parseAsOf: (j) => {
        const unix = Number(j && j.time_last_update_unix);
        return Number.isFinite(unix) && unix > 0 ? unix * 1000 : parseIsoDateAsOf(j && j.time_last_update_utc);
      } },
    { name: 'exchangerate-api', url: 'https://api.exchangerate-api.com/v4/latest/USD', parse: (j) => Number(j && j.rates && j.rates.INR),
      parseAsOf: (j) => {
        const unix = Number(j && j.time_last_updated);
        return Number.isFinite(unix) && unix > 0 ? unix * 1000 : parseIsoDateAsOf(j && j.date);
      } },
    { name: 'floatrates', url: 'https://www.floatrates.com/daily/usd.json', parse: (j) => Number(j && j.inr && j.inr.rate),
      parseAsOf: (j) => parseIsoDateAsOf(j && j.inr && j.inr.date) }
  ],
  [
    // Tier 2: fawazahmed0 currency-api (daily) — same payload served by two CDNs, raced
    { name: 'jsDelivr', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json', parse: (j) => Number(j && j.usd && j.usd.inr),
      parseAsOf: (j) => parseIsoDateAsOf(j && j.date) },
    { name: 'Cloudflare', url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.json', parse: (j) => Number(j && j.usd && j.usd.inr),
      parseAsOf: (j) => parseIsoDateAsOf(j && j.date) }
  ],
  [
    // Tier 3: Frankfurter — ECB daily reference rate (fixation is T+1); authoritative but the stalest
    { name: 'Frankfurter', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR', parse: (j) => Number(j && j.rates && j.rates.INR),
      parseAsOf: (j) => parseIsoDateAsOf(j && j.date) }
  ]
];

// Extract the rate's as-of timestamp from a provider payload (null when unavailable/unparseable).
function extractFxAsOf(provider, json) {
  if (!provider || typeof provider.parseAsOf !== 'function') return null;
  try {
    const t = provider.parseAsOf(json);
    return Number.isFinite(t) && t > 0 ? t : null;
  } catch { return null; }
}

// Pure sanity check for a candidate USD/INR rate vs the previous one.
// Returns { ok: true, value } or { ok: false, reason: 'band' | 'move' | 'value' }.
function validateUsdInr(v, prev) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, reason: 'value' };
  if (n < USD_INR_MIN || n > USD_INR_MAX) return { ok: false, reason: 'band' };
  const p = Number(prev);
  if (Number.isFinite(p) && p > 0 && Math.abs(n - p) / p > USD_INR_MAX_MOVE_PCT) {
    return { ok: false, reason: 'move' };
  }
  return { ok: true, value: n };
}

// Short "as of" label for FX UI, e.g. "26 Nov" (null when no timestamp is known).
function fmtFxAsOf(ts) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return null;
  try { return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }); } catch { return null; }
}

const CITIES = {
  cuttack:     { name: 'Cuttack',     state: 'Odisha',        factor: 1.0000 },
  mumbai:      { name: 'Mumbai',      state: 'Maharashtra',   factor: 1.0000 },
  kolkata:     { name: 'Kolkata',     state: 'West Bengal',   factor: 1.0000 },
  pune:        { name: 'Pune',        state: 'Maharashtra',   factor: 1.0000 },
  bengaluru:   { name: 'Bengaluru',   state: 'Karnataka',     factor: 1.0000 },
  hyderabad:   { name: 'Hyderabad',   state: 'Telangana',     factor: 1.0000 },
  chennai:     { name: 'Chennai',     state: 'Tamil Nadu',    factor: 1.0000 },
  ahmedabad:   { name: 'Ahmedabad',   state: 'Gujarat',       factor: 1.0004 },
  patna:       { name: 'Patna',       state: 'Bihar',         factor: 1.0004 },
  delhi:       { name: 'Delhi',       state: 'Delhi',         factor: 1.0012 },
  jaipur:      { name: 'Jaipur',      state: 'Rajasthan',     factor: 1.0012 },
  lucknow:     { name: 'Lucknow',     state: 'Uttar Pradesh', factor: 1.0012 }
};

const STATUTORY_RATES_PATH = 'catalog/statutory-rates.json';
// v2: silver retail board spread moved 0% -> 1.55% (AIB-aligned). Bumping the key discards a
// cached v1 policy, which would otherwise pin the old 0% silver spread on an offline load.
const STATUTORY_RATES_CACHE_KEY = 'satyanarayan_statutory_rates_v2';
const STATUTORY_MIN_REFRESH_MS = 6 * 60 * 60 * 1000; // Re-check the published rates every 6h

const STORAGE_KEYS = {
  geminiKey: 'aurumai_gemini_api_key',
  lastRates: 'satyanarayan_last_rates_v1',
  // Dedicated Customer Desk snapshot read by the Admin Desk's Price Parity audit so
  // Admin always compares against what Customers actually saw, never against Admin's own cache.
  customerRates: 'satyanarayan_customer_rates_v1',
  fastWs: 'satyanarayan_fast_ws_v1',
  newsCache: 'satyanarayan_news_cache_v1',
  statutoryRates: STATUTORY_RATES_CACHE_KEY,
  // Same-origin with the Admin PWA: the city choice is shared so both desks quote the
  // same city (and therefore the same ₹) instead of drifting apart silently.
  city: 'satyanarayan_city_v1'
};

function lsGet(key, fallback = '') {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, val); } catch { /* ignore */ }
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

// The optional Gemini key is a user secret and is never persisted: it lives in
// state.ai.apiKey for the current page only. Older builds wrote a clear-text copy into
// localStorage; scrub that slot on boot so an existing device heals itself.
function scrubStoredGeminiKey() {
  try { localStorage.removeItem(STORAGE_KEYS.geminiKey); } catch { /* storage may be blocked */ }
  try { sessionStorage.removeItem(STORAGE_KEYS.geminiKey); } catch { /* storage may be blocked */ }
}

const state = {
  cityId: 'cuttack',
  marketMode: 'INR',
  chartView: 'growthPct',
  chartStyle: 'area',
  chartRange: 'ALL',
  activeView: 'rates',
  ogHallmark: true,
  osHallmark: false,
  live: {
    connected: false,
    status: 'connecting',
    restFailStreak: 0,
    timerId: null,
    isFetching: false,
    lastSync: null,
    lastFetchMs: 0,
    lastFxSync: 0,
    lastFxAttempt: 0,
    isFxFetching: false,
    fxTimerId: null,
    retryAttempt: 0,
    fxSource: '',
    fxLive: false,
    usdInrAsOf: null,
    cachedTs: null,
    hydratedFromCache: false,
    lastLiveTs: null,
    spotGold: null,
    spotSilver: null,
    usdInr: null,
    goldSource: ''
  },
  ws: {
    sockets: [],
    winnerName: '',
    connected: false,
    pingTimers: [],
    raceFallbackTimer: null,
    reconnectTimer: null,
    reconnectAttempt: 0,
    rawGold: null,
    rawSilver: null,
    basisGold: null,
    basisSilver: null,
    lastTickTs: 0,
    lastPersistTs: 0,
    pendingGoldFlash: null,
    pendingSilverFlash: null,
    tickCountWindow: 0,
    tickWindowStart: 0,
    ticksPerSec: 0
  },
  sessionOpen: null,
  openPrices: null,
  marketActiveOpen: true,
  marketAnyOpen: true,
  history: [],
  prices: null,
  statutory: null, // validated overrides loaded from catalog/statutory-rates.json
  statutoryMeta: { loadedAt: 0, source: '', error: '' },
  ai: {
    apiKey: '',
    isTyping: false
  },
  news: {
    category: 'all',
    items: [],
    loading: false,
    lastSync: 0,
    sourceLabel: ''
  },
  messages: []
};

let priceChart = null;

// =========================================================================
// MARKET OPEN / CLOSE & WEEKEND SCHEDULE ENGINE (IST + NEW YORK ET)
// =========================================================================
const DAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
let lastObservedMarketOpen = null;

const ZONED_FORMATTERS = {};
function getZonedFormatter(timeZone) {
  if (!ZONED_FORMATTERS[timeZone]) {
    ZONED_FORMATTERS[timeZone] = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      hourCycle: 'h23',
      timeZoneName: 'short'
    });
  }
  return ZONED_FORMATTERS[timeZone];
}

function getZonedParts(date, timeZone) {
  try {
    const parts = getZonedFormatter(timeZone).formatToParts(date);
    const map = {};
    parts.forEach((p) => { map[p.type] = p.value; });
    const dayIdx = DAY_MAP[map.weekday] != null ? DAY_MAP[map.weekday] : date.getDay();
    const hour = Number(map.hour) % 24;
    const minute = Number(map.minute) || 0;
    const second = Number(map.second) || 0;
    const tzName = map.timeZoneName || '';
    const daySec = hour * 3600 + minute * 60 + second;
    return { dayIdx, hour, tzName, daySec, weekSec: dayIdx * 86400 + daySec };
  } catch {
    // Fallback to local clock if Intl timeZone is unavailable
    const dayIdx = date.getDay();
    const hour = date.getHours();
    const daySec = hour * 3600 + date.getMinutes() * 60 + date.getSeconds();
    return { dayIdx, hour, tzName: '', daySec, weekSec: dayIdx * 86400 + daySec };
  }
}

function getMarketSchedule(now = new Date()) {
  const et = getZonedParts(now, 'America/New_York');
  const ist = getZonedParts(now, 'Asia/Kolkata');
  const isUsDst = et.tzName.includes('EDT') || et.tzName.includes('GMT-4');

  // --- 1. Global Spot (XAU/XAG): Open Sun 6:00 PM ET -> Fri 5:00 PM ET ---
  const FRI_SPOT_CLOSE = 5 * 86400 + 17 * 3600;
  const SUN_SPOT_OPEN = 0 * 86400 + 18 * 3600;

  let globalSpot;
  if (et.weekSec >= FRI_SPOT_CLOSE || et.weekSec < SUN_SPOT_OPEN) {
    globalSpot = { isOpen: false, isWeekend: true, pillText: 'CLOSED · WEEKEND' };
  } else if (et.dayIdx >= 1 && et.dayIdx <= 4 && et.hour === 17) {
    globalSpot = { isOpen: false, isWeekend: false, pillText: 'DAILY BREAK' };
  } else {
    globalSpot = { isOpen: true, isWeekend: false, pillText: 'OPEN' };
  }

  // --- 2. India MCX Bullion (IST): Mon-Fri 9:00 AM -> 11:30/11:55 PM IST ---
  const mcxCloseMin = isUsDst ? (23 * 60 + 30) : (23 * 60 + 55);
  const mcxOpenSec = 9 * 3600;
  const mcxCloseSec = mcxCloseMin * 60;

  let indiaMcx;
  const isMcxWeekend = ist.dayIdx === 0 || ist.dayIdx === 6 || (ist.dayIdx === 5 && ist.daySec >= mcxCloseSec);
  if (isMcxWeekend) {
    indiaMcx = { isOpen: false, isWeekend: true, pillText: 'CLOSED · WEEKEND' };
  } else if (ist.daySec >= mcxOpenSec && ist.daySec < mcxCloseSec) {
    indiaMcx = { isOpen: true, isWeekend: false, pillText: 'OPEN' };
  } else {
    indiaMcx = { isOpen: false, isWeekend: false, pillText: 'CLOSED' };
  }

  const active = state.marketMode === 'USD' ? globalSpot : indiaMcx;
  return { globalSpot, indiaMcx, active };
}

const HEADER_DT_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true
});

function renderHeaderDateTime() {
  const el = getEl('header-live-datetime');
  if (!el) return;
  try {
    setText(el, HEADER_DT_FORMATTER.format(new Date()) + ' IST');
  } catch {
    setText(el, new Date().toLocaleString('en-IN'));
  }
}

function renderMarketHoursUI() {
  const sched = getMarketSchedule(new Date());
  const { globalSpot, indiaMcx, active } = sched;
  state.marketActiveOpen = active.isOpen;
  state.marketAnyOpen = indiaMcx.isOpen || globalSpot.isOpen;

  // The header pill reports feed connectivity. Market hours still control the schedules and
  // websocket lifecycle below, but never overwrite the distinct Live / Offline feed state.

  // If market transitions between open/closed while app is open, refresh badges & live rates
  const currentOpenState = `${indiaMcx.isOpen}_${globalSpot.isOpen}`;
  const transitioning = lastObservedMarketOpen !== null && lastObservedMarketOpen !== currentOpenState;
  const marketReopened = transitioning && (indiaMcx.isOpen || globalSpot.isOpen);
  // Pause 24/7 crypto perpetual WS streams while Global Spot (XAU/XAG) is closed so the board
  // stays locked to Friday's official physical spot close (identical to Admin Desk).
  if (!globalSpot.isOpen && state.ws.sockets.length > 0) {
    disconnectLiveWebSocket();
  } else if (transitioning && globalSpot.isOpen && !document.hidden) {
    connectLiveWebSocket();
  }
  // A reopen starts a new session: the first print the feed gives us becomes the "vs open"
  // reference, instead of the last print before the weekend/holiday.
  if (marketReopened && sessionBaselineInputsReady()) {
    setSessionBaseline(state.live.spotGold, state.live.spotSilver, state.live.usdInr);
  }
  const baselineRolled = rollSessionBaseline();
  if (transitioning) {
    if (state.live.connected) {
      renderPriceCards();
      renderLiveStatusUI();
      if (indiaMcx.isOpen || globalSpot.isOpen) {
        showToast('Bullion markets have reopened — syncing live rates!', 'success');
        syncLiveAPIs(false, false);
      }
    }
  } else if (baselineRolled && state.live.connected) {
    renderPriceCards();
    renderLiveStatusUI();
  }
  lastObservedMarketOpen = currentOpenState;
}

// ---------------------------------------------------------------------------
// SESSION BASELINE ("vs open")
// ---------------------------------------------------------------------------
// Every delta on the boards (spot, FX, ₹ tiles) is measured against state.sessionOpen.
// That baseline used to be captured once per launch and never revisited, so an installed
// PWA left running overnight — or across a weekend — kept reporting yesterday's (or last
// Friday's) first print as "open", and the rupee move was measured from a stale FX quote.
// The baseline now carries the IST date it belongs to and is rolled forward when the
// trading day changes or the market reopens.
function sessionBaselineInputsReady() {
  return Number.isFinite(state.live.spotGold)
    && Number.isFinite(state.live.spotSilver)
    && Number.isFinite(state.live.usdInr)
    && state.live.spotGold > 0
    && state.live.spotSilver > 0
    && state.live.usdInr > 0;
}

function setSessionBaseline(spotGold, spotSilver, usdInr, ts = Date.now()) {
  const at = Number.isFinite(Number(ts)) && Number(ts) > 0 ? Number(ts) : Date.now();
  state.sessionOpen = {
    spotGold,
    spotSilver,
    usdInr,
    dayKey: todayIstIsoInline(new Date(at)),
    capturedAt: at
  };
  state.openPrices = computeCityPrices(state.cityId, spotGold, spotSilver, usdInr);
  return state.sessionOpen;
}

function rollSessionBaseline(now = Date.now()) {
  if (!state.sessionOpen) return false;
  if (state.sessionOpen.dayKey === todayIstIsoInline(new Date(now))) return false;
  // Never re-baseline from a cached/offline snapshot: wait for the live feed so the first
  // print of the new IST day is a real market open, not yesterday's close replayed.
  if (!state.live.connected || !sessionBaselineInputsReady()) return false;
  setSessionBaseline(state.live.spotGold, state.live.spotSilver, state.live.usdInr, now);
  return true;
}

// =========================================================================
// CORE UTILITY & PRICING HELPERS
// =========================================================================
function getCurrentCity() {
  return CITIES[state.cityId] || CITIES.cuttack;
}

function computeCityPrices(cityId, spotGold, spotSilver, usdInr) {
  const city = CITIES[cityId] || CITIES.cuttack;
  // Statutory landing factors come from the shared statutory model (per metal), so a duty or
  // GST change flows through every ₹ figure — board and tools views alike.
  const goldDuty = importDutyMultiplier('gold');
  const silverDuty = importDutyMultiplier('silver');
  const goldGst = gstMultiplier('gold');
  const silverGst = gstMultiplier('silver');
  const goldRetail = retailPremiumMultiplier('gold');
  const silverRetail = retailPremiumMultiplier('silver');
  const goldPerGramLanded = ((spotGold * usdInr) / TROY_OZ_TO_GRAMS) * goldDuty;
  const silverPerGramLanded = ((spotSilver * usdInr) / TROY_OZ_TO_GRAMS) * silverDuty;

  const gold24ExGstRaw = goldPerGramLanded * 10 * goldRetail * city.factor;
  const gold24GstRaw = gold24ExGstRaw * goldGst;

  const gold999ExGst = Math.round(gold24ExGstRaw);
  const gold995ExGst = Math.round(gold24ExGstRaw * (995 / 999));
  const gold916ExGst = Math.round(gold24ExGstRaw * GOLD_22K_FACTOR);
  const gold18ExGst = Math.round(gold24ExGstRaw * GOLD_18K_FACTOR);

  const gold24 = Math.round(gold24GstRaw);
  const gold999 = gold24;
  const gold995 = Math.round(gold24GstRaw * (995 / 999));
  const gold916 = Math.round(gold24GstRaw * GOLD_22K_FACTOR);
  const gold18 = Math.round(gold24GstRaw * GOLD_18K_FACTOR);

  const silverMCXRaw = silverPerGramLanded * 1000 * SILVER_MCX_PREMIUM;
  const silverMCXGstRaw = silverMCXRaw * silverGst;
  const silverMCX = Math.round(silverMCXRaw);
  const silverMCXGst = Math.round(silverMCXGstRaw);

  const silver999ExGstRaw = silverMCXRaw * silverRetail * city.factor;
  const silver999GstRaw = silver999ExGstRaw * silverGst;
  const silver999ExGst = Math.round(silver999ExGstRaw);
  const silver925ExGst = Math.round(silver999ExGstRaw * (925 / 999));
  const silver750ExGst = Math.round(silver999ExGstRaw * (750 / 999));

  const silver999 = Math.round(silver999GstRaw);
  const silver925 = Math.round(silver999GstRaw * (925 / 999));
  const silver750 = Math.round(silver999GstRaw * (750 / 999));

  return {
    spotGold, spotSilver, usdInr,
    gold24, gold999, gold995, gold916, gold18,
    gold999ExGst, gold995ExGst, gold916ExGst, gold18ExGst,
    gold999Gram: gold24GstRaw / 10,
    gold995Gram: (gold24GstRaw * (995 / 999)) / 10,
    gold916Gram: (gold24GstRaw * GOLD_22K_FACTOR) / 10,
    gold18Gram: (gold24GstRaw * GOLD_18K_FACTOR) / 10,
    gold999ExGstGram: gold24ExGstRaw / 10,
    gold995ExGstGram: (gold24ExGstRaw * (995 / 999)) / 10,
    gold916ExGstGram: (gold24ExGstRaw * GOLD_22K_FACTOR) / 10,
    gold18ExGstGram: (gold24ExGstRaw * GOLD_18K_FACTOR) / 10,
    silver999, silver925, silver750, silverMCX, silverMCXGst,
    silver999ExGst, silver925ExGst, silver750ExGst,
    silver999Gram: silver999GstRaw / 1000,
    silver925Gram: (silver999GstRaw * (925 / 999)) / 1000,
    silver750Gram: (silver999GstRaw * (750 / 999)) / 1000,
    silverMCXGram: silverMCXRaw / 1000,
    silverMCXGstGram: silverMCXGstRaw / 1000,
    silver999ExGstGram: silver999ExGstRaw / 1000,
    silver925ExGstGram: (silver999ExGstRaw * (925 / 999)) / 1000,
    silver750ExGstGram: (silver999ExGstRaw * (750 / 999)) / 1000
  };
}

function formatIndianInt(n) {
  const neg = n < 0;
  const s = String(neg ? -n : n);
  const len = s.length;
  if (len <= 3) return neg ? '-' + s : s;
  const last3 = s.slice(len - 3);
  let rest = s.slice(0, len - 3);
  let out = '';
  while (rest.length > 2) {
    out = ',' + rest.slice(rest.length - 2) + out;
    rest = rest.slice(0, rest.length - 2);
  }
  return (neg ? '-' : '') + rest + out + ',' + last3;
}

function fmtINR(val, decimals = 0) {
  if (!Number.isFinite(val)) return '₹--';
  if (decimals === 0) return '₹' + formatIndianInt(Math.round(val));
  const mult = decimals === 2 ? 100 : (decimals === 1 ? 10 : Math.pow(10, decimals));
  const scaled = Math.round(val * mult);
  const neg = scaled < 0;
  const abs = neg ? -scaled : scaled;
  const intPart = Math.floor(abs / mult);
  const fracPart = String(abs % mult).padStart(decimals, '0');
  return (neg ? '-₹' : '₹') + formatIndianInt(intPart) + '.' + fracPart;
}

function fmtUSD3(val) {
  if (!Number.isFinite(val)) return '$--';
  const scaled = Math.round(val * 1000);
  const neg = scaled < 0;
  const abs = neg ? -scaled : scaled;
  const intPart = Math.floor(abs / 1000);
  const fracPart = String(abs % 1000).padStart(3, '0');
  return (neg ? '-$' : '$') + formatIndianInt(intPart).replace(/,/g, '') + '.' + fracPart;
}

function fmtUSD(val) {
  if (!Number.isFinite(val)) return '$--';
  const scaled = Math.round(val * 100);
  const neg = scaled < 0;
  const abs = neg ? -scaled : scaled;
  const intPart = Math.floor(abs / 100);
  const fracPart = String(abs % 100).padStart(2, '0');
  const s = String(intPart);
  let out = s;
  if (s.length > 3) {
    out = '';
    let i = s.length;
    while (i > 3) {
      out = ',' + s.slice(i - 3, i) + out;
      i -= 3;
    }
    out = s.slice(0, i) + out;
  }
  return (neg ? '-$' : '$') + out + '.' + fracPart;
}

function fmtTime(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

function fmtTimeMs(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '--:--:--.---';
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${h}:${m}:${s}.${ms}`;
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const styles = {
    success: 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200',
    alert: 'border-amber-500/50 bg-amber-950/90 text-amber-200',
    info: 'border-slate-700 bg-slate-900/95 text-slate-200'
  };
  const toast = document.createElement('div');
  toast.className = `pointer-events-auto rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-xl transition-colors duration-150 ${styles[type] || styles.info}`;
  toast.textContent = message;
  // Toasts carry status information (saved, published, failed). Without a live
  // region a screen reader never hears them, so they are announced politely.
  if (typeof toast.setAttribute === 'function') toast.setAttribute('role', 'status');
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-6px)';
    setTimeout(() => toast.remove(), 300);
  }, 3600);
}

// --- Shared dialog & tablist accessibility engine -------------------------
// WAI-ARIA dialog behaviour: focus moves into the dialog on open, Tab is trapped
// inside it, Escape closes it, and focus returns to whatever opened it. Tabs are
// wired with roving tabindex + Arrow/Home/End keys. Everything is strictly opt-in:
// it only touches nodes that really exist, so a missing element can never throw.
const FOCUSABLE_SELECTOR = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', 'iframe', '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');
const dialogOpeners = new WeakMap();

function focusablesIn(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    // Hidden (display:none / not rendered) controls are not tabbable. Only trust a
    // zero-rect result once the box tree exists; before that every rect list is empty.
    if (typeof el.getClientRects === 'function' && typeof document.body?.getClientRects === 'function'
      && document.body.getClientRects().length > 0 && el.getClientRects().length === 0) return false;
    return true;
  });
}

function focusFirstIn(root) {
  const [first] = focusablesIn(root);
  if (first && typeof first.focus === 'function') {
    first.focus();
    return true;
  }
  if (root && typeof root.focus === 'function') {
    root.setAttribute('tabindex', '-1');
    root.focus();
  }
  return false;
}

function openDialog(id, { focus = true } = {}) {
  const modal = document.getElementById(id);
  if (!modal) return null;
  if (modal.classList.contains('hidden')) {
    const opener = document.activeElement;
    if (opener && opener !== document.body && typeof document.contains === 'function' && document.contains(opener)) {
      dialogOpeners.set(modal, opener);
    }
  }
  modal.classList.remove('hidden');
  modal.dataset.dialogOpen = 'true';
  document.body.style.overflow = 'hidden';
  if (focus) {
    const target = focusFirstIn(modal);
    // If the dialog had no focusable child, at least move focus to the dialog itself.
    if (!target && typeof modal.focus === 'function') {
      modal.setAttribute('tabindex', '-1');
      modal.focus();
    }
  }
  return modal;
}

function closeDialog(id) {
  const modal = document.getElementById(id);
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  delete modal.dataset.dialogOpen;
  const anyOpen = Array.from(document.querySelectorAll('[data-dialog-open="true"]')).some((m) => m !== modal);
  if (!anyOpen) document.body.style.overflow = '';
  const opener = dialogOpeners.get(modal);
  dialogOpeners.delete(modal);
  if (opener && typeof opener.focus === 'function' && typeof document.contains === 'function' && document.contains(opener)) {
    opener.focus();
  }
}

function openDialogStack() {
  return Array.from(document.querySelectorAll('[data-dialog-open="true"]'));
}

function trapDialogFocus(event) {
  const stack = openDialogStack();
  if (!stack.length) return;
  const active = stack[stack.length - 1];
  const focusables = focusablesIn(active);
  if (!focusables.length) {
    event.preventDefault();
    if (typeof active.focus === 'function') active.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const current = document.activeElement;
  if (!active.contains(current)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return;
  }
  if (event.shiftKey && current === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && current === last) {
    event.preventDefault();
    first.focus();
  }
}

// Tabs: roving tabindex so a tablist is a single Tab stop, exactly as WAI-ARIA
// Authoring Practices prescribe. Activating a tab also selects its panel.
function syncTablistState(tablist, activeBtn) {
  if (!tablist) return;
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  const selected = activeBtn || tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
  tabs.forEach((tab) => {
    const on = tab === selected;
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.setAttribute('tabindex', on ? '0' : '-1');
  });
}

function initTablist(tablist) {
  if (!tablist || tablist.dataset.tablistReady === 'true') return;
  tablist.dataset.tablistReady = 'true';
  const tabsOf = () => Array.from(tablist.querySelectorAll('[role="tab"]')).filter((t) => !t.classList.contains('hidden'));
  syncTablistState(tablist);
  tablist.addEventListener('keydown', (event) => {
    const tabs = tabsOf();
    const current = document.activeElement;
    let next = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = tabs[(tabs.indexOf(current) + 1) % tabs.length];
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = tabs[(tabs.indexOf(current) - 1 + tabs.length) % tabs.length];
    else if (event.key === 'Home') next = tabs[0];
    else if (event.key === 'End') next = tabs[tabs.length - 1];
    if (!next || !tabs.includes(current)) return;
    event.preventDefault();
    next.focus();
    next.click();
    syncTablistState(tablist, next);
  });
  tablist.addEventListener('click', (event) => {
    const tab = typeof event.target.closest === 'function' ? event.target.closest('[role="tab"]') : null;
    if (tab && tablist.contains(tab)) syncTablistState(tablist, tab);
  });
}

function initAllTablists(scope = document) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  scope.querySelectorAll('[role="tablist"]').forEach(initTablist);
}

function setInlineError(show, message = '', details = '') {
  const banner = document.getElementById('inline-error-banner');
  const msgEl = document.getElementById('inline-error-msg');
  const detEl = document.getElementById('inline-error-details');
  if (!banner) return;
  if (show) {
    if (message && msgEl) msgEl.textContent = message;
    if (detEl) detEl.textContent = details || '';
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
    if (detEl) detEl.textContent = '';
  }
}

window.addEventListener('error', (e) => {
  setInlineError(true, 'A script error occurred while loading the desk.', e.message || 'Unknown error');
});

// =========================================================================
// LIVE MULTI-SOURCE PARALLEL FETCH ENGINE (INSTANT CACHE + SMART FAILOVER)
// =========================================================================
const PROVIDER_COOLDOWN_UNTIL = {};
const PROVIDER_FAIL_STREAK = {};
const PROVIDER_COOLDOWN_MS = 30000; // Short 30s cooldown only after 2 consecutive failures

// Read the last good rates snapshot written by persistCachedRates (null when absent/corrupt
// or outside the metal's domain — a cached garbage value must never paint the board).
function readCachedRates() {
  try {
    const raw = lsGet(STORAGE_KEYS.lastRates, '');
    if (!raw) return null;
    const cached = JSON.parse(raw);
    if (!cached || !Number.isFinite(cached.spotGold) || !Number.isFinite(cached.spotSilver) || !Number.isFinite(cached.usdInr)) return null;
    if (!spotInBand(cached.spotGold, 'gold') || !spotInBand(cached.spotSilver, 'silver')) return null;
    if (!validateUsdInr(cached.usdInr, null).ok) return null;
    // Discard legacy uncalibrated crypto-perpetual WS snapshots written by pre-v1.0.6 Admin builds.
    if (!cached.calibrated && typeof cached.goldSource === 'string' && /\bWS$/.test(cached.goldSource)) return null;
    return cached;
  } catch { return null; }
}

// Hydrate the board from the last good snapshot — but as CACHED data, never as a live tick.
// The old version left state.live.connected=true and lastSync empty; the subsequent REST
// refresh then looked like an intraday move, flashed the board and printed "updated 0s ago"
// for a snapshot that could be hours old. Now the snapshot carries its own timestamp, the
// staleness badge reflects its true age, and the first live refresh is a crisp first paint.
function hydrateCachedRates() {
  try {
    const cached = readCachedRates();
    if (!cached) return;
    state.live.spotGold = roundSpot(cached.spotGold);
    state.live.spotSilver = roundSpot(cached.spotSilver);
    state.live.usdInr = roundFxRate(cached.usdInr);
    state.live.lastFxSync = cached.ts || 0;
    state.live.usdInrAsOf = Number.isFinite(cached.usdInrAsOf) ? cached.usdInrAsOf : null;
    state.live.fxSource = typeof cached.fxSource === 'string' ? cached.fxSource : '';
    state.live.fxLive = Boolean(cached.fxLive);
    state.live.cachedTs = Number.isFinite(cached.ts) ? cached.ts : null;
    state.live.hydratedFromCache = true;
    // Adopt the city the shared snapshot was priced for (the Admin Desk stamps it), so a
    // restored board cannot show a different city — and therefore a different ₹ — than admin.
    if (cached.cityId && CITIES[cached.cityId] && cached.cityId !== state.cityId) {
      state.cityId = cached.cityId;
      const citySel = document.getElementById('location-select');
      if (citySel && citySel.value !== cached.cityId) citySel.value = cached.cityId;
    }
    // Baseline the restored board on the IST day the snapshot was actually stamped on — a
    // cache written yesterday must not be presented as today's open (see rollSessionBaseline).
    setSessionBaseline(state.live.spotGold, state.live.spotSilver, state.live.usdInr, state.live.cachedTs);
    state.prices = state.openPrices;
    // Deliberately NOT connected: nothing has been confirmed live yet.
    renderPriceCards(null, false);
    updateAllTools();
    updateRatesUpdatedLabel();
    renderLegacyCacheBanner(cached);
  } catch { /* ignore corrupt cache */ }
}

function persistCachedRates(spotGold, spotSilver, usdInr, force = false) {
  const now = Date.now();
  if (!force && now - state.ws.lastPersistTs < 5000) return;
  // Never persist a half-priced or out-of-domain snapshot: a restored board must only ever
  // repaint a previously coherent state (catalog prices and cached FX included).
  if (!spotInBand(spotGold, 'gold') || !spotInBand(spotSilver, 'silver')) return;
  if (!validateUsdInr(usdInr, null).ok) return;
  state.ws.lastPersistTs = now;
  try {
    // Persist a normalized (rounded) snapshot so a restore compares exactly equal to the live
    // values — no phantom flash, and the FX provenance/as-of travel with the numbers.
    const serialized = JSON.stringify({
      v: 2,
      calibrated: true,
      writer: 'customer',
      spotGold: roundSpot(spotGold),
      spotSilver: roundSpot(spotSilver),
      usdInr: roundFxRate(usdInr),
      usdInrAsOf: state.live.usdInrAsOf || null,
      fxSource: state.live.fxSource || '',
      fxLive: Boolean(state.live.fxLive),
      cityId: state.cityId,
      ts: now
    });
    lsSet(STORAGE_KEYS.lastRates, serialized);
    lsSet(STORAGE_KEYS.customerRates, serialized);
  } catch { /* ignore */ }
}

// A restored snapshot is authoritative only for its own moment: outside a short trust window
// (or before the market/noon-window capture) it is presented as a last-known reference rate.
function cachedSnapshotIsFresh(ts = state.live.cachedTs, now = Date.now()) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return false;
  return now - t <= CACHED_TRUST_MS;
}

function renderLegacyCacheBanner(cached) {
  const banner = document.getElementById('cache-notice');
  if (!banner) return;
  const ts = Number(cached && cached.ts);
  const ageLabel = Number.isFinite(ts) ? formatRelativeAge(Date.now() - ts) : '';
  const msg = document.getElementById('cache-notice-text');
  if (msg) {
    msg.textContent = cachedSnapshotIsFresh(ts)
      ? `Showing the last saved rates from ${ageLabel} — confirming live prices…`
      : `Offline: showing rates saved ${ageLabel || 'earlier'}. These are NOT live prices — open the Rates screen with internet to reconnect.`;
  }
  banner.classList.toggle('hidden', false);
  banner.dataset.stale = cachedSnapshotIsFresh(ts) ? 'trusted' : 'stale';
}

function clearLegacyCacheBanner() {
  const banner = document.getElementById('cache-notice');
  if (banner) banner.classList.add('hidden');
}

async function fetchWithTimeout(url, timeoutMs = 2600, externalSignal = null) {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    // Wall-clock round-trip for this provider, used by diagnostics and the speed readout.
    const endedAt = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    return { json, ms: Math.max(0, Math.round(endedAt - startedAt)) };
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

function firstFulfilled(promises, raceController = null) {
  return new Promise((resolve, reject) => {
    const errors = new Array(promises.length);
    let rejectedCount = 0;
    let settled = false;
    promises.forEach((p, idx) => {
      Promise.resolve(p).then((val) => {
        if (settled) return;
        settled = true;
        if (raceController) raceController.abort();
        resolve(val);
      }, (err) => {
        errors[idx] = err && err.message ? err.message : String(err);
        rejectedCount += 1;
        if (!settled && rejectedCount === promises.length) {
          reject(new Error(errors.join(' | ')));
        }
      });
    });
  });
}

// Record a provider success / failure and park a provider for a short cooldown after
// two consecutive failures so one blocked host cannot slow every later refresh.
function noteProviderOk(name) {
  PROVIDER_FAIL_STREAK[name] = 0;
  delete PROVIDER_COOLDOWN_UNTIL[name];
}

function noteProviderFail(name) {
  PROVIDER_FAIL_STREAK[name] = (PROVIDER_FAIL_STREAK[name] || 0) + 1;
  if (PROVIDER_FAIL_STREAK[name] >= 2) {
    PROVIDER_COOLDOWN_UNTIL[name] = Date.now() + PROVIDER_COOLDOWN_MS;
  }
}

// Hedge a single tier: every provider is asked at once and the first valid value wins.
// Requests that lose the race are aborted, so a dead/blocked host costs nothing.
// `guard` (optional) is a per-metal domain + jump check applied to a decoded quote before it is
// accepted. It is passed explicitly (never shared through module state) because the gold and
// silver ladders run concurrently and must not see each other's guard. FX keeps its own
// validateUsdInr guard inside commitFxRate.
function raceTier(tier, timeoutMs, guard = null) {
  if (tier.length === 1) {
    const p = tier[0];
    return (async () => {
      try {
        const fetched = await fetchWithTimeout(p.url, timeoutMs);
        const val = p.parse(fetched.json);
        if (!(Number.isFinite(val) && val > 0)) throw new Error('invalid value');
        if (guard) {
          const g = guard(val);
          if (!g.ok) throw new Error(`rejected (${g.reason}: ${val})`);
        }
        noteProviderOk(p.name);
        return { val, source: p.name, asOf: extractFxAsOf(p, fetched.json), live: !!p.live,
          ms: Number.isFinite(fetched.ms) ? fetched.ms : 0 };
      } catch (err) {
        noteProviderFail(p.name);
        const reason = err && err.name === 'AbortError' ? 'timeout' : (err && err.message ? err.message : 'blocked');
        throw new Error(`${p.name}: ${reason}`);
      }
    })();
  }
  const raceController = new AbortController();
  return firstFulfilled(tier.map(async (p) => {
    try {
      const fetched = await fetchWithTimeout(p.url, timeoutMs, raceController.signal);
      const val = p.parse(fetched.json);
      if (Number.isFinite(val) && val > 0) {
        if (guard) {
          const g = guard(val);
          if (!g.ok) throw new Error(`rejected (${g.reason}: ${val})`);
        }
        noteProviderOk(p.name);
        return { val, source: p.name, asOf: extractFxAsOf(p, fetched.json), live: !!p.live,
          ms: Number.isFinite(fetched.ms) ? fetched.ms : 0 };
      }
      throw new Error('invalid value');
    } catch (err) {
      if (!raceController.signal.aborted) noteProviderFail(p.name);
      const reason = err && err.name === 'AbortError' ? 'timeout' : (err && err.message ? err.message : 'blocked');
      throw new Error(`${p.name}: ${reason}`);
    }
  }), raceController);
}

// HEDGED TIER LADDER — the reason the desk paints fast on a real phone.
//
// The old loop awaited tier 0 to fully fail (2.2s) before even asking tier 1, then tier 1
// again (3.5s), so anything blocking the tier-0 hosts (ad-blockers, Jio/Airtel DNS, an
// office firewall) pushed the first price to ~6s and a captive-portal/offline load to ~11s.
// Now the next tier is launched as soon as the faster tier has not answered within a short
// hedge delay, so a healthy fallback returns in well under a second while the live tier
// simply wins the race (its result is used) when it does answer.
async function fetchFromTiers(tiers, forceAll = false, onUpgrade = null, guard = null) {
  const now = Date.now();
  const usable = [];
  for (let tIdx = 0; tIdx < tiers.length; tIdx++) {
    const tier = forceAll
      ? tiers[tIdx]
      : tiers[tIdx].filter((p) => !PROVIDER_COOLDOWN_UNTIL[p.name] || PROVIDER_COOLDOWN_UNTIL[p.name] <= now);
    if (tier.length) usable.push({ tier, tIdx });
  }
  // All providers cooling down (e.g. a whole network outage) — try everything once.
  if (usable.length === 0) {
    if (forceAll) throw new Error('All feeds unavailable');
    return fetchFromTiers(tiers, true, onUpgrade, guard);
  }

  // Tier 0 is the freshest feed; give it the longest window. Lower tiers are hedged in
  // quickly, and while nothing has been shown yet the whole ladder gets 2.5s per rung so
  // a slow-but-alive network still lands the first paint instead of an indefinite skeleton.
  const coldStart = !state.live.usdInr || !state.live.spotGold || !state.live.spotSilver;
  const timeoutFor = (rank) => {
    const base = rank === 0 ? 2200 : 2500;
    return coldStart ? base : Math.min(base, 1600);
  };
  const hedgeFor = (rank) => {
    const base = rank === 0 ? 700 : 600;
    return coldStart ? base : Math.min(base, 500);
  };

  const tierErrors = [];
  // `onUpgrade` (optional) receives the value from a fresher tier if one lands AFTER a
  // slower tier already answered. That lets the board paint the moment a fallback responds
  // and still climb back to the live feed a heartbeat later, instead of showing the stale
  // number until the next 30s sync.
  return new Promise((resolve, reject) => {
    let launched = 0;   // how many rungs have been asked
    let settled = 0;    // how many asked rungs have replied (ok or failed)
    let done = false;
    let bestRank = Infinity;
    let hedgeTimer = null;

    const stopHedge = () => {
      if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
    };

    // Nothing is left to ask and nothing is still in flight → the ladder has failed.
    const failIfExhausted = () => {
      if (done || settled < launched) return;
      if (launched < usable.length) { stopHedge(); launch(launched); return; }
      done = true;
      stopHedge();
      reject(new Error(tierErrors.join(' | ') || 'All feeds unavailable'));
    };

    const launch = (rank) => {
      if (done || rank >= usable.length) return;
      // Guard against a rung being asked twice (hedge timer + failure of an earlier rung).
      if (rank < launched) return;
      const { tier } = usable[rank];
      launched = Math.max(launched, rank + 1);
      raceTier(tier, timeoutFor(rank), guard).then(
        (res) => {
          settled += 1;
          if (rank >= bestRank) return;
          bestRank = rank;
          if (!done) {
            done = true;
            stopHedge();
            resolve(res);
          } else if (typeof onUpgrade === 'function') {
            // Slow rung replying after a faster one already answered: it is fresher, so
            // hand it over as an upgrade instead of throwing the result away.
            try { onUpgrade(res); } catch { /* never let a repaint break the ladder */ }
          }
        },
        (err) => {
          tierErrors.push(err && err.message ? err.message : String(err));
          settled += 1;
          failIfExhausted();
        }
      );
    };

    // Ask everyone a healthy device has, but do not wait for a blocked host to time out.
    launch(0);
    const armHedge = (rank) => {
      if (rank >= usable.length) return;
      hedgeTimer = setTimeout(() => {
        hedgeTimer = null;
        if (done) return;
        launch(rank + 1);
        armHedge(rank + 1);
      }, hedgeFor(rank));
    };
    armHedge(0);
  });
}

// =========================================================================
// LIVE USD/INR ENGINE — every rupee price on the desk is calculated from the
// freshest live mid-market USD/INR rate, never a stale daily fix.
// =========================================================================
// The live mid-market tier is retried every minute even while a daily fallback
// rate is held, so the desk climbs back to live FX as soon as the feed returns.
// Daily reference tiers are consulted only when no rate is held yet or the held
// rate has gone stale (> FX_REFRESH_MS) — they are a safety net, not the source.
// A single in-flight attempt is shared by the metal sync and the 60s heartbeat,
// so they never race each other or clobber a fresher rate with a stale one.
let fxInFlight = null;

// Cold-load FX resolution: race the live mid-market tier while the daily reference ladder
// is hedged in after a short delay. Without this, a blocked live-FX host (ad-blocker, ISP
// DNS, office firewall) kept every rupee price on skeletons for the full 2.2s timeout and
// then a second 3.5s fallback — the single biggest reason "prices take forever to load".
// The live quote still wins whenever it answers first; daily feeds only fill the gap.
// Committed-rate helper: applies a validated quote to the board. `soft` upgrades (a live
// quote landing after a daily fallback already painted) never reject the whole attempt —
// a bad upgrade is simply dropped and the held rate stays.
function commitFxRate(res, soft = false) {
  const check = validateUsdInr(res.val, state.live.usdInr);
  if (!check.ok) {
    if (soft) { console.warn(`USD/INR upgrade from ${res.source || 'feed'} rejected (${check.reason})`); return false; }
    return check;
  }
  state.live.lastFxSync = Date.now();
  state.live.fxSource = res.source || '';
  state.live.fxLive = !!res.live;
  state.live.usdInrAsOf = res.asOf || null;
  const moved = state.live.usdInr !== check.value;
  state.live.usdInr = check.value;
  // Rupee moved → reprice gold & silver immediately; don't wait for the next metal sync.
  if (moved) applyLiveFxToPrices();
  return check;
}

function fetchFxWithHedge() {
  return new Promise((resolve) => {
    let done = false;
    let dailyStarted = false;
    let dailySettled = false;
    let liveSettled = false;
    let hedgeTimer = null;
    let paintedDaily = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
      resolve(res);
    };
    const startDailyLadder = () => {
      if (dailyStarted || done) return;
      dailyStarted = true;
      if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
      fetchFromTiers(FX_TIERS.slice(1)).then(
        (res) => { dailySettled = true; paintedDaily = true; finish(res); },
        () => { dailySettled = true; if (liveSettled) finish(null); }
      );
    };
    // Live tier answers first → used. Live tier errors → daily ladder starts at once (or
    // finishes null if daily already failed). Live tier is merely slow/blocked → daily ladder
    // starts at the hedge delay, and the live quote is applied as a soft upgrade if it arrives.
    fetchFromTiers([FX_TIERS[0]], false, (fresh) => {
      if (paintedDaily) commitFxRate(fresh, true);
    }).then(
      (res) => {
        liveSettled = true;
        if (!done) finish(res);
        else if (paintedDaily) commitFxRate(res, true);
      },
      () => { liveSettled = true; if (dailySettled) finish(null); else startDailyLadder(); }
    );
    hedgeTimer = setTimeout(startDailyLadder, FX_DAILY_HEDGE_MS);
  });
}

function refreshLiveFx(force = false) {
  if (fxInFlight) return fxInFlight;
  const now = Date.now();
  const haveRate = Number.isFinite(state.live.usdInr) && state.live.usdInr > 0;
  if (!force && haveRate && now - state.live.lastFxAttempt < FX_LIVE_REFRESH_MS) {
    return Promise.resolve(state.live.usdInr);
  }
  state.live.lastFxAttempt = now;
  state.live.isFxFetching = true;
  fxInFlight = (async () => {
    try {
      // Always race the live mid-market providers first. Daily reference feeds are only
      // asked when no usable rate is held or the held rate has gone stale.
      const stale = !haveRate || now - state.live.lastFxSync > FX_REFRESH_MS;
      let res = null;
      if (stale) {
        // Cold load / stale rate: hedge the live tier against the daily ladder. The live
        // tier keeps its preferred timeout, but a blocked live host no longer keeps the
        // whole board on skeletons — a healthy daily feed answers inside the hedge window
        // and the live quote still wins the race whenever it does arrive.
        res = await fetchFxWithHedge();
      } else {
        try { res = await fetchFromTiers([FX_TIERS[0]]); } catch { res = null; }
      }
      if (!res) {
        if (haveRate) return state.live.usdInr; // keep last good rate, retry live next minute
        throw new Error('USD/INR feeds unavailable');
      }
      const check = commitFxRate(res);
      if (!check || check.ok === false) {
        // Keep previous valid FX rate; the next minute's attempt retries the live tier.
        if (haveRate) {
          console.warn(`USD/INR from ${res.source || 'feed'} rejected (${check && check.reason}: ${res.val}) — keeping ₹${state.live.usdInr.toFixed(2)}`);
          return state.live.usdInr;
        }
        throw new Error(`USD/INR ${res.val} rejected (${check && check.reason})`);
      }
      return check.value;
    } finally {
      state.live.isFxFetching = false;
      fxInFlight = null;
    }
  })();
  return fxInFlight;
}

// Reprice the whole INR board (gold + silver, every purity) the moment the live
// rupee rate changes, so prices never lag the FX feed waiting for a metal sync.
function applyLiveFxToPrices() {
  const live = livePaintState();
  if (!Number.isFinite(live.fx) || (!live.hasGold && !live.hasSilver)) return;
  const prevPrices = state.prices;
  const nextPrices = computeCityPrices(state.cityId, state.live.spotGold, state.live.spotSilver, state.live.usdInr);
  const moved = !prevPrices
    || (live.hasGold && prevPrices.spotGold !== nextPrices.spotGold)
    || (live.hasSilver && prevPrices.spotSilver !== nextPrices.spotSilver)
    || prevPrices.usdInr !== nextPrices.usdInr;
  if (!moved) return;
  state.prices = nextPrices;
  if (typeof productAdmin !== 'undefined' && productAdmin.lightboxItem) renderProductBreakup();
  state.live.lastSync = new Date();
  // Chart history needs a complete pair; a half-painted frame must not plant NaN points.
  const lastHist = state.history[state.history.length - 1];
  if (live.hasGold && live.hasSilver && (!lastHist || lastHist.spotGold !== nextPrices.spotGold || lastHist.spotSilver !== nextPrices.spotSilver || lastHist.usdInr !== nextPrices.usdInr)) {
    state.history.push({
      time: fmtTime(state.live.lastSync),
      spotGold: nextPrices.spotGold,
      spotSilver: nextPrices.spotSilver,
      usdInr: nextPrices.usdInr
    });
    if (state.history.length > 80) state.history.shift();
  }
  const flashDir = (prev, next) => (!Number.isFinite(prev) || !Number.isFinite(next) ? null : (next === prev ? null : (next > prev ? 1 : -1)));
  const goldFlashDir = state.marketMode === 'INR'
    ? flashDir(prevPrices && prevPrices.gold999, nextPrices.gold999)
    : flashDir(prevPrices && prevPrices.spotGold, nextPrices.spotGold);
  const silverFlashDir = state.marketMode === 'INR'
    ? flashDir(prevPrices && prevPrices.silver999, nextPrices.silver999)
    : flashDir(prevPrices && prevPrices.spotSilver, nextPrices.spotSilver);
  renderPriceCards({ gold: goldFlashDir, silver: silverFlashDir }, false);
  updateRatesUpdatedLabel();
  if (state.activeView === 'charts') renderChart();
  if (state.activeView === 'tools') updateAllTools();
  if (state.activeView === 'news') renderNewsTicker();
  persistCachedRates(state.live.spotGold, state.live.spotSilver, state.live.usdInr);
}

// Dedicated heartbeat for live USD/INR, independent of the metal-sync cadence
// (WS basis syncs run every 30s and REST can back off to 60s) — the rupee rate
// stays fresh no matter what the metal feeds are doing. Paused while tab is hidden.
function scheduleFxSync() {
  if (state.live.fxTimerId) {
    clearTimeout(state.live.fxTimerId);
    state.live.fxTimerId = null;
  }
  if (document.hidden) return;
  state.live.fxTimerId = setTimeout(() => {
    state.live.fxTimerId = null;
    scheduleFxSync();
    refreshLiveFx(false).catch(() => { /* keep last good rate */ });
  }, FX_LIVE_REFRESH_MS);
}

// A half-painted board is still a faster board. Gold and silver are fetched from independent
// hosts, so holding the first frame until BOTH land doubled the cold-start wait whenever one
// feed was slow (a blocked tier-0 host, a throttled phone network). The metal that has not
// landed yet renders as "₹--" — fmtINR's placeholder — and fills in the moment its own quote
// arrives. The rupee rate is still mandatory: every ₹ figure on the board derives from it.
function livePaintState() {
  const gold = Number.isFinite(state.live.spotGold) ? state.live.spotGold : NaN;
  const silver = Number.isFinite(state.live.spotSilver) ? state.live.spotSilver : NaN;
  const fx = Number.isFinite(state.live.usdInr) ? state.live.usdInr : NaN;
  const hasGold = Number.isFinite(gold);
  const hasSilver = Number.isFinite(silver);
  return { gold, silver, fx, hasGold, hasSilver };
}

function paintLiveSnapshot(metal = null) {
  if (metal) state.live[`${metal}Landed`] = true; // price alerts ignore a metal until its live quote arrives
  const live = livePaintState();
  if (!Number.isFinite(live.fx)) return;
  if (!live.hasGold && !live.hasSilver) return;
  // A restored snapshot may fill the metal that has not arrived yet; otherwise that half
  // simply keeps its placeholder until its own feed lands.
  if (!live.hasGold || !live.hasSilver) {
    const cached = readCachedRates();
    if (cached) {
      if (!live.hasGold && Number.isFinite(cached.spotGold)) { state.live.spotGold = cached.spotGold; live.gold = cached.spotGold; live.hasGold = true; }
      if (!live.hasSilver && Number.isFinite(cached.spotSilver)) { state.live.spotSilver = cached.spotSilver; live.silver = cached.spotSilver; live.hasSilver = true; }
    }
  }
  const prevPrices = state.prices;
  const nextPrices = computeCityPrices(state.cityId, live.gold, live.silver, live.fx);
  const changed = !prevPrices
    || (live.hasGold && prevPrices.spotGold !== nextPrices.spotGold)
    || (live.hasSilver && prevPrices.spotSilver !== nextPrices.spotSilver)
    || prevPrices.usdInr !== nextPrices.usdInr;
  if (!changed) return;
  const firstPaint = !prevPrices;
  if (!state.sessionOpen && live.hasGold && live.hasSilver) {
    setSessionBaseline(live.gold, live.silver, live.fx);
  }
  state.prices = nextPrices;
  if (typeof productAdmin !== 'undefined' && productAdmin.lightboxItem) renderProductBreakup();
  const flash = (prev, next) => (!Number.isFinite(prev) || !Number.isFinite(next) ? null : (next === prev ? null : (next > prev ? 1 : -1)));
  const goldDir = state.marketMode === 'INR' ? flash(prevPrices && prevPrices.gold999, nextPrices.gold999) : flash(prevPrices && prevPrices.spotGold, nextPrices.spotGold);
  const silverDir = state.marketMode === 'INR' ? flash(prevPrices && prevPrices.silver999, nextPrices.silver999) : flash(prevPrices && prevPrices.spotSilver, nextPrices.spotSilver);
  renderAllViews(firstPaint
    ? { gold: null, silver: null }
    : {
        // Only the feed that just landed flashes, so a half-updated board never looks
        // like the other metal moved too.
        gold: metal === 'silver' ? null : goldDir,
        silver: metal === 'gold' ? null : silverDir
      }, firstPaint);
}

// Once a complete board exists, a slow currency feed must not delay the next
// metal poll. On first connection we still wait for FX so status and retry logic
// cannot claim a complete board before the rupee rate arrives.
async function settleMarketSync(goldPromise, silverPromise, fxPromise, waitForFx) {
  const fxResult = Promise.resolve(fxPromise).then(
    (value) => ({ status: 'fulfilled', value }),
    (reason) => ({ status: 'rejected', reason })
  );
  const [gold, silver] = await Promise.allSettled([goldPromise, silverPromise]);
  return [gold, silver, waitForFx ? await fxResult : { status: 'pending' }];
}

async function syncLiveAPIs(isManual = false, isInitialConnect = false) {
  if (state.live.isFetching) return;
  state.live.isFetching = true;
  const syncStartedAt = (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();

  try {
    if (isInitialConnect) {
      state.live.status = 'connecting';
      setInlineError(false);
      renderLiveStatusUI();
    }

    // Each metal paints the moment ITS value lands (gold and silver feeds are separate
    // hosts, so silver no longer waits on a gold host that is slow or blocked).
    // Paint only becomes possible once we hold metal + USD/INR.
    //
    // The ladder is guarded per metal: a quote outside the metal's USD/oz domain, or a jump
    // larger than any real intraday move, is rejected so one bad vendor print cannot reprice
    // the whole shop board. The guard compares against the last live value, not the restored
    // offline snapshot, so a genuine overnight gap is still accepted (see hydrateCachedRates).
    const goldGuard = (val) => acceptSpot(val, 'gold', state.live.lastLiveTs ? state.live.spotGold : null);
    const goldPromise = fetchFromTiers(GOLD_TIERS, false, (res) => {
      // A fresher tier answered after the fallback that painted first: correct the board.
      state.live.goldSource = res.source;
      state.live.spotGold = res.val;
      state.live.lastLiveTs = Date.now();
      state.live.hydratedFromCache = false;
      paintLiveSnapshot('gold');
    }, goldGuard)
      .then((res) => {
        state.live.goldSource = res.source;
        state.live.spotGold = res.val;
        state.live.lastLiveTs = Date.now();
        state.live.hydratedFromCache = false;
        paintLiveSnapshot('gold');
        return res.val;
      })
      .catch((err) => {
        state.live.goldSource = '';
        throw err;
      });

    const silverGuard = (val) => acceptSpot(val, 'silver', state.live.lastLiveTs ? state.live.spotSilver : null);
    const silverPromise = fetchFromTiers(SILVER_TIERS, false, (res) => {
      state.live.spotSilver = res.val;
      state.live.hydratedFromCache = false;
      paintLiveSnapshot('silver');
    }, silverGuard)
      .then((res) => {
        state.live.spotSilver = res.val;
        state.live.hydratedFromCache = false;
        paintLiveSnapshot('silver');
        return res.val;
      })
      .catch((err) => {
        throw err;
      });

    // USD/INR is owned by the dedicated live FX engine: live mid-market first,
    // retried every second, daily reference feeds only backstopping a stale rate.
    // It reprices the board itself via applyLiveFxToPrices, so no extra paint here.
    const fxPromise = refreshLiveFx(isInitialConnect || isManual);

    const [goldRes, silverRes, fxRes] = await settleMarketSync(
      goldPromise, silverPromise, fxPromise, !state.live.connected
    );
    const havePrices = Number.isFinite(state.live.spotGold) && Number.isFinite(state.live.spotSilver) && Number.isFinite(state.live.usdInr);
    const goldOk = goldRes.status === 'fulfilled';
    const silverOk = silverRes.status === 'fulfilled';

    // At least one metal landed: the desk is live, even if the other metal's feed is blocked.
    if (goldOk || silverOk) {
      // state.live.usdInr is owned by refreshLiveFx (it may already have applied a
      // fresher rate mid-sync); FX continues independently once connected.
      state.live.lastSync = new Date();
      state.live.status = havePrices ? 'live' : 'connecting';
      state.live.restFailStreak = 0;
      // Wall-clock time for this metal sync (and FX on initial connection), rounded to
      // whole milliseconds for the footer and the on-device diagnostics.
      const elapsedMs = Math.max(0, Math.round(((typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now()) - syncStartedAt));
      state.live.lastFetchMs = elapsedMs;
      if (typeof recordVital === 'function') recordVital('fetch', elapsedMs);

      const firstEverConnect = !state.live.connected;
      // Only claim a live connection once the board can actually be priced. A metal feed
      // without the rupee rate must not stop the retry/FX loops from finishing the job.
      state.live.connected = havePrices;
      if (havePrices) state.live.retryAttempt = 0;
      setInlineError(false);
      if (havePrices) {
        paintLiveSnapshot();
        checkPriceAlerts(); // a live quote equal to the saved one repaints nothing
        state.live.lastSync = new Date();
        state.live.cachedTs = null;
        state.live.lastLiveTs = Date.now();
        clearLegacyCacheBanner();
        // Record the snapshot point for the chart history.
        state.history.push({
          time: fmtTime(state.live.lastSync),
          spotGold: state.live.spotGold,
          spotSilver: state.live.spotSilver,
          usdInr: state.live.usdInr
        });
        if (state.history.length > 40) state.history.shift();
      }
      persistCachedRates(state.live.spotGold, state.live.spotSilver, state.live.usdInr);

      if (!state.sessionOpen && havePrices) {
        setSessionBaseline(state.live.spotGold, state.live.spotSilver, state.live.usdInr);
      }

      // Calibrate spot-to-perpetual basis so real-time WS ticks stay locked to exact physical
      // XAU/XAG. A raw crypto-perpetual tick is never a fallback for spot: if it cannot be
      // calibrated to an accepted REST quote, it is recorded for the next calibration but is
      // not allowed to move the customer-facing board.
      state.ws.basisGold = goldOk && Number.isFinite(state.ws.rawGold) && state.ws.rawGold > 0
        ? calibrateWsBasis(state.live.spotGold, state.ws.rawGold, 'gold')
        : null;
      state.ws.basisSilver = silverOk && Number.isFinite(state.ws.rawSilver) && state.ws.rawSilver > 0
        ? calibrateWsBasis(state.live.spotSilver, state.ws.rawSilver, 'silver')
        : null;

      // Board repaint (history, flash colours, tools, charts) already happened inside
      // paintLiveSnapshot() for each metal as it landed, and inside the FX engine for the
      // rupee. Nothing left to paint here — just reflect status.
      // Always repaint the status pill once the settle has decided the status:
      // the per-metal paints above rendered it as "connecting", and the final
      // paintLiveSnapshot() returns early when nothing changed, so gating this
      // on !havePrices left the pill stuck on "Connecting..." after a
      // successful sync (visible whenever the market is closed and no later
      // tick repaints the board).
      renderLiveStatusUI();
      renderFooterSyncMeta();

      if (firstEverConnect && !document.hidden) {
        connectLiveWebSocket();
      }

      if (isManual) {
        const fxNote = fxFreshness(state.live.usdInrAsOf, state.live.fxLive).live
          ? ' (live)'
          : (() => { const a = fmtFxAsOf(state.live.usdInrAsOf); return a ? ` (as of ${a})` : ''; })();
        const goldPart = havePrices ? `Gold ${fmtUSD(state.prices.spotGold)}/oz` : 'Gold feed unavailable';
        const fxPart = Number.isFinite(state.live.usdInr) ? `USD/INR ₹${state.live.usdInr.toFixed(2)}${fxNote}` : 'USD/INR unavailable';
        showToast(`Live rates synced: ${goldPart} · ${fxPart}`, 'success');
      }
    } else {
      state.live.status = 'offline';
      state.live.restFailStreak = Math.min((state.live.restFailStreak || 0) + 1, 5);
      renderLiveStatusUI();
      const diag = [
        goldRes.status === 'rejected' ? `XAU failed (${goldRes.reason && goldRes.reason.message})` : 'XAU ok',
        silverRes.status === 'rejected' ? `XAG failed (${silverRes.reason && silverRes.reason.message})` : 'XAG ok',
        fxRes.status === 'rejected' ? `FX failed (${fxRes.reason && fxRes.reason.message})` : (fxRes.status === 'pending' ? 'FX pending' : 'FX ok')
      ].join(' · ');

      if (!state.live.connected) {
        setInlineError(
          true,
          'Could not reach live market feeds. Open this file in Chrome (not Android HTML Viewer) and verify internet access.',
          diag
        );
      } else if (isManual) {
        showToast('Live refresh failed — keeping last live snapshot.', 'alert');
      }
    }
  } finally {
    state.live.isFetching = false;
    if (state.live.connected && !document.hidden) {
      const elapsed = Math.max(0, Math.round(((typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now()) - syncStartedAt));
      scheduleAutoSync(elapsed);
    } else if (!state.live.connected && !document.hidden) {
      // Never connected yet: retry on the fast cadence instead of going quiet after one
      // failure, otherwise a single slow/blocked attempt leaves the desk on skeletons.
      scheduleRetrySync();
    }
  }
}

function scheduleRetrySync() {
  if (state.live.timerId) {
    clearTimeout(state.live.timerId);
    state.live.timerId = null;
  }
  if (state.live.connected || document.hidden) return;
  const attempt = state.live.retryAttempt = Math.min((state.live.retryAttempt || 0) + 1, 4);
  state.live.timerId = setTimeout(() => {
    state.live.timerId = null;
    syncLiveAPIs(false, false);
  }, Math.min(15000, 1000 * Math.pow(2, attempt - 1)));
}

function scheduleAutoSync(elapsedMs = 0) {
  if (state.live.timerId) {
    clearTimeout(state.live.timerId);
    state.live.timerId = null;
  }
  if (state.live.connected && !document.hidden) {
    // Poll actual spot providers at the target cadence, with backoff on failures.
    const backoffMult = Math.pow(2, Math.min(state.live.restFailStreak || 0, 4));
    const fallbackInterval = state.live.restFailStreak
      ? Math.min(REST_MAX_BACKOFF_MS, 1000 * backoffMult)
      : REST_FALLBACK_MS;
    const target = state.marketAnyOpen ? fallbackInterval : 60000;
    const delay = Math.max(0, target - elapsedMs);
    state.live.timerId = setTimeout(() => {
      syncLiveAPIs(false, false);
    }, delay);
  }
}

// =========================================================================
// SIMULTANEOUS 2-EXCHANGE WEBSOCKET RACE (OKX 10ms + BYBIT 10ms)
// =========================================================================
// Crypto perpetuals are derivatives, not XAU/USD or XAG/USD spot. A fixed
// basis cannot guarantee their movements track spot, so never use them to price
// the board or renew its freshness. Only the REST spot feeds may do that.
function applyWsTick(symbol, midPrice, providerName) {
  return false;
}

function clearWsTimers() {
  state.ws.pingTimers.forEach((id) => clearInterval(id));
  state.ws.pingTimers = [];
  if (state.ws.raceFallbackTimer) { clearTimeout(state.ws.raceFallbackTimer); state.ws.raceFallbackTimer = null; }
  if (state.ws.reconnectTimer) { clearTimeout(state.ws.reconnectTimer); state.ws.reconnectTimer = null; }
}

// A basis belongs to the active derivative stream. Do not carry it across a provider switch,
// reconnect, or market close — the next physical REST refresh must establish a fresh one.
function clearWsSpotCalibration() {
  state.ws.rawGold = null;
  state.ws.rawSilver = null;
  state.ws.basisGold = null;
  state.ws.basisSilver = null;
}

function closeLosingSockets(keepSocket) {
  clearWsSpotCalibration();
  state.ws.sockets = state.ws.sockets.filter((entry) => {
    if (entry.ws === keepSocket) return true;
    if (entry.pingId) clearInterval(entry.pingId);
    try { entry.ws.onclose = null; entry.ws.onmessage = null; entry.ws.close(); } catch { /* ignore */ }
    return false;
  });
}

function spawnWsProvider(prov) {
  try {
    const ws = new WebSocket(prov.url);
    const entry = { ws, prov, pingId: null, gotGold: false, gotSilver: false };
    state.ws.sockets.push(entry);

    ws.onopen = () => {
      if (prov.type === 'okx') {
        ws.send(JSON.stringify({
          op: 'subscribe',
          args: [
            { channel: 'bbo-tbt', instId: 'XAU-USDT-SWAP' },
            { channel: 'bbo-tbt', instId: 'XAG-USDT-SWAP' }
          ]
        }));
        entry.pingId = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try { ws.send('ping'); } catch { /* ignore */ }
          }
        }, 20000);
        state.ws.pingTimers.push(entry.pingId);
      } else if (prov.type === 'bybit') {
        ws.send(JSON.stringify({
          op: 'subscribe',
          args: ['orderbook.1.XAUUSDT']
        }));
        entry.pingId = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try { ws.send('{"op":"ping"}'); } catch { /* ignore */ }
          }
        }, 18000);
        state.ws.pingTimers.push(entry.pingId);
      }
    };

    ws.onmessage = (evt) => {
      const raw = evt.data;
      if (raw === 'pong' || typeof raw !== 'string') return;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      let sym = '';
      let bid = NaN;
      let ask = NaN;

      if (prov.type === 'okx') {
        if (!msg || !msg.arg || !Array.isArray(msg.data) || msg.data.length === 0) return;
        const inst = msg.arg.instId || '';
        sym = inst.startsWith('XAU-') ? 'XAU' : (inst.startsWith('XAG-') ? 'XAG' : '');
        const row = msg.data[0];
        bid = Number(row && row.bids && row.bids[0] && row.bids[0][0]);
        ask = Number(row && row.asks && row.asks[0] && row.asks[0][0]);
      } else if (prov.type === 'bybit') {
        if (!msg || !msg.topic || !msg.data) return;
        if (msg.topic === 'orderbook.1.XAUUSDT') {
          sym = 'XAU';
          const bArr = msg.data.b;
          const aArr = msg.data.a;
          bid = Number(bArr && bArr[0] && bArr[0][0]);
          ask = Number(aArr && aArr[0] && aArr[0][0]);
        }
      }

      if (!sym || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return;

      if (sym === 'XAU') entry.gotGold = true;
      if (sym === 'XAG') entry.gotSilver = true;

      // First exchange to deliver a tick becomes active immediately; once a dual-asset exchange delivers both XAU+XAG, close all slower racers!
      if (!state.ws.connected) {
        state.ws.connected = true;
        state.ws.reconnectAttempt = 0;
        state.ws.winnerName = prov.name;
        scheduleAutoSync();
      }

      if (prov.hasBoth && entry.gotGold && entry.gotSilver && state.ws.sockets.length > 1) {
        state.ws.winnerName = prov.name;
        lsSet(STORAGE_KEYS.fastWs, prov.name);
        closeLosingSockets(ws);
      }

      applyWsTick(sym, (bid + ask) / 2, prov.name);
    };

    ws.onerror = () => {
      try { ws.close(); } catch { /* ignore */ }
    };

    ws.onclose = () => {
      if (entry.pingId) clearInterval(entry.pingId);
      state.ws.sockets = state.ws.sockets.filter((e) => e !== entry);
      if (state.ws.sockets.length === 0) {
        const wasConnected = state.ws.connected;
        state.ws.connected = false;
        state.ws.winnerName = '';
        state.ws.ticksPerSec = 0;
        clearWsSpotCalibration();
        renderFooterSyncMeta();
        if (wasConnected && state.live.connected && !document.hidden) {
          scheduleAutoSync();
        }
        if (!document.hidden) {
          const backoff = Math.min(12000, 800 * Math.pow(2, state.ws.reconnectAttempt));
          state.ws.reconnectAttempt = Math.min(state.ws.reconnectAttempt + 1, 4);
          state.ws.reconnectTimer = setTimeout(connectLiveWebSocket, backoff);
        }
      }
    };
  } catch { /* ignore socket construction failure */ }
}

function connectLiveWebSocket() {
  // No derivative stream is used for spot pricing. REST polling remains active.
}

function disconnectLiveWebSocket() {
  clearWsTimers();
  clearWsSpotCalibration();
  state.ws.sockets.forEach((entry) => {
    if (entry.pingId) clearInterval(entry.pingId);
    try { entry.ws.onclose = null; entry.ws.onmessage = null; entry.ws.close(); } catch { /* ignore */ }
  });
  state.ws.sockets = [];
  state.ws.connected = false;
  state.ws.winnerName = '';
  state.ws.ticksPerSec = 0;
  renderFooterSyncMeta();
}

// =========================================================================
// STATUTORY RATES — data-driven import duty + GST (with an offline cache)
// =========================================================================
// A duty/GST change is a data edit in catalog/statutory-rates.json. The desk validates what it
// loads (range + plausibility vs the compiled defaults), caches the good copy for offline use,
// and falls back to the compiled defaults on any problem — a corrupted policy file must never
// silently misprice the shop.
function sanitizeStatutoryPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const metal of ['gold', 'silver']) {
    const row = raw[metal];
    if (!row || typeof row !== 'object') return null;
    const duty = Number(row.importDutyPct);
    const gst = Number(row.gstPct);
    const hasPrem = row.retailPremiumPct !== undefined && row.retailPremiumPct !== null && row.retailPremiumPct !== '';
    const prem = hasPrem ? Number(row.retailPremiumPct) : DEFAULT_STATUTORY_RATES[metal].retailPremiumPct;
    const hasBuyPrem = row.buyPremiumPct !== undefined && row.buyPremiumPct !== null && row.buyPremiumPct !== '';
    const buyPrem = hasBuyPrem ? Number(row.buyPremiumPct) : (Number(DEFAULT_STATUTORY_RATES[metal].buyPremiumPct) || 0);
    // A bullion duty outside (0, 60], GST outside [0, 30], or retail board spread outside
    // [-10, 25] is not a real Indian rate; refuse the whole file rather than price off garbage.
    if (!Number.isFinite(duty) || duty <= 0 || duty > 60) return null;
    if (!Number.isFinite(gst) || gst < 0 || gst > 30) return null;
    if (!Number.isFinite(prem) || prem < -10 || prem > 25) return null;
    if (!Number.isFinite(buyPrem) || buyPrem < -10 || buyPrem > 25) return null;
    const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.slice(0, 10)) ? v.slice(0, 10) : '');
    out[metal] = {
      importDutyPct: Number(duty.toFixed(4)),
      gstPct: Number(gst.toFixed(4)),
      retailPremiumPct: Number(prem.toFixed(4)),
      buyPremiumPct: Number(buyPrem.toFixed(4)),
      effectiveFrom: iso(row.effectiveFrom),
      verifiedOn: iso(row.verifiedOn) || iso(row.updatedAt),
      note: typeof row.note === 'string' ? row.note.slice(0, 280) : ''
    };
  }
  return out;
}

function readCachedStatutory() {
  try {
    const parsed = JSON.parse(lsGet(STORAGE_KEYS.statutoryRates, ''));
    if (!parsed || typeof parsed !== 'object') return null;
    // Tolerate both cache shapes on the shared localStorage key: this desk writes
    // { fetchedAt, rates }; older admin builds wrote the bare { gold, silver } payload.
    const rawRates = parsed.rates || parsed;
    const rates = sanitizeStatutoryPayload(rawRates);
    if (!rates) return null;
    const legacySchema = !(rawRates.gold && rawRates.gold.retailPremiumPct !== undefined && rawRates.silver && rawRates.silver.retailPremiumPct !== undefined);
    return { rates, fetchedAt: Number(parsed.fetchedAt) || 0, source: 'cache', legacySchema };
  } catch { return null; }
}

async function loadStatutoryRates(force = false) {
  const cached = readCachedStatutory();
  // Serve the cached policy instantly (offline-capable), then revalidate in the background.
  if (cached && !state.statutory) {
    state.statutory = cached.rates;
    state.statutoryMeta = { loadedAt: cached.fetchedAt, source: 'cache', error: '' };
    repriceEverything();
  }
  const fresh = cached && !cached.legacySchema && Date.now() - cached.fetchedAt < STATUTORY_MIN_REFRESH_MS;
  if (fresh && !force) return cached.rates;
  try {
    const res = await fetch(`${STATUTORY_RATES_PATH}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rates = sanitizeStatutoryPayload(await res.json());
    if (!rates) throw new Error('invalid payload');
    state.statutory = rates;
    state.statutoryMeta = { loadedAt: Date.now(), source: 'network', error: '' };
    lsSet(STORAGE_KEYS.statutoryRates, JSON.stringify({ fetchedAt: Date.now(), rates }));
    repriceEverything();
    return rates;
  } catch (err) {
    state.statutoryMeta.error = err && err.message ? err.message : 'unavailable';
    if (cached) {
      state.statutory = cached.rates;
      state.statutoryMeta.source = 'cache';
    }
    return state.statutory;
  }
}

// Any change to the statutory rates invalidates every ₹ figure on the desk.
function repriceEverything() {
  if (!Number.isFinite(state.live.spotGold) || !Number.isFinite(state.live.spotSilver) || !Number.isFinite(state.live.usdInr)) return;
  state.prices = computeCityPrices(state.cityId, state.live.spotGold, state.live.spotSilver, state.live.usdInr);
  if (typeof productAdmin !== 'undefined' && productAdmin.lightboxItem) renderProductBreakup();
  if (!state.openPrices) state.openPrices = state.prices;
  renderPriceCards(null, false);
  updateAllTools();
  updateRatesUpdatedLabel();
  if (state.activeView === 'charts') renderChart();
}

// Show, in plain language, exactly which duty/GST the board is priced with — and prompt the
// admin to re-verify once the regime is old enough that a change is plausible.
// =========================================================================
// HEADER & KPI LIVE STATUS UI
// =========================================================================
function renderLiveStatusUI() {
  const subEl = document.getElementById('header-location-subtitle');
  const city = getCurrentCity();
  if (!subEl) return;

  const feedStatus = state.live.status === 'live' ? 'live' : state.live.status === 'offline' ? 'offline' : 'connecting';
  subEl.textContent = `${city.name}, ${city.state}`;

  const statusPill = document.getElementById('header-market-pill');
  if (!statusPill) return;
  statusPill.dataset.feedStatus = feedStatus;
  statusPill.setAttribute('aria-label', `Market data feed ${feedStatus}`);
  statusPill.replaceChildren();
  const dot = document.createElement('span');
  dot.className = `feed-status-dot w-1.5 h-1.5 rounded-full${feedStatus === 'live' ? ' live-dot' : ''}`;
  const label = document.createElement('span');
  label.textContent = feedStatus === 'connecting' ? 'Connecting…' : feedStatus === 'offline' ? 'Offline' : 'Live';
  statusPill.append(dot, label);
}

function renderAgentStatusUI() {
  const txt = document.getElementById('agent-status-text');
  if (txt) txt.textContent = state.ai.apiKey && state.ai.apiKey.trim().length > 10 ? 'Jewellery & Price AI · Gemini' : 'Jewellery & Price AI · Online';
}

// =========================================================================
// IST calendar-day key (en-CA YYYY-MM-DD in Asia/Kolkata) — used for the
// rate-image filename and the visit-booking date floor.
function istDateKeyOf(date) {
  const d = date instanceof Date ? date : new Date();
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// =========================================================================
// PRICE ALERTS — on-device targets checked against the live board on every
// paint while the desk is open/refreshing (a static PWA has no push server,
// so the card says so plainly). Stored under a NEW key: the boot cleanup
// still deletes the legacy v1 alerts key from the removed implementation.
// An alert fires once when crossed, then re-arms only after the price has moved
// clearly back past the target, so a price hovering there cannot spam the customer.
// Saved prices from an earlier visit never fire one.
// =========================================================================
const PRICE_ALERTS_KEY = 'satyanarayan-price-alerts-v2';
const PRICE_ALERTS_MAX = 6;
const PRICE_ALERT_REARM_FRACTION = 0.0025; // 0.25% of the target, about ₹35 on ₹14,000
const PRICE_ALERT_METALS = {
  gold916: { label: 'Gold 916 (22K)', short: 'Gold 22K', field: 'gold916Gram', landed: 'goldLanded' },
  gold999: { label: 'Gold 999 (24K)', short: 'Gold 24K', field: 'gold999Gram', landed: 'goldLanded' },
  silver999: { label: 'Silver 999', short: 'Silver 999', field: 'silver999Gram', landed: 'silverLanded' }
};

function loadPriceAlerts() {
  try {
    const raw = localStorage.getItem(PRICE_ALERTS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((a) => a && PRICE_ALERT_METALS[a.metal]
        && (a.condition === 'below' || a.condition === 'above')
        && Number.isFinite(Number(a.target)) && Number(a.target) > 0)
      .map((a) => ({
        id: String(a.id || ''), metal: a.metal, condition: a.condition,
        target: Number(a.target), triggered: Boolean(a.triggered),
        triggeredAt: Number(a.triggeredAt) || 0, createdAt: Number(a.createdAt) || 0
      }));
  } catch {
    return [];
  }
}

function savePriceAlerts(alerts) {
  try { localStorage.setItem(PRICE_ALERTS_KEY, JSON.stringify(alerts)); } catch { /* storage may be blocked */ }
}

function priceAlertCurrent(metal, prices) {
  const meta = PRICE_ALERT_METALS[metal];
  const v = meta && prices ? Number(prices[meta.field]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

function priceAlertCrossed(alert, current) {
  if (!alert || !Number.isFinite(current) || !Number.isFinite(Number(alert.target))) return false;
  return alert.condition === 'above' ? current >= Number(alert.target) : current <= Number(alert.target);
}

function priceAlertCanRearm(alert, current) {
  if (!Number.isFinite(current)) return false;
  const margin = alert.target * PRICE_ALERT_REARM_FRACTION;
  return alert.condition === 'above' ? current <= alert.target - margin : current >= alert.target + margin;
}

// One message per metal, however many of its alerts have been reached.
function priceAlertMessage(metal, current, alerts) {
  const reached = alerts.filter((a) => a.metal === metal && a.triggered);
  const target = reached[0].target;
  return {
    title: `${PRICE_ALERT_METALS[metal].short} is now ${fmtINR(current, current < 1000 ? 2 : 0)}/g`,
    body: reached.length > 1
      ? `${reached.length} of your price alerts were reached`
      : `Your target was ${fmtINR(target, Number.isInteger(target) ? 0 : 2)}`
  };
}

// The Android APK wraps this page in a WebView, which has no Notification API. The wrapper
// exposes window.SJNative instead (MainActivity.NotificationBridge); null in a normal browser.
function nativeNotifier() {
  const n = typeof window !== 'undefined' ? window.SJNative : null;
  return n && typeof n.showPriceAlert === 'function' && typeof n.permission === 'function' ? n : null;
}

// Why a phone alert was not posted — recorded in the on-device diagnostics so the owner can see
// it under Admin → Customer App Diagnostics ("notify" entries), instead of guessing.
function logPriceAlertNotifySkip(metal, reason) {
  try {
    if (typeof logClientError === 'function') {
      logClientError('notify', `price alert not posted (${reason})`, `metal=${metal}`);
    }
  } catch { /* diagnostics are best-effort */ }
}

// Synchronous peek at whether the phone can post a notification right now (the native bridge
// answers synchronously, and so does Notification.permission). The toast is the only other
// sign an alert fired, so when the status bar stays silent the toast must say why.
function priceAlertNotifyState() {
  try {
    const native = nativeNotifier();
    if (native) {
      const s = native.permission();
      return s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'default';
    }
  } catch { return 'error'; }
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission === 'granted' ? 'granted'
    : Notification.permission === 'denied' ? 'denied' : 'default';
}

// Android Chrome rejects `new Notification()`; it only shows them through the service worker.
// The tag is per metal, so a newer alert replaces the last one instead of stacking up.
async function firePriceAlertNotification(metal, { title, body }) {
  try {
    const native = nativeNotifier();
    if (native) {
      const state = native.permission();
      if (state !== 'granted') {
        logPriceAlertNotifySkip(metal, `permission=${state}`);
        return;
      }
      // The bridge returns false (it never throws across the JS boundary) when the app's
      // notification toggle or the "Price alerts" channel is blocked, or when posting failed.
      if (native.showPriceAlert(title, body, `price-alert-${metal}`) === false) {
        logPriceAlertNotifySkip(metal, 'bridge refused (notifications blocked for the app or the price-alerts channel?)');
      }
      return;
    }
    if (typeof Notification === 'undefined') { logPriceAlertNotifySkip(metal, 'browser has no Notification API'); return; }
    if (Notification.permission !== 'granted') { logPriceAlertNotifySkip(metal, `permission=${Notification.permission}`); return; }
    const options = { body, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', tag: `price-alert-${metal}`, renotify: true };
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration && registration.active) await registration.showNotification(title, options);
    else new Notification(title, options);
  } catch (err) { /* notifications are best-effort; the toast has already shown */
    logPriceAlertNotifySkip(metal, `exception: ${err && err.message ? err.message : String(err)}`);
  }
}

function checkPriceAlerts() {
  const prices = state.prices;
  if (!prices) return;
  const alerts = loadPriceAlerts();
  const fired = new Set();
  let changed = false;
  const now = Date.now();
  for (const a of alerts) {
    if (!state.live[PRICE_ALERT_METALS[a.metal].landed]) continue;
    const current = priceAlertCurrent(a.metal, prices);
    const crossed = priceAlertCrossed(a, current);
    if (crossed && !a.triggered) {
      a.triggered = true;
      a.triggeredAt = now;
      changed = true;
      fired.add(a.metal);
    } else if (a.triggered && priceAlertCanRearm(a, current)) {
      a.triggered = false;
      a.triggeredAt = 0;
      changed = true;
    }
  }
  if (changed) savePriceAlerts(alerts);
  for (const metal of fired) {
    const message = priceAlertMessage(metal, priceAlertCurrent(metal, prices), alerts);
    // If the phone can't buzz, the toast — the only other sign the alert fired — says so,
    // so the customer never sits waiting for a notification that silently never came.
    const notifyState = priceAlertNotifyState();
    const hint = notifyState === 'default'
      ? ' Tap "Notify me" in Price alerts to get this on your phone.'
      : notifyState === 'denied'
        ? ' Phone alerts are blocked — allow them in the phone settings.'
        : notifyState === 'error'
          ? ' The phone alert could not be sent.'
          : '';
    showToast(`${message.title}. ${message.body}.${hint}`, 'success');
    firePriceAlertNotification(metal, message);
  }
  renderPriceAlerts(alerts);
}

let priceAlertsRenderSignature = '';
function renderPriceAlerts(alertsIn) {
  const listEl = document.getElementById('price-alert-list');
  const statusEl = document.getElementById('price-alert-status');
  if (!listEl) return;
  const alerts = Array.isArray(alertsIn) ? alertsIn : loadPriceAlerts();
  const prices = state.prices;
  const signature = JSON.stringify(alerts) + '|' + (prices ? `${prices.gold916Gram}|${prices.gold999Gram}|${prices.silver999Gram}` : '');
  if (signature === priceAlertsRenderSignature) return;
  priceAlertsRenderSignature = signature;
  if (!alerts.length) {
    listEl.innerHTML = '';
    if (statusEl) statusEl.textContent = 'No alerts yet — pick a metal, a direction and a target ₹/gram below.';
    return;
  }
  listEl.innerHTML = alerts.map((a) => {
    const meta = PRICE_ALERT_METALS[a.metal];
    const current = priceAlertCurrent(a.metal, prices);
    const away = current == null ? null : (a.condition === 'below' ? current - a.target : a.target - current);
    const stateText = a.triggered
      ? `Triggered${a.triggeredAt ? ' at ' + new Date(a.triggeredAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : ''} · now ${current == null ? '—' : fmtINR(current, 2)}/g`
      : (away == null ? 'waiting for live rates' : `${fmtINR(Math.max(away, 0), 2)} away · now ${fmtINR(current, 2)}/g`);
    const shellCls = a.triggered ? 'border-emerald-500/40 bg-emerald-500/15' : 'border-slate-800 bg-slate-900/70';
    const titleCls = a.triggered ? 'text-emerald-200' : 'text-slate-100';
    const subCls = a.triggered ? 'text-emerald-300' : 'text-slate-400';
    return `<div class="flex items-center justify-between gap-2 rounded-lg border ${shellCls} px-2.5 py-2">
      <div class="min-w-0">
        <p class="text-[11px] font-semibold ${titleCls} leading-tight">${a.triggered ? '🔔 ' : ''}${meta.label} — ${a.condition === 'below' ? 'at or below' : 'at or above'} ${fmtINR(a.target, 2)}/g</p>
        <p class="text-[10px] tabular-nums ${subCls} mt-0.5">${stateText}</p>
      </div>
      <button type="button" data-remove-alert="${a.id}" aria-label="Remove this price alert" class="shrink-0 w-7 h-7 flex items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-sm transition-colors duration-150">×</button>
    </div>`;
  }).join('');
  if (statusEl) {
    statusEl.textContent = alerts.some((a) => a.triggered)
      ? 'An alert has triggered — tap × to remove it and set a new target.'
      : 'Alerts check against the live board while this desk is open and refreshing.';
  }
}

function addPriceAlertFromForm() {
  const metalEl = document.getElementById('alert-metal-select');
  const conditionEl = document.getElementById('alert-condition-select');
  const targetEl = document.getElementById('alert-target-input');
  const metal = metalEl ? metalEl.value : '';
  const condition = conditionEl ? conditionEl.value : 'below';
  const target = targetEl ? parseFloat(targetEl.value) : NaN;
  if (!PRICE_ALERT_METALS[metal]) { showToast('Please pick a metal first.', 'alert'); return; }
  if (!Number.isFinite(target) || target <= 0) {
    showToast('Enter your target price per gram (₹).', 'alert');
    if (targetEl && typeof targetEl.focus === 'function') targetEl.focus();
    return;
  }
  const alerts = loadPriceAlerts();
  if (alerts.length >= PRICE_ALERTS_MAX) {
    showToast(`You can keep up to ${PRICE_ALERTS_MAX} alerts — remove one first.`, 'info');
    return;
  }
  const cleanTarget = Math.round(target * 100) / 100;
  if (alerts.some((a) => a.metal === metal && a.condition === condition && a.target === cleanTarget)) {
    showToast('That alert already exists.', 'info');
    return;
  }
  const alert = {
    id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    metal, condition, target: cleanTarget, triggered: false, triggeredAt: 0, createdAt: Date.now()
  };
  alerts.push(alert);
  savePriceAlerts(alerts);
  if (targetEl) targetEl.value = '';
  priceAlertsRenderSignature = '';
  checkPriceAlerts();
  const saved = loadPriceAlerts().find((a) => a.id === alert.id);
  if (saved && !saved.triggered) {
    showToast(`Alert saved: ${PRICE_ALERT_METALS[metal].label} ${condition === 'below' ? 'at or below' : 'at or above'} ${fmtINR(cleanTarget, 2)}/g.`, 'success');
  }
}

function refreshPriceAlertNotifyButton() {
  const btn = document.getElementById('btn-price-alert-notify');
  if (!btn) return;
  const native = nativeNotifier();
  if (native) {
    btn.hidden = native.permission() !== 'default';
    return;
  }
  btn.hidden = typeof Notification === 'undefined' || Notification.permission !== 'default';
}

function initPriceAlerts() {
  document.getElementById('btn-save-price-alert')?.addEventListener('click', addPriceAlertFromForm);
  const targetEl = document.getElementById('alert-target-input');
  targetEl?.addEventListener?.('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); addPriceAlertFromForm(); }
  });
  const listEl = document.getElementById('price-alert-list');
  listEl?.addEventListener?.('click', (ev) => {
    const btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-remove-alert]') : null;
    if (!btn) return;
    savePriceAlerts(loadPriceAlerts().filter((a) => a.id !== btn.dataset.removeAlert));
    priceAlertsRenderSignature = '';
    renderPriceAlerts();
    showToast('Price alert removed.', 'info');
  });
  // The Android wrapper answers the permission request asynchronously (system dialog).
  window.addEventListener('sj-native-notify-permission', (ev) => {
    refreshPriceAlertNotifyButton();
    if (ev.detail === 'granted') showToast('Notifications are on. Keep the app open to get price alerts.', 'success');
    else if (ev.detail === 'denied') showToast('Notifications are blocked. Allow them in this phone\'s app settings.', 'info');
  });
  const notifyBtn = document.getElementById('btn-price-alert-notify');
  notifyBtn?.addEventListener?.('click', () => {
    const native = nativeNotifier();
    if (native) { native.requestPermission(); return; }
    if (typeof Notification === 'undefined') return;
    Promise.resolve(Notification.requestPermission()).then((permission) => {
      refreshPriceAlertNotifyButton();
      if (permission === 'granted') showToast('Notifications are on. Keep the app open to get price alerts.', 'success');
      else if (permission === 'denied') showToast('Notifications are blocked. You can allow them in your browser settings.', 'info');
    }).catch(() => {});
  });
  refreshPriceAlertNotifyButton();
  renderPriceAlerts();
}

function renderAllViews(flashDirs = null, animateReveal = false) {
  renderLiveStatusUI();
  if (!state.prices) return;
  updateRatesUpdatedLabel();
  renderPriceCards(flashDirs, animateReveal);
  checkPriceAlerts();
  if (state.activeView === 'charts') renderChart();
  if (state.activeView === 'news' || animateReveal) renderNewsTicker();
  if (state.activeView === 'tools' || animateReveal) updateAllTools();
}

// =========================================================================
// CACHED DOM REFS & SINGLE-FRAME HERO CARD RENDERER
// =========================================================================
const DOM = {};
function getEl(id) {
  return DOM[id] || (DOM[id] = document.getElementById(id));
}

const TEXT_NODES = {};
function setText(el, val) {
  if (!el) return;
  const id = el.id;
  if (id) {
    let tn = TEXT_NODES[id];
    if (tn && tn.parentNode === el && el.childNodes.length === 1) {
      if (tn.nodeValue !== val) tn.nodeValue = val;
      return;
    }
    el.textContent = val;
    if (el.firstChild && el.firstChild.nodeType === 3) {
      TEXT_NODES[id] = el.firstChild;
    }
    return;
  }
  if (el.textContent !== val) el.textContent = val;
}

let lastPaintedMode = '';
let cachedGoldInrEls = null;
let cachedSilverInrEls = null;
let priceRenderRaf = null;
let priceThrottleTimer = null;
let lastPricePaintMs = 0;
const WS_PAINT_INTERVAL_MS = 100; // Coalesce 50+ ticks/sec to silky 10Hz DOM updates for jank-free mobile scrolling
// If a paint has been queued this long and no animation frame has delivered it (background tab,
// powersave mode, a stalled frame clock), the price board would keep showing stale numbers while
// the desk holds fresher ones. After this long the paint falls back to a timer.
const PRICE_PAINT_STALL_MS = 1200;
let queuedFlash = null;
let queuedReveal = false;
let queuedWsStamp = false;
let goldFlashTimer = null;
let silverFlashTimer = null;

function flushPriceRender() {
  priceRenderRaf = null;
  if (priceThrottleTimer) { clearTimeout(priceThrottleTimer); priceThrottleTimer = null; }
  lastPricePaintMs = performance.now();
  const fl = queuedFlash;
  const rev = queuedReveal;
  const wsStamp = queuedWsStamp;
  queuedFlash = null;
  queuedReveal = false;
  queuedWsStamp = false;
  state.ws.pendingGoldFlash = null;
  state.ws.pendingSilverFlash = null;
  renderPriceCardsNow(fl, rev, wsStamp);
}

function renderPriceCards(flashDirs = null, animateReveal = false, fromWs = false) {
  if (!state.prices) return;
  if (flashDirs) {
    if (!queuedFlash) queuedFlash = { gold: null, silver: null };
    const gF = typeof flashDirs === 'object' ? flashDirs.gold : flashDirs;
    const sF = typeof flashDirs === 'object' ? flashDirs.silver : flashDirs;
    if (gF) queuedFlash.gold = gF;
    if (sF) queuedFlash.silver = sF;
  }
  if (animateReveal) queuedReveal = true;
  if (fromWs) queuedWsStamp = true;

  if (priceRenderRaf) return;
  if (fromWs && !animateReveal) {
    const sinceLast = performance.now() - lastPricePaintMs;
    if (sinceLast < WS_PAINT_INTERVAL_MS) {
      if (!priceThrottleTimer) {
        priceThrottleTimer = setTimeout(() => {
          priceThrottleTimer = null;
          if (!priceRenderRaf) queuePriceFrame();
        }, WS_PAINT_INTERVAL_MS - sinceLast);
      }
      return;
    }
  }
  if (priceThrottleTimer) {
    clearTimeout(priceThrottleTimer);
    priceThrottleTimer = null;
  }
  queuePriceFrame();
}

// Paint on the next frame, but never let a stalled frame clock hide a fresh price: if the frame
// has not arrived inside PRICE_PAINT_STALL_MS, paint from a timer instead.
function queuePriceFrame() {
  priceRenderRaf = requestAnimationFrame(flushPriceRender);
  priceThrottleTimer = setTimeout(() => {
    priceThrottleTimer = null;
    // A healthy frame clears priceRenderRaf before running; only a stalled one leaves it set.
    if (priceRenderRaf) flushPriceRender();
  }, PRICE_PAINT_STALL_MS);
}

// Live USD/INR on the global spot board, including its source and freshness.
function renderGlobalFxStrip() {
  const val = Number(state.live.usdInr);
  const valEl = getEl('usd-spot-fx-value');
  if (!Number.isFinite(val) || val <= 0) {
    setText(valEl, '₹--');
    setText(getEl('usd-spot-fx-label'), 'USD / INR');
    setText(getEl('usd-spot-fx-source'), 'waiting for live feed…');
    setText(getEl('usd-spot-fx-inrper'), '--');
    setText(getEl('usd-spot-fx-delta'), '-- vs open');
    return;
  }
  const fxTs = Number(state.live.usdInrAsOf);
  const fxFresh = fxFreshness(fxTs, state.live.fxLive);
  const fxIsLive = fxFresh.live;
  const asOf = fmtFxAsOf(state.live.usdInrAsOf);
  setText(getEl('usd-spot-fx-label'), fxIsLive ? 'USD / INR · live' : (asOf ? `USD / INR · as of ${asOf}` : 'USD / INR'));
  setText(valEl, '₹' + val.toFixed(4));
  setText(getEl('usd-spot-fx-inrper'), (1 / val).toFixed(5));
  const fxOpen = Number(state.sessionOpen && state.sessionOpen.usdInr);
  const deltaEl = getEl('usd-spot-fx-delta');
  if (deltaEl) {
    const d = val - fxOpen;
    if (!Number.isFinite(fxOpen) || fxOpen <= 0) {
      deltaEl.textContent = '-- vs open';
      deltaEl.className = 'text-[9px] sm:text-[10px] tabular-nums text-slate-500 mt-1';
    } else if (Math.abs(d) < 0.0005) {
      deltaEl.textContent = '◆ flat vs open';
      deltaEl.className = 'text-[9px] sm:text-[10px] tabular-nums text-slate-500 mt-1';
    } else {
      deltaEl.textContent = `${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(4)} · rupee ${d > 0 ? 'weaker' : 'stronger'} vs open`;
      deltaEl.className = `text-[9px] sm:text-[10px] tabular-nums mt-1 ${d > 0 ? 'text-rose-300' : 'text-emerald-300'}`;
    }
  }
  setText(getEl('usd-spot-fx-source'), state.live.fxSource
    ? (fxIsLive ? `live · ${state.live.fxSource}` : `${state.live.fxSource}${asOf ? ` · as of ${asOf}` : ''}`)
    : (asOf ? `as of ${asOf}` : 'daily reference rate'));
  if (valEl) {
    valEl.title = fxIsLive
      ? `Live mid-market USD/INR via ${state.live.fxSource || 'live feed'} — India gold & silver prices are calculated from this rate`
      : 'USD/INR daily reference rate — India gold & silver prices are calculated from this rate';
  }
}

function formatFooterSyncMeta(lastSync, ticksPerSec = 0, fetchMs = 0) {
  if (!(lastSync instanceof Date) || Number.isNaN(lastSync.getTime())) return '--:--:--.---';
  const parts = [fmtTimeMs(lastSync)];
  // Wall-clock duration of the sync that produced this timestamp. Omitted until the first
  // successful fetch so the placeholder never implies a measurement that does not exist.
  const elapsed = Math.round(Number(fetchMs));
  if (Number.isFinite(elapsed) && elapsed > 0) parts.push(`${elapsed} ms`);
  const tps = Number(ticksPerSec) > 0 ? `${ticksPerSec} ticks/s` : '';
  if (tps) parts.push(tps);
  return parts.join(' · ');
}

function renderFooterSyncMeta() {
  const footerEl = getEl('footer-sync-meta');
  if (!footerEl) return;
  const tps = state.ws.connected ? state.ws.ticksPerSec : 0;
  const fetchMs = Number(state.live && state.live.lastFetchMs) || 0;
  setText(footerEl, formatFooterSyncMeta(state.live.lastSync, tps, fetchMs));
  footerEl.title = fetchMs > 0 ? `Live data fetch took ${Math.round(fetchMs)} ms` : '';
}

function renderPriceCardsNow(flashDirs = null, animateReveal = false, fromWs = false) {
  const p = state.prices;
  if (!p) return;

  // The session baseline is only meaningful once both metals exist; a half-painted first
  // frame must not manufacture NaN deltas, so its "vs open" badges stay neutral.
  const openP = state.openPrices || (state.sessionOpen
    ? (state.openPrices = computeCityPrices(state.cityId, state.sessionOpen.spotGold, state.sessionOpen.spotSilver, state.sessionOpen.usdInr))
    : null);
  const modeChanged = lastPaintedMode !== state.marketMode;

  let goldFlashTargets;
  let silverFlashTargets;

  if (state.marketMode === 'INR') {
    if (modeChanged) {
      getEl('inr-rates-section').classList.remove('hidden');
      getEl('usd-spot-section').classList.add('hidden');
      lastPaintedMode = 'INR';
    }

    // --- ROW 1: GOLD WITHOUT GST (1 GRAM — 999 | 995 | 916 | 750) ---
    const gEx999 = getEl('gold-exgst-999-price');
    const gEx995 = getEl('gold-exgst-995-price');
    const gEx916 = getEl('gold-exgst-916-price');
    const gEx750 = getEl('gold-exgst-750-price');
    setText(gEx999, fmtINR(p.gold999ExGstGram, 2));
    setText(getEl('gold-exgst-999-10g'), '10g: ' + fmtINR(p.gold999ExGst));
    setText(gEx995, fmtINR(p.gold995ExGstGram, 2));
    setText(getEl('gold-exgst-995-10g'), '10g: ' + fmtINR(p.gold995ExGst));
    setText(gEx916, fmtINR(p.gold916ExGstGram, 2));
    setText(getEl('gold-exgst-916-10g'), '10g: ' + fmtINR(p.gold916ExGst));
    setText(gEx750, fmtINR(p.gold18ExGstGram, 2));
    setText(getEl('gold-exgst-750-10g'), '10g: ' + fmtINR(p.gold18ExGst));

    const gDiff = openP && Number.isFinite(p.gold999) && Number.isFinite(openP.gold999) ? p.gold999 - openP.gold999 : NaN;
    updateDeltaBadge(getEl('gold-change-badge'), openP && Number.isFinite(gDiff) && openP.gold999 > 0 ? (gDiff / openP.gold999) * 100 : NaN, gDiff === 0);

    // --- ROW 2: GOLD WITH 3% GST (1 GRAM — 999 | 995 | 916 | 750) ---
    const gGst999 = getEl('gold-gst-999-price');
    const gGst995 = getEl('gold-gst-995-price');
    const gGst916 = getEl('gold-gst-916-price');
    const gGst750 = getEl('gold-gst-750-price');
    setText(gGst999, fmtINR(p.gold999Gram, 2));
    setText(getEl('gold-gst-999-10g'), '10g: ' + fmtINR(p.gold999));
    setText(gGst995, fmtINR(p.gold995Gram, 2));
    setText(getEl('gold-gst-995-10g'), '10g: ' + fmtINR(p.gold995));
    setText(gGst916, fmtINR(p.gold916Gram, 2));
    setText(getEl('gold-gst-916-10g'), '10g: ' + fmtINR(p.gold916));
    setText(gGst750, fmtINR(p.gold18Gram, 2));
    setText(getEl('gold-gst-750-10g'), '10g: ' + fmtINR(p.gold18));

    // --- ROW 3: SILVER WITHOUT GST (1 GRAM — 999 | 925 | 750 | MCX) ---
    const sEx999 = getEl('silver-exgst-999-price');
    const sEx925 = getEl('silver-exgst-925-price');
    const sEx750 = getEl('silver-exgst-750-price');
    const sExMcx = getEl('silver-exgst-mcx-price');
    setText(sEx999, fmtINR(p.silver999ExGstGram, 2));
    setText(getEl('silver-exgst-999-kg'), '1kg: ' + fmtINR(p.silver999ExGst));
    setText(sEx925, fmtINR(p.silver925ExGstGram, 2));
    setText(getEl('silver-exgst-925-kg'), '1kg: ' + fmtINR(p.silver925ExGst));
    setText(sEx750, fmtINR(p.silver750ExGstGram, 2));
    setText(getEl('silver-exgst-750-kg'), '1kg: ' + fmtINR(p.silver750ExGst));
    setText(sExMcx, fmtINR(p.silverMCXGram, 2));
    setText(getEl('silver-exgst-mcx-kg'), '1kg: ' + fmtINR(p.silverMCX));

    const sDiff = openP && Number.isFinite(p.silver999) && Number.isFinite(openP.silver999) ? p.silver999 - openP.silver999 : NaN;
    updateDeltaBadge(getEl('silver-change-badge'), openP && Number.isFinite(sDiff) && openP.silver999 > 0 ? (sDiff / openP.silver999) * 100 : NaN, sDiff === 0);

    // --- ROW 4: SILVER WITH 3% GST (1 GRAM — 999 | 925 | 750 | MCX) ---
    const sGst999 = getEl('silver-gst-999-price');
    const sGst925 = getEl('silver-gst-925-price');
    const sGst750 = getEl('silver-gst-750-price');
    const sGstMcx = getEl('silver-gst-mcx-price');
    setText(sGst999, fmtINR(p.silver999Gram, 2));
    setText(getEl('silver-gst-999-kg'), '1kg: ' + fmtINR(p.silver999));
    setText(sGst925, fmtINR(p.silver925Gram, 2));
    setText(getEl('silver-gst-925-kg'), '1kg: ' + fmtINR(p.silver925));
    setText(sGst750, fmtINR(p.silver750Gram, 2));
    setText(getEl('silver-gst-750-kg'), '1kg: ' + fmtINR(p.silver750));
    setText(sGstMcx, fmtINR(p.silverMCXGstGram, 2));
    setText(getEl('silver-gst-mcx-kg'), '1kg: ' + fmtINR(p.silverMCXGst));

    // --- ROW 3: INTERNATIONAL SPOT IN INR (999 | 995 | 916 | 750) ---
    const goldIntlOzInr = p.spotGold * p.usdInr;
    const goldIntl1gInr = goldIntlOzInr / TROY_OZ_TO_GRAMS;
    const gIntl999 = getEl('gold-intl-999-g');
    const gIntl995 = getEl('gold-intl-995-g');
    const gIntl916 = getEl('gold-intl-916-g');
    const gIntl750 = getEl('gold-intl-750-g');
    setText(getEl('gold-intl-oz-inr'), 'INR / troy oz: ' + fmtINR(Math.round(goldIntlOzInr)));
    setText(getEl('inr-board-usd-inr'), fmtINR(p.usdInr, 2));
    setText(getEl('inr-board-gold-usd'), fmtUSD(p.spotGold));
    setText(gIntl999, fmtINR(goldIntl1gInr, 2));
    setText(getEl('gold-intl-999-10g'), '10g: ' + fmtINR(Math.round(goldIntl1gInr * 10)));
    setText(gIntl995, fmtINR(goldIntl1gInr * (995 / 999), 2));
    setText(getEl('gold-intl-995-10g'), '10g: ' + fmtINR(Math.round(goldIntl1gInr * 10 * (995 / 999))));
    setText(gIntl916, fmtINR(goldIntl1gInr * GOLD_22K_FACTOR, 2));
    setText(getEl('gold-intl-916-10g'), '10g: ' + fmtINR(Math.round(goldIntl1gInr * 10 * GOLD_22K_FACTOR)));
    setText(gIntl750, fmtINR(goldIntl1gInr * GOLD_18K_FACTOR, 2));
    setText(getEl('gold-intl-750-10g'), '10g: ' + fmtINR(Math.round(goldIntl1gInr * 10 * GOLD_18K_FACTOR)));

    const silverIntlOzInr = p.spotSilver * p.usdInr;
    const silverIntl1gInr = silverIntlOzInr / TROY_OZ_TO_GRAMS;
    const sIntl999 = getEl('silver-intl-999-g');
    const sIntl995 = getEl('silver-intl-995-g');
    const sIntl916 = getEl('silver-intl-916-g');
    const sIntl750 = getEl('silver-intl-750-g');
    setText(getEl('silver-intl-oz-inr'), 'INR / troy oz: ' + fmtINR(Math.round(silverIntlOzInr)));
    setText(getEl('inr-board-silver-usd'), fmtUSD(p.spotSilver));
    setText(sIntl999, fmtINR(silverIntl1gInr, 2));
    setText(getEl('silver-intl-999-kg'), '1kg: ' + fmtINR(Math.round(silverIntl1gInr * 1000)));
    setText(sIntl995, fmtINR(silverIntl1gInr * (995 / 999), 2));
    setText(getEl('silver-intl-995-kg'), '1kg: ' + fmtINR(Math.round(silverIntl1gInr * 1000 * (995 / 999))));
    setText(sIntl916, fmtINR(silverIntl1gInr * (916 / 999), 2));
    setText(getEl('silver-intl-916-kg'), '1kg: ' + fmtINR(Math.round(silverIntl1gInr * 1000 * (916 / 999))));
    setText(sIntl750, fmtINR(silverIntl1gInr * (750 / 999), 2));
    setText(getEl('silver-intl-750-kg'), '1kg: ' + fmtINR(Math.round(silverIntl1gInr * 1000 * (750 / 999))));

    if (!cachedGoldInrEls) cachedGoldInrEls = [gEx999, gEx995, gEx916, gEx750, gGst999, gGst995, gGst916, gGst750, gIntl999, gIntl995, gIntl916, gIntl750];
    if (!cachedSilverInrEls) cachedSilverInrEls = [sEx999, sEx925, sEx750, sExMcx, sGst999, sGst925, sGst750, sGstMcx, sIntl999, sIntl995, sIntl916, sIntl750];
    goldFlashTargets = cachedGoldInrEls;
    silverFlashTargets = cachedSilverInrEls;
  } else {
    if (modeChanged) {
      getEl('inr-rates-section').classList.add('hidden');
      getEl('usd-spot-section').classList.remove('hidden');
      lastPaintedMode = 'USD';
    }

    renderGlobalFxStrip();

    const goldMain = getEl('gold-main-price');
    const goldSec = getEl('gold-secondary-price');
    const gPrice = p.spotGold;
    const gOpen = state.sessionOpen ? state.sessionOpen.spotGold : NaN;
    const gDiff = gPrice - gOpen;
    setText(goldMain, fmtUSD(gPrice));
    goldSec.innerHTML = Number.isFinite(gDiff) && Math.abs(gDiff) >= 0.005
      ? `<span>${fmtUSD(gPrice / TROY_OZ_TO_GRAMS)} / gram (999)</span><span class="${gDiff > 0 ? 'text-emerald-300' : 'text-rose-300'} font-medium">${gDiff > 0 ? '+' : '-'}${fmtUSD(Math.abs(gDiff))} vs open</span>`
      : `<span>${fmtUSD(gPrice / TROY_OZ_TO_GRAMS)} / gram (999)</span>`;
    updateDeltaBadge(getEl('gold-usd-badge'), Number.isFinite(gDiff) && Number.isFinite(gOpen) && gOpen > 0 ? (gDiff / gOpen) * 100 : NaN, Number.isFinite(gDiff) && Math.abs(gDiff) < 0.005);

    const gUsd999G = getEl('gold-usd-999-g');
    const gUsd995G = getEl('gold-usd-995-g');
    const gUsd916G = getEl('gold-usd-916-g');
    const gUsd750G = getEl('gold-usd-750-g');
    setText(gUsd999G, fmtUSD(gPrice / TROY_OZ_TO_GRAMS));
    setText(getEl('gold-usd-999-oz'), 'oz: ' + fmtUSD(gPrice));
    setText(gUsd995G, fmtUSD((gPrice * (995 / 999)) / TROY_OZ_TO_GRAMS));
    setText(getEl('gold-usd-995-oz'), 'oz: ' + fmtUSD(gPrice * (995 / 999)));
    setText(gUsd916G, fmtUSD((gPrice * GOLD_22K_FACTOR) / TROY_OZ_TO_GRAMS));
    setText(getEl('gold-usd-916-oz'), 'oz: ' + fmtUSD(gPrice * GOLD_22K_FACTOR));
    setText(gUsd750G, fmtUSD((gPrice * GOLD_18K_FACTOR) / TROY_OZ_TO_GRAMS));
    setText(getEl('gold-usd-750-oz'), 'oz: ' + fmtUSD(gPrice * GOLD_18K_FACTOR));

    const silverMain = getEl('silver-main-price');
    const silverSec = getEl('silver-secondary-price');
    const sPrice = p.spotSilver;
    const sOpen = state.sessionOpen ? state.sessionOpen.spotSilver : NaN;
    const sDiff = sPrice - sOpen;
    setText(silverMain, fmtUSD(sPrice));
    silverSec.innerHTML = Number.isFinite(sDiff) && Math.abs(sDiff) >= 0.005
      ? `<span>${fmtUSD3(sPrice / TROY_OZ_TO_GRAMS)} / gram (999)</span><span class="${sDiff > 0 ? 'text-emerald-300' : 'text-rose-300'} font-medium">${sDiff > 0 ? '+' : '-'}${fmtUSD(Math.abs(sDiff))} vs open</span>`
      : `<span>${fmtUSD3(sPrice / TROY_OZ_TO_GRAMS)} / gram (999)</span>`;
    updateDeltaBadge(getEl('silver-usd-badge'), Number.isFinite(sDiff) && Number.isFinite(sOpen) && sOpen > 0 ? (sDiff / sOpen) * 100 : NaN, Number.isFinite(sDiff) && Math.abs(sDiff) < 0.005);

    const sUsd999G = getEl('silver-usd-999-g');
    const sUsd995G = getEl('silver-usd-995-g');
    const sUsd916G = getEl('silver-usd-916-g');
    const sUsd750G = getEl('silver-usd-750-g');
    setText(sUsd999G, fmtUSD3(sPrice / TROY_OZ_TO_GRAMS));
    setText(getEl('silver-usd-999-oz'), 'oz: ' + fmtUSD(sPrice));
    setText(sUsd995G, fmtUSD3((sPrice * (995 / 999)) / TROY_OZ_TO_GRAMS));
    setText(getEl('silver-usd-995-oz'), 'oz: ' + fmtUSD(sPrice * (995 / 999)));
    // Same 999-fineness normalisation the gold tiles and the ₹ board already use: 916 means
    // 91.6% of a 999 bar, so 0.916 alone understates the gram rate and breaks the 995/916
    // step consistency (0.995 was already divided by 999).
    setText(sUsd916G, fmtUSD3((sPrice * (916 / 999)) / TROY_OZ_TO_GRAMS));
    setText(getEl('silver-usd-916-oz'), 'oz: ' + fmtUSD(sPrice * (916 / 999)));
    setText(sUsd750G, fmtUSD3((sPrice * (750 / 999)) / TROY_OZ_TO_GRAMS));
    setText(getEl('silver-usd-750-oz'), 'oz: ' + fmtUSD(sPrice * (750 / 999)));

    goldFlashTargets = [goldMain, gUsd999G, gUsd995G, gUsd916G, gUsd750G];
    silverFlashTargets = [silverMain, sUsd999G, sUsd995G, sUsd916G, sUsd750G];
  }

  if (state.activeView === 'news') renderNewsTicker();
  renderFooterSyncMeta();
  if (animateReveal) {
    for (let i = 0; i < goldFlashTargets.length; i++) {
      const el = goldFlashTargets[i];
      if (el) el.classList.add('fade-in-value');
    }
    for (let i = 0; i < silverFlashTargets.length; i++) {
      const el = silverFlashTargets[i];
      if (el) el.classList.add('fade-in-value');
    }
    setTimeout(() => {
      for (let i = 0; i < goldFlashTargets.length; i++) { if (goldFlashTargets[i]) goldFlashTargets[i].classList.remove('fade-in-value'); }
      for (let i = 0; i < silverFlashTargets.length; i++) { if (silverFlashTargets[i]) silverFlashTargets[i].classList.remove('fade-in-value'); }
    }, 280);
  }

  const gFlash = typeof flashDirs === 'object' && flashDirs !== null ? flashDirs.gold : flashDirs;
  const sFlash = typeof flashDirs === 'object' && flashDirs !== null ? flashDirs.silver : flashDirs;

  if (gFlash) {
    const addCls = gFlash > 0 ? 'price-flash-up' : 'price-flash-down';
    const remCls = gFlash > 0 ? 'price-flash-down' : 'price-flash-up';
    for (let i = 0; i < goldFlashTargets.length; i++) {
      const el = goldFlashTargets[i];
      if (el) { el.classList.remove(remCls); el.classList.add(addCls); }
    }
    if (goldFlashTimer) clearTimeout(goldFlashTimer);
    goldFlashTimer = setTimeout(() => {
      for (let i = 0; i < goldFlashTargets.length; i++) {
        const el = goldFlashTargets[i];
        if (el) el.classList.remove('price-flash-up', 'price-flash-down');
      }
      goldFlashTimer = null;
    }, 280);
  }
  if (sFlash) {
    const addCls = sFlash > 0 ? 'price-flash-up' : 'price-flash-down';
    const remCls = sFlash > 0 ? 'price-flash-down' : 'price-flash-up';
    for (let i = 0; i < silverFlashTargets.length; i++) {
      const el = silverFlashTargets[i];
      if (el) { el.classList.remove(remCls); el.classList.add(addCls); }
    }
    if (silverFlashTimer) clearTimeout(silverFlashTimer);
    silverFlashTimer = setTimeout(() => {
      for (let i = 0; i < silverFlashTargets.length; i++) {
        const el = silverFlashTargets[i];
        if (el) el.classList.remove('price-flash-up', 'price-flash-down');
      }
      silverFlashTimer = null;
    }, 280);
  }
}

const TREND_UP_SVG = '<svg viewBox="0 0 24 24" class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>';
const TREND_DOWN_SVG = '<svg viewBox="0 0 24 24" class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/></svg>';

function updateDeltaBadge(el, pct, isInitialFlat) {
  if (!el) return;
  // A half-painted board has no baseline for the missing metal; show a neutral dash rather
  // than "▼ NaN%".
  if (!Number.isFinite(pct)) {
    if (el.dataset.badgeState === 'pending') return;
    el.dataset.badgeState = 'pending';
    el.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700';
    el.textContent = '—';
    return;
  }
  if (!state.marketActiveOpen) {
    if (el.dataset.badgeState === 'closed') return;
    el.dataset.badgeState = 'closed';
    el.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border bg-rose-500/15 text-rose-300 border-rose-500/30';
    el.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> Closed';
    return;
  }
  if (isInitialFlat) {
    if (el.dataset.badgeState === 'live-flat') return;
    el.dataset.badgeState = 'live-flat';
    el.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border bg-emerald-500/15 text-emerald-300 border-emerald-500/25';
    el.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 live-dot"></span> Live';
    return;
  }
  const up = pct >= 0;
  const key = (up ? 'u_' : 'd_') + pct.toFixed(2);
  if (el.dataset.badgeState === key) return;
  el.dataset.badgeState = key;
  el.className = `inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold border ${
    up ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25' : 'bg-rose-500/15 text-rose-300 border-rose-500/25'
  }`;
  el.innerHTML = `${up ? TREND_UP_SVG : TREND_DOWN_SVG} ${up ? '+' : ''}${pct.toFixed(2)}%`;
}

// =========================================================================
// ALL-TIME HISTORICAL GROWTH RATE CHART (INDIA INR: 2000 - 2026)
// =========================================================================
const HISTORICAL_ANNUAL_RATES = [
  { year: '2000', gold24: 4400,  silver999: 7900 },
  { year: '2001', gold24: 4300,  silver999: 7215 },
  { year: '2002', gold24: 4990,  silver999: 7875 },
  { year: '2003', gold24: 5600,  silver999: 7695 },
  { year: '2004', gold24: 5850,  silver999: 11770 },
  { year: '2005', gold24: 7000,  silver999: 10675 },
  { year: '2006', gold24: 8400,  silver999: 17405 },
  { year: '2007', gold24: 10800, silver999: 19520 },
  { year: '2008', gold24: 12500, silver999: 23625 },
  { year: '2009', gold24: 14500, silver999: 22165 },
  { year: '2010', gold24: 18500, silver999: 27255 },
  { year: '2011', gold24: 26400, silver999: 56900 },
  { year: '2012', gold24: 31050, silver999: 56290 },
  { year: '2013', gold24: 29600, silver999: 54030 },
  { year: '2014', gold24: 28006, silver999: 43070 },
  { year: '2015', gold24: 26343, silver999: 37825 },
  { year: '2016', gold24: 28623, silver999: 36990 },
  { year: '2017', gold24: 29667, silver999: 37825 },
  { year: '2018', gold24: 31438, silver999: 41400 },
  { year: '2019', gold24: 35220, silver999: 40600 },
  { year: '2020', gold24: 48651, silver999: 63435 },
  { year: '2021', gold24: 48720, silver999: 62572 },
  { year: '2022', gold24: 52670, silver999: 55100 },
  { year: '2023', gold24: 65330, silver999: 78600 },
  { year: '2024', gold24: 77913, silver999: 95700 },
  { year: '2025', gold24: 98500, silver999: 118000 }
];

function getHistoricalSeries() {
  const latestGold = state.prices ? state.prices.gold24 : 131634;
  const latestSilver = state.prices ? state.prices.silver999 : 255000;
  const currentYear = String(Math.max(2026, new Date().getFullYear()));
  const full = HISTORICAL_ANNUAL_RATES.concat([
    { year: currentYear, gold24: latestGold, silver999: latestSilver }
  ]);

  if (state.chartRange === '5Y') return full.slice(-6);
  if (state.chartRange === '10Y') return full.slice(-11);
  return full;
}

// =========================================================================
// PRICE HISTORY TOOL — price on your date + monthly-buying simulator
// =========================================================================
// The desk ships an annual INR series (HISTORICAL_ANNUAL_RATES, incl. GST: gold
// per 10 g, silver per kg) plus the live current year. A picked date therefore
// resolves to that year's annual rate — labelled as such in the UI, never dressed
// up as a same-day traded price. The bulky USD candle files are deliberately not
// converted at today's USD/INR (that would misstate history; see the candle note).
function fullHistoricalSeries() {
  const latestGold = state.prices ? state.prices.gold24 : 131634;
  const latestSilver = state.prices ? state.prices.silver999 : 255000;
  const currentYear = String(Math.max(2026, new Date().getFullYear()));
  return HISTORICAL_ANNUAL_RATES.concat([
    { year: currentYear, gold24: latestGold, silver999: latestSilver }
  ]);
}

function annualRateForYear(year, metal, series) {
  const list = (Array.isArray(series) ? series : []).filter((e) => e && Number.isFinite(Number(e.year)));
  const requestedYear = Number(year);
  if (!list.length || !Number.isFinite(requestedYear)) return null;
  let best = list[0];
  let bestDiff = Infinity;
  list.forEach((entry) => {
    const diff = Math.abs(Number(entry.year) - requestedYear);
    if (diff < bestDiff) { bestDiff = diff; best = entry; }
  });
  const isSilver = metal === 'silver';
  const unitRate = Number(isSilver ? best.silver999 : best.gold24);
  if (!(unitRate > 0)) return null;
  return {
    year: Number(best.year),
    requestedYear,
    metal: isSilver ? 'silver' : 'gold',
    unitRate,
    perGram: unitRate / (isSilver ? 1000 : 10),
    unitLabel: isSilver ? 'kg' : '10 g'
  };
}

function priceOnDate(dateISO, metal, series) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateISO || ''));
  if (!match) return null;
  return annualRateForYear(Number(match[1]), metal, series);
}

function simulateMonthlyBuy(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const monthly = Number(opts.monthly);
  const startMatch = /^(\d{4})-(\d{2})/.exec(String(opts.startISO || ''));
  if (!(monthly > 0) || !startMatch) return null;
  const startMonth = Number(startMatch[2]);
  if (!(startMonth >= 1 && startMonth <= 12)) return null;
  const list = (Array.isArray(opts.series) ? opts.series : [])
    .filter((e) => e && Number.isFinite(Number(e.year)))
    .slice()
    .sort((a, b) => Number(a.year) - Number(b.year));
  if (!list.length) return null;
  const isSilver = opts.metal === 'silver';

  let endYear;
  let endMonth;
  if (opts.endDate instanceof Date && Number.isFinite(opts.endDate.getTime())) {
    endYear = opts.endDate.getFullYear();
    endMonth = opts.endDate.getMonth() + 1;
  } else {
    const endMatch = /^(\d{4})-(\d{2})/.exec(String(opts.endDate || ''));
    if (endMatch) {
      endYear = Number(endMatch[1]);
      endMonth = Number(endMatch[2]);
    } else {
      const now = new Date();
      endYear = now.getFullYear();
      endMonth = now.getMonth() + 1;
    }
  }

  let year = Number(startMatch[1]);
  let month = startMonth;
  let months = 0;
  let grams = 0;
  while ((year < endYear || (year === endYear && month <= endMonth)) && months < 1200) {
    const entry = annualRateForYear(year, isSilver ? 'silver' : 'gold', list);
    if (entry && entry.perGram > 0) grams += monthly / entry.perGram;
    months += 1;
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  if (!months) return null;

  const latestEntry = annualRateForYear(Number(list[list.length - 1].year), isSilver ? 'silver' : 'gold', list);
  if (!latestEntry || !(latestEntry.perGram > 0)) return null;
  const invested = Math.round(monthly * months);
  const value = Math.round(grams * latestEntry.perGram);
  const gain = value - invested;
  return {
    metal: isSilver ? 'silver' : 'gold',
    months,
    invested,
    grams: Math.round(grams * 1000) / 1000,
    latestRatePerGram: latestEntry.perGram,
    latestYear: latestEntry.year,
    value,
    gain,
    gainPct: invested > 0 ? Math.round((gain / invested) * 1000) / 10 : 0
  };
}

function computeHistoryTool() {
  if (typeof document === 'undefined' || !document.getElementById) return null;
  const metalEl = document.getElementById('hist-metal');
  if (!metalEl) return null;
  const dateEl = document.getElementById('hist-date');
  const weightEl = document.getElementById('hist-weight');
  const monthlyEl = document.getElementById('hist-monthly');
  const startEl = document.getElementById('hist-start');
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  const metal = metalEl.value === 'silver' ? 'silver' : 'gold';
  let series = [];
  try { series = fullHistoricalSeries(); } catch { series = []; }
  const onDate = priceOnDate(dateEl ? dateEl.value : '', metal, series);
  const latest = annualRateForYear(Number(new Date().getFullYear()), metal, series);
  const rawWeight = weightEl ? parseFloat(weightEl.value) : NaN;
  const weightGrams = Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : 0;

  setText('hist-unit-label', metal === 'silver' ? 'Rate / kg' : 'Rate / 10 g');
  if (onDate) {
    setText('hist-year-tag', `Annual rate · ${onDate.year}`);
    setText('hist-date-rate', `${fmtINR(onDate.perGram, 2)} / g`);
    setText('hist-date-unit', fmtINR(onDate.unitRate));
    setText('hist-cost-label', `${weightGrams.toLocaleString('en-IN')} g then cost`);
    setText('hist-date-cost', weightGrams > 0 ? fmtINR(Math.round(weightGrams * onDate.perGram)) : '--');
    if (latest && onDate.unitRate > 0) {
      const pct = ((latest.unitRate - onDate.unitRate) / onDate.unitRate) * 100;
      setText('hist-date-change', `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% · ${onDate.year} → ${latest.year}`);
    } else {
      setText('hist-date-change', '--');
    }
  } else {
    setText('hist-year-tag', '--');
    setText('hist-date-rate', '--');
    setText('hist-date-unit', '--');
    setText('hist-date-cost', '--');
    setText('hist-date-change', '--');
  }

  const rawMonthly = monthlyEl ? parseFloat(monthlyEl.value) : NaN;
  const sim = simulateMonthlyBuy({
    monthly: Number.isFinite(rawMonthly) && rawMonthly > 0 ? rawMonthly : 0,
    startISO: startEl ? startEl.value : '',
    metal,
    series
  });
  if (sim) {
    setText('hist-sim-months', String(sim.months));
    setText('hist-sim-invested', fmtINR(sim.invested));
    setText('hist-sim-grams', `${sim.grams.toLocaleString('en-IN')} g`);
    setText('hist-sim-value', fmtINR(sim.value));
    setText('hist-sim-gain', `${fmtINR(sim.gain)} (${sim.gainPct >= 0 ? '+' : ''}${sim.gainPct}%)`);
  } else {
    ['hist-sim-months', 'hist-sim-invested', 'hist-sim-grams', 'hist-sim-value', 'hist-sim-gain'].forEach((id) => setText(id, '--'));
  }
  return { metal, weightGrams, onDate, latest, sim };
}

function shareHistoryOnWhatsApp() {
  const result = computeHistoryTool();
  if (!result || !result.onDate) {
    showToast('Pick a date first to see the rate on your date.', 'info');
    return;
  }
  const lines = [
    `Price history from Satyanarayan Jewellers, Cuttack:`,
    result.metal === 'silver'
      ? `• Silver 999 in ${result.onDate.year}: ${fmtINR(result.onDate.perGram, 2)}/g (${fmtINR(result.onDate.unitRate)}/kg, annual rate incl. GST)`
      : `• Gold 24K in ${result.onDate.year}: ${fmtINR(result.onDate.perGram, 2)}/g (${fmtINR(result.onDate.unitRate)}/10g, annual rate incl. GST)`,
    result.weightGrams > 0 ? `• ${result.weightGrams.toLocaleString('en-IN')} g would have cost about ${fmtINR(Math.round(result.weightGrams * result.onDate.perGram))} then` : '',
    result.sim ? `• Buying ${fmtINR(result.sim.invested / Math.max(1, result.sim.months))}/month since ${result.sim.months} months ago: invested ${fmtINR(result.sim.invested)}, metal worth ${fmtINR(result.sim.value)} at the latest rate (illustration, excl. making/GST)` : '',
    `Live rates: https://satyanarayanjewellery.github.io/shop/`
  ].filter(Boolean);
  window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
}

// Daily rate archive (data/rate-archive.json): one evening Cuttack snapshot per
// day, appended by the Daily Rate Archive workflow. Fetched network-first (the
// service worker mirrors that) and rendered as the newest ten entries; anything
// malformed is dropped rather than printed.
function renderRateArchive(archive) {
  const container = document.getElementById('hist-archive-list');
  if (!container) return;
  const entries = (archive && Array.isArray(archive.entries) ? archive.entries : [])
    .filter((e) => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date || '')
      && Number.isFinite(Number(e.gold916Per10gInclGst))
      && Number.isFinite(Number(e.silver999PerKgInclGst)))
    .slice(-10)
    .reverse();
  if (!entries.length) {
    container.innerHTML = '<p class="text-[11px] text-slate-500 py-2">No archive entries yet — the first evening snapshot lands at 18:30 IST.</p>';
    return;
  }
  container.innerHTML = entries.map((e) => `<div class="flex justify-between items-center py-1.5 border-b border-slate-800/70">
      <span class="text-xs text-slate-300 tabular-nums">${escapeHtml(e.date)}</span>
      <span class="text-xs text-slate-400">22K <span class="text-amber-200 font-semibold tabular-nums">${fmtINR(Number(e.gold916Per10gInclGst))}</span>/10g</span>
      <span class="text-xs text-slate-400">Silver <span class="text-slate-100 font-semibold tabular-nums">${fmtINR(Number(e.silver999PerKgInclGst))}</span>/kg</span>
    </div>`).join('');
}

let rateArchiveLoading = null;
function loadRateArchive() {
  if (rateArchiveLoading) return rateArchiveLoading;
  rateArchiveLoading = (async () => {
    try {
      const res = await fetch('data/rate-archive.json', { cache: 'no-store' });
      if (!res.ok) throw new Error(`archive HTTP ${res.status}`);
      renderRateArchive(await res.json());
    } catch {
      renderRateArchive(null);
    }
  })();
  return rateArchiveLoading;
}

const CHART_JS_SRC = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js';
const CHART_JS_INTEGRITY = 'sha384-dug+JxfBvklEQdJ4AYuBBAIScUz0bVN73xpy273gcAwHjb3qI0fXmuYNaNfdyYJG';

let chartJsLoading = false;
function loadChartJsAndRender() {
  if (typeof Chart !== 'undefined') { renderChart(); return; }
  if (chartJsLoading) return;
  chartJsLoading = true;
  const cap = document.getElementById('chart-caption');
  if (cap) cap.textContent = 'Loading chart...';
  const s = document.createElement('script');
  s.src = CHART_JS_SRC;
  s.integrity = CHART_JS_INTEGRITY;
  s.crossOrigin = 'anonymous';
  s.onload = () => {
    chartJsLoading = false;
    renderChart();
    requestAnimationFrame(() => { if (priceChart) priceChart.resize(); });
  };
  s.onerror = () => {
    chartJsLoading = false;
    if (cap) cap.textContent = 'Chart library unavailable offline.';
  };
  document.head.appendChild(s);
}

// =========================================================================
// CANDLESTICK CHART — real exchange OHLC, display only
// =========================================================================
// The stored history has one price per year, so it cannot form candles. These come from
// public XAU/XAG perpetual futures, blended over bundled daily (from 2000) and hourly
// gold (from 2004) history on the longer bars. They never feed the rate board and are
// labelled as futures in US$, because converting old candles at today's USD/INR would
// misstate them.
const CANDLE_LIB_SRC = 'https://cdn.jsdelivr.net/npm/lightweight-charts@5.4.0/dist/lightweight-charts.standalone.production.js';
const CANDLE_LIB_INTEGRITY = 'sha384-oqMcaI4Wk8y8LxBb5ZeIshGgv++WObZxJFlX2Q4YR6G15wDLNptTLuNelkiGmQzX';
const CANDLE_HISTORY = 300; // most candles OKX returns in one request
const CANDLE_HISTORY_TARGET = 60000; // paged history kept per bar/metal (exchanges return what they have)
const CANDLE_HISTORY_PAGES = 400; // safety cap on paging requests during one first load
const CANDLE_PAGE_WAVE = 8; // older pages fetched in parallel waves (timestamps predicted from the first page)
const CANDLE_OVERLAP_TARGET = 2000; // live candles fetched when bundled history covers the older segment
const CANDLE_HISTORY_FILE = 'data/chart-history-2000.json'; // bundled daily COMEX OHLC from 2000, blended under live candles on 1d/1w/1M
const CANDLE_HOURLY_FILE = 'data/chart-history-hourly.json'; // bundled hourly spot gold from 2004 (t = whole hours), blended on gold 1h..12h
const CANDLE_LIVE_MS = 5000;
const CANDLE_RETRY_MS = 30000;
const IST_SHIFT_SECONDS = 19800; // the library draws UTC, so shift intraday candles to IST
// Neither exchange offers 10-minute candles; `merge` builds them from real 5-minute ones.
const CANDLE_BARS = {
  '1m': { label: '1 Minute', ms: 60000, okx: '1m', bybit: '1' },
  '3m': { label: '3 Minutes', ms: 180000, okx: '3m', bybit: '3' },
  '5m': { label: '5 Minutes', ms: 300000, okx: '5m', bybit: '5' },
  '10m': { label: '10 Minutes', ms: 300000, okx: '5m', bybit: '5', merge: 600000 },
  '15m': { label: '15 Minutes', ms: 900000, okx: '15m', bybit: '15' },
  '30m': { label: '30 Minutes', ms: 1800000, okx: '30m', bybit: '30' },
  '1h': { label: '1 Hour', ms: 3600000, okx: '1H', bybit: '60' },
  '2h': { label: '2 Hours', ms: 7200000, okx: '2H', bybit: '120' },
  '4h': { label: '4 Hours', ms: 14400000, okx: '4H', bybit: '240' },
  '6h': { label: '6 Hours', ms: 21600000, okx: '6H', bybit: '360' },
  '12h': { label: '12 Hours', ms: 43200000, okx: '12H', bybit: '720' },
  '1d': { label: '1 Day', ms: 86400000, okx: '1Dutc', bybit: 'D' },
  '1w': { label: '1 Week', ms: 604800000, okx: '1Wutc', bybit: 'W' },
  '1M': { label: '1 Month', ms: 2592000000, okx: '1Mutc', bybit: 'M' }
};
const CANDLE_PROVIDERS = [
  {
    name: 'OKX',
    pageLimit: 300,
    url: (sym, bar, limit, before) => `https://www.okx.com/api/v5/market/candles?instId=${sym}-USDT-SWAP&bar=${bar.okx}${before ? `&after=${before}` : ''}&limit=${limit}`,
    rows: (j) => (j && j.code === '0' ? j.data : null)
  },
  {
    name: 'Bybit',
    pageLimit: 1000,
    url: (sym, bar, limit, before) => `https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}USDT&interval=${bar.bybit}${before ? `&end=${before}` : ''}&limit=${limit}`,
    rows: (j) => (j && j.retCode === 0 && j.result ? j.result.list : null)
  }
];
const candleState = {
  metal: 'gold', bar: '5m', cache: new Map(), nextTry: new Map(), inFlight: new Set(),
  timerId: null, lib: null, libFailedAt: 0, chart: null, series: null, volSeries: null, drawn: '', version: '', lastTime: 0, isDark: null, bars: [], hover: null, bundled: null, bundledHourly: null
};

function isCandleOnScreen() {
  return state.activeView === 'charts' && state.chartStyle === 'candle' && !document.hidden;
}

// Both exchanges send [startMs, open, high, low, close, ...], newest first.
function parseCandlePage(rows) {
  const candles = (Array.isArray(rows) ? rows : []).map((row) => {
    const [t, o, h, l, c, rawVol] = Array.isArray(row) ? row.slice(0, 6).map(Number) : [];
    return { t, o, h, l, c, v: Number.isFinite(rawVol) && rawVol >= 0 ? rawVol : 0 };
  }).filter(({ t, o, h, l, c }) => [t, o, h, l, c].every((n) => Number.isFinite(n) && n > 0)
    && h >= Math.max(o, c) && l <= Math.min(o, c));
  return candles.sort((a, b) => a.t - b.t);
}

function parseCandles(rows) {
  const candles = parseCandlePage(rows);
  if (candles.length < 2) throw new Error('no usable candles');
  return candles;
}

function mergeCandles(candles, bucketMs) {
  const merged = [];
  for (const k of candles) {
    const t = Math.floor(k.t / bucketMs) * bucketMs;
    const open = merged[merged.length - 1];
    if (open && open.t === t) {
      open.v = (open.v || 0) + (k.v || 0);
      open.h = Math.max(open.h, k.h);
      open.l = Math.min(open.l, k.l);
      open.c = k.c;
    } else if (merged.length || k.t === t) {
      merged.push({ ...k, t }); // a first bucket missing its opening candle is skipped
    }
  }
  return merged;
}

// Bundled rows are [utcMidnightMs, open, high, low, close, volume] in US$/oz, daily since 2000.
function parseBundledRows(rows) {
  const candles = (Array.isArray(rows) ? rows : []).map((row) => {
    const [t, o, h, l, c, v] = Array.isArray(row) ? row.slice(0, 6).map(Number) : [];
    return { t, o, h, l, c, v: Number.isFinite(v) && v >= 0 ? v : 0 };
  }).filter(({ t, o, h, l, c }) => [t, o, h, l, c].every((n) => Number.isFinite(n) && n > 0)
    && h >= Math.max(o, c) && l <= Math.min(o, c));
  return candles.sort((a, b) => a.t - b.t);
}

function aggregateBundled(candles, barKey) {
  if (barKey === '1d') return candles;
  const byBucket = new Map();
  for (const k of candles) {
    const d = new Date(k.t);
    const dow = (d.getUTCDay() + 6) % 7; // Monday-based weeks, like the exchanges' 1Wutc buckets
    const t = barKey === '1M' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) : k.t - dow * 86400000;
    const open = byBucket.get(t);
    if (open) {
      open.h = Math.max(open.h, k.h);
      open.l = Math.min(open.l, k.l);
      open.c = k.c;
      open.v = (open.v || 0) + (k.v || 0);
    } else byBucket.set(t, { ...k, t });
  }
  return [...byBucket.values()].sort((a, b) => a.t - b.t);
}

// Loaded once per session. A missing or unreachable file leaves the live history untouched.
async function loadBundledCandles(metal, barKey) {
  const bar = CANDLE_BARS[barKey];
  if (bar.ms >= 86400000) {
    if (!candleState.bundled) {
      candleState.bundled = (async () => {
        try {
          const { json } = await fetchWithTimeout(CANDLE_HISTORY_FILE, 8000);
          return {
            gold: parseBundledRows(json && json.gold && json.gold.rows),
            silver: parseBundledRows(json && json.silver && json.silver.rows)
          };
        } catch { return { gold: [], silver: [] }; }
      })();
    }
    const bundled = await candleState.bundled;
    return aggregateBundled(bundled[metal] || [], barKey);
  }
  if (bar.ms >= 3600000 && bar.ms < 86400000) {
    if (!candleState.bundledHourly) {
      candleState.bundledHourly = (async () => {
        try {
          const { json } = await fetchWithTimeout(CANDLE_HOURLY_FILE, 15000);
          const hourly = (rows) => parseBundledRows((Array.isArray(rows) ? rows : []).map((r) => (Array.isArray(r) ? [r[0] * 3600000, r[1], r[2], r[3], r[4], r[5]] : r)));
          return { gold: hourly(json && json.gold && json.gold.rows), silver: [] };
        } catch { return { gold: [], silver: [] }; }
      })();
    }
    const hourly = (await candleState.bundledHourly)[metal] || [];
    return barKey === '1h' ? hourly : mergeCandles(hourly, bar.ms);
  }
  return [];
}

// Live exchange candles win any timestamp they share with the bundled history.
function prependBundledHistory(raw, bundled) {
  if (!bundled.length) return raw;
  const byTime = new Map(bundled.map((k) => [k.t, k]));
  for (const k of raw) byTime.set(k.t, k);
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

async function fetchCandles(provider, metal, bar, limit, before = null) {
  const { json } = await fetchWithTimeout(provider.url(metal === 'silver' ? 'XAG' : 'XAU', bar, limit, before), 6000);
  return parseCandles(provider.rows(json));
}

// First load pages BACKWARDS (OKX `after` / Bybit `end`) until the target is met or
// the exchange runs out of older history. After the first page, older page
// timestamps are predicted from the candle spacing and fetched in parallel waves;
// pages are deduped by timestamp and never mixed across exchanges, and a failing
// later page keeps whatever history was already collected.
async function fetchCandleHistory(provider, metal, bar, target = CANDLE_HISTORY_TARGET) {
  const sym = metal === 'silver' ? 'XAG' : 'XAU';
  const pageSize = provider.pageLimit || CANDLE_HISTORY;
  const spacing = bar.merge ? bar.merge / 2 : bar.ms;
  const fetchPage = async (before) => {
    const { json } = await fetchWithTimeout(provider.url(sym, bar, pageSize, before), 6000);
    const rows = provider.rows(json);
    return rows ? parseCandlePage(rows) : null;
  };
  let first;
  try {
    first = await fetchPage(null);
  } catch {
    throw new Error('candle history unavailable');
  }
  if (!first || !first.length) throw new Error('no usable candles');
  const byTime = new Map(first.map((k) => [k.t, k]));
  const oldest = first[0].t;
  let pages = 1;
  while (byTime.size < target && pages < CANDLE_HISTORY_PAGES) {
    const wave = [];
    for (let i = 0; i < CANDLE_PAGE_WAVE && pages + wave.length < CANDLE_HISTORY_PAGES; i++) {
      wave.push(oldest - i * pageSize * spacing);
    }
    const results = await Promise.allSettled(wave.map((before) => fetchPage(before)));
    let added = 0;
    for (const r of results) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      for (const k of r.value) {
        if (!byTime.has(k.t)) { byTime.set(k.t, k); added++; }
      }
    }
    pages += wave.length;
    if (!added) break;
  }
  const all = [...byTime.values()].sort((a, b) => a.t - b.t);
  if (all.length < 2) throw new Error('no usable candles');
  return all.slice(-target);
}

// Full history once, then only the newest few candles. Exchanges are never mixed in one chart.
async function syncCandles() {
  const { metal, bar: barKey } = candleState;
  const key = `${metal}:${barKey}`;
  if (candleState.inFlight.has(key) || Date.now() < (candleState.nextTry.get(key) || 0)) return;
  candleState.inFlight.add(key);
  const bar = CANDLE_BARS[barKey];
  const saved = candleState.cache.get(key);
  const providers = CANDLE_PROVIDERS.slice().sort((a, b) => Number(Boolean(saved) && b.name === saved.provider) - Number(Boolean(saved) && a.name === saved.provider));
  let ok = false;
  for (const provider of providers) {
    try {
      let raw = null;
      if (saved && saved.provider === provider.name) {
        const fresh = await fetchCandles(provider, metal, bar, 3);
        // Join only when the new candles overlap the saved ones; otherwise reload the gap.
        if (fresh[0].t <= saved.raw[saved.raw.length - 1].t) {
          raw = saved.raw.filter((k) => k.t < fresh[0].t).concat(fresh);
        }
      }
      const load = raw ? saved.load : Date.now();
      let history = raw;
      let historyFrom = raw ? saved.historyFrom : 0;
      if (!raw) {
        const bundled = bar.ms >= 3600000 ? await loadBundledCandles(metal, barKey) : [];
        history = await fetchCandleHistory(provider, metal, bar, bundled.length ? CANDLE_OVERLAP_TARGET : CANDLE_HISTORY_TARGET);
        if (bundled.length) {
          historyFrom = new Date(bundled[0].t).getUTCFullYear();
          history = prependBundledHistory(history, bundled);
        }
      }
      candleState.cache.set(key, { raw: history, provider: provider.name, load, at: Date.now(), historyFrom });
      ok = true;
      break;
    } catch { /* try the next exchange */ }
  }
  const wait = ok ? CANDLE_LIVE_MS : CANDLE_RETRY_MS;
  candleState.nextTry.set(key, Date.now() + wait);
  candleState.inFlight.delete(key);
  if (key !== `${candleState.metal}:${candleState.bar}`) return;
  clearTimeout(candleState.timerId);
  candleState.timerId = setTimeout(() => { if (isCandleOnScreen()) renderChart(); }, wait);
  if (isCandleOnScreen()) renderChart();
}

function loadCandleLibrary() {
  if (typeof LightweightCharts !== 'undefined') return true;
  if (candleState.lib || Date.now() - candleState.libFailedAt < CANDLE_RETRY_MS) return false;
  const s = candleState.lib = document.createElement('script');
  s.src = CANDLE_LIB_SRC;
  s.integrity = CANDLE_LIB_INTEGRITY;
  s.crossOrigin = 'anonymous';
  s.onload = () => { candleState.lib = null; if (isCandleOnScreen()) renderChart(); };
  s.onerror = () => {
    candleState.lib = null;
    candleState.libFailedAt = Date.now();
    s.remove();
    if (isCandleOnScreen()) renderChart();
  };
  document.head.appendChild(s);
  return false;
}

function candleTheme(isDark) {
  const p = isDark
    ? { text: '#AD999E', grid: 'rgba(212, 175, 55, 0.08)', line: '#3A232A', up: '#26A69A', down: '#EF5350', volUp: 'rgba(38, 166, 154, 0.45)', volDown: 'rgba(239, 83, 80, 0.45)' }
    : { text: '#55544E', grid: 'rgba(161, 124, 45, 0.12)', line: '#E5E1D7', up: '#0B7D71', down: '#C62828', volUp: 'rgba(11, 125, 113, 0.4)', volDown: 'rgba(198, 40, 40, 0.4)' };
  return {
    chart: {
      layout: { background: { color: 'transparent' }, textColor: p.text, fontSize: 11 },
      grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
      rightPriceScale: { borderColor: p.line },
      timeScale: { borderColor: p.line }
    },
    series: { upColor: p.up, downColor: p.down, wickUpColor: p.up, wickDownColor: p.down, borderVisible: false },
    volUp: p.volUp, volDown: p.volDown
  };
}

function candleVolBar(k, theme) {
  return { time: k.time, value: k.v || 0, color: k.close >= k.open ? theme.volUp : theme.volDown };
}

function paintCandlePrices() {
  const closeEl = document.getElementById('candle-close');
  const restEl = document.getElementById('candle-ohl');
  const { bars, hover } = candleState;
  const k = (hover && bars.find((bar) => bar.time === hover)) || bars[bars.length - 1];
  if (!k) { closeEl.textContent = '--'; restEl.textContent = '\u00a0'; return; }
  const f = (v) => '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = ((k.close - k.open) / k.open) * 100;
  const { upColor, downColor } = candleTheme(candleState.isDark).series;
  closeEl.style.color = pct >= 0 ? upColor : downColor;
  closeEl.textContent = `${f(k.close)} ${pct >= 0 ? '▲ +' : '▼ '}${pct.toFixed(2)}%`;
  const volText = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(k.v || 0);
  restEl.textContent = `Open ${f(k.open)} · High ${f(k.high)} · Low ${f(k.low)} · Vol ${volText}`;
}

// Called on every rate repaint, so each step is skipped unless something changed.
function renderCandleChart() {
  syncCandles();
  const libReady = loadCandleLibrary();
  const { metal, bar: barKey } = candleState;
  const bar = CANDLE_BARS[barKey];
  const key = `${metal}:${barKey}`;
  const saved = candleState.cache.get(key);
  const metalName = metal === 'silver' ? 'Silver' : 'Gold';
  const caption = document.getElementById('chart-caption');
  document.getElementById('chart-title').textContent = `${metalName} — ${bar.label}`;

  if (!saved || !libReady) {
    const failed = libReady ? !candleState.inFlight.has(key) : !candleState.lib;
    caption.textContent = failed ? 'Chart could not load. Check your internet; trying again shortly.' : 'Loading chart…';
    if (candleState.series && candleState.drawn) candleState.series.setData([]);
    if (candleState.volSeries && candleState.drawn) candleState.volSeries.setData([]);
    candleState.drawn = '';
    candleState.bars = [];
    candleState.hover = null;
    paintCandlePrices();
    return;
  }

  const isStale = Date.now() - saved.at > CANDLE_RETRY_MS;
  caption.textContent = `${isStale ? `Not live, last updated ${fmtTime(new Date(saved.at))} · ` : ''}${metalName} futures on ${saved.provider} · US$ per oz${bar.ms >= 86400000 ? '' : ' · India time'}${saved.historyFrom ? ` · incl. history from ${saved.historyFrom}` : ''} · Market guide only, not our shop rate`;

  const isDark = document.documentElement.classList.contains('theme-dark');
  const theme = candleTheme(isDark);
  if (!candleState.chart) {
    candleState.chart = LightweightCharts.createChart(document.getElementById('candle-chart'), {
      autoSize: true,
      localization: { locale: 'en-IN' },
      handleScroll: { vertTouchDrag: false } // keep the page scrollable on phones
    });
    candleState.series = candleState.chart.addSeries(LightweightCharts.CandlestickSeries, { priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
    candleState.volSeries = candleState.chart.addSeries(LightweightCharts.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' } });
    candleState.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    candleState.chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });
    candleState.chart.subscribeCrosshairMove((move) => {
      candleState.hover = move && move.time ? move.time : null;
      paintCandlePrices();
    });
  }
  if (candleState.isDark !== isDark) {
    candleState.isDark = isDark;
    candleState.chart.applyOptions(theme.chart);
    candleState.series.applyOptions(theme.series);
    if (candleState.volSeries) candleState.volSeries.applyOptions({ color: theme.volUp });
    candleState.drawn = '';
    candleState.version = '';
  }

  const drawn = `${key}:${saved.provider}:${saved.load}`;
  const version = `${drawn}:${saved.at}`;
  if (candleState.version === version && candleState.drawn === drawn) return;
  const shift = bar.ms >= 86400000 ? 0 : IST_SHIFT_SECONDS;
  const bars = (bar.merge ? mergeCandles(saved.raw, bar.merge) : saved.raw)
    .map((k) => ({ time: k.t / 1000 + shift, open: k.o, high: k.h, low: k.l, close: k.c, v: k.v || 0 }));
  if (candleState.drawn === drawn) {
    // Same chart: move only the newest candles so the customer's zoom and position stay put.
    bars.filter((k) => k.time >= candleState.lastTime).forEach((k) => {
      candleState.series.update(k);
      if (candleState.volSeries) candleState.volSeries.update(candleVolBar(k, theme));
    });
  } else {
    candleState.hover = null;
    candleState.chart.applyOptions({ timeScale: { timeVisible: bar.ms < 86400000, secondsVisible: false, rightOffset: 4 } });
    candleState.chart.priceScale('right').applyOptions({ autoScale: true });
    candleState.series.setData(bars);
    if (candleState.volSeries) candleState.volSeries.setData(bars.map((k) => candleVolBar(k, theme)));
    candleState.chart.timeScale().setVisibleLogicalRange({ from: bars.length - 60, to: bars.length + 4 });
  }
  candleState.drawn = drawn;
  candleState.version = version;
  candleState.lastTime = bars[bars.length - 1].time;
  candleState.bars = bars;
  paintCandlePrices();
}

function paintChartButtons() {
  const paint = (selector, base, isOn) => document.querySelectorAll(selector).forEach((b) => {
    const on = isOn(b.dataset);
    b.className = `${base} rounded-md transition-colors duration-150 ${on ? 'font-semibold bg-amber-500 text-slate-950' : 'font-medium text-slate-300 hover:text-white'}`;
    b.setAttribute('aria-pressed', String(on));
  });
  paint('.chart-style-btn', 'chart-style-btn px-2 py-1 text-[11px]', (d) => d.chartStyle === state.chartStyle);
  paint('.chart-tab-btn', 'chart-tab-btn px-2.5 py-1 text-xs', (d) => d.chartView === state.chartView);
  paint('[data-candle-metal]', 'px-2.5 py-1.5 text-xs', (d) => d.candleMetal === candleState.metal);
  paint('[data-candle-bar]', 'px-2.5 py-1.5 text-xs', (d) => d.candleBar === candleState.bar);
}

function renderChart() {
  const chartsView = document.getElementById('view-charts');
  if (chartsView && chartsView.classList.contains('hidden')) return;
  const isCandle = state.chartStyle === 'candle';
  const show = (id, visible) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !visible);
  };
  show('candle-box', isCandle);
  for (const id of ['chart-growth-cards', 'chart-dataset-tabs', 'year-chart-box']) show(id, !isCandle);
  if (isCandle) {
    show('chart-range-group', false);
    renderCandleChart();
    return;
  }
  if (typeof Chart === 'undefined') {
    loadChartJsAndRender();
    return;
  }
  // A half-painted board has no silver series yet; keep the previous chart rather than
  // plotting NaN points.
  if (!state.prices || !Number.isFinite(state.prices.gold999) || !Number.isFinite(state.prices.silver999)) return;

  const series = getHistoricalSeries();
  const startItem = series[0];
  const endItem = series[series.length - 1];
  const yearsSpan = Math.max(1, Number(endItem.year) - Number(startItem.year));

  const goldTotalPct = ((endItem.gold24 - startItem.gold24) / startItem.gold24) * 100;
  const silverTotalPct = ((endItem.silver999 - startItem.silver999) / startItem.silver999) * 100;
  const goldCagr = (Math.pow(endItem.gold24 / startItem.gold24, 1 / yearsSpan) - 1) * 100;
  const silverCagr = (Math.pow(endItem.silver999 / startItem.silver999, 1 / yearsSpan) - 1) * 100;

  const gTotalEl = document.getElementById('growth-gold-total');
  const gCagrEl = document.getElementById('growth-gold-cagr');
  const gRangeEl = document.getElementById('growth-gold-range');
  const sTotalEl = document.getElementById('growth-silver-total');
  const sCagrEl = document.getElementById('growth-silver-cagr');
  const sRangeEl = document.getElementById('growth-silver-range');

  if (gTotalEl) gTotalEl.textContent = `${goldTotalPct >= 0 ? '+' : ''}${Math.round(goldTotalPct).toLocaleString('en-IN')}%`;
  if (gCagrEl) gCagrEl.textContent = `${goldCagr.toFixed(1)}% / yr`;
  if (gRangeEl) gRangeEl.textContent = `${fmtINR(startItem.gold24)} → ${fmtINR(endItem.gold24)}`;

  if (sTotalEl) sTotalEl.textContent = `${silverTotalPct >= 0 ? '+' : ''}${Math.round(silverTotalPct).toLocaleString('en-IN')}%`;
  if (sCagrEl) sCagrEl.textContent = `${silverCagr.toFixed(1)}% / yr`;
  if (sRangeEl) sRangeEl.textContent = `${fmtINR(startItem.silver999)} → ${fmtINR(endItem.silver999)}`;

  // Text equivalent of the plotted series for screen readers (and when Chart.js is unavailable).
  const srSummary = document.getElementById('chart-sr-summary');
  if (srSummary) {
    srSummary.textContent = `${startItem.year} to ${endItem.year}: gold 24K ${fmtINR(startItem.gold24)} to ${fmtINR(endItem.gold24)} `
      + `(${Math.round(goldTotalPct)}% total, ${goldCagr.toFixed(1)}% per year); silver 999 ${fmtINR(startItem.silver999)} to ${fmtINR(endItem.silver999)} `
      + `(${Math.round(silverTotalPct)}% total, ${silverCagr.toFixed(1)}% per year).`;
  }

  const rangeGroup = document.getElementById('chart-range-group');
  const isRadialStyle = state.chartStyle === 'doughnut' || state.chartStyle === 'polarArea';
  const hideRange = state.chartView === 'liveTick' || state.chartView === 'purityMix' || isRadialStyle;
  if (rangeGroup) rangeGroup.classList.toggle('hidden', hideRange);

  const ctx = document.getElementById('priceChart').getContext('2d');
  const titleEl = document.getElementById('chart-title');
  const caption = document.getElementById('chart-caption');
  const rangeTitle = state.chartRange === 'ALL'
    ? `All-Time (${startItem.year}–${endItem.year})`
    : `${state.chartRange} (${startItem.year}–${endItem.year})`;

  // Map user style to Chart.js type + line options
  const style = state.chartStyle || 'area';
  let chartType = style === 'bar' ? 'bar' : (style === 'doughnut' ? 'doughnut' : (style === 'polarArea' ? 'polarArea' : 'line'));
  const isStepped = style === 'stepped';
  const isArea = style === 'area';

  let labels = [];
  let datasets = [];
  let yFormatter = (v) => (v >= 0 ? '+' : '') + Number(v).toLocaleString('en-IN') + '%';
  let isRadial = (chartType === 'doughnut' || chartType === 'polarArea');
  const isDarkTheme = document.documentElement.classList.contains('theme-dark');
  const chartPalette = isDarkTheme
    ? { legend: '#D6C9CC', tick: '#AD999E', grid: 'rgba(212, 175, 55, 0.08)', radialGrid: 'rgba(212,175,55,0.14)', tooltipBg: '#130B0E', tooltipBorder: '#3A232A', tooltipTitle: '#F8FAFC', tooltipBody: '#E2E8F0', silverLine: '#D6C9CC', silverBar: 'rgba(214, 201, 204, 0.45)', silverArea: 'rgba(214, 201, 204, 0.08)', silverAreaPrice: 'rgba(214, 201, 204, 0.14)', silverPoint: '#F7F3F4', radialBorder: '#130B0E' }
    : { legend: '#55544E', tick: '#6E6C63', grid: 'rgba(161, 124, 45, 0.14)', radialGrid: 'rgba(161,124,45,0.18)', tooltipBg: '#FFFFFF', tooltipBorder: '#E5E1D7', tooltipTitle: '#282722', tooltipBody: '#55544E', silverLine: '#8A7B7E', silverBar: 'rgba(138, 123, 126, 0.45)', silverArea: 'rgba(138, 123, 126, 0.12)', silverAreaPrice: 'rgba(138, 123, 126, 0.18)', silverPoint: '#8A7B7E', radialBorder: '#FFFFFF' };

  if (isRadial || state.chartView === 'purityMix') {
    const curP = state.prices || computeCityPrices(state.cityId, 3200, 38, 86);
    labels = ['Gold 999 (24K)', 'Gold 995', 'Gold 916 (22K)', 'Gold 750 (18K)'];
    const vals = [curP.gold999, curP.gold995, curP.gold916, curP.gold18];
    if (!isRadial && state.chartView === 'purityMix') {
      chartType = style === 'line' || style === 'area' || style === 'stepped' ? 'line' : 'bar';
    }
    isRadial = (chartType === 'doughnut' || chartType === 'polarArea');
    titleEl.textContent = `Gold Purity Comparison (${getCurrentCity().name})`;
    caption.textContent = `Live per-10g comparison across 999, 995, 916 & 750 purities (incl. 3% GST)`;
    yFormatter = (v) => '₹' + Number(v).toLocaleString('en-IN');
    datasets = [{
      label: 'Gold Rate (₹/10g)',
      data: vals,
      backgroundColor: isRadial || chartType === 'bar'
        ? ['rgba(212,175,55,0.88)', 'rgba(229,197,91,0.75)', 'rgba(181,142,34,0.75)', 'rgba(138,105,22,0.72)']
        : 'rgba(212,175,55,0.16)',
      borderColor: isRadial ? chartPalette.radialBorder : (isDarkTheme ? '#F2DC88' : '#85671F'),
      borderWidth: 2,
      borderRadius: chartType === 'bar' ? 6 : 0,
      fill: isArea,
      stepped: isStepped,
      tension: isStepped ? 0 : 0.3
    }];
  } else if (state.chartView === 'liveTick') {
    titleEl.textContent = `Live Session Ticks — Gold 24K (${getCurrentCity().name})`;
    caption.textContent = 'Real-time tick movement recorded during your current session (₹ per 10g)';
    yFormatter = (v) => '₹' + Number(v).toLocaleString('en-IN');
    const hist = state.history.length > 0
      ? state.history
      : (state.prices ? [{ time: fmtTime(new Date()), spotGold: state.prices.spotGold, spotSilver: state.prices.spotSilver, usdInr: state.prices.usdInr }] : []);
    labels = hist.map((h) => h.time);
    const tickGold = hist.map((h) => computeCityPrices(state.cityId, h.spotGold, h.spotSilver, h.usdInr).gold999);
    datasets = [{
      label: 'Live Gold 24K (₹/10g)',
      data: tickGold,
      borderColor: '#D4AF37',
      backgroundColor: chartType === 'bar' ? 'rgba(212, 175, 55, 0.82)' : 'rgba(212, 175, 55, 0.16)',
      borderWidth: chartType === 'bar' ? 1 : 2,
      borderRadius: chartType === 'bar' ? 4 : 0,
      fill: isArea,
      stepped: isStepped,
      tension: isStepped ? 0 : 0.25,
      pointRadius: hist.length <= 2 ? 4 : 2,
      pointBackgroundColor: '#F2DC88'
    }];
  } else if (state.chartView === 'ratio') {
    titleEl.textContent = `Gold / Silver Ratio — ${rangeTitle}`;
    caption.textContent = 'Grams of Silver required to equal 1g of Gold (India INR ratio)';
    labels = series.map((d) => d.year);
    yFormatter = (v) => Number(v).toFixed(0) + 'x';
    const ratioData = series.map((d) => Number(((d.gold24 / 10) / (d.silver999 / 1000)).toFixed(1)));
    datasets = [{
      label: 'Gold/Silver Ratio (x)',
      data: ratioData,
      borderColor: '#E5C55B',
      backgroundColor: chartType === 'bar' ? 'rgba(229, 197, 91, 0.82)' : 'rgba(229, 197, 91, 0.15)',
      borderWidth: chartType === 'bar' ? 1 : 2,
      borderRadius: chartType === 'bar' ? 4 : 0,
      fill: isArea,
      stepped: isStepped,
      tension: isStepped ? 0 : 0.3,
      pointRadius: 2.5,
      pointBackgroundColor: '#F2DC88'
    }];
  } else if (state.chartView === 'growthPct') {
    titleEl.textContent = `Growth Rate — ${rangeTitle}`;
    caption.textContent = `Cumulative return % since ${startItem.year} · Gold 24K vs Silver 999 (INR)`;
    labels = series.map((d) => d.year);
    const gBase = startItem.gold24;
    const sBase = startItem.silver999;
    datasets = [
      {
        label: 'Gold 24K Growth %',
        data: series.map((d) => Number((((d.gold24 - gBase) / gBase) * 100).toFixed(1))),
        borderColor: '#D4AF37',
        backgroundColor: chartType === 'bar' ? 'rgba(212, 175, 55, 0.82)' : 'rgba(212, 175, 55, 0.15)',
        borderWidth: chartType === 'bar' ? 1 : 2,
        borderRadius: chartType === 'bar' ? 4 : 0,
        fill: isArea,
        stepped: isStepped,
        tension: isStepped ? 0 : 0.3,
        pointRadius: 2.5,
        pointBackgroundColor: '#F2DC88'
      },
      {
        label: 'Silver 999 Growth %',
        data: series.map((d) => Number((((d.silver999 - sBase) / sBase) * 100).toFixed(1))),
        borderColor: chartPalette.silverLine,
        backgroundColor: chartType === 'bar' ? chartPalette.silverBar : chartPalette.silverArea,
        borderWidth: chartType === 'bar' ? 1 : 2,
        borderRadius: chartType === 'bar' ? 4 : 0,
        fill: false,
        stepped: isStepped,
        tension: isStepped ? 0 : 0.3,
        pointRadius: 2.5,
        pointBackgroundColor: chartPalette.silverPoint
      }
    ];
  } else if (state.chartView === 'yoy') {
    titleEl.textContent = `Yearly Growth Rate — ${rangeTitle}`;
    caption.textContent = 'Year-over-year annual % change for Gold 24K and Silver 999';
    labels = series.slice(1).map((d) => d.year);
    const gYoy = [];
    const sYoy = [];
    for (let i = 1; i < series.length; i++) {
      gYoy.push(Number((((series[i].gold24 - series[i - 1].gold24) / series[i - 1].gold24) * 100).toFixed(1)));
      sYoy.push(Number((((series[i].silver999 - series[i - 1].silver999) / series[i - 1].silver999) * 100).toFixed(1)));
    }
    datasets = [
      {
        label: 'Gold 24K YoY %',
        data: gYoy,
        borderColor: isDarkTheme ? '#F2DC88' : '#85671F',
        backgroundColor: chartType === 'bar' ? 'rgba(212, 175, 55, 0.82)' : 'rgba(212, 175, 55, 0.16)',
        borderWidth: chartType === 'bar' ? 1 : 2,
        borderRadius: chartType === 'bar' ? 4 : 0,
        fill: isArea,
        stepped: isStepped,
        tension: isStepped ? 0 : 0.3
      },
      {
        label: 'Silver 999 YoY %',
        data: sYoy,
        borderColor: chartPalette.silverLine,
        backgroundColor: chartType === 'bar' ? chartPalette.silverBar : chartPalette.silverArea,
        borderWidth: chartType === 'bar' ? 1 : 2,
        borderRadius: chartType === 'bar' ? 4 : 0,
        fill: false,
        stepped: isStepped,
        tension: isStepped ? 0 : 0.3
      }
    ];
  } else if (state.chartView === 'goldPrice') {
    titleEl.textContent = `Gold 24K All-Time Price — ${rangeTitle}`;
    caption.textContent = 'Historical India Gold 24K rate (₹ per 10g)';
    labels = series.map((d) => d.year);
    yFormatter = (v) => '₹' + Number(v).toLocaleString('en-IN');
    datasets = [{
      label: 'Gold 24K (₹/10g)',
      data: series.map((d) => d.gold24),
      borderColor: '#D4AF37',
      backgroundColor: chartType === 'bar' ? 'rgba(212, 175, 55, 0.82)' : 'rgba(212, 175, 55, 0.16)',
      borderWidth: chartType === 'bar' ? 1 : 2,
      borderRadius: chartType === 'bar' ? 4 : 0,
      fill: isArea,
      stepped: isStepped,
      tension: isStepped ? 0 : 0.3,
      pointRadius: 2.5,
      pointBackgroundColor: '#F2DC88'
    }];
  } else {
    titleEl.textContent = `Silver 999 All-Time Price — ${rangeTitle}`;
    caption.textContent = 'Historical India Silver 999 rate (₹ per 1 kg)';
    labels = series.map((d) => d.year);
    yFormatter = (v) => '₹' + Number(v).toLocaleString('en-IN');
    datasets = [{
      label: 'Silver 999 (₹/kg)',
      data: series.map((d) => d.silver999),
      borderColor: chartPalette.silverLine,
      backgroundColor: chartType === 'bar' ? chartPalette.silverBar : chartPalette.silverAreaPrice,
      borderWidth: chartType === 'bar' ? 1 : 2,
      borderRadius: chartType === 'bar' ? 4 : 0,
      fill: isArea,
      stepped: isStepped,
      tension: isStepped ? 0 : 0.3,
      pointRadius: 2.5,
      pointBackgroundColor: chartPalette.silverPoint
    }];
  }

  if (priceChart && priceChart.config.type !== chartType) {
    priceChart.destroy();
    priceChart = null;
  }

  const chartOptions = isRadial
    ? {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: true, position: 'bottom', labels: { color: chartPalette.legend, boxWidth: 12, font: { size: 11 } } },
          tooltip: { backgroundColor: chartPalette.tooltipBg, borderColor: chartPalette.tooltipBorder, borderWidth: 1, titleColor: chartPalette.tooltipTitle, bodyColor: chartPalette.tooltipBody, padding: 10 }
        },
        scales: chartType === 'polarArea'
          ? { r: { grid: { color: chartPalette.radialGrid }, ticks: { display: false } } }
          : {}
      }
    : {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: true, labels: { color: chartPalette.legend, boxWidth: 12, font: { size: 11 } } },
          tooltip: { backgroundColor: chartPalette.tooltipBg, borderColor: chartPalette.tooltipBorder, borderWidth: 1, titleColor: chartPalette.tooltipTitle, bodyColor: chartPalette.tooltipBody, padding: 10 }
        },
        scales: {
          x: { grid: { color: chartPalette.grid }, ticks: { color: chartPalette.tick, font: { size: 10 }, maxRotation: 45 } },
          y: { grid: { color: chartPalette.grid }, ticks: { color: chartPalette.tick, font: { size: 11 }, callback: yFormatter } }
        }
      };

  if (priceChart) {
    priceChart.data.labels = labels;
    priceChart.data.datasets = datasets;
    priceChart.options = chartOptions;
    priceChart.update('none');
    return;
  }

  priceChart = new Chart(ctx, {
    type: chartType,
    data: { labels, datasets },
    options: chartOptions
  });
}

// Canvas colours do not follow CSS automatically when the customer changes rooms.
document.addEventListener('customer-theme-change', () => { if (state.activeView === 'charts') renderChart(); });

// =========================================================================
// LIVE GOLD, SILVER & INDIAN RUPEE NEWS ENGINE (WITH ARTICLE IMAGES)
// =========================================================================
const NEWS_CACHE_TTL_MS = 15 * 60 * 1000; // Avoid constant refetches and redraw churn while the News view is open.
const NEWS_RETRY_BASE_MS = 60 * 1000;
let newsRefreshTimer = null;
let newsFailureStreak = 0;
const NEWS_CACHE_VERSION = 'v7';

const DIRECT_RSS_SOURCES = [
  // Gold & Bullion Feeds
  { id: 'et-comm',    label: 'Economic Times',    defaultCat: 'gold',   url: 'https://economictimes.indiatimes.com/markets/commodities/rssfeeds/1808152121.cms' },
  { id: 'gn-gold',    label: 'Google News',       defaultCat: 'gold',   url: 'https://news.google.com/rss/search?q=gold+rate+OR+MCX+gold+OR+24K+22K+gold+India+when:5d&hl=en-IN&gl=IN&ceid=IN:en' },
  { id: 'gn-jewel',   label: 'Google News',       defaultCat: 'gold',   url: 'https://news.google.com/rss/search?q=Indian+jewellery+gold+demand+hallmark+HUID+when:7d&hl=en-IN&gl=IN&ceid=IN:en' },
  { id: 'gn-bullion', label: 'Google News',       defaultCat: 'gold',   url: 'https://news.google.com/rss/search?q=bullion+IBJA+gold+ETF+SGB+India+when:7d&hl=en-IN&gl=IN&ceid=IN:en' },
  { id: 'gn-xau-glb', label: 'Google News',       defaultCat: 'gold',   url: 'https://news.google.com/rss/search?q=spot+gold+XAU+COMEX+gold+price+forecast+when:5d&hl=en-IN&gl=IN&ceid=IN:en' },
  // Silver Feeds
  { id: 'gn-silv',    label: 'Google News',       defaultCat: 'silver', url: 'https://news.google.com/rss/search?q=silver+rate+OR+MCX+silver+OR+999+silver+India+when:5d&hl=en-IN&gl=IN&ceid=IN:en' },
  { id: 'gn-xag-glb', label: 'Google News',       defaultCat: 'silver', url: 'https://news.google.com/rss/search?q=silver+price+XAG+industrial+demand+COMEX+when:7d&hl=en-IN&gl=IN&ceid=IN:en' },
  // Stock Market Feeds (Nifty, Sensex, NSE, BSE, FII/DII, Equities)
  { id: 'et-stocks',  label: 'Economic Times',    defaultCat: 'stocks', url: 'https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms' },
  { id: 'gn-nifty',   label: 'Google News',       defaultCat: 'stocks', url: 'https://news.google.com/rss/search?q=Nifty+50+OR+Sensex+OR+Indian+stock+market+NSE+BSE+when:4d&hl=en-IN&gl=IN&ceid=IN:en' },
  { id: 'gn-fii-ipo', label: 'Google News',       defaultCat: 'stocks', url: 'https://news.google.com/rss/search?q=FII+DII+inflows+OR+Bank+Nifty+OR+Dalal+Street+stocks+when:5d&hl=en-IN&gl=IN&ceid=IN:en' },
  { id: 'mint-mkt',   label: 'Mint',              defaultCat: 'stocks', url: 'https://www.livemint.com/rss/markets' },
  { id: 'bs-mkt',     label: 'Business Standard', defaultCat: 'stocks', url: 'https://www.business-standard.com/rss/markets-106.rss' },
  { id: 'mc-mkt',     label: 'Moneycontrol',      defaultCat: 'stocks', url: 'https://www.moneycontrol.com/rss/marketreports.xml' },
  // Rupee & Forex Feeds
  { id: 'et-fx',      label: 'Economic Times',    defaultCat: 'rupee',  url: 'https://economictimes.indiatimes.com/markets/forex/rssfeeds/2146843.cms' },
  { id: 'gn-inr',     label: 'Google News',       defaultCat: 'rupee',  url: 'https://news.google.com/rss/search?q=Indian+rupee+USD+INR+RBI+forex+when:5d&hl=en-IN&gl=IN&ceid=IN:en' }
];

// Combined direct-CORS GDELT query covering Gold, Silver, Stock Market (Nifty/Sensex) & Rupee
const GDELT_COMBINED_URL = 'https://api.gdeltproject.org/api/v2/doc/doc?query=(%22gold+price%22+OR+%22gold+rate%22+OR+%22MCX+gold%22+OR+%22silver+price%22+OR+%22silver+rate%22+OR+%22Nifty+50%22+OR+%22Sensex%22+OR+%22stock+market%22+OR+%22Indian+rupee%22)+India+sourcelang:eng&mode=artlist&maxrecords=45&format=json&sort=datedesc';

const BULLION_FX_FILTER_RE = /\b(gold|silver|bullion|mcx|xau|xag|24k|22k|18k|999|916|jewel\w*|rupee|inr|usd\/inr|dollar|rbi|forex|currency|precious metal|sovereign gold|ibja|nifty|sensex|nse|bse|stock\w*|share\w*|equit\w*|dalal street|fii|dii|ipo|bank nifty|midcap|smallcap|index|indices|market\w*)\b/i;

// Crisp category fallback artwork (used when an RSS item has no thumbnail or blocks hotlinking)
// 14 distinct editorial visual scenes (zero gold/silver bars)
const NEWS_UNIQUE_SCENES = [
  // 0: Celestial Orbit & Sunburst
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><radialGradient id="s0" cx="50%" cy="45%" r="65%"><stop offset="0%" stop-color="#3B1220"/><stop offset="100%" stop-color="#090607"/></radialGradient></defs><rect width="320" height="180" fill="url(#s0)"/><circle cx="160" cy="84" r="46" fill="none" stroke="#D4AF37" stroke-opacity="0.28" stroke-width="1.5" stroke-dasharray="5 5"/><circle cx="160" cy="84" r="24" fill="rgba(212,175,55,0.14)" stroke="#F2DC88" stroke-width="2"/><circle cx="160" cy="84" r="7" fill="#F2DC88"/><circle cx="204" cy="70" r="5" fill="#E5C55B"/><text x="160" y="154" text-anchor="middle" fill="#F9EBB8" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">MARKET PULSE</text></svg>'),
  // 1: Rising Trend Wave & Beacon
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s1" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#131B2E"/><stop offset="100%" stop-color="#080A0F"/></linearGradient></defs><rect width="320" height="180" fill="url(#s1)"/><path d="M40 122 Q95 110 135 88 T225 66 T280 42" fill="none" stroke="#38BDF8" stroke-width="3" stroke-linecap="round"/><circle cx="280" cy="42" r="7" fill="#7DD3FC"/><circle cx="280" cy="42" r="15" fill="rgba(56,189,248,0.22)"/><path d="M40 122 L280 122" stroke="rgba(148,163,184,0.2)" stroke-width="1"/><text x="160" y="154" text-anchor="middle" fill="#BAE6FD" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">MOMENTUM TRACKER</text></svg>'),
  // 2: Global Meridian & Exchange Ring
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s2" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0C2622"/><stop offset="100%" stop-color="#070C0B"/></linearGradient></defs><rect width="320" height="180" fill="url(#s2)"/><circle cx="160" cy="84" r="38" fill="none" stroke="#34D399" stroke-opacity="0.55" stroke-width="2"/><ellipse cx="160" cy="84" rx="18" ry="38" fill="none" stroke="#6EE7B7" stroke-opacity="0.45" stroke-width="1.5"/><line x1="122" y1="84" x2="198" y2="84" stroke="#34D399" stroke-opacity="0.45" stroke-width="1.5"/><text x="160" y="154" text-anchor="middle" fill="#A7F3D0" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">GLOBAL FLOWS</text></svg>'),
  // 3: Faceted Gemstone Prism
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s3" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#27122D"/><stop offset="100%" stop-color="#0A060D"/></linearGradient></defs><rect width="320" height="180" fill="url(#s3)"/><polygon points="160,36 198,84 160,126 122,84" fill="rgba(232,121,249,0.14)" stroke="#E879F9" stroke-width="2"/><line x1="122" y1="84" x2="198" y2="84" stroke="#F0ABFC" stroke-opacity="0.55" stroke-width="1.2"/><text x="160" y="154" text-anchor="middle" fill="#F5D0FE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">PRECIOUS METALS</text></svg>'),
  // 4: Twin Currency Arcs
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s4" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2A1C0A"/><stop offset="100%" stop-color="#0B0805"/></linearGradient></defs><rect width="320" height="180" fill="url(#s4)"/><circle cx="136" cy="84" r="30" fill="rgba(251,191,36,0.12)" stroke="#FBBF24" stroke-width="2"/><circle cx="184" cy="84" r="30" fill="rgba(245,158,11,0.12)" stroke="#F59E0B" stroke-width="2"/><text x="160" y="154" text-anchor="middle" fill="#FDE68A" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">CURRENCY WATCH</text></svg>'),
  // 5: Royal Heritage Crown Mandala
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s5" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2D1519"/><stop offset="100%" stop-color="#0B0608"/></linearGradient></defs><rect width="320" height="180" fill="url(#s5)"/><path d="M114 106 L124 66 L146 86 L160 56 L174 86 L196 66 L206 106 Z" fill="rgba(251,113,133,0.16)" stroke="#FDA4AF" stroke-width="2" stroke-linejoin="round"/><line x1="114" y1="114" x2="206" y2="114" stroke="#F43F5E" stroke-width="2.5" stroke-linecap="round"/><text x="160" y="154" text-anchor="middle" fill="#FECDD3" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">JEWELLERY DESK</text></svg>'),
  // 6: Reserve Vault & Central Pillar
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s6" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1E1B3A"/><stop offset="100%" stop-color="#090814"/></linearGradient></defs><rect width="320" height="180" fill="url(#s6)"/><polygon points="160,44 212,68 108,68" fill="rgba(129,140,248,0.22)" stroke="#A5B4FC" stroke-width="1.8"/><rect x="122" y="74" width="12" height="38" rx="2" fill="#818CF8" opacity="0.7"/><rect x="154" y="74" width="12" height="38" rx="2" fill="#818CF8" opacity="0.7"/><rect x="186" y="74" width="12" height="38" rx="2" fill="#818CF8" opacity="0.7"/><line x1="108" y1="118" x2="212" y2="118" stroke="#A5B4FC" stroke-width="2"/><text x="160" y="154" text-anchor="middle" fill="#C7D2FE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">CENTRAL BANK &amp; RBI</text></svg>'),
  // 7: Skyline & Metro Demand
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s7" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0F2537"/><stop offset="100%" stop-color="#070E14"/></linearGradient></defs><rect width="320" height="180" fill="url(#s7)"/><rect x="92" y="76" width="24" height="46" rx="2" fill="rgba(45,212,191,0.18)" stroke="#2DD4BF" stroke-width="1.5"/><rect x="126" y="54" width="28" height="68" rx="2" fill="rgba(45,212,191,0.25)" stroke="#5EEAD4" stroke-width="1.8"/><rect x="164" y="64" width="26" height="58" rx="2" fill="rgba(45,212,191,0.18)" stroke="#2DD4BF" stroke-width="1.5"/><rect x="200" y="84" width="28" height="38" rx="2" fill="rgba(45,212,191,0.14)" stroke="#2DD4BF" stroke-width="1.5"/><text x="160" y="154" text-anchor="middle" fill="#99F6E4" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">INDIA CITY RATES</text></svg>'),
  // 8: Interlocking Wedding Bands
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s8" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#321B0E"/><stop offset="100%" stop-color="#0E0704"/></linearGradient></defs><rect width="320" height="180" fill="url(#s8)"/><circle cx="144" cy="86" r="28" fill="none" stroke="#FBBF24" stroke-width="3"/><circle cx="176" cy="86" r="28" fill="none" stroke="#FDE68A" stroke-width="3"/><polygon points="144,48 151,57 137,57" fill="#FEF08A"/><text x="160" y="154" text-anchor="middle" fill="#FDE68A" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">BRIDAL &amp; FESTIVE</text></svg>'),
  // 9: Compass Rose & Trade Routes
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s9" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#19232C"/><stop offset="100%" stop-color="#080B0E"/></linearGradient></defs><rect width="320" height="180" fill="url(#s9)"/><circle cx="160" cy="84" r="38" fill="none" stroke="#94A3B8" stroke-opacity="0.4" stroke-width="1.5"/><polygon points="160,42 168,76 202,84 168,92 160,126 152,92 118,84 152,76" fill="rgba(226,232,240,0.18)" stroke="#E2E8F0" stroke-width="1.5"/><text x="160" y="154" text-anchor="middle" fill="#CBD5E1" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">MARKET OUTLOOK</text></svg>'),
  // 10: Emerald Rupee Medallion
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s10" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0B2E22"/><stop offset="100%" stop-color="#070D0A"/></linearGradient></defs><rect width="320" height="180" fill="url(#s10)"/><polygon points="160,42 196,63 196,105 160,126 124,105 124,63" fill="rgba(52,211,153,0.14)" stroke="#34D399" stroke-width="2"/><text x="160" y="95" text-anchor="middle" fill="#6EE7B7" font-family="sans-serif" font-size="34" font-weight="700">&#8377;</text><text x="160" y="154" text-anchor="middle" fill="#A7F3D0" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">RUPEE &amp; FOREX</text></svg>'),
  // 11: Harmonic Spectrum Bars (Audio/Market Frequency)
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s11" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#291624"/><stop offset="100%" stop-color="#0A0609"/></linearGradient></defs><rect width="320" height="180" fill="url(#s11)"/><g stroke="#F472B6" stroke-width="4" stroke-linecap="round"><line x1="100" y1="96" x2="100" y2="72"/><line x1="115" y1="108" x2="115" y2="60"/><line x1="130" y1="118" x2="130" y2="50"/><line x1="145" y1="102" x2="145" y2="66"/><line x1="160" y1="122" x2="160" y2="46"/><line x1="175" y1="104" x2="175" y2="64"/><line x1="190" y1="114" x2="190" y2="54"/><line x1="205" y1="98" x2="205" y2="70"/><line x1="220" y1="92" x2="220" y2="76"/></g><text x="160" y="154" text-anchor="middle" fill="#FBCFE8" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">MCX FUTURES</text></svg>'),
  // 12: Solar Lotus Filigree
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s12" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2D200C"/><stop offset="100%" stop-color="#0B0804"/></linearGradient></defs><rect width="320" height="180" fill="url(#s12)"/><path d="M160 44 C174 68 174 96 160 116 C146 96 146 68 160 44 Z" fill="rgba(250,204,21,0.22)" stroke="#FACC15" stroke-width="1.8"/><path d="M160 116 C136 106 122 86 124 64 C144 72 156 92 160 116 Z" fill="rgba(250,204,21,0.14)" stroke="#FDE047" stroke-width="1.6"/><path d="M160 116 C184 106 198 86 196 64 C176 72 164 92 160 116 Z" fill="rgba(250,204,21,0.14)" stroke="#FDE047" stroke-width="1.6"/><text x="160" y="154" text-anchor="middle" fill="#FEF08A" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">CRAFT &amp; HALLMARK</text></svg>'),
  // 13: Equilibrium Balance Scale
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s13" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1A2218"/><stop offset="100%" stop-color="#070A07"/></linearGradient></defs><rect width="320" height="180" fill="url(#s13)"/><line x1="160" y1="46" x2="160" y2="118" stroke="#A3E635" stroke-width="2"/><line x1="112" y1="64" x2="208" y2="64" stroke="#BEF264" stroke-width="2" stroke-linecap="round"/><path d="M98 92 Q112 106 126 92 Z" fill="rgba(163,230,53,0.22)" stroke="#A3E635" stroke-width="1.5"/><path d="M194 92 Q208 106 222 92 Z" fill="rgba(163,230,53,0.22)" stroke="#A3E635" stroke-width="1.5"/><line x1="138" y1="118" x2="182" y2="118" stroke="#BEF264" stroke-width="2.5" stroke-linecap="round"/><text x="160" y="154" text-anchor="middle" fill="#D9F99D" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">GOLD / SILVER RATIO</text></svg>'),
  // 14: Sovereign Gold Bond & Certificate Seal
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s14" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#291E0B"/><stop offset="100%" stop-color="#090704"/></linearGradient></defs><rect width="320" height="180" fill="url(#s14)"/><rect x="112" y="42" width="96" height="78" rx="6" fill="rgba(212,175,55,0.12)" stroke="#D4AF37" stroke-width="1.8"/><circle cx="160" cy="80" r="18" fill="rgba(250,204,21,0.2)" stroke="#FACC15" stroke-width="1.8"/><path d="M153 80 L158 85 L168 74" fill="none" stroke="#FEF08A" stroke-width="2.2" stroke-linecap="round"/><text x="160" y="154" text-anchor="middle" fill="#FDE68A" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">SOVEREIGN BOND</text></svg>'),
  // 15: Refining Crucible & Molten Glow
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s15" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#33140B"/><stop offset="100%" stop-color="#0A0503"/></linearGradient></defs><rect width="320" height="180" fill="url(#s15)"/><path d="M126 62 H194 L184 114 C182 120 176 124 168 124 H152 C144 124 138 120 136 114 Z" fill="rgba(251,146,60,0.2)" stroke="#FB923C" stroke-width="2"/><path d="M144 48 Q150 38 156 48 T168 48" fill="none" stroke="#FDBA74" stroke-width="2" stroke-linecap="round"/><text x="160" y="154" text-anchor="middle" fill="#FED7AA" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">BULLION REFINING</text></svg>'),
  // 16: Solitaire Diamond Halo
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s16" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#112233"/><stop offset="100%" stop-color="#060A0F"/></linearGradient></defs><rect width="320" height="180" fill="url(#s16)"/><polygon points="142,54 178,54 196,74 160,118 124,74" fill="rgba(125,211,252,0.18)" stroke="#7DD3FC" stroke-width="2"/><line x1="124" y1="74" x2="196" y2="74" stroke="#BAE6FD" stroke-width="1.4"/><line x1="142" y1="54" x2="160" y2="118" stroke="#BAE6FD" stroke-opacity="0.6" stroke-width="1.2"/><line x1="178" y1="54" x2="160" y2="118" stroke="#BAE6FD" stroke-opacity="0.6" stroke-width="1.2"/><text x="160" y="154" text-anchor="middle" fill="#E0F2FE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">GEMS &amp; SOLITAIRES</text></svg>'),
  // 17: Customs & Trade Port Gateway
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s17" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1A242F"/><stop offset="100%" stop-color="#070A0D"/></linearGradient></defs><rect width="320" height="180" fill="url(#s17)"/><path d="M110 116 V66 A50 34 0 0 1 210 66 V116" fill="none" stroke="#93C5FD" stroke-width="2.2"/><line x1="98" y1="116" x2="222" y2="116" stroke="#60A5FA" stroke-width="2"/><circle cx="160" cy="76" r="14" fill="rgba(96,165,250,0.2)" stroke="#93C5FD" stroke-width="1.6"/><text x="160" y="154" text-anchor="middle" fill="#DBEAFE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">IMPORT &amp; DUTY</text></svg>'),
  // 18: Temple Arch & Heritage Filigree
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s18" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#31131C"/><stop offset="100%" stop-color="#0B0507"/></linearGradient></defs><rect width="320" height="180" fill="url(#s18)"/><path d="M124 118 V76 Q160 36 196 76 V118" fill="rgba(244,63,94,0.12)" stroke="#FDA4AF" stroke-width="2"/><circle cx="160" cy="84" r="16" fill="rgba(251,191,36,0.18)" stroke="#FBBF24" stroke-width="1.8"/><text x="160" y="154" text-anchor="middle" fill="#FECDD3" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">HERITAGE CRAFT</text></svg>'),
  // 19: Candlestick Volatility Desk
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s19" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0E211B"/><stop offset="100%" stop-color="#060B09"/></linearGradient></defs><rect width="320" height="180" fill="url(#s19)"/><line x1="115" y1="54" x2="115" y2="116" stroke="#34D399" stroke-width="1.8"/><rect x="108" y="68" width="14" height="34" rx="2" fill="#10B981"/><line x1="145" y1="62" x2="145" y2="120" stroke="#FB7185" stroke-width="1.8"/><rect x="138" y="76" width="14" height="28" rx="2" fill="#F43F5E"/><line x1="175" y1="48" x2="175" y2="108" stroke="#34D399" stroke-width="1.8"/><rect x="168" y="58" width="14" height="36" rx="2" fill="#10B981"/><line x1="205" y1="42" x2="205" y2="98" stroke="#34D399" stroke-width="1.8"/><rect x="198" y="50" width="14" height="32" rx="2" fill="#34D399"/><text x="160" y="154" text-anchor="middle" fill="#A7F3D0" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">SPOT VOLATILITY</text></svg>'),
  // 20: Silver Crescent & Starlight
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s20" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1C202B"/><stop offset="100%" stop-color="#07080C"/></linearGradient></defs><rect width="320" height="180" fill="url(#s20)"/><path d="M168 48 A36 36 0 1 0 196 106 A28 28 0 1 1 168 48 Z" fill="rgba(226,232,240,0.22)" stroke="#E2E8F0" stroke-width="1.8"/><circle cx="192" cy="64" r="3" fill="#F8FAFC"/><circle cx="206" cy="80" r="2" fill="#CBD5E1"/><text x="160" y="154" text-anchor="middle" fill="#E2E8F0" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">CHANDI BULLETIN</text></svg>'),
  // 21: Treasury Shield & Stamp
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s21" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1D1A32"/><stop offset="100%" stop-color="#07060F"/></linearGradient></defs><rect width="320" height="180" fill="url(#s21)"/><path d="M160 44 L198 58 V86 C198 108 180 120 160 126 C140 120 122 108 122 86 V58 Z" fill="rgba(167,139,250,0.16)" stroke="#C4B5FD" stroke-width="2"/><circle cx="160" cy="84" r="14" fill="none" stroke="#DDD6FE" stroke-width="1.8"/><text x="160" y="154" text-anchor="middle" fill="#EDE9FE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">RESERVE &amp; TAX</text></svg>'),
  // 22: Nifty & Sensex Index Surge
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s22" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0A2538"/><stop offset="100%" stop-color="#060B12"/></linearGradient></defs><rect width="320" height="180" fill="url(#s22)"/><polyline points="68,116 116,96 154,104 202,64 252,44" fill="none" stroke="#38BDF8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><polyline points="234,44 252,44 252,62" fill="none" stroke="#7DD3FC" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="202" cy="64" r="4.5" fill="#BAE6FD"/><text x="160" y="154" text-anchor="middle" fill="#BAE6FD" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">NIFTY &amp; SENSEX</text></svg>'),
  // 23: Dalal Street Exchange Tower
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s23" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#17223B"/><stop offset="100%" stop-color="#070A12"/></linearGradient></defs><rect width="320" height="180" fill="url(#s23)"/><rect x="134" y="42" width="52" height="78" rx="3" fill="rgba(96,165,250,0.16)" stroke="#60A5FA" stroke-width="2"/><line x1="146" y1="58" x2="174" y2="58" stroke="#93C5FD" stroke-width="1.5"/><line x1="146" y1="72" x2="174" y2="72" stroke="#93C5FD" stroke-width="1.5"/><line x1="146" y1="86" x2="174" y2="86" stroke="#93C5FD" stroke-width="1.5"/><line x1="146" y1="100" x2="174" y2="100" stroke="#93C5FD" stroke-width="1.5"/><text x="160" y="154" text-anchor="middle" fill="#DBEAFE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">DALAL STREET</text></svg>'),
  // 24: Institutional FII / DII Capital Flows
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s24" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#12292D"/><stop offset="100%" stop-color="#060D0F"/></linearGradient></defs><rect width="320" height="180" fill="url(#s24)"/><path d="M96 74 H214" stroke="#22D3EE" stroke-width="2.5" stroke-linecap="round"/><polyline points="198,62 214,74 198,86" fill="none" stroke="#67E8F9" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M224 102 H106" stroke="#818CF8" stroke-width="2.5" stroke-linecap="round"/><polyline points="122,90 106,102 122,114" fill="none" stroke="#A5B4FC" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><text x="160" y="154" text-anchor="middle" fill="#CFFAFE" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">FII &amp; DII FLOWS</text></svg>'),
  // 25: Sector Heatmap & Portfolio Grid
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s25" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#162421"/><stop offset="100%" stop-color="#070C0B"/></linearGradient></defs><rect width="320" height="180" fill="url(#s25)"/><rect x="104" y="48" width="52" height="34" rx="4" fill="rgba(52,211,153,0.28)" stroke="#34D399" stroke-width="1.5"/><rect x="164" y="48" width="52" height="34" rx="4" fill="rgba(56,189,248,0.22)" stroke="#38BDF8" stroke-width="1.5"/><rect x="104" y="90" width="52" height="34" rx="4" fill="rgba(251,191,36,0.2)" stroke="#FBBF24" stroke-width="1.5"/><rect x="164" y="90" width="52" height="34" rx="4" fill="rgba(251,113,133,0.22)" stroke="#FB7185" stroke-width="1.5"/><text x="160" y="154" text-anchor="middle" fill="#A7F3D0" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">SECTOR WATCH</text></svg>'),
  // 26: IPO Bell & Listing Bell Curve
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s26" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#261C38"/><stop offset="100%" stop-color="#09070F"/></linearGradient></defs><rect width="320" height="180" fill="url(#s26)"/><path d="M134 102 C134 68 146 52 160 52 C174 52 186 68 186 102 L196 110 H124 Z" fill="rgba(192,132,252,0.2)" stroke="#D8B4FE" stroke-width="2" stroke-linejoin="round"/><circle cx="160" cy="116" r="6" fill="#E9D5FF"/><text x="160" y="154" text-anchor="middle" fill="#F3E8FF" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">EQUITIES &amp; IPO</text></svg>'),
  // 27: Banking & FinTech Pulse
  'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="s27" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0F2334"/><stop offset="100%" stop-color="#060B11"/></linearGradient></defs><rect width="320" height="180" fill="url(#s27)"/><circle cx="160" cy="84" r="34" fill="none" stroke="#38BDF8" stroke-width="2"/><path d="M126 84 H144 L152 68 L166 100 L174 84 H194" fill="none" stroke="#7DD3FC" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><text x="160" y="154" text-anchor="middle" fill="#BAE6FD" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="2.5">BANK NIFTY PULSE</text></svg>')
];
window.NEWS_UNIQUE_SCENES = NEWS_UNIQUE_SCENES;

function getUniqueNewsSceneIdx(item, idx = 0, usedSet = null) {
  const title = (item && item.title ? item.title : '').toLowerCase();
  const total = NEWS_UNIQUE_SCENES.length;
  const candidates = [];

  if (/\b(bank nifty|banking|hdfc|icici|sbi|axis|kotak)\b/.test(title)) candidates.push(27, 22, 23);
  if (/\b(fii|dii|foreign investor|institutional|inflow|outflow)\b/.test(title)) candidates.push(24, 22);
  if (/\b(ipo|listing|debut|shareholder|dividend|earnings|q1|q2|q3|q4)\b/.test(title)) candidates.push(26, 25);
  if (/\b(nifty|sensex|nse|bse|dalal street|stock|stocks|equit|midcap|smallcap|share market)\b/.test(title)) candidates.push(22, 23, 25, 24);
  if (/\b(sgb|sovereign gold|bond|etf|digital gold)\b/.test(title)) candidates.push(14, 21);
  if (/\b(rbi|reserve bank|fed|federal reserve|central bank|interest rate|policy)\b/.test(title)) candidates.push(6, 21);
  if (/\b(gst|tax|budget|treasury|fiscal|reserve)\b/.test(title)) candidates.push(21, 6);
  if (/\b(import|export|duty|tariff|customs)\b/.test(title)) candidates.push(17, 2);
  if (/\b(rupee|inr|usd\/inr|dollar|forex|currency|exchange rate)\b/.test(title)) candidates.push(10, 4, 2);
  if (/\b(bridal|wedding|marriage|festive|akshaya|dhanteras|diwali)\b/.test(title)) candidates.push(8, 5, 18);
  if (/\b(hallmark|huid|bis|purity|karat)\b/.test(title)) candidates.push(12, 18, 14);
  if (/\b(jewel|ornament|necklace|bangle|ring)\b/.test(title)) candidates.push(5, 8, 18);
  if (/\b(diamond|solitaire|gem|platinum)\b/.test(title)) candidates.push(16, 3);
  if (/\b(refin|melt|scrap|assay)\b/.test(title)) candidates.push(15, 12);
  if (/\b(delhi|mumbai|kolkata|chennai|bengaluru|hyderabad|cuttack|city|retail rates)\b/.test(title)) candidates.push(7, 0);
  if (/\b(mcx|futures|comex|contract|volume)\b/.test(title)) candidates.push(11, 19);
  if (/\b(ratio|versus|vs|compare|parity)\b/.test(title)) candidates.push(13, 9);
  if (/\b(dip|drop|fall|slip|volatility|intraday|session)\b/.test(title)) candidates.push(19, 11);
  if (/\b(spike|surge|jump|rally|climb|soar|record|high)\b/.test(title)) candidates.push(1, 0, 19);
  if (/\b(silver|xag|chandi)\b/.test(title)) candidates.push(20, 3, 13);
  if (/\b(global|international|world)\b/.test(title)) candidates.push(2, 9);

  const seedStr = `${title}|${idx}`;
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = ((hash << 5) - hash + seedStr.charCodeAt(i)) | 0;
  }
  const start = Math.abs(hash + idx * 7) % total;
  for (let step = 0; step < total; step++) {
    candidates.push((start + step) % total);
  }

  if (usedSet) {
    for (const c of candidates) {
      if (!usedSet.has(c)) {
        usedSet.add(c);
        return c;
      }
    }
  }
  return candidates[0];
}

function sanitizeExternalUrl(url) {
  if (!url || typeof url !== 'string') return '#';
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return '#';
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : '#';
  } catch {
    return '#';
  }
}

// Host-anchored check: only the real news.google.com origin (or a subdomain) counts.
const GOOGLE_NEWS_HOST_RE = /^(?:[a-z0-9-]+\.)*news\.google\.com$/i;
function isGoogleNewsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''), window.location.href);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return GOOGLE_NEWS_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

function sanitizeImgUrl(url) {
  if (!url || typeof url !== 'string') return '';
  let clean = url.trim().replace(/&(?:amp|#0*38);/g, '&');
  if (clean.startsWith('//')) clean = 'https:' + clean;
  if (!/^https?:\/\//i.test(clean)) return '';
  // Skip tiny 1x1 tracking pixels or Google News generic logo placeholders
  if (/news\.google\.com|lh3\.googleusercontent\.com.*=s16|pixel|tracker|spacer|feedburner/i.test(clean)) return '';
  return clean;
}

function extractImgFromHtml(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  // Prefer og:image / twitter:image / data-src / src in that priority order
  const metaMatch = rawHtml.match(/<meta[^>]+(?:property=["']og:image["']|name=["']twitter:image["'])[^>]+content=["']([^"']+)["']/i)
    || rawHtml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property=["']og:image["']|name=["']twitter:image["'])/i);
  if (metaMatch && sanitizeImgUrl(metaMatch[1])) return sanitizeImgUrl(metaMatch[1]);

  const dataSrcMatch = rawHtml.match(/<img[^>]+(?:data-src|data-lazy-src|data-original)=["']([^"']+)["']/i);
  if (dataSrcMatch && sanitizeImgUrl(dataSrcMatch[1])) return sanitizeImgUrl(dataSrcMatch[1]);

  const m = rawHtml.match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? sanitizeImgUrl(m[1]) : '';
}

// Background enrichment: when a live article has no RSS/GDELT image, fetch its OG/article image
const ENRICHED_IMG_CACHE = new Map();
const ENRICH_IN_FLIGHT = new Set();

async function runWithConcurrency(items, limit, worker) {
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let nextIdx = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      try { await worker(items[idx], idx); } catch { /* handled per worker */ }
    }
  }));
}

async function fetchArticleOriginalImage(articleUrl) {
  if (!articleUrl || !/^https?:\/\//i.test(articleUrl)) return '';
  if (ENRICHED_IMG_CACHE.has(articleUrl)) return ENRICHED_IMG_CACHE.get(articleUrl);
  if (ENRICH_IN_FLIGHT.has(articleUrl)) return '';
  ENRICH_IN_FLIGHT.add(articleUrl);

  try {
    const encoded = encodeURIComponent(articleUrl);
    const proxies = [
      async () => {
        const { json } = await fetchWithTimeout(`https://api.allorigins.win/get?url=${encoded}`, 4200);
        const htmlDoc = json && typeof json.contents === 'string' ? json.contents : '';
        return extractImgFromHtml(htmlDoc);
      },
      async () => {
        const htmlDoc = await fetchTextTimeout(`https://corsproxy.io/?url=${encoded}`, 4200);
        return extractImgFromHtml(htmlDoc);
      }
    ];
    let found = '';
    for (const fn of proxies) {
      try {
        const img = await fn();
        if (img) { found = img; break; }
      } catch { /* try next proxy */ }
    }
    ENRICHED_IMG_CACHE.set(articleUrl, found || '');
    return found || '';
  } finally {
    ENRICH_IN_FLIGHT.delete(articleUrl);
  }
}

async function enrichMissingArticleImages() {
  const targets = (state.news.items || [])
    .filter((it) => it && !sanitizeImgUrl(it.image || '') && it.url && !isGoogleNewsUrl(it.url))
    .slice(0, 8);
  if (!targets.length) return;

  let updatedAny = false;
  await runWithConcurrency(targets, 2, async (it) => {
    const origImg = await fetchArticleOriginalImage(it.url);
    if (origImg) {
      it.image = origImg;
      updatedAny = true;
    }
  });

  if (updatedAny) {
    try {
      lsSet(STORAGE_KEYS.newsCache, JSON.stringify({
        v: NEWS_CACHE_VERSION,
        items: state.news.items.slice(0, 60),
        ts: state.news.lastSync || Date.now(),
        sourceLabel: state.news.sourceLabel || 'Live'
      }));
    } catch { /* ignore */ }
    if (state.activeView === 'news') renderNewsList();
  }
}

const FALLBACK_NEWS_SEED = [
  {
    category: 'gold',
    title: 'Gold prices spike after hitting 14-month low; 24K rises ₹990 per 10g from Friday',
    source: 'Indian Express',
    url: 'https://indianexpress.com/article/business/market/gold-rate-today-23-november-2026-gold-prices-spike-to-rs-124677-per-10-grams-after-hitting-14-month-low-10974713/',
    image: '',
    publishedTs: Date.parse('2026-11-24T08:50:00Z'),
    snippet: '24K gold rebounded sharply across Indian bullion markets as buyers returned following last week\'s dip.'
  },
  {
    category: 'silver',
    title: 'Gold and silver jump over 2% on MCX; Silver spot hits ₹1,53,226/kg',
    source: 'Economic Times',
    url: 'https://m.economictimes.com/markets/stocks/live-blog/live-updates-gold-rate-today-19th-november-24k-22k-20k-18-carat-mcx-gold-silver-price-in-delhi-hyderabad-chennai-bengaluru-citywise/liveblog/136088467.cms',
    image: '',
    publishedTs: Date.parse('2026-11-24T08:36:00Z'),
    snippet: 'MCX silver futures surged over 3.5% with analysts watching support near ₹1,44,400 and resistance near ₹1,50,500–₹1,54,000.'
  },
  {
    category: 'rupee',
    title: 'Indian Rupee hits a pause near 92.95/$ after rally as India\'s HSBC PMI expands again',
    source: 'FXStreet',
    url: 'https://www.fxstreet.com/news/indian-rupee-hits-a-pause-after-a-rally-indias-hsbc-pmi-expands-again-202611230559',
    image: '',
    publishedTs: Date.parse('2026-11-24T06:00:00Z'),
    snippet: 'USD/INR bounced near 92.95 after touching a seven-month low of 92.44 while steady November FII equity inflows support the Rupee.'
  },
  {
    category: 'rupee',
    title: 'Rupee could rise to 91.50/$ on record $12B November equity inflows: HDFC Bank treasury head',
    source: 'Business Standard',
    url: 'https://www.business-standard.com/finance/news/rupee-could-rise-to-91-50-on-equity-inflows-hdfc-bank-s-treasury-head-126112300118_1.html',
    image: '',
    publishedTs: Date.parse('2026-11-24T05:00:00Z'),
    snippet: 'HDFC Bank treasury sees USD/INR in a near-term 91.50–93.50 range as foreign investors return strongly to Indian equities.'
  },
  {
    category: 'gold',
    title: 'Check latest 24K, 22K gold and 999 silver retail rates across Delhi, Mumbai, Kolkata & Chennai',
    source: 'Mint',
    url: 'https://www.livemint.com/money/personal-finance/gold-silver-prices-today-23-november-check-retail-rates-of-24k-22k-gold-999-silver-in-delhi-mumbai-and-kolkata-11795339984528.html',
    image: '',
    publishedTs: Date.parse('2026-11-24T04:16:00Z'),
    snippet: 'City-wise retail 24K gold ranged around ₹1,24,320–₹1,24,930/10g while Silver 999 Fine hovered around ₹1,51,370–₹1,52,020/kg.'
  },
  {
    category: 'silver',
    title: 'MCX Silver December futures climb +3.66% to ₹1,53,227/kg tracking global XAG rebound',
    source: 'INDmoney',
    url: 'https://www.indmoney.com/commodities/silver-rate-today',
    image: 'https://images.unsplash.com/photo-1610375461246-83df859d849d?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T07:45:00Z'),
    snippet: 'International silver rallied +4.04% to $1,373/kg, lifting Indian MCX spot and futures contracts alongside a 15% effective import duty.'
  },
  {
    category: 'gold',
    title: 'Wedding season jewellery buying picks up across Odisha, West Bengal & South India',
    source: 'Financial Express',
    url: 'https://www.financialexpress.com/market/commodities/',
    image: 'https://images.unsplash.com/photo-1601121141799-c7046461eb30?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T03:30:00Z'),
    snippet: 'Retail showrooms report higher footfall for 22K 916 hallmarked bridal sets and lightweight 18K diamond ornaments.'
  },
  {
    category: 'rupee',
    title: 'RBI forex reserves hold steady as exporters step up forward dollar hedging near 93/$',
    source: 'Reuters India',
    url: 'https://www.reuters.com/markets/currencies/',
    image: 'https://images.unsplash.com/photo-1580519542036-c47de6196ba5?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T02:45:00Z'),
    snippet: 'Currency dealers note active central bank liquidity management keeping intraday USD/INR volatility contained.'
  },
  {
    category: 'silver',
    title: 'Industrial solar & electronics demand keeps long-term silver deficit in focus for 2026',
    source: 'Moneycontrol',
    url: 'https://www.moneycontrol.com/commodity/',
    image: 'https://images.unsplash.com/photo-1509391366360-2e959784a276?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T02:10:00Z'),
    snippet: 'Strong photovoltaic and EV silver consumption continues to support physical silver premiums across Asian hubs.'
  },
  {
    category: 'gold',
    title: 'BIS HUID hallmark verification crosses new milestone as buyers demand 6-digit traceability',
    source: 'Economic Times',
    url: 'https://economictimes.indiatimes.com/industry/cons-products/fashion-/-cosmetics-/-jewellery',
    image: 'https://images.unsplash.com/photo-1515562141207-7a88fb7ce338?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T01:40:00Z'),
    snippet: 'Consumers increasingly verify 6-digit HUID codes on the BIS Care app before purchasing 916 and 750 gold jewellery.'
  },
  {
    category: 'stocks',
    title: 'Nifty 50 & Sensex rally as banking, IT and metal stocks lead Dalal Street gains',
    source: 'Economic Times',
    url: 'https://economictimes.indiatimes.com/markets/stocks/news',
    image: 'https://images.unsplash.com/photo-1611974789855-9c2a0a7236a3?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T09:15:00Z'),
    snippet: 'Benchmark indices climbed over 0.8% supported by strong domestic institutional buying and steady global cues.'
  },
  {
    category: 'stocks',
    title: 'FII & DII data: Domestic institutions infuse ₹3,420 crore into Indian equities',
    source: 'Moneycontrol',
    url: 'https://www.moneycontrol.com/stocksmarketsindia/',
    image: 'https://images.unsplash.com/photo-1590283603385-17ffb3a7f29f?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T08:10:00Z'),
    snippet: 'Sustained SIP and mutual fund inflows continue to cushion Nifty 50 and Bank Nifty against global rate swings.'
  },
  {
    category: 'stocks',
    title: 'Jewellery & bullion stocks gain on BSE as festive & wedding quarter demand stays resilient',
    source: 'Mint',
    url: 'https://www.livemint.com/market/stock-market-news',
    image: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T07:05:00Z'),
    snippet: 'Listed retail jewellery chains saw investor buying interest amid rising gold prices and higher bridal ticket sizes.'
  },
  {
    category: 'gold',
    title: 'Central banks continue steady gold reserve accumulation in Q4 to diversify forex holdings',
    source: 'Reuters',
    url: 'https://www.reuters.com/markets/commodities/',
    image: 'https://images.unsplash.com/photo-1624365168968-f283d506c6b6?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T06:20:00Z'),
    snippet: 'Sovereign bullion buying remains a key structural pillar supporting global XAU/USD prices above long-term averages.'
  },
  {
    category: 'silver',
    title: 'Gold-to-Silver ratio narrows as silver outperforms bullion peers on strong industrial physical off-take',
    source: 'Business Standard',
    url: 'https://www.business-standard.com/markets/commodities',
    image: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=900&q=80',
    publishedTs: Date.parse('2026-11-23T05:35:00Z'),
    snippet: 'Traders highlight tightening MCX silver inventories and strong retail coin/bar demand ahead of year-end.'
  }
];

function classifyNewsCategory(title, snippet, fallbackCat) {
  const txt = `${title || ''} ${snippet || ''}`.toLowerCase();
  const hasStocks = /\b(nifty|sensex|nse|bse|stock market|stocks|equit\w*|dalal street|fii|dii|ipo|bank nifty|midcap|smallcap|share price|shares)\b/.test(txt);
  const hasRupee = /\b(rupee|inr|usd\/inr|rbi|forex|dollar against|currency|exchange rate)\b/.test(txt);
  const hasSilver = /\b(silver|xag|chandi|999 silver|mcx silver)\b/.test(txt);
  const hasGold = /\b(gold|xau|24k|22k|18k|916|bullion|jewel|sona)\b/.test(txt);
  if (hasGold && !hasSilver && !hasStocks) return 'gold';
  if (hasSilver && !hasGold && !hasStocks) return 'silver';
  if (hasStocks && !hasGold && !hasSilver) return 'stocks';
  if (hasRupee && !hasGold && !hasSilver && !hasStocks) return 'rupee';
  if (hasSilver && hasGold && txt.indexOf('silver') < txt.indexOf('gold')) return 'silver';
  if (hasGold) return 'gold';
  if (hasSilver) return 'silver';
  if (hasStocks) return 'stocks';
  if (hasRupee) return 'rupee';
  return fallbackCat || 'gold';
}

function fmtRelativeTime(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return 'Recent';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// Single-source entity table for one-pass unescaping of feed text.
const ENTITY_TEXT = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
  '&#39;': "'",
  '&#039;': "'",
  '&#0039;': "'"
};

function stripHtmlText(raw) {
  if (!raw) return '';
  // Strip tags first, then run ONE entity-unescape pass over the whole string. Chained
  // replaces used to decode "&amp;lt;" into "<", i.e. double-unescaping untrusted feed text.
  return String(raw)
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|nbsp|quot|lt|gt|#0*39);/g, (entity) => ENTITY_TEXT[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanNewsTitle(rawTitle, fallbackSource) {
  const cleaned = stripHtmlText(rawTitle);
  const idx = cleaned.lastIndexOf(' - ');
  if (idx > 20 && cleaned.length - idx < 45) {
    return {
      title: cleaned.slice(0, idx).trim(),
      source: cleaned.slice(idx + 3).trim() || fallbackSource
    };
  }
  return { title: cleaned, source: fallbackSource };
}

function extractRssNodeImage(node, rawDesc) {
  // Check <media:content>, <media:thumbnail>, <enclosure>, <image>
  const mediaEls = node.getElementsByTagName('*');
  for (let i = 0; i < mediaEls.length; i++) {
    const el = mediaEls[i];
    const tag = (el.localName || el.tagName || '').toLowerCase();
    if (tag === 'content' || tag === 'thumbnail' || tag === 'enclosure' || tag === 'image') {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'enclosure' && type && !type.startsWith('image/')) continue;
      const u = sanitizeImgUrl(el.getAttribute('url') || el.getAttribute('href') || el.textContent || '');
      if (u) return u;
    }
  }
  return extractImgFromHtml(rawDesc);
}

function parseRssXmlItems(xmlText, defaultCat, defaultSource, strictFilter = false) {
  if (!xmlText || xmlText.indexOf('<') === -1) return [];
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  const nodes = Array.from(doc.querySelectorAll('item, entry')).slice(0, 14);
  const out = [];
  for (const node of nodes) {
    const rawTitle = node.querySelector('title')?.textContent || '';
    const linkEl = node.querySelector('link');
    const link = (linkEl?.getAttribute('href') || linkEl?.textContent || '').trim();
    const pub = node.querySelector('pubDate, published, updated')?.textContent || '';
    const srcTag = node.querySelector('source')?.textContent?.trim() || '';
    const rawDesc = node.querySelector('description, summary')?.textContent || '';
    const desc = stripHtmlText(rawDesc);
    const parsed = cleanNewsTitle(rawTitle, srcTag || defaultSource || 'Market News');
    if (!parsed.title || parsed.title.length < 12) continue;
    if (strictFilter && !BULLION_FX_FILTER_RE.test(parsed.title + ' ' + desc)) continue;
    const ts = Date.parse(pub) || Date.now();
    const snippet = desc && !desc.toLowerCase().startsWith(parsed.title.slice(0, 22).toLowerCase()) ? desc.slice(0, 155) : '';
    const image = extractRssNodeImage(node, rawDesc);
    out.push({
      category: classifyNewsCategory(parsed.title, snippet, defaultCat),
      title: parsed.title,
      source: srcTag || parsed.source,
      url: link,
      image,
      publishedTs: ts,
      snippet
    });
  }
  return out;
}

async function fetchTextTimeout(url, timeoutMs = 4800) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRssViaFastestProxy(feed) {
  const encoded = encodeURIComponent(feed.url);
  const strict = feed.id === 'mint-mkt' || feed.id === 'et-comm';

  const attempts = [
    // 1. rss2json keyless CORS JSON
    async () => {
      const { json } = await fetchWithTimeout(`https://api.rss2json.com/v1/api.json?rss_url=${encoded}`, 4200);
      if (!json || json.status !== 'ok' || !Array.isArray(json.items) || !json.items.length) throw new Error('rss2json empty');
      const items = json.items.slice(0, 14).map((it) => {
        const parsed = cleanNewsTitle(it.title || '', feed.label);
        const rawDesc = it.description || it.content || '';
        const desc = stripHtmlText(rawDesc);
        if (!parsed.title || parsed.title.length < 10) return null;
        if (strict && !BULLION_FX_FILTER_RE.test(parsed.title + ' ' + desc)) return null;
        const ts = Date.parse((it.pubDate || '').replace(' ', 'T') + 'Z') || Date.parse(it.pubDate || '') || Date.now();
        const snippet = desc && !desc.toLowerCase().startsWith(parsed.title.slice(0, 22).toLowerCase()) ? desc.slice(0, 155) : '';
        const image = sanitizeImgUrl(it.thumbnail || '')
          || sanitizeImgUrl(it.enclosure && (it.enclosure.link || it.enclosure.thumbnail) || '')
          || extractImgFromHtml(rawDesc);
        return {
          category: classifyNewsCategory(parsed.title, snippet, feed.defaultCat),
          title: parsed.title,
          source: parsed.source || feed.label,
          url: it.link || '',
          image,
          publishedTs: ts,
          snippet
        };
      }).filter(Boolean);
      if (!items.length) throw new Error('rss2json filtered empty');
      return { provider: feed.label, items };
    },
    // 2. allorigins JSON wrapper (reliable CORS headers on Android WebView/Chrome)
    async () => {
      const { json } = await fetchWithTimeout(`https://api.allorigins.win/get?url=${encoded}`, 4800);
      const xml = json && typeof json.contents === 'string' ? json.contents : '';
      const items = parseRssXmlItems(xml, feed.defaultCat, feed.label, strict);
      if (!items.length) throw new Error('allorigins empty');
      return { provider: feed.label, items };
    }
  ];

  // Try proxies sequentially so free CORS proxy quotas aren't burned by parallel fan-out
  let lastErr = null;
  for (const fn of attempts) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('All RSS proxies failed');
}

async function fetchGdeltCombinedNews() {
  const { json } = await fetchWithTimeout(GDELT_COMBINED_URL, 5500);
  const arts = json && Array.isArray(json.articles) ? json.articles : [];
  const items = arts.slice(0, 28).map((a) => {
    const title = stripHtmlText(a.title || '');
    if (!title || title.length < 14 || !BULLION_FX_FILTER_RE.test(title)) return null;
    const se = String(a.seendate || '');
    let ts = Date.now();
    const m = se.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    if (m) ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    const domain = String(a.domain || 'News').replace(/^www\./i, '');
    return {
      category: classifyNewsCategory(title, '', 'gold'),
      title,
      source: domain,
      url: a.url || '',
      image: sanitizeImgUrl(a.socialimage || ''),
      publishedTs: ts,
      snippet: ''
    };
  }).filter(Boolean);
  if (!items.length) throw new Error('gdelt empty');
  return { provider: 'GDELT Live', items };
}

function mergeAndSortNews(existingList, incomingList) {
  const map = new Map();
  const addItem = (it) => {
    if (!it || !it.title) return;
    const normKey = it.title.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 44);
    if (!normKey) return;
    const prev = map.get(normKey);
    if (!prev) {
      map.set(normKey, { ...it });
      return;
    }
    const merged = {
      ...prev,
      snippet: prev.snippet || it.snippet || '',
      image: prev.image || it.image || '',
      publishedTs: Math.max(prev.publishedTs || 0, it.publishedTs || 0)
    };
    map.set(normKey, merged);
  };
  (existingList || []).forEach(addItem);
  (incomingList || []).forEach(addItem);
  return Array.from(map.values())
    .sort((a, b) => (b.publishedTs || 0) - (a.publishedTs || 0))
    .slice(0, 90);
}

function hydrateCachedNews() {
  try {
    const raw = lsGet(STORAGE_KEYS.newsCache, '');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.v === NEWS_CACHE_VERSION && Array.isArray(parsed.items) && parsed.items.length > 0) {
      state.news.items = parsed.items;
      state.news.lastSync = parsed.ts || 0;
      state.news.sourceLabel = parsed.sourceLabel || 'Cached Live News';
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

function renderNewsTicker() {
  const gEl = getEl('news-ticker-gold');
  const sEl = getEl('news-ticker-silver');
  const rEl = getEl('news-ticker-inr');
  if (!state.prices || !state.live.usdInr) return;
  setText(gEl, fmtINR(state.prices.gold999ExGstGram, 2));
  setText(sEl, fmtINR(state.prices.silver999ExGstGram, 2));
  setText(rEl, '₹' + state.live.usdInr.toFixed(2));
  const asOf = fmtFxAsOf(state.live.usdInrAsOf);
  const fxAsOfTs = Number(state.live.usdInrAsOf);
  const fxIsLive = fxFreshness(fxAsOfTs, state.live.fxLive).live;
  const lEl = getEl('news-ticker-inr-label');
  if (lEl) lEl.textContent = fxIsLive ? 'USD / INR · live' : (asOf ? `USD / INR · as of ${asOf}` : 'USD / INR (₹)');
  if (rEl) {
    if (fxIsLive) {
      rEl.title = `Live mid-market USD/INR via ${state.live.fxSource || 'live feed'} · updated ${new Date(fxAsOfTs).toLocaleTimeString('en-IN')} — reference rate, not an executable quote`;
    } else {
      rEl.title = Number.isFinite(fxAsOfTs) && fxAsOfTs > 0
        ? `USD/INR rate as of ${new Date(fxAsOfTs).toLocaleString('en-IN')} (daily reference rate)`
        : 'Daily reference rate';
    }
  }
}

function updateNewsStatusPill(mode) {
  const pill = getEl('news-live-pill');
  if (!pill) return;
  if (mode === 'loading') {
    pill.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/25';
    pill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-400 live-dot"></span> Syncing...';
  } else if (mode === 'live') {
    pill.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
    pill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 live-dot"></span> Live';
  } else {
    pill.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700';
    pill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Brief';
  }
}

// Sponsored slots — NEWS FEED ONLY. Ads never appear on the rate board,
// charts, catalogue or tools: those surfaces are the shop's trust promise.
// These are house/merchant cards rendered by renderNewsList between stories,
// clearly labelled "Ad · Sponsored". No third-party ad network, no tracking
// scripts and no cookies are involved (the privacy page stays accurate):
// an advertiser slot is one entry below — { advertiser, title, text, image?,
// url? (https only), whatsappText? (CTA goes to the profile number in
// shop-config.js, never hardcoded here), cta?, categories? ([] = every tab) }.
// To sell a slot, add an entry (with an https image if one is supplied); to
// retire one, delete its entry. Slots rotate in order.
const NEWS_AD_EVERY = 4; // one ad after every 4th story that is followed by another story
const NEWS_ADS = [
  {
    id: 'house-shop',
    advertiser: 'Satyanarayan Jewellers',
    title: 'Gold coins, bars & jewellery at today\'s live rate',
    text: 'See making charges and GST in the calculator, check your old gold\'s value, then enquire on WhatsApp or visit our Sector 7, CDA showroom.',
    image: '',
    url: '',
    whatsappText: 'Hello Satyanarayan Jewellers, I want today\'s gold coin/bar price and making charges.',
    cta: 'Enquire on WhatsApp',
    categories: []
  },
  {
    id: 'house-advertise',
    advertiser: 'Advertise here',
    title: 'Your business, seen by daily gold-rate visitors in Cuttack',
    text: 'Sponsored slots run only inside this News feed — never on the rate board. Chat with us for today\'s slots and rates.',
    image: '',
    url: '',
    whatsappText: 'Hello, I want to advertise in the Satyanarayan Jewellers price desk news feed. Please share rates and availability.',
    cta: 'Ask for ad rates',
    categories: []
  }
];

function eligibleNewsAds(category) {
  const cat = category || 'all';
  return NEWS_ADS.filter((ad) => {
    if (!ad || !ad.title) return false;
    const cats = Array.isArray(ad.categories) ? ad.categories : [];
    return cat === 'all' || cats.length === 0 || cats.includes(cat);
  });
}

function newsAdCardHtml(ad) {
  if (!ad) return '';
  const shop = (typeof window !== 'undefined' && window.SJShop) || (typeof globalThis !== 'undefined' && globalThis.SJShop) || null;
  let href = '';
  if (ad.whatsappText && shop && typeof shop.whatsappHref === 'function' && shop.profile && shop.profile.whatsapp) {
    href = shop.whatsappHref(ad.whatsappText);
  } else if (ad.url) {
    const safe = sanitizeExternalUrl(ad.url);
    if (safe !== '#') href = safe;
  }
  const imgSrc = sanitizeImgUrl(ad.image || '');
  const imgHtml = imgSrc
    ? `<img class="news-ad-img w-full h-44 sm:h-52 object-cover" src="${escapeHtml(imgSrc)}" alt="${escapeHtml(ad.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
    : '';
  const ctaHtml = href
    ? `<a class="news-ad-cta inline-flex items-center gap-1 text-xs font-semibold text-amber-300/90 hover:text-amber-200 transition-colors duration-150" href="${escapeHtml(href)}" target="_blank" rel="sponsored noopener noreferrer">${escapeHtml(ad.cta || 'Learn more')} &rarr;</a>`
    : '';
  return `
      <article class="news-card news-ad-card rounded-2xl overflow-hidden" aria-label="Sponsored advertisement: ${escapeHtml(ad.title)}">
        ${imgHtml}
        <div class="p-3.5">
          <div class="flex items-center justify-between gap-2 mb-1.5">
            <span class="news-ad-badge">Ad</span>
            <span class="news-meta text-[11px] font-medium text-slate-400 truncate">Sponsored · ${escapeHtml(ad.advertiser || '')}</span>
          </div>
          <h3 class="news-title block text-sm sm:text-base font-semibold text-slate-100 leading-relaxed">${escapeHtml(ad.title)}</h3>
          ${ad.text ? `<p class="news-snippet text-[11px] text-slate-400 leading-relaxed mt-1">${escapeHtml(ad.text)}</p>` : ''}
          ${ctaHtml ? `<div class="mt-3">${ctaHtml}</div>` : ''}
        </div>
      </article>
    `;
}

function renderNewsList() {
  const listEl = getEl('news-feed-list');
  const subEl = getEl('news-status-subtitle');
  if (!listEl) return;

  renderNewsTicker();

  const cat = state.news.category || 'all';
  const filtered = cat === 'all'
    ? state.news.items
    : state.news.items.filter((it) => it.category === cat);

  if (subEl) {
    const stamp = state.news.lastSync ? `Updated ${fmtTime(new Date(state.news.lastSync))}` : 'Fetching live headlines...';
    setText(subEl, state.news.sourceLabel ? `${state.news.sourceLabel} · ${stamp}` : stamp);
  }

  if (!filtered.length) {
    if (state.news.loading) {
      listEl.innerHTML = [0, 1, 2].map(() => `
        <div class="news-card rounded-2xl overflow-hidden">
          <div class="skeleton w-full h-44 sm:h-52"></div>
          <div class="p-3.5 space-y-2">
            <div class="skeleton-gold h-3.5 w-24"></div>
            <div class="skeleton h-4 w-full"></div>
            <div class="skeleton h-3 w-44"></div>
          </div>
        </div>
      `).join('');
      return;
    }
    listEl.innerHTML = `<div class="news-card rounded-xl p-4 text-center text-xs text-slate-400">No headlines in this category right now. Check back shortly for live updates.</div>`;
    return;
  }

  const catBadge = (c) => {
    if (c === 'gold') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">Gold</span>';
    if (c === 'silver') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-700/60 text-slate-200 border border-slate-500/35">Silver</span>';
    if (c === 'stocks') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30">Stock Market</span>';
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Rupee &#8377;</span>';
  };

  const usedScenes = new Set();
  const usedRealUrls = new Set();
  const adQueue = eligibleNewsAds(cat);
  let adCursor = 0;
  listEl.innerHTML = filtered.map((item, idx) => {
    const safeUrl = sanitizeExternalUrl(item.url);
    const sceneIdx = getUniqueNewsSceneIdx(item, idx, usedScenes);
    const uniqueScene = NEWS_UNIQUE_SCENES[sceneIdx];
    let rawImg = sanitizeImgUrl(item.image || '');
    if (rawImg && usedRealUrls.has(rawImg)) {
      rawImg = ''; // Prevent duplicate stock/generic publisher banner across multiple stories
    }
    if (rawImg) usedRealUrls.add(rawImg);
    const imgSrc = rawImg || uniqueScene;
    const snippetHtml = item.snippet
      ? `<p class="news-snippet text-[11px] text-slate-400 leading-relaxed line-clamp-2 mt-1">${escapeHtml(item.snippet)}</p>`
      : '';
    const cardHtml = `
      <article class="news-card rounded-2xl overflow-hidden">
        <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="news-media block w-full h-44 sm:h-52 overflow-hidden bg-slate-950/60 border-b border-amber-500/15">
          <img src="${escapeHtml(imgSrc)}" data-news-fallback="${sceneIdx}" alt="${escapeHtml(item.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
        </a>
        <div class="p-3.5">
          <div class="flex items-center justify-between gap-2 mb-1.5">
            <div class="flex items-center gap-1.5 min-w-0">
              ${catBadge(item.category)}
              <span class="news-meta text-[11px] font-medium text-slate-400 truncate">${escapeHtml(item.source || 'News')}</span>
            </div>
            <span class="news-meta text-[10px] text-slate-500 tabular-nums shrink-0">${escapeHtml(fmtRelativeTime(item.publishedTs))}</span>
          </div>
          <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="news-title block text-sm sm:text-base font-semibold text-slate-100 hover:text-amber-300 leading-relaxed line-clamp-2 transition-colors duration-150">
            ${escapeHtml(item.title)}
          </a>
          ${snippetHtml}
          <div class="mt-3 flex items-center justify-between gap-2">
            <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="news-read inline-flex items-center gap-1 text-xs font-medium text-amber-300/85 hover:text-amber-200 transition-colors duration-150">
              Read story &rarr;
            </a>
            <button type="button" data-news-ask-idx="${idx}" class="news-ask-mintu inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 text-[11px] font-semibold text-amber-200 transition-colors duration-150">
              Ask Mintu
            </button>
          </div>
        </div>
      </article>
    `;
    const insertAd = adQueue.length > 0 && (idx + 1) % NEWS_AD_EVERY === 0 && idx + 1 < filtered.length;
    return cardHtml + (insertAd ? newsAdCardHtml(adQueue[adCursor++ % adQueue.length]) : '');
  }).join('');

  listEl.querySelectorAll('img[data-news-fallback]').forEach((img) => {
    img.addEventListener('error', () => {
      const fallback = NEWS_UNIQUE_SCENES[Number(img.dataset.newsFallback)];
      if (fallback && img.src !== fallback) img.src = fallback;
    }, { once: true });
  });

  listEl.querySelectorAll('.news-ask-mintu').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = filtered[Number(btn.dataset.newsAskIdx)];
      if (!item) return;
      switchAppView('tools');
      switchToolTab('mintu');
      sendUserPrompt(`How does this ${item.category} news affect Indian gold and silver prices today: "${item.title}"`);
    });
  });
}

async function loadLiveNews(isManual = false) {
  if (state.news.loading) return;
  state.news.loading = true;
  updateNewsStatusPill('loading');
  if (!state.news.items.length) renderNewsList();

  let liveMerged = [];
  const liveProviders = new Set();

  // Collect provider batches quietly and repaint once when the request set settles. Replacing
  // the whole card list on every RSS response caused image reloads and visible feed flicker.
  const handleBatch = (res) => {
    if (!res || !Array.isArray(res.items) || !res.items.length) return;
    liveProviders.add(res.provider || 'Live');
    liveMerged = mergeAndSortNews(liveMerged, res.items);
    state.news.items = liveMerged;
    state.news.lastSync = Date.now();
    state.news.sourceLabel = `Live (${Array.from(liveProviders).slice(0, 3).join(' · ')})`;
  };

  try {
    const gdeltJob = fetchGdeltCombinedNews().then(handleBatch).catch(() => null);
    const rssJob = runWithConcurrency(DIRECT_RSS_SOURCES, 3, async (feed) => {
      const res = await fetchRssViaFastestProxy(feed).catch(() => null);
      handleBatch(res);
    });
    await Promise.allSettled([gdeltJob, rssJob]);

    if (liveMerged.length > 0) {
      liveMerged = guaranteeSilverAndRupeeCoverage(liveMerged);
      state.news.items = liveMerged;
      try {
        lsSet(STORAGE_KEYS.newsCache, JSON.stringify({
          v: NEWS_CACHE_VERSION,
          items: liveMerged.slice(0, 50),
          ts: state.news.lastSync,
          sourceLabel: state.news.sourceLabel
        }));
      } catch { /* ignore */ }
      updateNewsStatusPill('live');
      if (isManual) showToast(`Fetched ${liveMerged.length} live Gold, Silver & Rupee stories.`, 'success');
      enrichMissingArticleImages();
    } else if (!state.news.items.length) {
      state.news.items = FALLBACK_NEWS_SEED.slice();
      state.news.lastSync = Date.now();
      state.news.sourceLabel = 'Latest India Bullion Brief';
      updateNewsStatusPill('brief');
      if (isManual) showToast('Live news feeds blocked on network — showing latest brief.', 'info');
    } else {
      updateNewsStatusPill(state.news.sourceLabel.startsWith('Live') ? 'live' : 'brief');
      if (isManual) showToast('Network busy — keeping latest synced headlines.', 'alert');
    }
  } finally {
    state.news.loading = false;
    newsFailureStreak = liveMerged.length ? 0 : Math.min(newsFailureStreak + 1, 6);
    renderNewsList();
    scheduleNewsRefresh();
  }
}

function scheduleNewsRefresh() {
  clearTimeout(newsRefreshTimer);
  newsRefreshTimer = null;
  if (document.hidden || state.activeView !== 'news') return;
  const delay = newsFailureStreak
    ? Math.min(NEWS_CACHE_TTL_MS, NEWS_RETRY_BASE_MS * Math.pow(2, newsFailureStreak))
    : NEWS_CACHE_TTL_MS;
  newsRefreshTimer = setTimeout(() => {
    newsRefreshTimer = null;
    if (!document.hidden && state.activeView === 'news') loadLiveNews(false);
  }, delay);
}

function guaranteeSilverAndRupeeCoverage(items) {
  const list = Array.isArray(items) ? items.slice() : [];
  const hasSilver = list.some((it) => it && it.category === 'silver');
  const hasRupee = list.some((it) => it && it.category === 'rupee');
  if (hasSilver && hasRupee) return list;
  const extras = FALLBACK_NEWS_SEED.filter((seed) => {
    if (!hasSilver && seed.category === 'silver') return true;
    if (!hasRupee && seed.category === 'rupee') return true;
    return false;
  });
  return mergeAndSortNews(list, extras);
}

function ensureNewsLoaded() {
  renderNewsTicker();
  if (!state.news.items.length) {
    hydrateCachedNews();
  }
  if (!state.news.items.length) {
    state.news.items = FALLBACK_NEWS_SEED.slice();
  } else {
    state.news.items = guaranteeSilverAndRupeeCoverage(state.news.items);
  }
  if (state.news.items.length && state.news.sourceLabel.startsWith('Live')) {
    updateNewsStatusPill('live');
  } else {
    updateNewsStatusPill('brief');
  }
  renderNewsList();
  const stale = !state.news.lastSync || (Date.now() - state.news.lastSync > NEWS_CACHE_TTL_MS);
  if (stale) loadLiveNews(false);
  else scheduleNewsRefresh();
}

// =========================================================================
// JEWELLERY & BULLION PRICE CALCULATOR
// =========================================================================
function getPerGramPrice(metal) {
  if (!state.prices) return 0;
  switch (metal) {
    case '24K': return state.prices.gold999ExGstGram;
    case '995': return state.prices.gold995ExGstGram;
    case '22K': return state.prices.gold916ExGstGram;
    case '18K': return state.prices.gold18ExGstGram;
    case '999': return state.prices.silver999ExGstGram;
    case '925': return state.prices.silver925ExGstGram;
    case '750S': return state.prices.silver750ExGstGram;
    default: return state.prices.gold916ExGstGram;
  }
}

function unitToGrams(unit) {
  if (unit === '10g') return 10;
  if (unit === 'tola' || unit === 'bhori') return TOLA_TO_GRAMS;
  if (unit === 'oz') return TROY_OZ_TO_GRAMS;
  if (unit === 'kg') return 1000;
  return 1;
}

function computeQuote() {
  if (!state.prices) return null;
  const metal = document.getElementById('calc-metal').value;
  const rawWeight = parseFloat(document.getElementById('calc-weight').value);
  const weight = Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : 0;
  const unit = document.getElementById('calc-unit').value;
  const rawMaking = parseFloat(document.getElementById('calc-making').value);
  const makingInput = Number.isFinite(rawMaking) && rawMaking >= 0 ? rawMaking : 0;
  const makingTypeEl = document.getElementById('calc-making-type');
  const makingType = makingTypeEl ? makingTypeEl.value : 'pct';
  const includeGst = document.getElementById('calc-gst-toggle').checked;
  const isSilverMetal = metal === '999' || metal === '925' || metal === '750S';
  const statutoryGst = typeof statutoryRatesFor === 'function'
    ? statutoryRatesFor(isSilverMetal ? 'silver' : 'gold').gstPct
    : 3;
  const gstPct = includeGst ? statutoryGst : 0;

  const totalGrams = weight * unitToGrams(unit);
  const ratePerGram = getPerGramPrice(metal);
  const baseValue = totalGrams * ratePerGram;

  let makingCharges = 0;
  let makingPct = 0;
  let makingLabel = '0%';
  if (makingType === 'per_g') {
    makingCharges = totalGrams * makingInput;
    makingPct = baseValue > 0 ? Number(((makingCharges / baseValue) * 100).toFixed(2)) : 0;
    makingLabel = `${fmtINR(makingInput, makingInput % 1 === 0 ? 0 : 2)}/g`;
  } else if (makingType === 'flat') {
    makingCharges = makingInput;
    makingPct = baseValue > 0 ? Number(((makingCharges / baseValue) * 100).toFixed(2)) : 0;
    makingLabel = `${fmtINR(Math.round(makingInput))} flat`;
  } else {
    makingPct = makingInput;
    makingCharges = baseValue * (makingPct / 100);
    makingLabel = `${makingPct}%`;
  }

  const baseRounded = Math.round(baseValue);
  const makingRounded = Math.round(makingCharges);
  const gstRounded = Math.round((baseValue + makingCharges) * (gstPct / 100));
  const grandTotal = baseRounded + makingRounded + gstRounded;

  const ratePerGramEl = document.getElementById('quote-rate-per-gram');
  if (ratePerGramEl) ratePerGramEl.textContent = `${fmtINR(ratePerGram, 2)} / g`;
  const metalRateTagEl = document.getElementById('calc-metal-rate-tag');
  if (metalRateTagEl) metalRateTagEl.textContent = `${fmtINR(ratePerGram, 2)} / g`;
  document.getElementById('calc-making-val').textContent = makingLabel;
  document.getElementById('calc-grams-equiv').textContent = `Total: ${totalGrams.toFixed(2)} g`;
  document.getElementById('quote-base').textContent = fmtINR(baseRounded);
  document.getElementById('quote-making-pct').textContent = makingLabel;
  document.getElementById('quote-making').textContent = fmtINR(makingRounded);
  document.getElementById('quote-gst-pct').textContent = gstPct;
  document.getElementById('quote-gst').textContent = fmtINR(gstRounded);
  document.getElementById('quote-total').textContent = fmtINR(grandTotal);

  return { metal, weight, unit, totalGrams, makingPct, makingLabel, gstPct, baseValue: baseRounded, makingCharges: makingRounded, gstAmount: gstRounded, grandTotal };
}

function switchToolTab(tabName) {
  const tabs = ['calculator', 'old-gold', 'old-silver', 'history', 'wedding', 'mintu', 'visit', 'share'];
  if (!tabs.includes(tabName)) return;

  const headings = {
    calculator: 'Jewellery & Bullion Price Calculator',
    'old-gold': 'Old Gold Exchange Valuation',
    'old-silver': 'Old Silver Exchange Valuation',
    history: 'Price on Your Date & Monthly Buying',
    wedding: 'Wedding Budget Planner',
    mintu: 'Mintu — Jewellery & Bullion AI',
    visit: 'Book a Showroom Visit',
    share: "Share Today's Rates"
  };
  const headEl = document.getElementById('tools-active-heading');
  if (headEl) headEl.textContent = headings[tabName] || headings.calculator;

  document.querySelectorAll('.tool-tab-btn').forEach((btn) => {
    const active = btn.dataset.toolTab === tabName;
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.setAttribute('tabindex', active ? '0' : '-1');
    btn.className = `tool-tab-btn shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs transition-colors duration-150 whitespace-nowrap ${
      active ? 'font-semibold bg-amber-500 text-slate-950' : 'font-medium text-slate-300 hover:text-white'
    }`;
    // The tab bar is one scrollable row on phones: bring the active tab into
    // view (nearest = no movement when it is already visible).
    if (active && typeof btn.scrollIntoView === 'function') {
      try { btn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' }); } catch { /* older engines */ }
    }
  });

  tabs.forEach((t) => {
    const panel = document.getElementById(`panel-${t}`);
    if (!panel) return;
    const on = t === tabName;
    panel.classList.toggle('hidden', !on);
    // A panel's accessibility state must follow the tab that controls it.
    panel.setAttribute('tabindex', '0');
    if (on) panel.removeAttribute('aria-hidden');
    else panel.setAttribute('aria-hidden', 'true');
    if (on) {
      panel.classList.remove('view-fade-in');
      requestAnimationFrame(() => panel.classList.add('view-fade-in'));
    }
  });

  if (tabName === 'history' && typeof loadRateArchive === 'function') loadRateArchive();

  if (tabName === 'mintu') {
    renderChat();
    const box = document.getElementById('chat-messages');
    if (box) {
      const hasUserMsg = state.messages.some((m) => m.role === 'user');
      box.scrollTop = hasUserMsg ? box.scrollHeight : 0;
    }
  }
  updateAllTools();
}

function setOldGoldHallmark(isHallmark) {
  state.ogHallmark = Boolean(isHallmark);

  document.querySelectorAll('.og-hm-btn').forEach((btn) => {
    const btnIsHm = btn.dataset.ogHallmark === 'yes';
    const active = btnIsHm === state.ogHallmark;
    if (active && btnIsHm) {
      btn.className = 'og-hm-btn py-2 px-2.5 rounded-lg text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 transition-colors duration-150';
    } else if (active && !btnIsHm) {
      btn.className = 'og-hm-btn py-2 px-2.5 rounded-lg text-xs font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30 transition-colors duration-150';
    } else {
      btn.className = 'og-hm-btn py-2 px-2.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white border border-transparent transition-colors duration-150';
    }
  });

  computeOldGoldExchange();
}

function setOldSilverHallmark(isHallmark) {
  state.osHallmark = Boolean(isHallmark);

  document.querySelectorAll('.os-hm-btn').forEach((btn) => {
    const btnIsHm = btn.dataset.osHallmark === 'yes';
    const active = btnIsHm === state.osHallmark;
    if (active && btnIsHm) {
      btn.className = 'os-hm-btn py-2 px-2.5 rounded-lg text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 transition-colors duration-150';
    } else if (active && !btnIsHm) {
      btn.className = 'os-hm-btn py-2 px-2.5 rounded-lg text-xs font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30 transition-colors duration-150';
    } else {
      btn.className = 'os-hm-btn py-2 px-2.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white border border-transparent transition-colors duration-150';
    }
  });

  computeOldSilverExchange();
}

function computeOldGoldExchange() {
  if (!state.prices) return null;
  const puritySel = document.getElementById('og-purity').value;
  const customWrap = document.getElementById('og-custom-touch-wrap');
  if (customWrap) customWrap.classList.toggle('hidden', puritySel !== 'custom');

  let purityPct = puritySel === 'custom'
    ? parseFloat(document.getElementById('og-custom-touch').value)
    : parseFloat(puritySel);
  if (!Number.isFinite(purityPct) || purityPct < 0) purityPct = 0;
  if (purityPct > 100) purityPct = 100;

  const rawWt = parseFloat(document.getElementById('og-weight').value);
  const grossWt = Number.isFinite(rawWt) && rawWt > 0 ? rawWt : 0;
  const unit = document.getElementById('og-unit').value;
  const rawStone = parseFloat(document.getElementById('og-stone').value);
  const stoneWt = Number.isFinite(rawStone) && rawStone > 0 ? rawStone : 0;
  const deductPct = state.ogHallmark ? 0 : 30;

  const grossGrams = grossWt * unitToGrams(unit);
  const netGrams = Math.max(0, grossGrams - stoneWt);
  const fineGoldGrams = netGrams * (purityPct / 100);

  const rate24kGram = state.prices.gold999ExGstGram;
  let selectedRateGram = rate24kGram * (purityPct / 100);
  let purityRateLabel = `${purityPct}%`;
  if (puritySel === '99.9') {
    selectedRateGram = state.prices.gold999ExGstGram;
    purityRateLabel = '24K (999)';
  } else if (puritySel === '99.5') {
    selectedRateGram = state.prices.gold995ExGstGram;
    purityRateLabel = '24K (995)';
  } else if (puritySel === '91.6') {
    selectedRateGram = state.prices.gold916ExGstGram;
    purityRateLabel = '22K (916)';
  } else if (puritySel === '83.3') {
    selectedRateGram = rate24kGram * (20 / 24);
    purityRateLabel = '20K (833)';
  } else if (puritySel === '75.0') {
    selectedRateGram = state.prices.gold18ExGstGram;
    purityRateLabel = '18K (750)';
  } else if (puritySel === '58.5') {
    selectedRateGram = rate24kGram * 0.585;
    purityRateLabel = '14K (585)';
  }
  const grossValue = netGrams * selectedRateGram;
  const deductAmt = grossValue * (deductPct / 100);
  const netValue = Math.max(0, grossValue - deductAmt);



  const hmBadge = document.getElementById('og-hm-badge');
  if (hmBadge) {
    if (state.ogHallmark && deductPct === 0) {
      hmBadge.textContent = 'Hallmark · No Deduction';
      hmBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
    } else if (!state.ogHallmark) {
      hmBadge.textContent = `Non-Hallmark · -${deductPct}%`;
      hmBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30';
    } else {
      hmBadge.textContent = `Hallmark · -${deductPct}%`;
      hmBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30';
    }
  }

  const dedLblEl = document.getElementById('og-deduct-label');
  if (dedLblEl) dedLblEl.textContent = state.ogHallmark ? 'Hallmark Deduction' : 'Non-Hallmark Deduction';

  const dedAmtEl = document.getElementById('og-deduct-amt');
  if (deductPct === 0) {
    dedAmtEl.textContent = '₹0 (No Deduction)';
    dedAmtEl.className = 'font-medium text-emerald-300 tabular-nums';
  } else {
    dedAmtEl.textContent = '-' + fmtINR(Math.round(deductAmt));
    dedAmtEl.className = 'font-medium text-rose-300 tabular-nums';
  }

  document.getElementById('og-live-rate-tag').textContent = `${purityRateLabel}: ${fmtINR(selectedRateGram, 2)}/g`;
  const ogPurityTagEl = document.getElementById('og-purity-rate-tag');
  if (ogPurityTagEl) ogPurityTagEl.textContent = `${fmtINR(selectedRateGram, 2)} / g`;
  const ogRateGramEl = document.getElementById('og-rate-per-gram');
  if (ogRateGramEl) ogRateGramEl.textContent = `${fmtINR(selectedRateGram, 2)} / g`;
  document.getElementById('og-net-wt').textContent = `${netGrams.toFixed(2)} g`;
  document.getElementById('og-fine-wt').textContent = `${fineGoldGrams.toFixed(3)} g`;
  document.getElementById('og-gross-val').textContent = fmtINR(Math.round(grossValue));
  document.getElementById('og-deduct-pct').textContent = deductPct;
  document.getElementById('og-net-val').textContent = fmtINR(Math.round(netValue));

  const newBillRaw = parseFloat(document.getElementById('og-new-bill').value);
  const balBox = document.getElementById('og-balance-box');
  if (Number.isFinite(newBillRaw) && newBillRaw > 0) {
    const diff = newBillRaw - netValue;
    balBox.classList.remove('hidden');
    const lbl = document.getElementById('og-balance-label');
    const valEl = document.getElementById('og-balance-val');
    if (diff >= 0) {
      lbl.textContent = 'Balance to Pay (After Exchange)';
      lbl.className = 'text-xs font-semibold text-amber-200';
      valEl.textContent = fmtINR(Math.round(diff));
      valEl.className = 'text-lg font-bold text-amber-300 tabular-nums';
    } else {
      lbl.textContent = 'Excess Credit / Refund';
      lbl.className = 'text-xs font-semibold text-emerald-300';
      valEl.textContent = fmtINR(Math.round(Math.abs(diff)));
      valEl.className = 'text-lg font-bold text-emerald-300 tabular-nums';
    }
  } else if (balBox) {
    balBox.classList.add('hidden');
  }

  return { isHallmark: state.ogHallmark, purityPct, grossGrams, stoneWt, netGrams, fineGoldGrams, rate24kGram, grossValue, deductPct, deductAmt, netValue };
}

function computeOldSilverExchange() {
  if (!state.prices) return null;
  const puritySel = document.getElementById('os-purity').value;
  const customWrap = document.getElementById('os-custom-touch-wrap');
  if (customWrap) customWrap.classList.toggle('hidden', puritySel !== 'custom');

  let purityPct = puritySel === 'custom'
    ? parseFloat(document.getElementById('os-custom-touch').value)
    : parseFloat(puritySel);
  if (!Number.isFinite(purityPct) || purityPct < 0) purityPct = 0;
  if (purityPct > 100) purityPct = 100;

  const basis = 'retail';
  const rawWt = parseFloat(document.getElementById('os-weight').value);
  const grossWt = Number.isFinite(rawWt) && rawWt > 0 ? rawWt : 0;
  const unit = document.getElementById('os-unit').value;
  const rawStone = parseFloat(document.getElementById('os-stone').value);
  const stoneWt = Number.isFinite(rawStone) && rawStone > 0 ? rawStone : 0;
  const deductPct = state.osHallmark ? 0 : 50;

  const grossGrams = grossWt * unitToGrams(unit);
  const netGrams = Math.max(0, grossGrams - stoneWt);
  const fineSilverGrams = netGrams * (purityPct / 100);

  const baseSilverGram = state.prices.silver999ExGstGram;
  let selectedRateGram = baseSilverGram * (purityPct / 100);
  let purityRateLabel = `${purityPct}%`;
  if (puritySel === '99.9') {
    selectedRateGram = state.prices.silver999ExGstGram;
    purityRateLabel = '999';
  } else if (puritySel === '92.5') {
    selectedRateGram = state.prices.silver925ExGstGram;
    purityRateLabel = '925';
  } else if (puritySel === '80.0') {
    selectedRateGram = baseSilverGram * 0.80;
    purityRateLabel = '800';
  } else if (puritySel === '75.0') {
    selectedRateGram = state.prices.silver750ExGstGram;
    purityRateLabel = '750';
  } else if (puritySel === '70.0') {
    selectedRateGram = baseSilverGram * 0.70;
    purityRateLabel = '700';
  }
  const grossValue = netGrams * selectedRateGram;
  const deductAmt = grossValue * (deductPct / 100);
  const netValue = Math.max(0, grossValue - deductAmt);



  const hmBadge = document.getElementById('os-hm-badge');
  if (hmBadge) {
    if (state.osHallmark && deductPct === 0) {
      hmBadge.textContent = 'Hallmark · No Deduction';
      hmBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
    } else if (!state.osHallmark) {
      hmBadge.textContent = `Non-Hallmark · -${deductPct}%`;
      hmBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30';
    } else {
      hmBadge.textContent = `Hallmark · -${deductPct}%`;
      hmBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30';
    }
  }

  const dedLblEl = document.getElementById('os-deduct-label');
  if (dedLblEl) dedLblEl.textContent = state.osHallmark ? 'Hallmark Deduction' : 'Non-Hallmark Deduction';

  const dedAmtEl = document.getElementById('os-deduct-amt');
  if (deductPct === 0) {
    dedAmtEl.textContent = '₹0 (No Deduction)';
    dedAmtEl.className = 'font-medium text-emerald-300 tabular-nums';
  } else {
    dedAmtEl.textContent = '-' + fmtINR(Math.round(deductAmt));
    dedAmtEl.className = 'font-medium text-rose-300 tabular-nums';
  }

  document.getElementById('os-live-rate-tag').textContent = `${purityRateLabel}: ${fmtINR(selectedRateGram, 2)}/g`;
  const osPurityTagEl = document.getElementById('os-purity-rate-tag');
  if (osPurityTagEl) osPurityTagEl.textContent = `${fmtINR(selectedRateGram, 2)} / g`;
  const osRateGramEl = document.getElementById('os-rate-per-gram');
  if (osRateGramEl) osRateGramEl.textContent = `${fmtINR(selectedRateGram, 2)} / g`;
  document.getElementById('os-net-wt').textContent = `${netGrams.toFixed(2)} g`;
  document.getElementById('os-fine-wt').textContent = `${fineSilverGrams.toFixed(2)} g`;
  document.getElementById('os-gross-val').textContent = fmtINR(Math.round(grossValue));
  document.getElementById('os-deduct-pct').textContent = deductPct;
  document.getElementById('os-net-val').textContent = fmtINR(Math.round(netValue));

  return { isHallmark: state.osHallmark, purityPct, basis, grossGrams, stoneWt, netGrams, fineSilverGrams, ratePerGram: selectedRateGram, grossValue, deductPct, deductAmt, netValue };
}

function updateAllTools() {
  computeQuote();
  computeOldGoldExchange();
  computeOldSilverExchange();
  if (typeof computeHistoryTool === 'function') computeHistoryTool();
  if (typeof computeWeddingPlan === 'function') computeWeddingPlan();
}

// =========================================================================
// JEWELLERY & PRICE ONLY AI ENGINE (MINTU)
// =========================================================================
const OFF_TOPIC_REPLY = "I can only assist with **jewellery and gold/silver price topics** — such as live bullion rates, purity (24K/995/22K/18K/999/925), jewellery quotes, making charges, BIS hallmarking/HUID, or market trends. Please ask a jewellery or bullion price question!";

const JEWELLERY_PRICE_RE = /\b(gold|silver|bullion|jewel\w*|ornament\w*|ring|rings|necklace\w*|chain\w*|bangle\w*|bracelet\w*|earring\w*|stud\w*|pendant\w*|mangalsutra|payal|anklet\w*|nosepin|choker|haar|bridal|wedding|kundan|polki|jadau|meenakari|temple|antique|filigree|tarkashi|diamond\w*|solitaire|platinum|rose gold|white gold|rhodium|gemstone\w*|pearl\w*|emerald|ruby|sapphire|hallmark\w*|huid|bis|purity|karat|carat|24k|22k|18k|14k|999|995|916|750|925|sterling|coin\w*|bar|bars|biscuit\w*|bhori|gram\w*|gm|kg|kilo\w*|ounce|oz|making|wastage|gst|gstin|bill|quote|price\w*|rate\w*|bhav|daam|cost\w*|budget|buy|sell|exchange|buyback|resale|vatav|touch|xrf|deduction|lac|solder|melt\w*|casting|polish\w*|clean\w*|tarnish|mcx|spot|xau|xag|usd|inr|rupee|rbi|dollar|forex|news|headline|market|trend\w*|chart\w*|cagr|ratio|cuttack|bhubaneswar|odisha|mumbai|delhi|chennai|kolkata|bengaluru|bangalore|hyderabad|ahmedabad|pune|jaipur|lucknow|patna|satyanarayan|sona|suna|chandi|rupa|gehena|goyna|pola|sakha|etf|sgb|sovereign|dip|rally|forecast|today|live|open|close|switch|city|location|nifty|sensex|stock|stocks|share|equity|bse|nse|fii|dii)\b/i;

const GREETING_ONLY_RE = /^(hi|hello|hey|namaste|namaskar|good morning|good afternoon|good evening|thanks|thank you|ok|okay|help|who are you|what can you do|your name)[!.?\s]*$/i;

function isJewelleryOrPriceQuery(rawText) {
  const q = String(rawText || '').trim();
  if (!q) return false;
  if (GREETING_ONLY_RE.test(q)) return true;
  if (JEWELLERY_PRICE_RE.test(q)) return true;
  // Allow short numeric follow-ups (e.g. "what about 25g?" or "12% making") if user is already chatting
  if (state.messages.length > 1 && /\b\d+(?:\.\d+)?\s*(g|gm|kg|%|k|rs|₹|\$)\b/i.test(q)) return true;
  return false;
}

function initChat() {
  state.messages = [{
    role: 'agent',
    text: "Namaste! I'm **Mintu**, your **Jewellery & Bullion Price AI** at Satyanarayan Jewellers. Ask me about live gold & silver rates, 999/995/916/18K purity, jewellery quotes, making charges, BIS HUID hallmarking, or bullion trends."
  }];
  renderChat();
}

function tryHandleLocalAction(rawText) {
  const q = rawText.trim();
  const lower = q.toLowerCase();

  if (GREETING_ONLY_RE.test(q)) {
    if (/thanks|thank you/i.test(q)) {
      return "You're welcome! Let me know if you need another jewellery quote or live gold/silver rate check.";
    }
    return "Namaste! I'm **Mintu**, dedicated exclusively to **jewellery and gold/silver prices**. Ask me for today's live rates, a custom weight/making quote, purity advice (24K/22K/18K/925), or BIS hallmarking tips.";
  }

  if (!isJewelleryOrPriceQuery(q)) {
    return OFF_TOPIC_REPLY;
  }

  if (lower.includes('gstin') || lower.includes('gst number') || lower.includes('gst no') || lower.includes('gst id')) {
    return `**Satyanarayan Jewellers** GSTIN is **${SHOP_GSTIN}** (Cuttack, Odisha). Standard GST on gold & silver bullion and jewellery in India is **3%**.`;
  }

  if (!state.prices) return null;

  const cityMatchKey = Object.keys(CITIES).find((k) => {
    const c = CITIES[k];
    return lower.includes(c.name.toLowerCase()) || (k === 'bengaluru' && lower.includes('bangalore'));
  });
  if (cityMatchKey && (lower.includes('switch to ') || lower.includes('change city') || lower.includes('set city') || lower.includes('change location'))) {
    setLocation(cityMatchKey, true);
    const newCity = getCurrentCity();
    return `Switched your live rates to **${newCity.name}, ${newCity.state}**.

- **Gold 999 (24K):** ${fmtINR(state.prices.gold999)} / 10g *(Without GST: ${fmtINR(state.prices.gold999ExGst)})*
- **Gold 995:** ${fmtINR(state.prices.gold995)} / 10g *(Without GST: ${fmtINR(state.prices.gold995ExGst)})*
- **Gold 916 (22K):** ${fmtINR(state.prices.gold916)} / 10g *(Without GST: ${fmtINR(state.prices.gold916ExGst)})*
- **Gold 750 (18K):** ${fmtINR(state.prices.gold18)} / 10g *(Without GST: ${fmtINR(state.prices.gold18ExGst)})*
- **Silver 999:** ${fmtINR(state.prices.silver999)} / kg *(Without GST: ${fmtINR(state.prices.silver999ExGst)})*`;
  }

  return null;
}

function buildJewellerySystemPrompt() {
  const lines = [
    `You are Mintu, the strict Jewellery & Precious Metal Price AI Specialist for Satyanarayan Jewellers (Cuttack, Odisha).`,
    'STRICT TOPIC RULE: You MUST ONLY answer questions about jewellery (gold, silver, platinum, diamonds, gemstones, designs, purity 24K/995/22K/18K/14K/999/925, BIS Hallmark/HUID, making & wastage charges, jewellery care, exchange/buyback, wedding/bridal jewellery budgeting) and bullion/metal prices (live rates, historical growth, MCX/spot prices, USD/INR impact, gold-silver ratio).',
    'If the user asks about ANY other topic (coding, movies, sports, politics, recipes, homework, general trivia, unrelated writing, etc.), you MUST refuse politely in 1–2 sentences and state that you only handle jewellery and bullion price topics.',
    'Keep responses clear, practical, and concise using Markdown when helpful.'
  ];
  if (state.prices) {
    const city = getCurrentCity();
    const sched = getMarketSchedule();
    const gstLbl = `${statutoryRatesFor('gold').gstPct}% GST`;
    lines.push(
      `Live rates (${city.name}, ${gstLbl}): ` +
      `With GST: Gold 999 (24K)=${fmtINR(state.prices.gold999Gram, 2)}/g, Gold 995=${fmtINR(state.prices.gold995Gram, 2)}/g, Gold 916 (22K)=${fmtINR(state.prices.gold916Gram, 2)}/g, Gold 750 (18K)=${fmtINR(state.prices.gold18Gram, 2)}/g, Silver 999=${fmtINR(state.prices.silver999Gram, 2)}/g, Silver 925=${fmtINR(state.prices.silver925Gram, 2)}/g, Silver 750=${fmtINR(state.prices.silver750Gram, 2)}/g, Silver MCX=${fmtINR(state.prices.silverMCXGstGram, 2)}/g; ` +
      `Without GST: Gold 999=${fmtINR(state.prices.gold999ExGstGram, 2)}/g, Gold 995=${fmtINR(state.prices.gold995ExGstGram, 2)}/g, Gold 916=${fmtINR(state.prices.gold916ExGstGram, 2)}/g, Gold 750=${fmtINR(state.prices.gold18ExGstGram, 2)}/g, Silver 999=${fmtINR(state.prices.silver999ExGstGram, 2)}/g, Silver 925=${fmtINR(state.prices.silver925ExGstGram, 2)}/g, Silver 750=${fmtINR(state.prices.silver750ExGstGram, 2)}/g, Silver MCX=${fmtINR(state.prices.silverMCXGram, 2)}/g; ` +
      `Spot Gold=${fmtUSD(state.prices.spotGold)}/oz; Spot Silver=${fmtUSD(state.prices.spotSilver)}/oz; USD/INR=₹${state.live.usdInr.toFixed(2)}; Pricing basis: Gold (${statutoryLabel('gold')}), Silver (${statutoryLabel('silver')}); MCX Status=${sched.indiaMcx.pillText}.`
    );
  }
  return lines.join('\n');
}

function getRecentChatHistory(limit = 10) {
  return state.messages.slice(-limit).map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.text || ''
  })).filter((m) => m.content.trim().length > 0);
}

async function callGeminiAPI() {
  const apiKey = state.ai.apiKey.trim();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

  const history = getRecentChatHistory(12).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.content }]
  }));

  const payload = {
    system_instruction: { parts: [{ text: buildJewellerySystemPrompt() }] },
    contents: history,
    generationConfig: { temperature: 0.5, maxOutputTokens: 900 }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await res.json();
    if (!res.ok) throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
    const text = Array.isArray(parts) ? parts.map(p => p.text).join('\n').trim() : '';
    if (!text) throw new Error('Empty response from Gemini');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function callFreeGeneralAI() {
  const messages = [
    { role: 'system', content: buildJewellerySystemPrompt() },
    ...getRecentChatHistory(10)
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    const res = await fetch('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai',
        messages,
        temperature: 0.5
      }),
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (text && text.trim()) return text.trim();
    throw new Error('Empty AI response');
  } finally {
    clearTimeout(timer);
  }
}

function generateSmartOfflineFallback(rawText) {
  const q = rawText.trim();
  const lower = q.toLowerCase();

  if (!isJewelleryOrPriceQuery(q)) {
    return OFF_TOPIC_REPLY;
  }

  if (lower.includes('hallmark') || lower.includes('huid') || lower.includes('bis')) {
    return `**How to Verify BIS Hallmarked Gold Jewellery:**

1. Look for the **BIS Triangle Logo**, **Purity Grade** (e.g., \`22K916\` or \`18K750\`), and the **6-digit alphanumeric HUID code** laser-etched on the piece.
2. Open the official **BIS Care App** and enter the 6-digit HUID under *Verify HUID* to confirm the jeweller, purity, and ornament type.
3. Always ask for a detailed GST invoice listing net metal weight, purity, rate per gram, making charges, and 3% GST.`;
  }

  if ((lower.includes('24k') && lower.includes('22k')) || (lower.includes('22k') && lower.includes('18k')) || lower.includes('purity')) {
    return `**Gold Purity Guide for Jewellery & Bullion:**

- **24K (999 — 99.9% pure):** Too soft for daily ornaments; ideal for bullion bars, coins, and investment.
- **995 Gold (99.5% pure):** Standard wholesale bullion bar purity.
- **22K (916 — 91.6% pure):** Best for traditional, bridal, and plain gold jewellery (chains, bangles, necklaces).
- **18K (750 — 75.0% pure):** Harder alloy; ideal for diamond-studded, stone-set, and modern lightweight daily-wear jewellery.`;
  }

  if (state.prices) {
    const city = getCurrentCity();
    const weightMatch = q.match(/(\d+(?:\.\d+)?)\s*(g|gm|gram|grams|kg|kilo|oz|ounce|tola|bhori)\b/i);
    if (weightMatch) {
      const w = parseFloat(weightMatch[1]);
      const uRaw = weightMatch[2].toLowerCase();
      const unit = uRaw.startsWith('kg') || uRaw.startsWith('kilo') ? 'kg' : uRaw.startsWith('oz') || uRaw.startsWith('ounce') ? 'oz' : (uRaw.startsWith('tola') || uRaw.startsWith('bhori')) ? 'tola' : 'g';
      let metal = '22K';
      if (lower.includes('silver') || lower.includes('chandi') || lower.includes('rupa')) metal = lower.includes('750') ? '750S' : (lower.includes('925') ? '925' : '999');
      else if (lower.includes('999') || lower.includes('24k')) metal = '24K';
      else if (lower.includes('995')) metal = '995';
      else if (lower.includes('18k') || lower.includes('750')) metal = '18K';
      const makingMatch = q.match(/(\d+(?:\.\d+)?)\s*%/);
      const makingPct = makingMatch ? parseFloat(makingMatch[1]) : (metal === '24K' || metal === '995' || metal === '999' ? 0 : 8);
      const grams = w * unitToGrams(unit);
      const rate = getPerGramPrice(metal);
      const base = grams * rate;
      const making = base * (makingPct / 100);
      const isSilverMeta = metal === '999' || metal === '925' || metal === '750S';
      const gstPct = statutoryRatesFor(isSilverMeta ? 'silver' : 'gold').gstPct;
      const gst = (base + making) * (gstPct / 100);
      const total = base + making + gst;
      return `Estimated jewellery quote for **${w}${unit} ${metal}** (${city.name}):

- **Base Metal Value:** ${fmtINR(Math.round(base))}
- **Making Charges (${makingPct}%):** ${fmtINR(Math.round(making))}
- **GST (${gstPct}%):** ${fmtINR(Math.round(gst))}
- **Estimated Total:** **${fmtINR(Math.round(total))}**`;
    }

    const goldGstPct = statutoryRatesFor('gold').gstPct;
    return `Live **${city.name}** bullion rates (incl. ${goldGstPct}% GST):

- **Gold 999 (24K):** ${fmtINR(state.prices.gold999)} / 10g *(Ex-GST: ${fmtINR(state.prices.gold999ExGst)})*
- **Gold 995:** ${fmtINR(state.prices.gold995)} / 10g *(Ex-GST: ${fmtINR(state.prices.gold995ExGst)})*
- **Gold 916 (22K):** ${fmtINR(state.prices.gold916)} / 10g *(Ex-GST: ${fmtINR(state.prices.gold916ExGst)})*
- **Gold 750 (18K):** ${fmtINR(state.prices.gold18)} / 10g *(Ex-GST: ${fmtINR(state.prices.gold18ExGst)})*
- **Silver 999:** ${fmtINR(state.prices.silver999Gram, 2)} / g *(Ex-GST: ${fmtINR(state.prices.silver999ExGstGram, 2)}/g)*
- **Silver 925:** ${fmtINR(state.prices.silver925Gram, 2)} / g *(Ex-GST: ${fmtINR(state.prices.silver925ExGstGram, 2)}/g)*
- **Silver 750:** ${fmtINR(state.prices.silver750Gram, 2)} / g *(Ex-GST: ${fmtINR(state.prices.silver750ExGstGram, 2)}/g)*
- **Silver MCX:** ${fmtINR(state.prices.silverMCXGstGram, 2)} / g *(Ex-GST: ${fmtINR(state.prices.silverMCXGram, 2)}/g)*`;
  }

  return "I'm ready to help with jewellery and bullion price questions once live rates connect. Try asking for today's 22K/24K rate or a jewellery weight quote.";
}

function renderMarkdown(rawText) {
  let text = String(rawText || '').replace(/\r\n/g, '\n');
  const codeBlocks = [];
  text = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre class="my-2 p-3 rounded-xl bg-slate-950 border border-slate-800 overflow-x-auto text-[11px] font-mono text-amber-200"><code>${escapeHtml(code.trim())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = text.split('\n');
  const out = [];
  let inUl = false;
  let inOl = false;

  const formatInline = (s) => escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-slate-950 text-amber-300 font-mono text-[11px]">$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white font-semibold">$1</strong>')
    .replace(/\*(.+?)\*/g, '<em class="text-slate-100 italic">$1</em>');

  const closeLists = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
    if (inOl) { out.push('</ol>'); inOl = false; }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }
    const cbMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (cbMatch) {
      const blockIdx = Number(cbMatch[1]);
      if (blockIdx >= 0 && blockIdx < codeBlocks.length) {
        closeLists();
        out.push(codeBlocks[blockIdx]);
        continue;
      }
    }
    if (/^###\s+/.test(trimmed)) {
      closeLists();
      out.push(`<h4 class="text-xs sm:text-sm font-semibold text-amber-300 mt-2 mb-1">${formatInline(trimmed.replace(/^###\s+/, ''))}</h4>`);
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      closeLists();
      out.push(`<h3 class="text-sm font-semibold text-white mt-2 mb-1">${formatInline(trimmed.replace(/^##\s+/, ''))}</h3>`);
      continue;
    }
    if (/^[-*•]\s+/.test(trimmed)) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul class="list-disc pl-4 space-y-1 my-1.5 text-slate-200">'); inUl = true; }
      out.push(`<li>${formatInline(trimmed.replace(/^[-*•]\s+/, ''))}</li>`);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol class="list-decimal pl-4 space-y-1 my-1.5 text-slate-200">'); inOl = true; }
      out.push(`<li>${formatInline(trimmed.replace(/^\d+\.\s+/, ''))}</li>`);
      continue;
    }
    closeLists();
    out.push(`<p class="leading-relaxed my-1">${formatInline(trimmed)}</p>`);
  }
  closeLists();
  return out.join('');
}

// =========================================================================
// MINTU AVATAR / GIF MANAGER (Embedded Portrait + Local GIF + IndexedDB)
// =========================================================================
const MINTU_DEFAULT_AVATAR = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwQDAwQEBAQFBQQFBwsHBwYGBw4KCggLEA4RERAOEA8SFBoWEhMYEw8QFh8XGBsbHR0dERYgIh8cIhocHRz/2wBDAQUFBQcGBw0HBw0cEhASHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBz/wAARCAEAAQADASIAAhEBAxEB/8QAHQAAAAYDAQAAAAAAAAAAAAAAAQIFBgcIAAMECf/EAEsQAAEDAwEEBgYHBAcHBAMAAAECAwQABREGBxIhMRNBUWFxgQgUIjKRoSNCUmKCscEVFnLRJDNDU5Ki8AkXRGOywuEYJTTxVHPS/8QAGwEAAQUBAQAAAAAAAAAAAAAAAAECAwQFBgf/xAA3EQABBAECAwYDCAIBBQAAAAABAAIDEQQSIQUxQRNRYXGRsSKBwQYVIzKh0eHwFEIkM1JTcvH/2gAMAwEAAhEDEQA/AIdxigzQEHFEzVtV1szWxPGtCTnNbk0IW0UOKBPKsNCEXNYoYFCaI5QhayaDerDXLOmIt0N+U5xS0nex2nqHmaOewQuG/wCo2bM2EgB2UsZS3ngB2q7vzpousXK9MmfcpXQQk8QpYwPwoHOt1ht679cHp836RtCsqB5LX1DwA/Sg1BKdvN6btzJ+iaX0YA5FXWfLlWpDAGNs81TfKXGgk+2WRV4klMbfRGR7zrmM/AdfdTtZtzNoYUYjLSSgZclyTgD9T5cKVYsZi0wQgYS00nie09tMW/Xd26ygy2FKSFYQ2OIz4daqs0GCyoLLzXRBcb+46spQ+p8D6xBSnyFJaZU2UrdaLi1fZaTn8qdFu0nHiMiVdlgkcehB9kdxI5nuFbJWpGYaS1ES1GbHAAJGfgKSid3FOBHJoTZFlurvtGDJV3lNanbdcIuFOQ5LWPrbh4eYpQk6hedBxLlFXVuq3R8q4277cmzlNwkDxWT+dMOlPGpcKll1RKsFXWes+NLlg1NIs6gy4S7CJ4t9aO9P8q5FXYTeE6O0+f71sBtweY4HzFcbzaEe0y50jJ5EjCk9xHV+VRvYHCintJBUmtz4s5KVMSGnArqChn4c6FQxUV8Mg9dKUG+TYBAS6XGv7tw7w/mKqOxj/qVOJe8J/K5UA51w2y8MXVs7h3Hk+82eY7x2iu0jFViCDRUoIPJHBrBWUFIhCVUBVwrBQK4ChC0LPE0QmjrrUeAoQszQUWsoSp0KVwrWTRlcq1cRSpEcGtyDmuatzfGhC6geFZmgBoN6mpEJrW6pKElSiAkcyTgCuC93piyxOmdG84rg22DxWf5d9McM3XVZVIkPJahpJ4rO62nwHX4/OpooHSckx8gbzTwf1LaWFFKpzRUOpGVflTb1Vf4twgtMRHuk3nN5Y3SMADhz7/yrhdtdljDCpM94jmtlg7v5UmSo0PcLkGb0wTzadTuOD9DVtuKGG7UPbatk8dNrTGg25gcC804+e87w/nSDpJPTX8ur4q3Vr8z/APddESWWLZZ7ikbyITi47wHUlX+hXJa3G7TqGOd4GO5lG/1EHhn8qudyr1zSxq66lKVxmlY6MgKx9ojPyH51o0XbWw07c3sDcJQ2VckgD2lfp8aQ724pVwmpUeIkrz8gPypWfl+r6KjNtnBfUW1Y/iJP5UXbie5FU0AdUnXzUDtzkKDSiiMnggdZHbQWrTcm5N+sLWiND5l53r8B+tctojsPPuPS8+pxk9I4B9bqCfM1l1vEm6uZdVusp4Nsp4IQPDrPfTL6lPqtmpcFr0vHwl26uOrHMoPD5JNKMW1xJXC0X51KxybUoLHmkgGmWmO20kKkrKc8QhPM0ZL8VCgUsLBHEKCsEfOlDh3Jpae9O2U4mG4iPf7dHW0s4RNZRgZ78cR/rhXJc9HFDfrFrcLrahnoickj7p66UbFfI14aVbZxLiljCel5rHZnt7DWq2SXNP3ZVokOFUR070dxXVnkPPl4+NP2PNM3HJMhaVIWUrSUqHNKhgigqSNQWVM1pTzLCHJCeaDw3x3HqNMMogFRCjIZUOBSRnFRuZSla+wuZl9yM8h5pRS4g5BFSFbLgi5REPpACuS0/ZV1imA6YwG6wlxR+24fyArfbLo/a3VKawpC8byFcj/I1Wmi1jbmpo30VInOgJritl3j3RslolLqfebVzH8x311q5VQIINFWQbRs4opOaAntoCoYpELUs861KODR1mtSudCFijxrKLg1gBoSp3dEKAs56q31hpqatAZAo26E9VbOdEXxzQhaSvFG3651q41zXKQY8CU6OaGlKHwNKBZQmROl/vBqQJUlTjO90bbaTjeSO/qzzJ7KezjrFriIMhxltpAAHDdSO4D/AEaYNlmtW1p+Yr+v4Mt9eM8VH4ADxNcM+4yLm+XpCyT9VOeCB2CtmMiNtBUHtL3J2z9Yx1ZTFlSGz9pLAUD/AIjTYuEuRcFbyymRnk56uEKHwH6mtENCUEurA3QOGaF+4OLJDRKE9vWacX2N0oZR2XVargICnY8ppaoUlO46jHEdih3iiT4hiMhIcEiGo5YkI4jwPYe6umxaTv2pyVWy3SJLYOC8fZbH41cKekHYHq2bltLtvQ4vm0HlrJ8QlJqpJmwRHS94CuRcPyZhqjYSPJRm8+uS4XHDlasbx7SBjNb/AFvftPqhPFp7pU94IIPz/Opeb9FXaI7gtx7bunrclFv5FOa6HfRN2iNsqcCbM4oDPRomkqPhlAFQ/eeL/wCQeql+68rl2ZUJh4ohuMA46RxKld4AOPma1tqCXAojO6CQO09VOPUmzzU+knXG7tZ5LPR+8tCd9I8SOXnTXKhnG8M9matMla8amGwqskL4jpe0g+KMSVqKlHKjxJNDTr01s4v2pkh1qOIkM/8AEysoSf4RzV5cO+nyxsKZ3B098dLnX0UdOPmqq0ufjxHS52/qrkHC8qZupjNvT3UONOqYdQ62SFtqC0kdo40+9cMJkWmHMQkb6VpGeXBY/niubX+gU6KbhONzlykS1LRhbQQUlIB6ic8/lXVex6zoZpzmA2wr8hVzHmZNGXsNgqjlwPx5QyQUQtumb9+0GxDlndnNez7XDpAP17RQ6j08J6TIjNoMge8hXDpPPqP503kQRqKAiVDITdY4CXm846THuqHYcflWyHrGdbyY85gvKRwO/wCw4PHtqfUKpyraTdtTdfaLDim1tuNOJ5oXzFaxzwOZ6qeMnVlqnN4k25x0jkFpSceeaQpE/wBeWItvgNRkund3Wxla/FXZUTgOhUjXE8wk+NJciPoeZVuuIOQf08KkKDMRcIjchHAKHEfZPWKj19tLTzjaVbwQd3e7cUu6XklPrEcnhwWPyP6VUyWW3V3KxEd6ToUeyibxrN4mgJqkrCOE5oC320ZKsVhVvUIWsoAoCijKNAVUITtzRSayg5U1IhzRVnCTQ0R1XChIuRXE0l6hfSxZZhWffR0ae8nhSsU8aYmsLqJMpMJo5bjnKz2r/wDH61LCzU4JrzQTYzjmeHVW5iM/KVusMrcP3Rn51si3B+GMNLSU891aQofA11O6muJRuJcQ2n/loArTFdVW+LoiyIqbezuyVBUpQ9llJyEDtUfyFPXZTs9b1RKcuVzbK7VGXuJazgSHOeD90ZGe3OO2mBLiPMIadkbyXn/bCVe9u/aPj1VaTZZBS1s/sCGxhTrPSnhzUtROfmKy+MZLseD4NidltcAw2ZOR+JuGi1Kui9FIujCHXUdBa2fYbbaATv46k45JHdUpwbdFtzQaiR22UDqQnGfE8z51lviNwIUeK0MNsoCB5CuvNcE95cbK7hx6IuKEJ76ygFNSLkuNphXVsNzYzT6Ry3xxHgeYppr2TaVXJ9YEFSHM59lY/PGfnT4JzWAU9sj2/lNJpAPNI0LSdlgj6G2x977biekUfNWa59Q6Wt9ytUtDcGOiUG1FlxtsJUFgZHEfCnDWUmt13aVUi2zWpVw0gmalPtQJCXVdyFewr4EpqNtPOpvGmJNqUoB1CVIGew8UnyNWu2jaUajTZ0J5retd0QvdAHDCveT4gnI8qpxPgz9B6mfhv56RhXBWPZebPuqHcR889ldrwHLDmGI9PYrkvtLhu1tyG8j7hI8CdJtE0PNey82SlaFcj2pNPlmdZNTNITJbbEgDG46d1Y/hV1j/AFikm725jUObhbMCWRl6OSAVfeHf+fjTTdQppZbdQpC080rGCPKt+yzxC5ig/fkVIf7jWzBdxIQ0OJKncJHnika43C3WplyNa0I6dfsqdTx3R/F1nupr76yndK1lI+qVHHwo8WK9McDUdpTi+xI4DxPVQX3sAgMI/MVrB+VdtpmJgzUuLz0ZBSojqz10SW23F/oyFBxwHLrg5Z+yO4fnXJUTmgiipmnqFILSgtIUCCkjII663Z5U2NNzlbyoijlOCpHd2j9acoNZr2FjqKtNdqFo4oCccqwHhRSaalWChohVisBzSIToC8UBcB665gonrrN40iRdBdoql5FaSqszmlSLTLf9ViyHz/ZIUv4CmfpGG1MNwekpDpUA2Qrr3sk/lTtujBetc1tPFSmVY+FMTTt2Ra5ClO59XdwlzHEp7FY+Iq9hVdlQZFkbJec0TBcVvIekpT9kEH54rS4ix6b4hr1mf9RClb68/kn4ZpYdXaLg30i5TKkHrD5R8RkUjzL1ZbOhQtcZhyX9tCfZT3lR5+ArROkbilTBcdjaa919c9fU7O4SXQFqR1oB5Ajq4dVWi2Uy9/Qlg3lAutxgSjrCQtYSfPdPwqrk5t0IZekqKpMoF9RVz3ScD44JqwOw15j93n46H1vzAUOSV80MgjdaaB7QhOSBwG921z3HWaoL7iup+zUmnJLe8UrnMOh1pDg5LSFDzGa2UkaXket6ft7meIaCD4p4fpSxXC8l2J2QHhWVhoRwoSICKysNCKELMVlZWUiRJl9scbUFvXDkjGfabcA4tq6iP5ddVq2n7LkXhswLkj1e4sAmJNQMgj/uQescwe/naiuO5WuHd4yo01hLrR4gHmk9oPMGrGPkPgeHNPJNkYyVhjkFtK8yr1p69aLmdFcYq20A/RvJJLa+9Kxy8OfdXQzqOHJQlFwbLoH960F/McavJfdkzriHEwX2ZMdfOPLABI7M4wfMCoj1LsMtcdaVzdMoi9IopC4z24lR5/VVj5V1mL9oWEVIN/Bcxk/ZrU64H/I81XVc/TjeVNwd9XYGyB8zXHLvzzrSmYjSYsfkQjmfMU99p+itP6UitMW/pGbokpeWy66pfSMqynKSeBwoDOOIqOGmlJirlBO8htwNuJ7lDgfka24MkZDNbBQXP5OGcWQxvNlY3GbcbBD6QvsrWtlLfvPIPcniaBxsH2mzvo7OseVaxUigC77NlNzjY7TnwwaeiaaenmguatZ5toyPPhTqScVQyT8asxflRycUXNCo5xRScVBakQYzxNGCqKTmsFIhLlGzQHhQZoSUjZHOhTxNFHjW1pPGlQuhtGccKinUNvTa7xJjI/qwQpGepKhkD9KlxpNMLaHE6K4RJIHB5rcJ70n+RFWMc06lHINkzMA9QpTstqFweU9IPR2+P7Tzh5YH1R3muBktJcBeStaB9VCt3Pn1V1Tbq9LZRHCUMxG/cYaGEjvPWT3mr4oblVzfIILlMXeLot1ppRLqktstJHHHJKQO3+dWl2e6WGjtMRoDgT664S/KUDzdUBkZ7EgBPlUVbE9GibLVqOY3liKstxEqHBTuPaX+HOB3nuqwkR+zWuO/eNRT2YNjg4Lzjh4uqPutJA4qUcchk4rmONZhlf8A47N65+J7l2XAMJsERy5dr5eA7/mpd0THdi6cih0EFwqcSk9SVHI/n504jVVrv6Z0KPPLVo0k/JgoOA9Klhlax2hCUq3fAmnBZPTC0dN3U3W1Xi2LPNSUIkoHmkhX+WsR/CcwDWYyr/3tiOdWsKxNZTF09tl0HqkpTbNU21byuTL7vQOeG65un4U+ErCkhQOUHiFDiD51QfG+M08EeauslZILYQUasrKymJ5WVlDQZoSIKGircS22pxagltPErUcJHieVMS/7a9n+mVLRcNV2zpk82YznrDnhuthXzqRkT5DTGk+SZJKyMW8gJ+njTJ2lR3V2+FIQCWmXVBeOreAwfljzqKL56YukoKii02a73NQ5LcCIyD/iJV8q4NP+l5p3UD7lt1Pp5+1wJA3DJZe9ZQkH7aQkKHinOOyr7eF5gGvszX6+ipjiuIHhusf3xTP2z6SOotPC5RWyu4WrecCUjJcZPvgd4wFDwPbVfLJLYZkLYl8YMtHROn7PYryNXQnMx2XG3IUtmbbpKQ7FlsqC23mzyII4HsI7aq1tY0YnSmoS/Eb3LXcd51hI5Nqz7bfkTkdx7q3+CZtf8d/Pp9Qsr7RYAcBlx8jz+hTOudtetUtUd4ZHvIcHJaeoiuOu9u7OGGIclAkRU8UBRwto/dV1eHEVwnGTu53erPOuiNdFyYvql3TSPakr7kp/WnAk8aSrAz0cDe63FFXly/SlQHFZkxt5VuPZq2lXKi5ooXxrAeFQpyzNCM0Ums3u+hCcFBRsUUjNKlWDrrpY51z11NDlSpq7m6QNd271uwKeSMriLDv4eSvzB8qcLIxTZ1xqY2pkW+OEmRIbJWpQyEIPDl2njUkd6hSa6q3UX0ClbqSrsGaempNkmsdH6fiXy82V2LbpIG6VLSpbYI4dIgHKM5HPzxTNSjpVob+2Qn4nFXmSseNTDYUT4nxkNeKKuXaLA3pXTmm7YAGw3aozzpI/tHE77hP4lH4VXy7xtWbZNQuO2eDKk2pl5TUME7jDSc4zk8CpWASRk9XIVbzaLbmUyYbRQFNLhJYWnqKRlOPhTXgaptuz+IZj0JbjDDXq8WHEQAtbisBDSE8gSeHcMnqrjMXMMbnSNbqeeVrv8rBE8DI3u0saNwOtKGP/AEma5VEDqZVoVJIz6uHlZ8M7uKjrUmybWeklOftWxSG22+bjSkuJx2+yc48qm29a7vmrL6LNIVd9Q3+Qfo9LaYkqjQ4mfqyJCfbdUPrHISO6oHvur2ZMh9KdJaegllSkrAYceWCkkHLi3CSeB41vYcua83LRHl/I9lzGbDgs+GOwfO/XY+9prKwfZUM46iKcWnNd6n0i6lyx3+5W/HHcZfV0Z8UHKT5inNe9mF+0/cYtvvWlHfWplrTeW/2G7060RD/aqbBUMDrHDHhxpKtVgts4NIkJ6WK6d1i4xVlIUr7DiTncX486vySRlvxtseqowY8jnfhOo/Mf32U5bOvSvvky8Wiz6hiR5QmzWY65baQ2UIWClSsDhwVuK8N8dmLLWDXdrvceW+H0tNNynGWlEH6VCSAF8uR41SXT2ibVarqxJ6Z5SwoBK3iClrPAqwAMkA1b7Smj2W7ZFCSBFbTutpJ4q48VHxOTXI8WjxmuDohVrseGMyBGRkOtKt+2hWqwyrUl15KokyQWHnwDhj2CUqPcVADzqqmr/S31RcmyxYWY9ryXQXS0HFpy4QgDeyMpQE8ccVKV1ACrJ6y0MxJs0pKlj1dQBWBzaIPBac9h6qpzcdAWqTcHn+kfQlaySGiEpVx5gEHGedScIZiut0zbITOKx5LmgYzq7+iYmoNZ6j1Y6XL7frjcieqTIUpI8E53R5CkVCTkJQnJPAJSOflTtulgt+EKhtqj2/f6NEhe86/Mc5brKOsd/I0mz1N2Ce/b3dPhiZGX0bzd0C1PIUOYUgFISe7FdZG9umo2rj5oXNd+K73KcOltjOtdYEG32ZSGzx35LqWxjwJ3vlTzmeirruLEU825an3EjJYRIUFeAynGa4oti1DZP3OMrZzp64HVzBlWlFvcUxLeQnicKZcBQrHEAj5gipD0RtauFtkvt2yVdpghn+maUv69+cyke+Yr6gFLKRx6NfEjsrLy581nxRVXl9bP0C08PHwJPhku/Pf0ofU+CjLQM3UGzfVMOy36NJi2q5O9FuO8Wkuq4JcQoeznOAccwePKpV2q2Bu87KtTT1t5ftDkWS0rHFOXChfxSv5U7LvNtesUuy2WW5NqnFMhpK05CgcFKsdRzx7Qa775bhL2M7RUqGVOQFqGfuJKgfiKxn5naZEcunS6xfquhGF2GHJDq1NINeCovyoyEqWpKEjKlEADvooytQCQSVHAA4k0+L1sr1lpHTsPVFwtKmbW6oYeStLhZUTgBxI4oyeAzwzw4GuwfKxhDXEAnkuEZE94LmiwOaMyyI7LbSeSEhNGJrlt88T4wcwErB3VJHUa6DWe6wd1M0oCcUYHIrUTRwqmpyNmg4UBNZvUITmxWHwrN7NYo8KRFIqTxrsZ6q40DiK7WeQpyau5s03tDW1nUu32wQZiQuMbo2FIVyKWk74HhlApwNcabek7gjTe3jT8987rAubClKPUlwBBP+Y0432b9POinR12jL5WE5tRbddTXW/3Q6liGXoqbKcabjFhKeha3lJBSoDJJTxIV73VjhUPLhMRdVohxnQ9ERObQ04DnfbLid0+aSKsrF0a2ZOs7XOiJdgxpHqDoJxwKlEY78BJB6uFV0uFjXpPWwtbjgdMOazuuD66N9KknuOCMjtqHAkhJeyMUQOnI7c/NanE8eVjI3yO1AnmeY7x5dy9ErnBauerG4r7YcYS3laVciBk4+YppbQ9larhYpf7HukqEoDeVuIStwI+sEKPunBPHicZp9w09Lqu6ukf1baUDzx/KnBiuLZK6Nwc3ouwkFjSe5Rf6NEKybMItwtrseI/Gdf6Zqd0YTLTn6jvU6AfdUMEZIKeuoS2w+iteVaxud00K3Cu1huT65KGfWkMPxFLUVKbKXCApIJOFAnhwI4cbEXDQxRPVNtTiGwv+siucEHt3T1eBoDY7m37KWFYHY4MfnWtFxqeJ2rY33rJm4FizflJamh6LGxZrZDcLhqrWd1hC/SYphRoEd7p/VmSoFRWseyVHdSAEnAAPHjw5dqGyyHqPXT190NbLdFVIU2qcwuUW2JyM+2VthshLmOKVpPPmDT9Y0vOkrHTuNxm+spPSLP6D5054NuYtzPRsJI61KUcqUe0mopuLzyEuNBPh4RjQbtJJUCTdk7Vp1hMZC3HLM00l1hTnvLUoHCT/CQSfKpk0aor01byr3tzjSPfXg9eJKvqoIQPIfzpf0yx0FkiN9gP5mqE0zpQNS1hGGMFdVq1io/uxdcc+hNQzbdkSLrd7zuJ3oTUQuw2S5uBx45CW1Kwd1II4nB4Ed9ThqFou2G5IHElk8Kb+mXuiuoT1OpKP1H5UsM7ogdKaYw9h8E09gmzyBs+1FKu+tocGdqMoSliU3J6RMMccoaaKEhCeXtZKjx5cqY3pEejlL1hru5aw0I7BuEe8KD0u3OviO8y/gBSkb+EqSrAVzBBJ5irF3Ozxrs1uvgpcT7jqDhaPA/pTXd05eIKz6u4zLa6iT0a/PqrRh4zPG7VsfBZE3BcafmSCor9Gn0epug9bxNZ67kw4KbShfqFubkCQ6p1SSnfWUZSlKQpWACSSc8Mce3b/oy3bTNbRrhBTHtQhNlMd63J/pkhwn2VuL5JSkj2UJyeJyoZwJDVaL7ISR6m2hXUXHxilHTmjE2qV6/NeEqdnKcDCGz2jtPf1UsvGJ3u1Gh5JYeCYsI3JcUj6U2ZM2u3Q0XmUqfKbbSHd1AaQpWOJIT39mBSbqOIGNBbQ4mMBFskgDuDTlSoRmo22hrEHTe0NfJKrI+58WiP1rNjeXytvvHutKQ1C8eCons7etdtuz17vAK4lojmShkYy8+SEtIGevJJ7t3PVU27MNo2qNok+86V1OgK0zfLRKaisBhKW4ykNlaSk43jkA8VE5IBqGdluj29W6hSmVuqgQEB95sn+s44SjHYTz7h31YqDBVpvVGr73KQGWbVYX7gnHLLrO62B4kkY7q6ziT4u0LCLfW3h3V42uW4ZDKccSE0wE/PvvwrZVa0u4refSTkFCVHx/0acKjTf0u2U9Oo/VSlHnS8avTfnKw2clrJowOKIqgSrBqEqRbs1mRWveFDvUiE6CawkYrXnNBmlQtiFcRXayeVJ6Fca7mVUoSEJSapi7SYS2pEC4skpWQWisdSkneSfz+FPdlXCk/V8L9oacmIAy40npkeKeP5ZqSN1OCY4bKxUu7QbtswGtYwCnbwzHmy09XTNMlCx8UEVRl6dJlzTdJalLdkvGQpwn3lb2T86tR6NM9rU+zLUulZrgKYkkFkKPJD6TgeG+hQ8VVWDUlpl6euM2xS0FLtvccbGRgkHkfAgA+dUuFxiGeaE8wdvL+0tnikpnxYJRy3vz2/lel9mfS7eriof2qG3B3jA/nThzio70lcQ4zZJ5V7EuDGUT3LZR+tSEa414pxBXYHcNd3gI1ZRQKw9VNTaRqI64llpbquCUJKj5caMKaGvNRm2otNjhpS5etQyfVIjaz7KUpG+66vHHcQgZOOJJA4ZyHsYXnS1Ne5rBbuSRlOlxS3FcSslR8TT8tjXq8CM2eBSgZ8ab8yyR4T1vAcUUuOhCys+91+WcU9rfHjvhReXhQPBGcedAGo0FNPI0NBSdKb6eM83/eIKfiKj+E6Y0hp7raUFHy51J9wYYYUksryTzTnOKZcayM3B65fSqSlDxQhSeISeeSOvGeVJWk0UsEjS0nonYFBQBSeB4jwoedM/QWqP29DuFulIDF7sMlVvnx0qyErAyhaTzKFoIUknjzB4inhQ9hYdLlAxzXjU1ByoaIaNypqdSGok22zEsaG1+sEDFlU1nvUpKf+6pYUsISpSjhIGSe6q9bfLir/AHVauezhUxUZkeCpCDj4JqzhN1ZEY8R7qLK2xpX9zSqsbLri9Z9cWhaMhmatURY+0lQ/RW6ash6Sl3jWDZpGjskpumpxEjO4PEx46d8+W8pI/FUDbDtMydVa9tfDEG1lUh1w+6knOMnx4+CTTk9KK/i/bTYtpjLJh2iGzGbT2LcAcUfHCkDyrq8iNs3EWAf6iz9PouWgldDwt9/7Gh6b/VRzZWCzAQTwU4Ss/p8q71cqEAJSEpHADAFEJq252o2shooLWs8aJnjWK4nNB11GSnI+aNWsHlRs0ITl86zPCiBWaEHNKhGHCutlXKuNQxW5hfGhBSswa7RuupKFDKVgpPgeFJjK67kKpyaub0bnFo1zftObxSLnbX2U8f7VlaVoPyVXVt/jeuQ7TdH47aZ6XzGeeCcLWNwkBXbxB889tM/TOoE7PNsEC9vpPqjUkuO462XUlKiPDeJ8qlj0jHrde9OG5WlZcjrfZkKUE4GTlJIPIg7wPCqc4LOIxy1s4D15fstvEcJeFyxdW7/X91JezK5/tLZ7pB0nibW03nvbKmz/ANFTTapXrkBl0n2sbqvEcDVadh08yNlNkIPtwpUuKe7DgcHycqctIXEOOORycB0b6R2KHMfD8q5nOi0Tv8z7rp8OTtcSM9QB7J4ZrKCsNU1IsBxUBbZL67pTbJs8vDpCYfqUyK0tQyhLyyOB/iTgVPanEtpUpRASkZUScADtJqtHpCbWdnV0syrJ0wv9zZXwahEKZbPXvPcgRzG5kjzq/wAOjc+amtJBBBrxFKlnSMjj1OcBRBF+G6RtY+kuhNyctc60TWWGHRiQhsJyR9ZIJyR58eypk0TtWtt+s8eTIfDrax7EpobyV46lJ5pUOv8ASqCytUXSSwuKJbyYasgNKX0h3ewqPE0bTurrzpV5xy1TVMpc99pSQttfYSk8M9/Ouhm4Cx8QDNneaxIvtAWykSfE3yoj9/0V+Nb7WLZp+zSJTEhLbaBhUl0FIRnqSOalHqFQzov0lVKuCbZCtE1yE64T6w40FAE81KwcgcO2q16i1XeNVSEPXWYp4N/1bYSEto8Ejhnv51sY1bcQ0iLKkPvQeS2W3OiUpPZvJGQKIeAsZGQ8W4/p+6JPtBql+DZo8Lvz7vlauJsIvK9W7Tdpuo2Af2e/6pGLg4JceQFZI8APgRVgedV/2B7Udm7WnoenrZKRZriVby4k/DXSuHnuOZ3V/He7qsBnHMVznEGubOQWloFAX3AUtvBc10VtcDZJNeJtBWc6ysFUldSRqWZ6rblNpOHHzuDw6/l+dVp9JGd0OzduOk//ACbqwg9+424s/pU36tuXSz1IQcpZHRp8es/67KrV6Ts7o7DpGFn2nX5ctQ7QkIQD/wBVanCItWUw+PsLVPiz+zwHjvHuU6thFoLmibLBjNIaXdFqelOpHtuI3zwJ7N1I+QqvGoborUe0e/3NZ3unnyHR/CFFKfkBVm9L6ptOy7ZMxcpT29cmrchtlndwekKMpSD3qOTjqHdVTtOtrW7IfXxJG6VdpJya2+HgulnnI2Joev8A8WDxhwZDBjjoLPoP5S+o5rUvhRycitSzV4rEAWs86wjlQczWwDIpqVExQ8qHGKykSpw8qADFDnFZmnJtFHIrGjhVE3sigBwaEqU2VUoNKpGZdrvacpUhC5tRacY1AwjeV0UlsHo3QM8OwjrFM6TYdTW21yYQlOKtQTvuMtyfoyE8c7h8M8qkVDlC6lLrSmzxSsFJ8CMVI2Qjbmm0RyNJy+jZPEnRWpYGfag3FmSB911soPzbFTRbZ6rfMafHJCgarT6OFzNs1zd7A6cftWA6wkHreZV0iPPCVjzqw2/vjIrnuKxVkvHQ0f7812HBZtWI3wsKamXUvNIcQcoWApJ7jTT2lbQ7Xsx0u/e7nvOneDUaK2QFyXSCQgZ5cAST1AHuB2aHuZl25URasuRTgZ60Hl8DkfCqremJfnZevbPZt8+rW63h7czw6R1asnx3UJFZ/D8MZGSIn8uvkrHEss42OZG8+QUbbRNtWrtpLrjdzuKo9qJyi2QyW2Ejq3hzcPerPgKjvljsFYeFOSwWi1SXU+vSX5Tx92DbWlOuK/iUBgeXxru2tjxmaWCgO5cOO0yZLcbPeSkOJDkXCQmPEjuyJC/daZQVqPkONOG47NtYWm2/tKZpu5NwR7zwZ3wj+MJJKfxAVKdqi6jtsfcsmgLuzFVzBQljf8cnePnmlOFrW96RkCTO0/qSxO8vWGWCtJ7iU8x45rPk4hLf4TQfmL/T+VsR8HhDLlkIP/qa9SP2UNx9mespNrTc29MXT1FYyh1bO50g7UpVhSh3gGmzIjvRH1sSGXGX0e826kpUPEHjVhpOqtRapkrmQtL6ju61f8XIa6MHwKuqky8w7zcIxGodA3tbCRwcDIfLfeFJO8nypY+ISXUrR8iL9/2SS8Ih03E834g160oH3QRggEHqNSts19IDVuzp1iP625dbEkgKt0xwqCU/8pZyWz2c09opiX232yI8s26av2T7USY2WnkeGRhX5+NIwq8+OLJZT22D3rIDpcWS2GiO4r1C0dq+1a605Bv1neLsKWnIChhbahwUhY6lJPAjz5GlS5TU26C/JUR9GnIz1nq+dVZ9DO+Oqb1ZZFrJZbLE1tJPBJVvIXjx3UfCpz19dcuMW5CuCfpXMdv1R+Z+FcHmYnYZLoRyHsu7wcn/ACMdsp5nmmq++p9xTiySTx41XH0m5vT60slrRx9QtLQUn77y1OH5FNWMjMKlSmI6TlTy0oHmcVUXaNfG9Y7WL/c2TvRVTVIZP/KaAbR8kA+da3B4/wAcv6NH9+qz+Py1jhn/AHH2SJMZvN8caVdbg88Ghuo6Z0ubgHDCRyFKMdhuM0lpsYSn599bs4rXnFbheSK6LlaJNncoVGtKzijKVWhRyajKcjI5mt4GBWlsYNbuQpEIquFADigVQAihKlvfz11m/XPk9tDvE0qRdAXQKXWkLxQFWaELpZe40oNO8BSKFYVXW09y40BIUttu10BzNJLb1b0vUqRNibcZOideWzUUNOVsPtzEAclKSRvp8xkfiq2b0qLIU3LgLDlumtolRVj6zTg3k/DOD3g1V3VMNE+1OKUpKVx/pUKUccuY8x+lPXYdr1My2jSE5zEmJvvWxaj77Z9pxjxBytI71jsqrxHHM0YlbzbsfL+Fq8HyhDKYXcncvP8AlTzaLu7ZpqJTIC+BSpCjgKB6qrX6QduvN72iG5iHIkidGaShTDSlAFOUlHAHGOHxqdRIGM5BHPIrlZWZEtOSfpFgHwzWZhynHl7UC9lu52OMqLsya3XFsC2BQo9kVdNX2mLKflqCkRZLYcCEjkD8845nhyHGcXNCWmE0f2NEi2sAf1bDSW2z/hAxSfp3UzcBsRJYPQA+wsDO5nqI7KX5mqLY1HUUvJkEjAaQM73cc8hWdlTzzyFzzz9FbxYosZgEYqvVIcW3z7M/07sEvpxgFI3xjtBFKH7bQ6MKtz2OsFP/AIqENVN3eG+ssT5zFtWr6MRZC2w3904PwJ50212S7TxviVfZAPWXHXBUzMKxZf8AopXZpJ3ZfzVlhe22xhNufJ6gEf8Aik6Xb5t0fVITEEVvABU57AHeTVeE6euUQ76nr2zjr33UfPFOzRzVwclMvSnpEi2tKCi3KeW50pB5DeJ4dppJMINbYffyQzMINhtHzUyJ2fWOa3/7zb4d1URyksJWgeGQTVc/SG2CNwY7V+0jbENx2vYfhxkAcO0AcyPiRw6hVno+qbY+0FqkBlXWhaTkfDnTY1LqBN2R6owFeq5yoqGC4fDsqPDyZ4JA5vIdOigzMeLKYWv5nr1VZfRkTdtN3293QxXWWFRkRymQ2UB07+8RxweGOY5ZqcZUtyZJekvHLrqipX8qbrL6mpAUVE4O6cnqpRLxUQAMknAA6z2Vdy3meUykVaiwoW48IiBulwaw1MNG6Nvl9CwmUyyY0LPNUl0FKMfwjeX+GqjadjbqXX1fwJJ6+00+tsut06wvsay2t4O2m1KUlLiT7MiQeDjo7UgDcSexJP1qbTLSYzKGke6gY8a2sOA48Hxc3b/LouZ4plDJnpv5W7fut2a1qNCVYrUpdTEqigWqtW9k0Cl1pJyQaahdbauFbC5XMkkUO930IW0rzQb1aSrvoQqkQlisHjQZrAaVCOMms5UXNBnNCECs0KHCk4oCcURVKgpQaezXSh2kdtwg1ku5CFEce5qSMJHaeqlG5oJp2Wq6ev6ovUDTVoYXJmy30MNst83XlHCU+Wf9Yrv2w7PHdi+0M6bZuLj82BFhyVS2/ZIfW2FqKMcQAvO714xmrG+glslF2vFx2kXRorbgLVDtm+OCn1D6Z38KVbgPapXZUCbUtbK2l7ebpfwMsP3VEaKgD+waUGm/iE58VGrTXaXFo5AbpgZqIvmSnVoXaONRtCLLUhq7gZWgDCH+1aR1HrKfMcOT7i3VLLza1IPsqB4HvqCtW6FegSF3SyJWgIVvqYbJCmiPrI68d3V1Us6P2mNXANwb0tLMr3USTwQ7/F9lXfyPdWXLiskb2sPLqO5dNDlPhd2GVseh6FWaRhYBByk8Qa3DCsAczTa0tdkyY6IbqsPtD2M/XT/MU5R1YrCe0tNFbAN7p92ZuxQ2ElL7Dj2PacewFZ8DypUN8tyeHrzQA7FVG+/vc+da5EhEWO4+4T0bYycc6qmDUdypA+hyUmpvduUcCc15qIpNvaLJLjKU86wlzHsuNEFefAc/A0wYstEyO2+0TuLGRnnRt6gY+k80a7RccK1vrTHZcdWcJQkqPgK2U0dY31qPHcih1CEJG8+4pWEoSOon86txsL3BoUbnAC0jruW+SUtqyTniaizaPtRcQiRZrU/l5aS1IkoPBsHgUIP2iOBV1DIHEnCPq7aO9dFm16f6QodPRqkIB33c/VQOYB7eZ7q4ZGz02bRV0uc9G9OSlvdQDlMcKWkc+tR5d3zrfgxWRFr5uZ5BYWVlSTh8eNyANn6Bc83ZhdrZsusO0VhwPWi4TX4LoQggxHW1YRvHrCwFYPURjrFcEWWJbCXBwPJQ7DVvPQ7bt21XYxrzZffUBcFl4OIUB7SESASFp+8h1sqB7SKqJqDTly2e6vu+mLujcnW6QqM7gYCiPdWPuqSQodyhV9516mnmPZc8PhojkUZS8VpUqgK61KWSaqkqVYVZoUJoqU5rcBgUiVDis50XFBQkR+VFzQZrKEqWSMUGcUUcaylSI29RSaAmik0IRs0GaDNATQhYo0mqhTNRXu32S3tF6dLeRHYaH13XFBKR8SK7nHA2hS1ckjJqePQf2enVm1KXqqY1vwtNM9KgqGQZTuUo/wAKN9Xju1NEdIMh6Jj9yGq8mlNIRNlGyiLp+3YLdltqwXAMdK6EKUtw96llSvOvIrSrpTqWxPqPH1xhZP40k17P6gjmVYbowObsV1A80EV4vWBstXy1tqGFIktIPiFgUmNux9p52kZ5q1mr9NqCnbjDRkZKnm0jl94fr8ahbU2iIt3K5UPdjzTxVw9h0946j3jzqz8JXrMOO79tCT8qYOsdImEV3CC3/RTxdaT/AGfePu/l4VzmDmujdoJ3/uy77Ow452fELCr3ZtZX3RchuJLbcdjNn2WnVEKRj7C/04jwqa9ObcrTObQiS+lDv2ZB6Jfx9001rjamLg0W3mkLB6ljIP8Artpkz9CQys9Et6Or7Pvp+fH51tOGPk/9QUfBYHY5eLtEdTe48/VWXj69tbyApPSKB5bhSsfI0Z/WVuebU2piQpCuYUgYPzqqKtCy2z9DLZPiFJPyoh0bdv8A8trH/wC1f8qh+7YOkid/n5I5w/qrYNaytrDYQiO+2hPIJSAB8655W0OzREFTzoaA63HEI/M1Vf8Acy6HgZTPm4o/pWxrQTylAvTGh/A2VH54o+7scc3o/wA/KOzYf1Uyao29W6K2tq2EyHCMfQcv8Z4DyBqH5V01DtEkhkDdiBWejRlLKO9R+sfjS5adAwUqSpwOSMfWdOE/Ac6kax6eXLfahQmkp7TjCUJ7TjqqTtMfFH4Q37ykGLlZZ/HdTe4dUk6D2etQH0pjp6ecofSSljggdeB1D5mnVtgt7Vs2W3JhkcC6wFKPNR6QcTUl2qzMWmIlhkZ61LPNZ7TTA29fR7N5g+1Kjj/P/wCKx48t2RmRknax7ranxWY2DI1gr4T7Ls/2fctTe0LV0QH2HbQ26R3ofAH/AFmnH6e2yxKf2RtGgM4USm23MpHPmWHD/mQT3opvf7PqIpev9Xy8ew1aW2ie9TwP/ZV4No2iom0TQ9+0vOwGLpFWwFkZ6NfNC/FKwlXlXRyv7OfUuDY3VHS8dmHi82lR58j41uSmtS4EqyXedaZ7RZmxHlx321cCh1CilQ+INdeQkUkjdLjSGOsLBwFATRSc1lRJ6NmgpRutllWf1X1lBT6w0HBw5HrT4jh8aTqRCysrKylSpSyaHNE3qEUqahzWUHKiLWEpKiQlI5k0IRycVrW4EJKlEJSOs0nSbu2gENYUR9ZXBIqVtl3oxbRNra2Johmz2BzB/aVzSUJUntaa95zx4J+9UwioW80Ewv6N3URz7ih1pTTeSk+8s8BivTv0RtAfuJsVsq32ejuN9zdZO8OI6QDo0+TYR5k1TrXuwOx2TbnorZZp+VMnSJKGDdpsgjeUXFKWshA4ISllBOOPvcSa9No7DUVhphhCW2WkhCEJGAlIGAB5Cm5DmhjWt67pYwS4krXOO7BknsbUflXj7rCxHTG2C7WkjdTEvZCP4FOhaf8AKoV7Cyk78Z9P2kKHyrzM9LWwK05tUteo2m/obpFafJ6i6woJUPEpDZ86MU/mb3pz6DmuPQqX9KOdPZ2hni0pTZ8jn9aW1NggggEEYwRzpm7PrgiSxIS2rLbqUSEHtBH/ANU+cVxWQ3TIQvTYnBzAVFWrtHG2qXOhIJhk5W2P7E//AM/lTQWwh1O6tAUO+rBLQFJIIyCMEHrFR5f9EKQ4t+2pyM5MfrH8P8qu42XY0vPzVeaDqFGjlnQT7CynuPGtP7Fe6ltn4inA4wtlZbdQpCxzSoYI8qLud1aAld3qmYmlIKLK8T7TiAO7JrrZtLLWCrLh7+XwpU3QOfDxpWtWnJ13WkstFDPW84MJHh2+VNfMQLcaTmwtvYJMt9sfuUpuLGb3nFfBI7T2CpZsdjYskQMtDecVxcdI4rP8uwVsslijWWP0bAKnFf1jqveWf0HdSru4FZORkmT4RyWhFEGbnmtBFRN6Qqt3Z4sfanRx81GpdUOFQX6SV4bjactVryOllyS+ruQ2k8fisfCpOGNLsuMDvVTi7w3ClJ7vdS9/s+rGY9i1belJx65JRGQe1LSQT/mc+VXS51BPoqaUVpHZZYoTrZRKdhpmPg8w4+ouYPgCkeVTtiumyDchK4CIU0LzN9NfQX7nbYFXyMjo4OpmBNBSMASEYQ8PE+wr8ZqviJrjS1tyG1JWg7qgRhST2EHka9H/AE39CJ1VsccvDbe9L03JTMyOfQL+jeHhhSVfgri0Nsu0N6S2xDSV31DbUpv6YIhO3aEQ1LS6yeiUVLxhfuA4WFDjVgSNMQLx4KMsIedK8+EOpcTlKgR3Up2S7fseaiT6qxI3SODickd6T1HvqZNqvoaa72fF64aeB1PZUZVvw0bstpP32eO94oJ8BVfUS1tLW3IQpK0K3VAghSSOYIPI0hiDhbDaNdbO2Uoat1bFegsRozDMn1lsOkvp3g2Dy4fa5+FR6DRULS4MpUCO6jcqhqtlJdoaysrKRCUDwoilAAknAHWa4pF1bRlLI31dvIVIuzH0etoO2JbUm324w7Is8bpcMtR8fcHvOH+EY7xU4iNW7YKMv6DdRxIuzbYIa9sjmo8EipL2YejhtD2wLZlRbebdYlnP7UuQLTJHa2j3nPIY+8Kuzso9EDQezksT7kx+8l9bwr1q4NjoWldrbHFI8Vbx76sGEhIAAwBwAHVTTO1m0Y+aURl35lAeyf0R9A7MyxOlxv3hv7eFCdcUAobV2ts+6nxO8rvqfMdXlWU2NoupU6O0Dqa/qWEfs23vyEk/bSg7o81YFVy5zzuVMAGjZVb9HqF/vI9KDaltDdBdhWp5yDCcPLeUeiSR4NMn/HVzKrz6F+kFaZ2IW6fIT/TtQyHbm6oj2ilR3G8/hQFfiqwuadObeQOmybGKasIyCO3hVN/S30f+8Gy925tN70vT0kSgQOPQq+jdHwKVfhq5GaijU1pjXZq8WmagLhzEvRnknrQsFJ+Rp2O7S60kgsKkOw3UIegQGnFe3GWYTmT9U8UH5geVWAFVC0YxL0RtAu2l5xKH23nIqs/3rSjuq8xk+Yq2NpnJuNujyQRlxPtDsUOBHxrB41B2c2ociu24Hk9tjAHmNvRdwrnkt4wvyNdINCpIUgpPXWONitgpIfhsS07shlt0di0g1wK0xZ1nPqDQ/hKh+tKx9kkHmOBrN4VMHOHIqPY81wR7FbYqgpqCwlQ6ynJ+dKacUTIozQK1cvZFNcSeacK6LcngKGsJopVUaktFUcDlVadSwlbWPSAtem2SVwmZDcJZHEBtvLj6vkseQqfdWX9rS+m7neHcbsJhTiQfrL5IT5qIFR/6GuknbhedR61mgrWyPUWHFfWdcO+8r4bo/Ga6HgUNF856bDzK5b7S5PwMxx13PkP7+ivdo1tKWZSkJCUbyUJSOoAHApz0gaSRu2xa8e+6fkAKXq0H/mK5pvJJuorJF1NYLpZZqd6JcozsR0Yz7C0lJ/Oqt+gvcJVos+vdB3E7s7Tl3JKFcxvgtr8t9kn8VW251VayxP8Ad36bN2jJRuQNeWYymxngX0YKvPLTh/HUkZtjm/P0SO2IKtVUVbU/R30FtbQ49erSmPd1Jwm6wMMyR/EoDCx3LBqVM1maia4tNhOIB2K8y9qfob682eF+fYUnU9lRlXSQW8Sm0/fY4lXigq8BVf25qm1qbfQpK0HdUMYKT1gjqNe2lRRtS9HbQW1pLj94tIjXhQwm6wMMyQfvHGHB3LB8qstyA7aQfNRGIjdi8r0OJcGUkEd1GqcNqfod6+2dqfn2RB1NZEZV00FsiS0n77GST4oKvAVATc4oJQ8khQODwwQe8U4xWLYbCQPrZ2y//9k=';
window.MINTU_DEFAULT_AVATAR = MINTU_DEFAULT_AVATAR;
let mintuAvatarSrc = MINTU_DEFAULT_AVATAR;

function openAvatarDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('No IndexedDB'));
    const req = indexedDB.open('satyanarayan_agent_db', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('assets')) {
        req.result.createObjectStore('assets');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveMintuAvatarToDB(dataUrl) {
  try {
    const db = await openAvatarDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('assets', 'readwrite');
      tx.objectStore('assets').put(dataUrl, 'mintu_avatar');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try { localStorage.setItem('mintu_avatar_data', dataUrl); } catch { /* ignore */ }
  }
}

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function safeAvatarSrc(src) {
  if (typeof src !== 'string') return MINTU_DEFAULT_AVATAR;
  const trimmed = src.trim();
  if (/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  return MINTU_DEFAULT_AVATAR;
}

function applyMintuAvatar(src) {
  mintuAvatarSrc = safeAvatarSrc(src);
  document.querySelectorAll('.mintu-avatar-img').forEach((img) => {
    img.onerror = function () {
      this.onerror = null;
      this.src = MINTU_DEFAULT_AVATAR;
    };
    img.src = mintuAvatarSrc;
  });
}

async function loadMintuAvatar() {
  let saved = null;
  try {
    const db = await openAvatarDB();
    saved = await new Promise((resolve) => {
      const tx = db.transaction('assets', 'readonly');
      const req = tx.objectStore('assets').get('mintu_avatar');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    saved = lsGet('mintu_avatar_data', '') || null;
  }

  applyMintuAvatar(saved || MINTU_DEFAULT_AVATAR);
}

function renderChat() {
  const container = document.getElementById('chat-messages');
  const safeAvatarAttr = escapeHtml(safeAvatarSrc(mintuAvatarSrc));

  let html = state.messages.map((m, idx) => {
    if (m.role === 'user') {
      return `
        <div class="flex justify-end">
          <div class="max-w-[85%] rounded-2xl rounded-tr-sm bg-amber-500 text-slate-950 px-3.5 py-2.5 text-xs sm:text-sm font-medium shadow whitespace-pre-wrap">
            ${escapeHtml(m.text)}
          </div>
        </div>
      `;
    }

    const welcomeBanner = idx === 0
      ? `<div class="flex flex-col items-center text-center pb-2">
           <div class="w-24 h-24 rounded-2xl overflow-hidden border-2 border-amber-400/80 bg-slate-900 mb-2 mintu-hero-avatar">
             <img decoding="async" src="${safeAvatarAttr}" data-avatar-fallback="1" alt="Mintu AI Agent" class="mintu-avatar-img w-full h-full object-cover object-top" />
           </div>
           <p class="text-xs font-semibold text-amber-300">Mintu &middot; Satyanarayan Jewellers Agent</p>
         </div>`
      : '';

    return `
      ${welcomeBanner}
      <div class="flex items-start gap-2.5 justify-start">
        <div class="w-8 h-8 rounded-full overflow-hidden border border-amber-400/70 bg-slate-900 shrink-0 mt-0.5 shadow">
          <img decoding="async" src="${safeAvatarAttr}" data-avatar-fallback="1" alt="Mintu" class="mintu-avatar-img w-full h-full object-cover object-top" />
        </div>
        <div class="max-w-[88%] rounded-2xl rounded-tl-sm bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 shadow-sm">
          ${renderMarkdown(m.text)}
        </div>
      </div>
    `;
  }).join('');

  if (state.ai.isTyping) {
    html += `
      <div class="flex items-start gap-2.5 justify-start">
        <div class="w-8 h-8 rounded-full overflow-hidden border-2 border-amber-400 ring-2 ring-amber-400/40 animate-pulse bg-slate-900 shrink-0 mt-0.5 shadow">
          <img decoding="async" src="${safeAvatarAttr}" data-avatar-fallback="1" alt="Mintu thinking" class="mintu-avatar-img w-full h-full object-cover object-top" />
        </div>
        <div class="rounded-2xl rounded-tl-sm bg-slate-900/90 border border-slate-800 px-4 py-3 flex items-center gap-1.5">
          <span class="w-1.5 h-1.5 rounded-full bg-amber-400 typing-dot"></span>
          <span class="w-1.5 h-1.5 rounded-full bg-amber-400 typing-dot"></span>
          <span class="w-1.5 h-1.5 rounded-full bg-amber-400 typing-dot"></span>
        </div>
      </div>
    `;
  }

  container.innerHTML = html;
  container.querySelectorAll('img[data-avatar-fallback]').forEach((img) => {
    img.addEventListener('error', () => {
      if (img.src !== MINTU_DEFAULT_AVATAR) img.src = MINTU_DEFAULT_AVATAR;
    }, { once: true });
  });
  container.scrollTop = container.scrollHeight;
}

async function sendUserPrompt(text) {
  const trimmed = text.trim();
  if (!trimmed || state.ai.isTyping) return;

  state.messages.push({ role: 'user', text: trimmed });
  renderChat();

  const localActionReply = tryHandleLocalAction(trimmed);
  if (localActionReply) {
    state.messages.push({ role: 'agent', text: localActionReply });
    renderChat();
    return;
  }

  state.ai.isTyping = true;
  const submitBtn = document.getElementById('chat-submit-btn');
  if (submitBtn) submitBtn.disabled = true;
  renderChat();

  try {
    const hasKey = Boolean(state.ai.apiKey && state.ai.apiKey.trim().length > 10);
    let replyText = '';
    if (hasKey) {
      try {
        replyText = await callGeminiAPI();
      } catch {
        replyText = await callFreeGeneralAI();
      }
    } else {
      replyText = await callFreeGeneralAI();
    }
    state.messages.push({ role: 'agent', text: replyText });
  } catch {
    const fallback = generateSmartOfflineFallback(trimmed);
    state.messages.push({ role: 'agent', text: fallback });
  } finally {
    state.ai.isTyping = false;
    if (submitBtn) submitBtn.disabled = false;
    renderChat();
  }
}

// =========================================================================
// TAB, MODAL & MODE SWITCHERS
// =========================================================================
// Deep-linkable customer views (used by the PWA shortcuts and share links).
const VIEW_HASHES = { rates: '#rates', products: '#shop', charts: '#charts', news: '#news', tools: '#tools' };

function viewFromHash(hash = location.hash) {
  const clean = String(hash || '').toLowerCase();
  return Object.keys(VIEW_HASHES).find((view) => VIEW_HASHES[view] === clean) || null;
}

function syncViewHash(viewName, skipHash = false) {
  if (skipHash) return;
  const hash = VIEW_HASHES[viewName];
  if (!hash || location.hash === hash) return;
  try { history.replaceState(null, '', hash); } catch { /* ignore */ }
}

function switchAppView(viewName, options = {}) {
  const isAgentAlias = viewName === 'agent';
  if (isAgentAlias) viewName = 'tools';
  const views = ['charts', 'news', 'rates', 'products', 'tools'];
  if (!views.includes(viewName)) return;
  state.activeView = viewName;
  if (viewName !== 'news') { clearTimeout(newsRefreshTimer); newsRefreshTimer = null; }

  // Show brand + city + INR/USD header bar ONLY on the Rates screen
  const isRates = viewName === 'rates';
  const appHeader = document.getElementById('app-header');
  const ratesHeaderBar = document.getElementById('rates-header-bar');
  const desktopNavBar = document.getElementById('desktop-nav-bar');
  if (ratesHeaderBar) ratesHeaderBar.classList.toggle('hidden', !isRates);
  if (appHeader) {
    appHeader.classList.toggle('hidden', !isRates);
    appHeader.classList.toggle('md:block', !isRates);
  }
  if (desktopNavBar) desktopNavBar.classList.toggle('border-t', isRates);

  views.forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (!el) return;
    const isTarget = v === viewName;
    el.classList.toggle('hidden', !isTarget);
    if (isTarget) {
      el.classList.remove('view-fade-in');
      requestAnimationFrame(() => el.classList.add('view-fade-in'));
    }
  });

  // Desktop tabs
  document.querySelectorAll('.app-nav-desktop').forEach((btn) => {
    const active = btn.dataset.appView === viewName;
    if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    btn.className = `app-nav-desktop relative flex-1 inline-flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs transition-colors duration-150 border ${
      active
        ? 'font-semibold bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'font-medium text-slate-400 hover:text-white border-transparent hover:bg-slate-900/70'
    }`;
  });

  // Mobile bottom navigation (Rates elevated in exact middle)
  document.querySelectorAll('.app-nav-mobile').forEach((btn) => {
    const isCenterRates = btn.dataset.appView === 'rates';
    const active = btn.dataset.appView === viewName;
    if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    btn.className = `app-nav-mobile relative flex flex-col items-center justify-center ${isCenterRates ? 'gap-0.5' : 'gap-1'} transition-colors duration-150 ${
      active ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
    }`;
    const ind = btn.querySelector('.nav-indicator');
    if (ind) ind.classList.toggle('hidden', !active);
    const lbl = btn.querySelector('.nav-label');
    // Toggle only the weight: the label markup owns its own size and rewriting
    // className used to inflate every tab to 10px.
    if (lbl) {
      lbl.classList.toggle('font-semibold', active);
      lbl.classList.toggle('font-medium', !active);
    }
  });
  const ratesFab = document.getElementById('mobile-rates-fab');
  if (ratesFab) {
    ratesFab.className = `center-rate-fab -mt-3 ${isRates ? 'center-rate-fab-active' : 'center-rate-fab-idle'}`;
  }

  if (viewName === 'charts') {
    renderChart();
    requestAnimationFrame(() => {
      if (priceChart) priceChart.resize();
    });
  } else if (viewName === 'news') {
    ensureNewsLoaded();
  } else if (viewName === 'products') {
    ensureProductsLoaded();
  } else if (viewName === 'tools') {
    if (isAgentAlias) switchToolTab('mintu');
    updateAllTools();
  }

  syncViewHash(viewName, options.skipHash === true);
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function setLocation(cityId, silent = false) {
  if (!CITIES[cityId]) return;
  state.cityId = cityId;
  lsSet(STORAGE_KEYS.city, cityId);
  const city = getCurrentCity();
  const sel = document.getElementById('location-select');
  if (sel && sel.value !== cityId) sel.value = cityId;
  document.getElementById('calc-opt-24k').textContent = `Gold 999 / 24K (99.9%) — ${city.name}`;

  if (state.sessionOpen) {
    state.openPrices = computeCityPrices(cityId, state.sessionOpen.spotGold, state.sessionOpen.spotSilver, state.sessionOpen.usdInr);
  }
  const hasRateInputs = Number.isFinite(state.live.spotGold) && Number.isFinite(state.live.spotSilver) && Number.isFinite(state.live.usdInr);
  if (state.live.connected || hasRateInputs) {
    state.prices = computeCityPrices(cityId, state.live.spotGold, state.live.spotSilver, state.live.usdInr);
    if (state.marketMode !== 'INR') setMarketMode('INR');
    renderAllViews();
  } else {
    renderLiveStatusUI();
  }

  if (!silent) showToast(`Switched location to ${city.name}, ${city.state}.`, 'success');
}

function setMarketMode(mode) {
  state.marketMode = mode;
  const inrBtn = document.getElementById('btn-mode-inr');
  const usdBtn = document.getElementById('btn-mode-usd');
  const inrSec = document.getElementById('inr-rates-section');
  const usdSec = document.getElementById('usd-spot-section');
  if (inrBtn) inrBtn.setAttribute('aria-pressed', mode === 'INR' ? 'true' : 'false');
  if (usdBtn) usdBtn.setAttribute('aria-pressed', mode === 'USD' ? 'true' : 'false');
  if (mode === 'INR') {
    inrBtn.className = 'px-3 py-1.5 text-xs font-medium rounded-md transition-colors duration-150 bg-amber-500 text-slate-950 shadow';
    usdBtn.className = 'px-3 py-1.5 text-xs font-medium rounded-md transition-colors duration-150 text-slate-300 hover:text-white';
    if (inrSec) inrSec.classList.remove('hidden');
    if (usdSec) usdSec.classList.add('hidden');
  } else {
    usdBtn.className = 'px-3 py-1.5 text-xs font-medium rounded-md transition-colors duration-150 bg-amber-500 text-slate-950 shadow';
    inrBtn.className = 'px-3 py-1.5 text-xs font-medium rounded-md transition-colors duration-150 text-slate-300 hover:text-white';
    if (inrSec) inrSec.classList.add('hidden');
    if (usdSec) usdSec.classList.remove('hidden');
  }
  renderMarketHoursUI();
  renderLiveStatusUI();
  renderPriceCards();
}

// =========================================================================
// JEWELLERY COLLECTION & ADMIN-ONLY MEDIA UPLOAD STUDIO (PHOTOS + VIDEOS)
// =========================================================================
const CATALOG_REPO_ADMIN = 'satyanarayanjewellery';
const CATALOG_REPO_NAME = 'shop';
const CATALOG_REPO_BRANCH = 'main';
const CATALOG_MANIFEST_PATH = 'catalog/products.json';
const CATALOG_MEDIA_PREFIX = 'catalog/media/';
const PRODUCT_STORAGE_KEY = 'satyanarayan-jewellers-products-v1';
const ADMIN_GH_TOKEN_KEY = 'sj_product_admin_gh_token_v1';
const ADMIN_ACCESS_REVEAL_KEY = 'sj_admin_access_revealed_v1';
const ADMIN_ACCESS_SECRET = 'admin';
const MAX_MEDIA_PER_ITEM = 6;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_VIDEO_PUBLISH_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_LOCAL_BYTES = 50 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = /^image\/(jpeg|png|webp|gif)$/i;
const ALLOWED_VIDEO_MIME = /^video\/(mp4|webm|quicktime)$/i;

const SHOP_WISHLIST_KEY = 'satyanarayan-shop-wishlist-v1';
// Contact, WhatsApp, showroom hours and languages all come from the single editable
// profile in shop-config.js — never hardcode a phone number in this file.
const SJ_SHOP = (typeof window !== 'undefined' && window.SJShop) || null;
const SHOP_PROFILE = SJ_SHOP ? SJ_SHOP.profile : null;
// Single call site for the enquiry number: every WhatsApp action goes through
// SJ_SHOP.whatsappHref() / this normalised number, so no phone is ever hardcoded here.
const SHOP_WHATSAPP_NUMBER = SJ_SHOP ? SJ_SHOP.whatsappNumber() : '';
const CLIENT_ERRORS_KEY = 'satyanarayan_client_errors_v1';
const USAGE_KEY = 'satyanarayan_usage_v1';
const LANGUAGE_KEY = 'sj_lang_v1';
const LANGUAGE_LABELS = { en: 'English', or: 'ଓଡ଼ିଆ', hi: 'हिन्दी' };

// Curated UI strings. English stays in the markup, so a missing key always falls back
// to the shipped English copy instead of blank text.
const I18N = {
  or: {
    'nav-charts': 'ଚାର୍ଟ', 'nav-news': 'ଖବର', 'nav-rates': 'ଦର', 'nav-products': 'ଦୁକାନ', 'nav-tools': 'ଉପକରଣ',
    collection: 'ଆମ ସଂଗ୍ରହ',
    'catalog-price-note': 'ଆନୁମାନିକ ଦର · ଆଜିର ଦର ନିଶ୍ଚିତ କରନ୍ତୁ',
    'goto-title': 'ଯାଆନ୍ତୁ',
    'goto-calc': 'କ୍ୟାଲକୁଲେଟର', 'goto-old-gold': 'ପୁରୁଣା ସୁନା', 'goto-old-silver': 'ପୁରୁଣା ରୁପା',
    'goto-history': 'ଦର ଇତିହାସ', 'goto-wedding': 'ବିବାହ ବଜେଟ୍',
    'goto-mintu': 'ମିଣ୍ଟୁ AI', 'goto-visit': 'ବୁକ୍ କରନ୍ତୁ', 'goto-share': 'ଦର ସେୟାର୍',
    'goto-alerts': 'ଦର ଆଲର୍ଟ', 'goto-whatsapp': 'ହ୍ୱାଟ୍ସଆପ୍',
    'goto-theme': 'ଲାଇଟ୍ / ଡାର୍କ', 'goto-language': 'ଭାଷା', 'goto-location': 'ସହର',
    'goto-top': 'ଉପରକୁ', 'goto-arrange': 'ମୋର ଦର ଆଲର୍ଟ ସଜାନ୍ତୁ', 'goto-active-label': 'ବର୍ତ୍ତମାନ ଦେଖୁଛନ୍ତି:'
  },
  hi: {
    'nav-charts': 'चार्ट', 'nav-news': 'समाचार', 'nav-rates': 'दरें', 'nav-products': 'दुकान', 'nav-tools': 'टूल्स',
    collection: 'हमारा संग्रह',
    'catalog-price-note': 'संकेतात्मक कीमत · आज की कीमत की पुष्टि करें',
    'goto-title': 'जाएँ',
    'goto-calc': 'कैलकुलेटर', 'goto-old-gold': 'पुराना सोना', 'goto-old-silver': 'पुरानी चाँदी',
    'goto-history': 'दर इतिहास', 'goto-wedding': 'शादी बजट',
    'goto-mintu': 'मिंटू AI', 'goto-visit': 'विज़िट बुक', 'goto-share': 'दरें साझा करें',
    'goto-alerts': 'दर अलर्ट', 'goto-whatsapp': 'व्हाट्सऐप',
    'goto-theme': 'लाइट / डार्क', 'goto-language': 'भाषा', 'goto-location': 'शहर',
    'goto-top': 'ऊपर जाएँ', 'goto-arrange': 'मेरे दर अलर्ट सेट करें', 'goto-active-label': 'अभी देख रहे हैं:'
  }
};
const FALLBACK_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function currentLanguage() {
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (saved && (saved === 'en' || I18N[saved])) return saved;
  } catch { /* storage may be blocked */ }
  const preferred = SHOP_PROFILE && SHOP_PROFILE.defaultLanguage;
  return preferred === 'or' || preferred === 'hi' ? preferred : 'en';
}

function t(key, lang = currentLanguage()) {
  return (I18N[lang] && I18N[lang][key]) || '';
}

// Swap every [data-i18n] node; the shipped English text is remembered on first pass.
function applyLanguage(lang) {
  const active = lang === 'or' || lang === 'hi' ? lang : 'en';
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    if (!el.dataset.i18nDefault) el.dataset.i18nDefault = el.textContent;
    const translated = t(el.dataset.i18n, active);
    el.textContent = translated || el.dataset.i18nDefault;
  });
  try { localStorage.setItem(LANGUAGE_KEY, active); } catch { /* ignore */ }
  document.documentElement.lang = active === 'en' ? 'en-IN' : `${active}-IN`;
  const select = document.getElementById('app-language');
  if (select && select.value !== active) select.value = active;
  if (typeof refreshGotoActiveState === 'function') refreshGotoActiveState();
}

function initLanguage() {
  const select = document.getElementById('app-language');
  const active = currentLanguage();
  if (select) {
    select.value = active;
    select.addEventListener('change', () => applyLanguage(select.value));
  }
  applyLanguage(active);
}

// --- GO TO: AIB-style quick-navigation sheet ------------------------------
// Opens from the rates title / ≡ button with a 4-column gold icon grid and an
// "Arrange my rate alerts" row. Every tile reuses an existing SJ action.
function refreshGotoActiveState() {
  const sheet = document.getElementById('goto-sheet');
  if (!sheet || sheet.classList.contains('hidden')) return;
  const view = state.activeView;
  const toolTab = document.querySelector('.tool-tab-btn[aria-selected="true"]')?.dataset.toolTab || 'calculator';
  sheet.querySelectorAll('[data-goto-active]').forEach((el) => el.removeAttribute('data-goto-active'));
  if (view === 'tools' && sheet.querySelector(`[data-goto-tool="${toolTab}"]`)) {
    sheet.querySelector(`[data-goto-tool="${toolTab}"]`).setAttribute('data-goto-active', 'true');
  } else {
    sheet.querySelector(`[data-goto-view="${view}"]`)?.setAttribute('data-goto-active', 'true');
  }
}

function openGotoSheet() {
  const sheet = openDialog('goto-sheet');
  if (!sheet) return;
  const trigger = document.getElementById('goto-trigger');
  if (trigger) trigger.setAttribute('aria-expanded', 'true');
  refreshGotoActiveState();
}

function closeGotoSheet() {
  closeDialog('goto-sheet');
  document.getElementById('goto-trigger')?.setAttribute('aria-expanded', 'false');
}

function initGotoSheet() {
  const sheet = document.getElementById('goto-sheet');
  const trigger = document.getElementById('goto-trigger');
  if (!sheet || !trigger) return;
  const toggle = () => {
    if (sheet.classList.contains('hidden')) openGotoSheet(); else closeGotoSheet();
  };
  trigger.addEventListener('click', toggle);
  document.getElementById('rates-title-trigger')?.addEventListener('click', toggle);
  sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-goto-close]')) { closeGotoSheet(); return; }
    const viewBtn = e.target.closest('[data-goto-view]');
    if (viewBtn) {
      closeGotoSheet();
      switchAppView(viewBtn.dataset.gotoView);
      return;
    }
    const toolBtn = e.target.closest('[data-goto-tool]');
    if (toolBtn) {
      closeGotoSheet();
      switchAppView('tools');
      switchToolTab(toolBtn.dataset.gotoTool);
      return;
    }
    const actionBtn = e.target.closest('[data-goto-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.gotoAction;
    closeGotoSheet();
    if (action === 'theme') {
      document.getElementById('customer-theme-toggle')?.click();
    } else if (action === 'language') {
      const langSelect = document.getElementById('app-language');
      if (langSelect) {
        const order = ['en', 'or', 'hi'];
        const next = order[(order.indexOf(langSelect.value) + 1) % order.length];
        applyLanguage(next);
      }
    } else if (action === 'location') {
      switchAppView('rates');
      document.getElementById('location-select')?.focus();
    } else if (action === 'alerts' || action === 'arrange') {
      switchAppView('rates');
      const panel = document.getElementById('price-alert-panel');
      panel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (action === 'arrange') document.getElementById('alert-target-input')?.focus({ preventScroll: true });
    } else if (action === 'top') {
      switchAppView('rates');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
  document.addEventListener('customer-theme-change', refreshGotoActiveState);
}

// --- Local-only diagnostics: crash log + usage counters (never uploaded) ---
function readClientDiagnostics() {
  const read = (key) => {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || 'null');
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch { return null; }
  };
  return { errors: Array.isArray(read(CLIENT_ERRORS_KEY)) ? read(CLIENT_ERRORS_KEY) : [], usage: read(USAGE_KEY) };
}

function logClientError(kind, message, detail) {
  try {
    const list = readClientDiagnostics().errors;
    const entry = {
      at: new Date().toISOString(),
      kind: String(kind || 'error').slice(0, 40),
      message: String(message || '').slice(0, 240),
      detail: String(detail || '').slice(0, 240),
      view: (typeof state !== 'undefined' && state.activeView) || '',
      version: APP_VERSION
    };
    localStorage.setItem(CLIENT_ERRORS_KEY, JSON.stringify([entry, ...list].slice(0, 50)));
  } catch { /* storage may be blocked */ }
}

function trackUsage(event) {
  if (!SHOP_PROFILE || !SHOP_PROFILE.analytics || !SHOP_PROFILE.analytics.enabled) return;
  try {
    const diagnostics = readClientDiagnostics();
    const log = diagnostics.usage || { firstSeen: new Date().toISOString(), events: {} };
    log.events = log.events && typeof log.events === 'object' ? log.events : {};
    log.lastSeen = new Date().toISOString();
    log.events[event] = (Number(log.events[event]) || 0) + 1;
    log.days = log.days && typeof log.days === 'object' ? log.days : {};
    const today = new Date().toISOString().slice(0, 10);
    log.days[today] = (Number(log.days[today]) || 0) + (event === 'launch' ? 1 : 0);
    // Keep the ledger small: 60 days is plenty for a showroom to see real usage.
    const dayKeys = Object.keys(log.days).sort();
    while (dayKeys.length > 60) delete log.days[dayKeys.shift()];
    localStorage.setItem(USAGE_KEY, JSON.stringify(log));
  } catch { /* ignore */ }
}

function recordVital(name, value) {
  try {
    const diagnostics = readClientDiagnostics();
    const log = diagnostics.usage || { events: {} };
    log.vitals = log.vitals && typeof log.vitals === 'object' ? log.vitals : {};
    log.vitals[name] = Math.round(value * 1000) / 1000;
    localStorage.setItem(USAGE_KEY, JSON.stringify(log));
  } catch { /* ignore */ }
}

function initClientDiagnostics() {
  trackUsage('launch');
  window.addEventListener('error', (event) => {
    logClientError('error', event.message, event.filename ? `${event.filename}:${event.lineno}` : '');
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    logClientError('promise', reason && reason.message ? reason.message : String(reason || 'unhandled rejection'), '');
  });
  // Web vitals are measured locally for the showroom's own performance tracking.
  try {
    if (typeof PerformanceObserver === 'function') {
      new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) recordVital('lcp', last.startTime || 0);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((list) => {
        let cls = 0;
        list.getEntries().forEach((entry) => { if (!entry.hadRecentInput) cls += entry.value || 0; });
        if (cls > 0) recordVital('cls', cls);
      }).observe({ type: 'layout-shift', buffered: true });
    }
  } catch { /* browsers without these observers simply skip vitals */ }
  // Optional aggregate endpoint (blank by default = stay 100% local).
  window.addEventListener('pagehide', () => {
    const endpoint = String((SHOP_PROFILE && SHOP_PROFILE.analyticsEndpoint) || '').trim();
    if (!endpoint || typeof navigator.sendBeacon !== 'function') return;
    try {
      const parsed = new URL(endpoint, window.location.href);
      if (parsed.origin !== window.location.origin && parsed.protocol !== 'https:') return;
      navigator.sendBeacon(parsed.href, new Blob([JSON.stringify(readClientDiagnostics().usage || {})], { type: 'application/json' }));
    } catch { /* ignore */ }
  });
}

// --- Structured data refreshed from the live profile & catalogue ---
function renderStoreStructuredData() {
  const el = document.getElementById('store-structured-data');
  if (!el || !SJ_SHOP) return;
  try {
    const data = JSON.parse(el.textContent);
    const profile = SJ_SHOP.profile;
    if (profile.phone) data.telephone = profile.phone;
    if (profile.email) data.email = profile.email;
    if (profile.address.street) data.address.streetAddress = profile.address.street;
    if (profile.address.postalCode) data.address.postalCode = profile.address.postalCode;
    if (profile.geo) data.geo = { '@type': 'GeoCoordinates', latitude: profile.geo.lat, longitude: profile.geo.lng };
    data.hasMap = SJ_SHOP.mapsHref();
    data.currenciesAccepted = 'INR';
    // Group identical daily timings under one OpeningHoursSpecification.
    const groups = new Map();
    (profile.hours || []).forEach((slot, index) => {
      if (!slot || !slot.open || !slot.close) return;
      const key = `${slot.open}-${slot.close}`;
      if (!groups.has(key)) groups.set(key, { '@type': 'OpeningHoursSpecification', dayOfWeek: [], opens: slot.open, closes: slot.close });
      groups.get(key).dayOfWeek.push(FALLBACK_DAYS[index]);
    });
    data.openingHoursSpecification = Array.from(groups.values());
    el.textContent = JSON.stringify(data);
  } catch { /* keep the static structured data */ }
}

// --- Showroom strip: address, IST open/closed state and call/directions actions.
// Every value is read from shop-config.js, so an unpublished field hides its control
// instead of rendering an invented number or a dead link.
function renderShowroomStrip() {
  const strip = document.getElementById('showroom-strip-title');
  if (!strip || !SJ_SHOP || !SHOP_PROFILE) return;
  const addressEl = document.getElementById('showroom-strip-address');
  if (addressEl) {
    const lines = SJ_SHOP.addressLines().filter((line) => line !== SHOP_PROFILE.name);
    addressEl.textContent = lines.join(', ') || SHOP_PROFILE.mapsQuery || '';
  }
  const callEl = document.getElementById('showroom-strip-call');
  const telHref = SJ_SHOP.telHref();
  if (callEl) {
    if (telHref) {
      callEl.href = telHref;
      callEl.hidden = false;
      callEl.setAttribute('aria-label', `Call the showroom on ${SHOP_PROFILE.phone}`);
    } else {
      callEl.hidden = true;
      callEl.removeAttribute('href');
    }
  }
  const waEl = document.getElementById('showroom-strip-whatsapp');
  if (waEl) {
    if (SHOP_PROFILE.whatsapp) {
      waEl.href = SJ_SHOP.whatsappHref('Hello Satyanarayan Jewellers, I would like to visit the showroom.');
      waEl.hidden = false;
    } else {
      waEl.hidden = true;
      waEl.removeAttribute('href');
    }
  }
  const directionsEl = document.getElementById('showroom-strip-directions');
  if (directionsEl) {
    const mapsHref = SJ_SHOP.mapsHref();
    if (mapsHref) {
      directionsEl.href = mapsHref;
      directionsEl.hidden = false;
    } else {
      directionsEl.hidden = true;
      directionsEl.removeAttribute('href');
    }
  }
  refreshShowroomOpenState();
}

// IST wall-clock open/closed pill; re-painted on a slow timer so a tab left open at the
// showroom does not claim "open" after closing time.
let showroomStateTimer = null;
function refreshShowroomOpenState() {
  const pill = document.getElementById('showroom-strip-open');
  const label = document.getElementById('showroom-strip-open-text');
  if (!pill || !label || !SJ_SHOP) return;
  try {
    const stateNow = SJ_SHOP.openState();
    const today = SJ_SHOP.hoursFor(SJ_SHOP.istNow().day);
    const todayText = today ? `${today.open}–${today.close}` : 'closed today';
    const isOpen = Boolean(stateNow.open);
    pill.hidden = false;
    pill.dataset.openState = isOpen ? 'open' : 'closed';
    const reason = stateNow.reason === 'holiday' ? 'Closed today · holiday' : (isOpen ? `Open now · until ${today.close} IST` : `Closed now · ${todayText} IST`);
    label.textContent = reason;
    pill.setAttribute('title', `${isOpen ? 'Open' : 'Closed'} · ${todayText} IST`);
  } catch {
    pill.hidden = true;
  }
  if (showroomStateTimer) return;
  showroomStateTimer = window.setInterval(() => {
    const current = refreshShowroomOpenState;
    if (document.hidden) return;
    try { current(); } catch { /* keep the last painted state */ }
  }, 60000);
}

function renderCatalogStructuredData() {
  const items = (productAdmin.publishedItems || []).filter((p) => p && p.name && Number(p.price) > 0).slice(0, 24);
  let host = document.getElementById('catalog-structured-data');
  if (!host) {
    host = document.createElement('script');
    host.type = 'application/ld+json';
    host.id = 'catalog-structured-data';
    document.head.appendChild(host);
  }
  const signature = items.map((p) => `${p.id}:${p.price}`).join('|');
  if (host.dataset.signature === signature) return;
  host.dataset.signature = signature;
  const base = 'https://satyanarayanjewellery.github.io/shop/';
  const availability = (status) => {
    if (status === 'sold_out') return 'https://schema.org/OutOfStock';
    if (status === 'made_to_order') return 'https://schema.org/PreOrder';
    return 'https://schema.org/InStock';
  };
  const payload = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Satyanarayan Jewellers jewellery collection',
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => {
      const first = Array.isArray(item.media) ? item.media.find((m) => m && m.src) : null;
      const product = {
        '@type': 'Product',
        name: String(item.name).slice(0, 120),
        sku: String(item.sku || item.id || '').slice(0, 60),
        category: item.category || 'Gold',
        brand: { '@type': 'Brand', name: 'Satyanarayan Jewellers' },
        offers: {
          '@type': 'Offer',
          price: Math.round(Number(item.price) || 0),
          priceCurrency: 'INR',
          availability: availability(item.stockStatus),
          seller: { '@type': 'JewelryStore', name: 'Satyanarayan Jewellers' }
        }
      };
      if (item.note) product.description = String(item.note).slice(0, 200);
      if (first) product.image = `${base}${sanitizeCatalogMediaUrl(first.src)}`;
      return { '@type': 'ListItem', position: index + 1, item: product };
    })
  };
  host.textContent = JSON.stringify(payload);
}

const ADMIN_ORDER_BOOK_KEY = 'satyanarayan_admin_orders_v1';
const ADMIN_BILL_SEQ_KEY = 'satyanarayan_admin_bill_seq_v1';

const productAdmin = {
  unlocked: false,
  accessRevealed: false,
  ghConnected: false,
  ghLogin: '',
  ghToken: '',
  busy: false,
  activeTab: 'upload',
  activeCategory: 'all',
  sortMode: 'new',
  catalogLoaded: false,
  publishedItems: [],
  localItems: [],
  pendingFiles: [],
  activeMediaIndex: new Map(),
  objectUrls: [],
  lightboxObjectUrls: [],
  lightboxItem: null,
  lightboxIdx: 0,
  qrTagItem: null,
  savedIds: new Set(),
  lastRenderedIds: [],
  bill: {
    docType: 'GST Estimate',
    billNo: '',
    customerName: '',
    customerPhone: '',
    lines: [],
    oldExchange: 0,
    discount: 0,
    advance: 0,
    includeGst: true
  },
  orders: []
};

// Restore the per-tab hidden admin-entry reveal (set by the #admin hash / "admin" key sequence)
try {
  productAdmin.accessRevealed = sessionStorage.getItem(ADMIN_ACCESS_REVEAL_KEY) === '1';
} catch { /* storage may be blocked */ }

// --- Storefront bag & wishlist (persisted per device) ---
function readShopStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeShopStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage may be blocked */ }
}

function loadShopState() {
  const saved = readShopStorage(SHOP_WISHLIST_KEY, []);
  productAdmin.savedIds = new Set(Array.isArray(saved) ? saved.filter((x) => typeof x === 'string') : []);
}

function saveShopState() {
  writeShopStorage(SHOP_WISHLIST_KEY, Array.from(productAdmin.savedIds));
}

function findCatalogItem(id, source) {
  const pool = source === 'local' ? productAdmin.localItems : productAdmin.publishedItems;
  return pool.find((x) => x.id === id) || null;
}

function toggleProductSaved(id) {
  if (!id) return;
  if (productAdmin.savedIds.has(id)) {
    productAdmin.savedIds.delete(id);
    showToast('Removed from saved pieces.', 'info');
  } else {
    productAdmin.savedIds.add(id);
    showToast('Saved to your wishlist.', 'success');
  }
  saveShopState();
  renderProducts();
}

function shareSavedProducts() {
  const saved = productAdmin.publishedItems.filter((item) => productAdmin.savedIds.has(item.id));
  if (!saved.length) {
    showToast('Save a published piece before sharing your wishlist.', 'info');
    return;
  }
  const origin = 'https://satyanarayanjewellery.github.io/shop/';
  const lines = saved.map((item) => {
    const sku = item.sku || item.id;
    const url = `${origin}#products?sku=${encodeURIComponent(sku)}`;
    return `• ${String(item.name || 'Jewellery piece').replace(/[\r\n]+/g, ' ').trim()} — ${url}`;
  });
  const message = `My saved picks from Satyanarayan Jewellers, Cuttack:\n${lines.join('\n')}\n\nPrices are indicative; please confirm today's price with the showroom.`;
  window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
}

// --- Wedding budget planner (device-local, like the wishlist) ---
// Pieces are picked from the published catalogue (at their listed indicative
// prices) or typed in manually with an approximate amount. The plan — occasion,
// date, budget, picks — is stored only on this device; sharing is a WhatsApp
// draft the customer sends themselves.
const WEDDING_PLAN_KEY = 'satyanarayan_wedding_plan_v1';
let weddingPlan = { name: '', date: '', budget: 0, itemIds: [], manual: [] };
let weddingListSignature = '';

function loadWeddingPlan() {
  const raw = readShopStorage(WEDDING_PLAN_KEY, null);
  if (raw && typeof raw === 'object') {
    weddingPlan = {
      name: typeof raw.name === 'string' ? raw.name.slice(0, 80) : '',
      date: /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : '',
      budget: Number.isFinite(Number(raw.budget)) && Number(raw.budget) > 0 ? Math.round(Number(raw.budget)) : 0,
      itemIds: Array.isArray(raw.itemIds) ? raw.itemIds.filter((x) => typeof x === 'string').slice(0, 200) : [],
      manual: Array.isArray(raw.manual)
        ? raw.manual
          .filter((m) => m && typeof m === 'object')
          .map((m) => ({ name: String(m.name || 'Item').slice(0, 80), amount: Math.max(0, Math.round(Number(m.amount) || 0)) }))
          .filter((m) => m.amount > 0)
          .slice(0, 50)
        : []
    };
  }
  return weddingPlan;
}

function saveWeddingPlan() {
  writeShopStorage(WEDDING_PLAN_KEY, weddingPlan);
}

function weddingCatalogueItems() {
  const items = (typeof productAdmin !== 'undefined' && Array.isArray(productAdmin.publishedItems)) ? productAdmin.publishedItems : [];
  return items.filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string');
}

function weddingDaysUntil(dateISO) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateISO || ''));
  if (!match) return null;
  const target = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const todayKey = typeof istDateKeyOf === 'function' ? istDateKeyOf(new Date()) : new Date().toISOString().slice(0, 10);
  const todayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayKey);
  if (!todayMatch) return null;
  const today = Date.UTC(Number(todayMatch[1]), Number(todayMatch[2]) - 1, Number(todayMatch[3]));
  return Math.round((target - today) / 86400000);
}

function renderWeddingPlan(force = false) {
  if (typeof document === 'undefined' || !document.getElementById) return;
  const container = document.getElementById('wed-items');
  if (!container) return;
  const items = weddingCatalogueItems();
  const savedIds = (typeof productAdmin !== 'undefined' && productAdmin.savedIds instanceof Set) ? productAdmin.savedIds : new Set();
  const signature = JSON.stringify({
    catalogue: items.map((item) => [item.id, Number(item.price) || 0]),
    picks: weddingPlan.itemIds,
    manual: weddingPlan.manual,
    saved: items.filter((item) => savedIds.has(item.id)).map((item) => item.id)
  });
  if (!force && signature === weddingListSignature) return;
  weddingListSignature = signature;

  if (!items.length && !weddingPlan.manual.length) {
    container.innerHTML = '<p class="text-[11px] text-slate-500 py-3">The collection has not loaded yet — open the Shop tab once, then come back to tick pieces.</p>';
    return;
  }

  const catalogueRows = items.map((item) => {
    const price = Number(item.price) || 0;
    const spec = [item.purity, Number(item.weight) > 0 ? `${Number(item.weight).toLocaleString('en-IN')} g` : ''].filter(Boolean).join(' · ');
    const isSaved = savedIds.has(item.id);
    return `<label class="flex items-center gap-2.5 py-2 border-b border-slate-800/70 cursor-pointer">
      <input type="checkbox" class="wed-item-check rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500" data-wed-id="${escapeHtml(item.id)}"${weddingPlan.itemIds.includes(item.id) ? ' checked' : ''} aria-label="Include ${escapeHtml(item.name)} in the plan" />
      <span class="flex-1 text-xs text-slate-200">${escapeHtml(item.name)}${spec ? ` <span class="text-slate-500">${escapeHtml(spec)}</span>` : ''}${isSaved ? ' <span class="text-rose-300">♥ saved</span>' : ''}</span>
      <span class="text-xs font-semibold text-amber-200 tabular-nums">${price > 0 ? formatShopPrice(price) : 'Price on request'}</span>
    </label>`;
  }).join('');
  const manualRows = weddingPlan.manual.map((entry, idx) => `<div class="flex items-center gap-2.5 py-2 border-b border-slate-800/70">
      <span class="flex-1 text-xs text-slate-200">✎ ${escapeHtml(entry.name)}</span>
      <span class="text-xs font-semibold text-amber-200 tabular-nums">${formatShopPrice(entry.amount)}</span>
      <button type="button" data-wed-manual-remove="${idx}" class="text-[11px] font-semibold text-rose-300 hover:text-rose-200 transition-colors duration-150">Remove</button>
    </div>`).join('');
  container.innerHTML = catalogueRows + manualRows;
}

function computeWeddingPlan() {
  if (typeof document === 'undefined' || !document.getElementById) return null;
  const totalEl = document.getElementById('wed-total');
  if (!totalEl) return null;
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  const dateEl = document.getElementById('wed-date');
  const budgetEl = document.getElementById('wed-budget');
  const nameEl = document.getElementById('wed-name');
  if (dateEl && /^\d{4}-\d{2}-\d{2}$/.test(dateEl.value || '')) weddingPlan.date = dateEl.value;
  else if (dateEl && !dateEl.value) weddingPlan.date = '';
  if (nameEl) weddingPlan.name = nameEl.value.slice(0, 80);
  let budget = weddingPlan.budget || 0;
  if (budgetEl) {
    const rawBudget = parseFloat(budgetEl.value);
    budget = Number.isFinite(rawBudget) && rawBudget > 0 ? Math.round(rawBudget) : 0;
    weddingPlan.budget = budget;
  }

  const byId = new Map(weddingCatalogueItems().map((item) => [item.id, item]));
  const picked = [];
  weddingPlan.itemIds.forEach((id) => {
    const item = byId.get(id);
    if (item) picked.push({ name: String(item.name), amount: Number(item.price) || 0 });
  });
  const manual = weddingPlan.manual.map((entry) => ({ name: entry.name, amount: entry.amount }));
  const total = picked.reduce((sum, entry) => sum + entry.amount, 0) + manual.reduce((sum, entry) => sum + entry.amount, 0);
  const count = picked.length + manual.length;
  const remaining = budget - total;
  const days = weddingDaysUntil(weddingPlan.date);

  setText('wed-total', formatShopPrice(total));
  setText('wed-count', String(count));
  setText('wed-budget-left', budget > 0 ? `${formatShopPrice(Math.abs(remaining))} ${remaining >= 0 ? 'left' : 'over'}` : '—');
  const progressEl = document.getElementById('wed-progress');
  if (progressEl && progressEl.style) {
    progressEl.style.width = budget > 0 ? `${Math.min(100, Math.max(0, (total / budget) * 100)).toFixed(1)}%` : '0%';
  }
  if (days == null) setText('wed-countdown', 'Pick a date');
  else if (days === 0) setText('wed-countdown', 'Today!');
  else if (days > 0) setText('wed-countdown', `In ${days} day${days === 1 ? '' : 's'}`);
  else setText('wed-countdown', `${-days} day${days === -1 ? '' : 's'} ago`);

  let status;
  if (!count) status = 'Add pieces from the collection or your saved list to see the total.';
  else if (budget > 0 && remaining >= 0) status = `Within budget with ${formatShopPrice(remaining)} to spare at listed prices.`;
  else if (budget > 0) status = `${formatShopPrice(-remaining)} over budget at listed prices — lighter pieces or a revised budget may help.`;
  else status = `${formatShopPrice(total)} at listed indicative prices. Add a budget to track what's left.`;
  setText('wed-status', status);

  return { total, budget, remaining, count, days, picked, manual, date: weddingPlan.date, name: weddingPlan.name };
}

function syncWeddingPlanFromInputs() {
  computeWeddingPlan();
  saveWeddingPlan();
}

function addWeddingManualItem() {
  const nameEl = document.getElementById('wed-manual-name');
  const amountEl = document.getElementById('wed-manual-amount');
  const amount = amountEl ? Math.round(parseFloat(amountEl.value) || 0) : 0;
  if (!(amount > 0)) {
    showToast('Enter an approximate amount for the extra item.', 'info');
    return;
  }
  const name = nameEl && nameEl.value.trim() ? nameEl.value.trim().slice(0, 80) : 'Extra item';
  weddingPlan.manual.push({ name, amount });
  if (nameEl) nameEl.value = '';
  if (amountEl) amountEl.value = '';
  saveWeddingPlan();
  renderWeddingPlan(true);
  computeWeddingPlan();
  showToast(`Added "${name}" to the plan.`, 'success');
}

function addSavedToWeddingPlan() {
  const savedIds = (typeof productAdmin !== 'undefined' && productAdmin.savedIds instanceof Set) ? productAdmin.savedIds : new Set();
  const catalogueIds = weddingCatalogueItems().map((item) => item.id).filter((id) => savedIds.has(id));
  if (!catalogueIds.length) {
    showToast('Save a piece in the Shop first, then add it here.', 'info');
    return;
  }
  weddingPlan.itemIds = Array.from(new Set([...weddingPlan.itemIds, ...catalogueIds]));
  saveWeddingPlan();
  renderWeddingPlan(true);
  computeWeddingPlan();
  showToast('Saved pieces added to the plan.', 'success');
}

function clearWeddingPlan() {
  weddingPlan = { name: '', date: '', budget: 0, itemIds: [], manual: [] };
  ['wed-name', 'wed-date', 'wed-budget', 'wed-manual-name', 'wed-manual-amount'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  saveWeddingPlan();
  renderWeddingPlan(true);
  computeWeddingPlan();
  showToast('Wedding plan cleared.', 'info');
}

function shareWeddingPlan() {
  const plan = computeWeddingPlan();
  if (!plan || !plan.count) {
    showToast('Add at least one piece to the plan before sharing.', 'info');
    return;
  }
  const heading = plan.name ? `${plan.name} — wedding budget plan` : 'Wedding budget plan';
  const lines = [heading + ' (Satyanarayan Jewellers, Cuttack):'];
  if (plan.date) lines.push(`• Occasion date: ${plan.date}${plan.days != null ? (plan.days > 0 ? ` (in ${plan.days} days)` : plan.days === 0 ? ' (today)' : '') : ''}`);
  plan.picked.forEach((entry) => lines.push(`• ${entry.name.replace(/[\r\n]+/g, ' ').trim()} — ${entry.amount > 0 ? formatShopPrice(entry.amount) : 'price on request'}`));
  plan.manual.forEach((entry) => lines.push(`• ${entry.name.replace(/[\r\n]+/g, ' ').trim()} — ${formatShopPrice(entry.amount)} (approx.)`));
  lines.push(`Plan total: ${formatShopPrice(plan.total)}`);
  if (plan.budget > 0) lines.push(plan.remaining >= 0 ? `Budget ${formatShopPrice(plan.budget)} — ${formatShopPrice(plan.remaining)} to spare` : `Budget ${formatShopPrice(plan.budget)} — ${formatShopPrice(-plan.remaining)} over`);
  lines.push('Catalogue prices are indicative; please confirm today at the showroom.');
  window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
}

function initWeddingPlanner() {
  loadWeddingPlan();
  const container = document.getElementById('wed-items');
  const nameEl = document.getElementById('wed-name');
  if (nameEl && !nameEl.value) nameEl.value = weddingPlan.name;
  const dateEl = document.getElementById('wed-date');
  if (dateEl && !dateEl.value) dateEl.value = weddingPlan.date;
  const budgetEl = document.getElementById('wed-budget');
  if (budgetEl && !budgetEl.value && weddingPlan.budget > 0) budgetEl.value = String(weddingPlan.budget);

  if (container && container.dataset && container.dataset.weddingBound !== '1') {
    container.dataset.weddingBound = '1';
    container.addEventListener('change', (event) => {
      const box = event.target && event.target.closest ? event.target.closest('.wed-item-check') : null;
      if (!box) return;
      const id = box.dataset.wedId;
      if (!id) return;
      if (box.checked) weddingPlan.itemIds = Array.from(new Set([...weddingPlan.itemIds, id]));
      else weddingPlan.itemIds = weddingPlan.itemIds.filter((x) => x !== id);
      saveWeddingPlan();
      computeWeddingPlan();
    });
    container.addEventListener('click', (event) => {
      const btn = event.target && event.target.closest ? event.target.closest('[data-wed-manual-remove]') : null;
      if (!btn) return;
      const idx = Number(btn.dataset.wedManualRemove);
      if (Number.isFinite(idx) && weddingPlan.manual[idx]) {
        weddingPlan.manual.splice(idx, 1);
        saveWeddingPlan();
        renderWeddingPlan(true);
        computeWeddingPlan();
      }
    });
  }

  ['wed-name', 'wed-date', 'wed-budget'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', syncWeddingPlanFromInputs);
    el.addEventListener('change', syncWeddingPlanFromInputs);
  });
  document.getElementById('btn-wed-add-manual')?.addEventListener('click', addWeddingManualItem);
  document.getElementById('btn-wed-add-saved')?.addEventListener('click', addSavedToWeddingPlan);
  document.getElementById('btn-share-wedding')?.addEventListener('click', shareWeddingPlan);
  document.getElementById('btn-clear-wedding')?.addEventListener('click', clearWeddingPlan);

  renderWeddingPlan(true);
  computeWeddingPlan();
}

function formatShopPrice(value) {
  const n = Number(value) || 0;
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function enquireSingleProduct(id, source) {
  const item = findCatalogItem(id, source);
  if (!item) return;
  const price = Number(item.price) || 0;
  const text = [
    `Hello Satyanarayan Jewellers, I am interested in this piece:`,
    `• ${item.name}${item.purity ? ` (${item.purity})` : ''}`,
    item.sku ? `Code: ${item.sku}` : '',
    price > 0 ? `Listed price: ${formatShopPrice(price)}` : 'Price on request',
    price > 0 ? (t('catalog-price-note') || 'Indicative price · please confirm today') : '',
    'Please share availability and making charges.'
  ].filter(Boolean).join('\n');
  const url = SJ_SHOP ? SJ_SHOP.whatsappHref(text) : `https://wa.me/?text=${encodeURIComponent(text)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function bindShopEvents() {
  document.getElementById('product-sort')?.addEventListener('change', (e) => {
    productAdmin.sortMode = e.target.value || 'new';
    renderProducts();
  });
  document.getElementById('product-search')?.addEventListener('input', () => {
    document.getElementById('btn-clear-search')?.classList.toggle('hidden', !(document.getElementById('product-search')?.value || '').trim());
    renderProducts();
  });
  document.getElementById('btn-clear-search')?.addEventListener('click', () => {
    const input = document.getElementById('product-search');
    if (input) input.value = '';
    document.getElementById('btn-clear-search')?.classList.add('hidden');
    renderProducts();
  });
  document.getElementById('btn-clear-filters')?.addEventListener('click', () => {
    productAdmin.activeCategory = 'all';
    productAdmin.sortMode = 'new';
    const input = document.getElementById('product-search');
    if (input) input.value = '';
    const sort = document.getElementById('product-sort');
    if (sort) sort.value = 'new';
    document.getElementById('btn-clear-search')?.classList.add('hidden');
    syncCategoryPillStyles();
    renderProducts();
  });
  document.getElementById('btn-shop-now')?.addEventListener('click', () => {
    document.getElementById('product-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function syncCategoryPillStyles() {
  document.querySelectorAll('.prod-cat-btn').forEach((btn) => {
    const on = (btn.dataset.prodCat || 'all') === productAdmin.activeCategory;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function sanitizeCatalogMediaUrl(src) {
  if (typeof src !== 'string') return '';
  const trimmed = src.trim();
  if (!trimmed.includes('..') && /^catalog\/media\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed)) return trimmed;
  if (/^blob:/i.test(trimmed)) return trimmed;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) return trimmed;
  return '';
}

function mediaExtFromFile(file) {
  const mime = (file?.type || '').toLowerCase();
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'video/mp4') return 'mp4';
  if (mime === 'video/webm') return 'webm';
  if (mime === 'video/quicktime') return 'mov';
  return 'bin';
}

function formatFileBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function openCatalogDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open('satyanarayan_catalog_db', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('local_products')) {
        req.result.createObjectStore('local_products', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadLocalProductsFromDB() {
  const items = [];
  try {
    const db = await openCatalogDB();
    const rows = await new Promise((resolve, reject) => {
      const tx = db.transaction('local_products', 'readonly');
      const req = tx.objectStore('local_products').getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    rows.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    items.push(...rows);
  } catch { /* ignore */ }

  // One-time migration of legacy localStorage text-only products into IndexedDB
  try {
    const legacy = JSON.parse(localStorage.getItem(PRODUCT_STORAGE_KEY) || '[]');
    if (Array.isArray(legacy) && legacy.length > 0) {
      const existingIds = new Set(items.map((x) => x.id));
      for (const p of legacy) {
        if (!p || typeof p !== 'object' || !p.name) continue;
        const migrated = {
          id: String(p.id || `prod-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
          name: String(p.name).slice(0, 80),
          category: String(p.category || 'Gold'),
          purity: String(p.purity || ''),
          weight: Math.max(0, Number(p.weight) || 0),
          price: Math.max(0, Number(p.price) || 0),
          sku: String(p.sku || ''),
          note: String(p.note || ''),
          media: [],
          createdAt: p.createdAt || new Date().toISOString()
        };
        if (!existingIds.has(migrated.id)) {
          await saveLocalProductToDB(migrated).catch(() => {});
          items.push(migrated);
        }
      }
      localStorage.removeItem(PRODUCT_STORAGE_KEY);
    }
  } catch { /* ignore */ }

  productAdmin.localItems = items;
}

async function saveLocalProductToDB(item) {
  const db = await openCatalogDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('local_products', 'readwrite');
    tx.objectStore('local_products').put(item);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteLocalProductFromDB(id) {
  const db = await openCatalogDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('local_products', 'readwrite');
    tx.objectStore('local_products').delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function loadPublishedCatalog(force = false) {
  if (productAdmin.catalogLoaded && !force) return;
  try {
    const res = await fetch(`${CATALOG_MANIFEST_PATH}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        productAdmin.publishedItems = data
          .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && typeof p.name === 'string')
          .map((p) => ({
            ...p,
            media: Array.isArray(p.media)
              ? p.media
                  .map((m) => {
                    const clean = sanitizeCatalogMediaUrl(m && m.src);
                    return clean.startsWith(CATALOG_MEDIA_PREFIX)
                      ? {
                          type: m && m.type === 'video' ? 'video' : 'image',
                          src: clean,
                          mime: typeof (m && m.mime) === 'string' ? m.mime : ''
                        }
                      : null;
                  })
                  .filter(Boolean)
              : []
          }));
      }
    }
  } catch { /* offline or not published yet */ }
  productAdmin.catalogLoaded = true;
}

async function ensureProductsLoaded() {
  await Promise.all([loadPublishedCatalog(false), loadLocalProductsFromDB()]);
  renderProducts();
}

function getStoredGitHubToken() {
  try {
    // Remove legacy persistent credentials left by older builds; PATs are tab-session only.
    localStorage.removeItem(ADMIN_GH_TOKEN_KEY);
    return sessionStorage.getItem(ADMIN_GH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function storeGitHubToken(token) {
  try {
    localStorage.removeItem(ADMIN_GH_TOKEN_KEY);
    sessionStorage.removeItem(ADMIN_GH_TOKEN_KEY);
    if (token) sessionStorage.setItem(ADMIN_GH_TOKEN_KEY, token);
  } catch { /* ignore */ }
}

async function verifyGitHubToken(token) {
  const clean = String(token || '').trim().replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '').trim();
  if (!clean) throw new Error('Enter your GitHub Personal Access Token.');
  const headers = {
    Authorization: `Bearer ${clean}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  let repoRes;
  try {
    repoRes = await fetch(`https://api.github.com/repos/${CATALOG_REPO_ADMIN}/${CATALOG_REPO_NAME}`, { headers, cache: 'no-store' });
  } catch {
    throw new Error('Could not reach GitHub API. Check your internet connection and try again.');
  }
  if (repoRes.status === 401) {
    const err = new Error('Token is invalid or expired. Generate a new Fine-Grained Token on GitHub.');
    err.authError = true;
    throw err;
  }
  if (repoRes.status === 403 || repoRes.status === 404) {
    const err = new Error('Token does not have access to satyanarayanjewellery/shop. Select this repository when creating the token.');
    err.authError = true;
    throw err;
  }
  if (!repoRes.ok) throw new Error(`GitHub verification failed (HTTP ${repoRes.status}).`);
  const repo = await repoRes.json();
  if (!repo.permissions || repo.permissions.push !== true) {
    const err = new Error('This token is read-only or lacks write access. Enable "Contents: Read and write" on satyanarayanjewellery/shop.');
    err.authError = true;
    throw err;
  }
  let login = CATALOG_REPO_ADMIN;
  try {
    const userRes = await fetch('https://api.github.com/user', { headers, cache: 'no-store' });
    if (userRes.ok) {
      const u = await userRes.json();
      if (u && u.login) login = u.login;
    }
  } catch { /* fine-grained token may omit user read scope */ }
  return { token: clean, login };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read media file'));
    reader.readAsDataURL(blob);
  });
}

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function optimizeImageForPublish(blob, mime) {
  if (mime === 'image/gif' || blob.size <= 350 * 1024) {
    return { blob, mime, ext: mediaExtFromFile({ type: mime }) };
  }
  try {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const outBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
      if (outBlob && outBlob.size > 0 && outBlob.size < blob.size) {
        return { blob: outBlob, mime: 'image/webp', ext: 'webp' };
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch { /* fallback to original */ }
  return { blob, mime, ext: mediaExtFromFile({ type: mime }) };
}

async function ghContentsRequest(method, repoPath, body = null) {
  const url = `https://api.github.com/repos/${CATALOG_REPO_ADMIN}/${CATALOG_REPO_NAME}/contents/${repoPath}`;
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${productAdmin.ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    cache: 'no-store'
  };
  if (body) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      if (errJson && errJson.message) detail = errJson.message;
    } catch { /* ignore */ }
    throw new Error(`GitHub publish error: ${detail}`);
  }
  return res.json();
}

function setUploadProgress(visible, text = '', pct = 0) {
  const wrap = document.getElementById('product-upload-progress');
  const txt = document.getElementById('product-upload-status-text');
  const pctEl = document.getElementById('product-upload-pct');
  const bar = document.getElementById('product-upload-bar');
  if (wrap) wrap.classList.toggle('hidden', !visible);
  if (txt) txt.textContent = text;
  if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

async function fetchRemoteCatalogFromGitHub() {
  try {
    const file = await ghContentsRequest('GET', `${CATALOG_MANIFEST_PATH}?ref=${CATALOG_REPO_BRANCH}`);
    const list = JSON.parse(base64ToUtf8(file.content));
    return { sha: file.sha, items: Array.isArray(list) ? list : [] };
  } catch (err) {
    if (/404|Not Found/i.test(err.message || '')) return { sha: null, items: [] };
    throw err;
  }
}

async function publishItemToGitHub(item, mediaBlobs) {
  if (!productAdmin.ghConnected || !productAdmin.ghToken) {
    throw new Error('Connect your GitHub Admin Token first.');
  }
  const cleanedId = String(item.id || '').replace(/[^a-zA-Z0-9_-]/g, '').replace(/^[^a-zA-Z0-9]+/, '');
  const safeId = cleanedId || `prod-${Date.now()}`;
  const totalSteps = mediaBlobs.length + 2;
  let doneSteps = 0;
  const publishedMedia = [];

  for (let i = 0; i < mediaBlobs.length; i++) {
    const entry = mediaBlobs[i];
    const isVideo = entry.type === 'video';
    if (isVideo && entry.blob.size > MAX_VIDEO_PUBLISH_BYTES) {
      throw new Error(`Video "${entry.name || 'clip'}" exceeds the 20 MB website publish limit.`);
    }
    setUploadProgress(true, `Uploading ${isVideo ? 'video' : 'photo'} ${i + 1} of ${mediaBlobs.length}...`, (doneSteps / totalSteps) * 100);
    let uploadBlob = entry.blob;
    let uploadMime = entry.mime || entry.blob.type || (isVideo ? 'video/mp4' : 'image/jpeg');
    let ext = mediaExtFromFile({ type: uploadMime });
    if (!isVideo) {
      const opt = await optimizeImageForPublish(entry.blob, uploadMime);
      uploadBlob = opt.blob;
      uploadMime = opt.mime;
      ext = opt.ext;
    }
    const mediaPath = `${CATALOG_MEDIA_PREFIX}${safeId}-${i}.${ext}`;
    const contentB64 = await blobToBase64(uploadBlob);
    const mediaPut = {
      message: `Add jewellery media for ${item.name}`,
      content: contentB64,
      branch: CATALOG_REPO_BRANCH
    };
    try {
      await ghContentsRequest('PUT', mediaPath, mediaPut);
    } catch (err) {
      if (/HTTP 422|"sha" wasn't supplied/i.test(err && err.message ? err.message : '')) {
        const meta = await ghContentsRequest('GET', `${mediaPath}?ref=${CATALOG_REPO_BRANCH}`);
        if (meta && meta.sha) {
          await ghContentsRequest('PUT', mediaPath, { ...mediaPut, sha: meta.sha });
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    publishedMedia.push({ type: isVideo ? 'video' : 'image', src: mediaPath, mime: uploadMime });
    doneSteps += 1;
  }

  setUploadProgress(true, 'Updating live website catalogue...', (doneSteps / totalSteps) * 100);
  const remote = await fetchRemoteCatalogFromGitHub();
  doneSteps += 1;

  const publishedRecord = {
    id: safeId,
    name: item.name,
    category: item.category,
    purity: item.purity || '',
    weight: Number(item.weight) || 0,
    ...resolveItemMaking(item),
    price: Number(item.price) || 0,
    priceBasis: Number(item.price) > 0 ? (item.priceBasis || 'metal_making_gst') : '',
    sku: item.sku || '',
    stockStatus: normalizeCatalogStockStatus(item.stockStatus),
    featured: Boolean(item.featured),
    note: item.note || '',
    media: publishedMedia,
    createdAt: item.createdAt || new Date().toISOString(),
    // Every published catalogue entry must say whether it is a demo sample; a real
    // piece published from the desk is never one. Leaving the flag off produced an
    // undefined marker that failed the catalogue regression suite.
    sample: item.sample === true
  };
  const updatedList = [publishedRecord, ...remote.items.filter((x) => x && x.id !== safeId)];
  const putPayload = {
    message: `Publish jewellery item: ${item.name}`,
    content: utf8ToBase64(JSON.stringify(updatedList, null, 2) + '\n'),
    branch: CATALOG_REPO_BRANCH
  };
  if (remote.sha) putPayload.sha = remote.sha;
  await ghContentsRequest('PUT', CATALOG_MANIFEST_PATH, putPayload);
  setUploadProgress(true, 'Published!', 100);

  // Update local preview immediately (with temporary blob URLs until GitHub Pages CDN refreshes)
  const immediatePreviewMedia = publishedMedia.map((m, idx) => ({
    ...m,
    _previewBlob: mediaBlobs[idx]?.blob || null
  }));
  productAdmin.publishedItems = [
    { ...publishedRecord, media: immediatePreviewMedia },
    ...productAdmin.publishedItems.filter((x) => x.id !== safeId)
  ];
  return publishedRecord;
}

async function updatePublishedItemOnGitHub(updatedFields) {
  if (!productAdmin.ghConnected || !productAdmin.ghToken) {
    throw new Error('Connect your GitHub Admin Token to edit published items.');
  }
  const { mediaAdd = [], mediaRemove = [], ...fields } = updatedFields;
  const uploaded = await uploadExtraMedia(fields.id, fields.name, mediaAdd);
  const mergeMedia = (list) => (mediaAdd.length || mediaRemove.length
    ? [...(Array.isArray(list) ? list : []).filter((m) => !mediaRemove.includes(m.src)), ...uploaded]
    : list);
  const remote = await fetchRemoteCatalogFromGitHub();
  let found = false;
  const updatedList = remote.items.map((x) => {
    if (!x || x.id !== updatedFields.id) return x;
    found = true;
    return {
      ...x,
      name: updatedFields.name,
      category: updatedFields.category,
      purity: updatedFields.purity,
      weight: updatedFields.weight,
      ...resolveItemMaking({
        makingType: updatedFields.makingType ?? x.makingType,
        makingPct: updatedFields.makingPct ?? x.makingPct,
        makingPerGram: updatedFields.makingPerGram ?? x.makingPerGram
      }),
      price: updatedFields.price,
      priceBasis: Number(updatedFields.price) > 0
        ? (updatedFields.priceBasis || x.priceBasis || 'metal_making_gst')
        : '',
      sku: updatedFields.sku,
      stockStatus: normalizeCatalogStockStatus(updatedFields.stockStatus ?? x.stockStatus),
      featured: updatedFields.featured !== undefined ? Boolean(updatedFields.featured) : Boolean(x.featured),
      note: updatedFields.note,
      media: mergeMedia(x.media || []).map(({ _previewBlob, ...m }) => m)
    };
  });
  if (!found) throw new Error('Item no longer exists on GitHub.');
  const putPayload = {
    message: `Update jewellery item: ${updatedFields.name}`,
    content: utf8ToBase64(JSON.stringify(updatedList, null, 2) + '\n'),
    branch: CATALOG_REPO_BRANCH
  };
  if (remote.sha) putPayload.sha = remote.sha;
  await ghContentsRequest('PUT', CATALOG_MANIFEST_PATH, putPayload);
  productAdmin.publishedItems = productAdmin.publishedItems.map((x) => (
    x.id === updatedFields.id ? { ...x, ...fields, media: mergeMedia(x.media || []) } : x
  ));
}

async function repriceAllInlinePublishedOnGitHub() {
  const prices = getActiveAdminPrices();
  if (!prices) throw new Error('Waiting for live bullion rates before repricing.');
  const remote = await fetchRemoteCatalogFromGitHub();
  let count = 0;
  const updatedList = remote.items.map((x) => {
    if (!x || !(Number(x.weight) > 0)) return x;
    const making = resolveItemMaking(x);
    const est = computeInlineAutoItemPrice({
      category: x.category || 'Gold',
      purity: x.purity || '',
      weight: Number(x.weight),
      makingType: making.makingType,
      makingPct: making.makingType === 'pct' && !(making.makingPct > 0) ? 10 : making.makingPct,
      makingPerGram: making.makingPerGram
    }, prices);
    if (!est) return x;
    count += 1;
    return {
      ...x,
      price: est.grandTotal,
      makingPct: making.makingType === 'pct' && !(making.makingPct > 0) ? 10 : making.makingPct,
      makingType: making.makingType,
      makingPerGram: making.makingPerGram,
      priceBasis: 'metal_making_gst'
    };
  });
  if (!count) throw new Error('No weighted items found in published inventory to reprice.');
  const putPayload = {
    message: `Batch live reprice ${count} jewellery item(s)`,
    content: utf8ToBase64(JSON.stringify(updatedList, null, 2) + '\n'),
    branch: CATALOG_REPO_BRANCH
  };
  if (remote.sha) putPayload.sha = remote.sha;
  await ghContentsRequest('PUT', CATALOG_MANIFEST_PATH, putPayload);
  productAdmin.publishedItems = productAdmin.publishedItems.map((x) => {
    const match = updatedList.find((u) => u && u.id === x.id);
    return match ? { ...x, price: match.price, makingPct: match.makingPct, makingType: match.makingType, makingPerGram: match.makingPerGram, priceBasis: match.priceBasis } : x;
  });
  return count;
}

async function deletePublishedItemFromGitHub(item) {
  if (!productAdmin.ghConnected || !productAdmin.ghToken) {
    throw new Error('Connect your GitHub Admin Token to delete published items.');
  }
  const remote = await fetchRemoteCatalogFromGitHub();
  const target = remote.items.find((x) => x && x.id === item.id) || item;
  const updatedList = remote.items.filter((x) => x && x.id !== item.id);
  const putPayload = {
    message: `Remove jewellery item: ${item.name}`,
    content: utf8ToBase64(JSON.stringify(updatedList, null, 2) + '\n'),
    branch: CATALOG_REPO_BRANCH
  };
  if (remote.sha) putPayload.sha = remote.sha;
  await ghContentsRequest('PUT', CATALOG_MANIFEST_PATH, putPayload);

  // Best-effort cleanup of uploaded media files
  const mediaPaths = (target.media || [])
    .map((m) => sanitizeCatalogMediaUrl(m && m.src))
    .filter((s) => s.startsWith(CATALOG_MEDIA_PREFIX));
  for (const p of mediaPaths) {
    try {
      const meta = await ghContentsRequest('GET', `${p}?ref=${CATALOG_REPO_BRANCH}`);
      if (meta && meta.sha) {
        await ghContentsRequest('DELETE', p, {
          message: `Clean up media for removed item: ${item.name}`,
          sha: meta.sha,
          branch: CATALOG_REPO_BRANCH
        });
      }
    } catch { /* ignore cleanup failure */ }
  }
  productAdmin.publishedItems = productAdmin.publishedItems.filter((x) => x.id !== item.id);
}

function revokeGalleryObjectUrls() {
  productAdmin.objectUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* ignore */ } });
  productAdmin.objectUrls = [];
}

function revokeLightboxObjectUrls() {
  productAdmin.lightboxObjectUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* ignore */ } });
  productAdmin.lightboxObjectUrls = [];
}

function trackObjectUrl(blob, pool = productAdmin.objectUrls) {
  const url = URL.createObjectURL(blob);
  pool.push(url);
  return url;
}

function resolveItemMediaList(item, urlPool = productAdmin.objectUrls) {
  const list = Array.isArray(item.media) ? item.media : [];
  return list.map((m) => {
    if (m && m._previewBlob instanceof Blob) {
      return { type: m.type === 'video' ? 'video' : 'image', src: trackObjectUrl(m._previewBlob, urlPool), mime: m.mime || m._previewBlob.type || '' };
    }
    if (m && m.blob instanceof Blob) {
      return { type: m.type === 'video' ? 'video' : 'image', src: trackObjectUrl(m.blob, urlPool), mime: m.mime || m.blob.type || '' };
    }
    const safe = sanitizeCatalogMediaUrl(m && m.src);
    return safe ? { type: m.type === 'video' ? 'video' : 'image', src: safe, mime: m.mime || '' } : null;
  }).filter(Boolean);
}

function updateAdminStudioUI() {
  const studio = document.getElementById('admin-studio');
  const pill = document.getElementById('admin-mode-pill');
  const accessBtn = document.getElementById('btn-admin-access');
  const btnLabel = document.getElementById('btn-admin-access-label');
  const syncStatus = document.getElementById('admin-sync-status');
  const pubBtn = document.getElementById('btn-publish-product');
  const pubAllBtn = document.getElementById('btn-publish-all-drafts');
  const pubCount = document.getElementById('admin-published-count');
  const draftCount = document.getElementById('admin-draft-count');

  const isAdminActive = Boolean(productAdmin.unlocked && productAdmin.ghConnected);
  // A remembered, verified session can unlock Admin Mode without a reveal click: add the suite first.
  if (isAdminActive) mountAdminSuite();
  if (studio) studio.classList.toggle('hidden', !isAdminActive);
  if (pill) pill.classList.toggle('hidden', !isAdminActive);
  // Admin entry button stays hidden for customers until Admin Mode is live or the secret reveal fired
  if (accessBtn) accessBtn.classList.toggle('hidden', !(isAdminActive || productAdmin.accessRevealed));
  if (btnLabel) btnLabel.textContent = isAdminActive ? 'Token Settings' : 'Admin';
  if (pubCount) pubCount.textContent = String(productAdmin.publishedItems.length);
  if (draftCount) draftCount.textContent = String(productAdmin.localItems.length);
  if (pubBtn) pubBtn.classList.toggle('hidden', !isAdminActive);
  if (pubAllBtn) pubAllBtn.classList.toggle('hidden', !(isAdminActive && productAdmin.localItems.length > 0));
  if (syncStatus) {
    syncStatus.textContent = isAdminActive
      ? `Connected to live website as @${productAdmin.ghLogin} · Uploads publish to all customers.`
      : 'Admin login requires a verified GitHub token.';
  }
}

// --- Admin Studio markup: added to the page only when the owner reveals Admin Mode ---
// The studio and its two dialogs are counter tools, not storefront. They used to sit hidden in
// every HTML response (about 30 KB a visitor never sees); they are kept here and added on first
// reveal instead. The private Admin Desk is the separate admin/ app; this suite only publishes
// catalogue media and makes counter slips on this device.
// Pure (no DOM): the Admin Studio markup, exported in __CUSTOMER_APP_API__ so the suites can
// read the shipped markup the way they used to read it out of index.html.
function adminSuiteMarkup() {
  return `
  <!-- ADMIN-ONLY UPLOAD STUDIO (Hidden for all customers until Admin Mode is unlocked) -->
  <section id="admin-studio" class="hidden glass-card rounded-2xl p-4 sm:p-5 border-amber-500/35">
    <div class="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800">
      <div>
        <div class="flex items-center gap-2 flex-wrap">
          <h3 class="text-sm font-semibold text-amber-200">Admin Studio &amp; Counter Suite</h3>
          <span id="inline-admin-version-badge" data-admin-version class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 select-none">v1.1.48 Beta</span>
        </div>
        <p id="admin-sync-status" class="text-[11px] text-slate-400 mt-0.5">Verified GitHub token connected · Uploads publish live to all customers.</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-[10px] px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 tabular-nums">Live: <strong id="admin-published-count" class="text-emerald-300">0</strong> · Drafts: <strong id="admin-draft-count" class="text-amber-300">0</strong></span>
        <button id="btn-publish-all-drafts" type="button" class="hidden px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-[11px] font-semibold">Publish All Drafts</button>
        <button id="btn-inline-reprice" type="button" class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-200 text-[11px] font-semibold" title="Recalculate prices on weighted items using today's live rate">↻ Live Reprice</button>
        <button id="btn-inline-export-csv" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium">CSV</button>
        <button id="btn-inline-export-json" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium">Backup</button>
        <a id="link-admin-pwa" href="admin/" class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-200 text-[11px] font-semibold">Open Admin App ↗</a>
        <button id="btn-admin-settings" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium">Token Settings</button>
        <button id="btn-admin-lock" type="button" class="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/10 border border-rose-500/30 text-rose-200 text-[11px] font-semibold">Lock</button>
      </div>
    </div>

    <div class="admin-suite-tabs" role="tablist" aria-label="Admin Suite Tools">
      <button type="button" class="admin-suite-tab is-active" data-admin-tab="upload" role="tab" aria-selected="true" id="admin-suite-tab-upload" aria-controls="admin-tab-upload" tabindex="0">Inventory &amp; Upload</button>
      <button type="button" class="admin-suite-tab" data-admin-tab="bill" role="tab" aria-selected="false" id="admin-suite-tab-bill" aria-controls="admin-tab-bill" tabindex="-1">GST Estimate &amp; Bill Slip</button>
      <button type="button" class="admin-suite-tab" data-admin-tab="orders" role="tab" aria-selected="false" id="admin-suite-tab-orders" aria-controls="admin-tab-orders" tabindex="-1">Customer Orders &amp; Rate-Lock <span id="inline-orders-badge" class="hidden px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 text-[10px] font-bold">0</span></button>
    </div>

    <!-- ADMIN TAB 1: UPLOAD & SMART INVENTORY -->
    <div id="admin-tab-upload" role="tabpanel" aria-labelledby="admin-suite-tab-upload" tabindex="0">
      <form id="product-form" class="space-y-3">
        <div>
          <div id="product-dropzone" class="jewel-dropzone cursor-pointer">
            <input id="product-media-input" type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" class="hidden" aria-label="Add jewellery photos or videos for this item" />
            <input id="product-photo-input" type="file" accept="image/*" capture="environment" class="hidden" aria-label="Take a photo of this jewellery item" />
            <input id="product-video-input" type="file" accept="video/mp4,video/webm,video/quicktime" capture="environment" class="hidden" aria-label="Record or add a video of this jewellery item" />
            <div class="flex flex-col items-center gap-1.5">
              <svg viewBox="0 0 24 24" class="w-7 h-7 text-amber-400" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>
              <p class="text-xs sm:text-sm font-semibold text-white">Tap or drop jewellery photos &amp; videos here</p>
              <p class="text-[10px] text-slate-400">JPG, PNG, WebP, GIF (up to 12 MB) · MP4, WebM, MOV video (up to 20 MB for website publish, 50 MB local) · Up to 6 files per item</p>
              <div class="flex flex-wrap items-center justify-center gap-2 mt-1.5">
                <button id="btn-product-pick-files" type="button" class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[11px] font-semibold">Choose Photos / Videos</button>
                <button id="btn-product-take-photo" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold">Take Photo</button>
                <button id="btn-product-add-video" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold">Record / Add Video</button>
              </div>
            </div>
          </div>
          <div id="product-media-previews" class="hidden flex flex-wrap gap-2 mt-2.5"></div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-12 gap-2.5">
          <label class="col-span-2 sm:col-span-5 text-[11px] text-slate-400">Jewellery name
            <input id="product-name" required maxlength="80" placeholder="e.g. 22K Bridal Temple Necklace" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500" />
          </label>
          <label class="col-span-1 sm:col-span-3 text-[11px] text-slate-400">Category
            <select id="product-category" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2.5 text-sm text-white"><option>Gold</option><option>Silver</option><option>Other</option></select>
          </label>
          <label class="col-span-1 sm:col-span-2 text-[11px] text-slate-400">Purity
            <input id="product-purity" maxlength="20" placeholder="22K HUID" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500" />
          </label>
          <label class="col-span-1 sm:col-span-2 text-[11px] text-slate-400">Weight (g)
            <input id="product-weight" type="number" min="0" step="0.001" placeholder="0.000" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500" />
          </label>
          <label class="col-span-1 sm:col-span-2 text-[11px] text-slate-400">Making Type
            <select id="product-making-type" aria-label="Making charge type" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2.5 text-sm text-white"><option value="pct">Percentage (%)</option><option value="per_g">₹ per gram</option></select>
          </label>
          <label class="col-span-1 sm:col-span-2 text-[11px] text-slate-400"><span id="product-making-label">Making (%)</span>
            <input id="product-making" type="number" min="0" max="100" step="0.1" value="10" aria-label="Making charge percent" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-amber-500" />
          </label>
          <label class="col-span-1 sm:col-span-3 text-[11px] text-slate-400">Price ₹ (optional)
            <div class="flex items-center gap-1.5 mt-1">
              <input id="product-price" type="number" min="0" step="0.01" placeholder="Blank = On request" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500" />
              <button id="btn-product-autoprice" type="button" class="shrink-0 px-2.5 py-2.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-200 text-[11px] font-semibold" title="Fill live rate price">Auto ₹</button>
            </div>
          </label>
          <label class="col-span-1 sm:col-span-2 text-[11px] text-slate-400">Item code / SKU
            <input id="product-sku" maxlength="40" placeholder="SJ-001" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500" />
          </label>
          <label class="col-span-1 sm:col-span-2 text-[11px] text-slate-400">Stock status
            <select id="product-stock" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2.5 text-sm text-white">
              <option value="in_stock">In Stock</option>
              <option value="made_to_order">Made to Order</option>
              <option value="sold_out">Sold Out</option>
            </select>
          </label>
          <label class="col-span-2 sm:col-span-3 text-[11px] text-slate-400">Short note (optional)
            <input id="product-note" maxlength="160" placeholder="e.g. BIS 916 Hallmarked · Ready" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500" />
          </label>
          <div class="col-span-2 sm:col-span-12 flex items-center justify-between flex-wrap gap-2 pt-0.5">
            <label class="inline-flex items-center gap-2 text-xs text-amber-200 cursor-pointer">
              <input id="product-featured" type="checkbox" class="accent-amber-500" />
              ★ Feature as Showroom Pick (pins first in customer gallery)
            </label>
            <span id="product-autoprice-hint" class="hidden admin-autoprice-bar"></span>
          </div>
        </div>

        <div id="product-upload-progress" class="hidden space-y-1">
          <div class="flex items-center justify-between text-[11px] text-amber-200">
            <span id="product-upload-status-text">Uploading...</span>
            <span id="product-upload-pct" class="tabular-nums">0%</span>
          </div>
          <div class="jewel-progress-track"><div id="product-upload-bar" class="jewel-progress-fill" style="width:0%"></div></div>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button id="btn-save-local-product" type="button" class="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-xs sm:text-sm">Save Local Draft</button>
          <button id="btn-publish-product" type="submit" class="px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs sm:text-sm">Upload &amp; Publish to Website</button>
        </div>
      </form>
    </div>

    <!-- ADMIN TAB 2: GST ESTIMATE & COUNTER BILL SLIP MAKER -->
    <div id="admin-tab-bill" class="hidden admin-split-grid" role="tabpanel" aria-labelledby="admin-suite-tab-bill" tabindex="0" aria-hidden="true">
      <div class="admin-subcard space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h4 class="text-xs font-semibold text-amber-200">Counter GST Estimate / Invoice Builder</h4>
          <button id="btn-inline-bill-reset" type="button" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200">New Slip</button>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <label class="text-[11px] text-slate-400">Slip Type
            <select id="inline-bill-type" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white">
              <option value="GST Estimate">GST Estimate / Quotation</option>
              <option value="Tax Invoice">Counter Tax Invoice</option>
              <option value="Approval Memo">Approval Memo</option>
            </select>
          </label>
          <label class="text-[11px] text-slate-400">Slip No.
            <input id="inline-bill-no" maxlength="32" placeholder="SJ-2026-001" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white font-mono" />
          </label>
          <label class="text-[11px] text-slate-400">Customer Name
            <input id="inline-bill-cust" maxlength="80" placeholder="Walk-in Customer" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white" />
          </label>
          <label class="text-[11px] text-slate-400">Customer Mobile
            <input id="inline-bill-phone" type="tel" maxlength="15" placeholder="98XXXXXXXX" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white tabular-nums" />
          </label>
        </div>

        <div class="rounded-xl bg-slate-950/60 border border-slate-800 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-[11px] font-semibold text-amber-200">Add Jewellery Line Item</span>
            <select id="inline-bill-pick" aria-label="Pick a catalogue item to add to the bill" class="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-slate-200">
              <option value="">+ Pick from Catalogue…</option>
            </select>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <label class="col-span-2 text-[11px] text-slate-400">Item Description
              <input id="inline-bill-desc" maxlength="80" placeholder="e.g. 22K Bridal Haram Necklace" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white" />
            </label>
            <label class="text-[11px] text-slate-400">Metal &amp; Purity
              <select id="inline-bill-metal" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white">
                <option value="22K">Gold 916 / 22K</option>
                <option value="24K">Gold 999 / 24K</option>
                <option value="995">Gold 995 Fine</option>
                <option value="18K">Gold 750 / 18K</option>
                <option value="S999">Silver 999 Fine</option>
                <option value="S925">Silver 925 Sterling</option>
              </select>
            </label>
            <label class="text-[11px] text-slate-400">BIS HUID (optional)
              <input id="inline-bill-huid" maxlength="12" placeholder="AB12CD" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white font-mono" />
            </label>
            <label class="text-[11px] text-slate-400">Net Weight (g)
              <input id="inline-bill-wt" type="number" min="0" step="0.001" value="10" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white tabular-nums" />
            </label>
            <label class="text-[11px] text-slate-400">Making charge
              <input id="inline-bill-mc" type="number" min="0" step="0.1" value="10" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white tabular-nums" />
            </label>
            <label class="text-[11px] text-slate-400">Making Type
              <select id="inline-bill-mc-type" aria-label="Making charge type" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"><option value="pct">% of Metal</option><option value="per_g">₹ per gram</option></select>
            </label>
          </div>
          <div class="flex justify-end pt-1">
            <button id="btn-inline-bill-add" type="button" class="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs">+ Add Item</button>
          </div>
        </div>

        <div id="inline-bill-lines"></div>

        <div class="grid grid-cols-3 gap-2">
          <label class="text-[11px] text-slate-400">Old Metal ₹
            <input id="inline-bill-old" type="number" min="0" step="1" value="0" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white tabular-nums" />
          </label>
          <label class="text-[11px] text-slate-400">Discount ₹
            <input id="inline-bill-disc" type="number" min="0" step="1" value="0" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white tabular-nums" />
          </label>
          <label class="text-[11px] text-slate-400">Advance ₹
            <input id="inline-bill-adv" type="number" min="0" step="1" value="0" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white tabular-nums" />
          </label>
        </div>
        <label class="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input id="inline-bill-gst" type="checkbox" checked class="accent-amber-500" />
          Include statutory GST (CGST + SGST split)
        </label>
      </div>

      <div class="admin-subcard space-y-3">
        <h4 class="text-xs font-semibold text-amber-200">Printable Counter Slip Preview</h4>
        <div id="inline-bill-preview" class="admin-bill-paper"></div>
        <div class="flex flex-wrap gap-2">
          <button id="btn-inline-bill-print" type="button" class="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs">Print / Save PDF</button>
          <button id="btn-inline-bill-wa" type="button" class="px-3.5 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 font-semibold text-xs">Send on WhatsApp</button>
          <button id="btn-inline-bill-copy" type="button" class="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium text-xs">Copy Summary</button>
        </div>
      </div>
    </div>

    <!-- ADMIN TAB 3: CUSTOMER ORDERS & ADVANCE RATE-LOCK BOOK -->
    <div id="admin-tab-orders" class="hidden admin-split-grid" role="tabpanel" aria-labelledby="admin-suite-tab-orders" tabindex="0" aria-hidden="true">
      <div class="admin-subcard">
        <h4 class="text-xs font-semibold text-amber-200 mb-2.5">Book Custom Order / Advance Rate-Lock</h4>
        <form id="inline-order-form" class="space-y-2.5" novalidate>
          <div class="grid grid-cols-2 gap-2">
            <label class="text-[11px] text-slate-400">Customer Name *
              <input id="inline-ord-name" required maxlength="80" placeholder="Smt. Ananya Mohanty" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white" />
            </label>
            <label class="text-[11px] text-slate-400">WhatsApp / Mobile
              <input id="inline-ord-phone" type="tel" maxlength="15" placeholder="98XXXXXXXX" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white tabular-nums" />
            </label>
            <label class="col-span-2 text-[11px] text-slate-400">Jewellery Design / Item *
              <input id="inline-ord-item" required maxlength="120" placeholder="e.g. 22K Cuttack Filigree Bridal Choker" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white" />
            </label>
            <label class="text-[11px] text-slate-400">Metal
              <select id="inline-ord-metal" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white">
                <option value="22K">Gold 916 / 22K</option>
                <option value="24K">Gold 999 / 24K</option>
                <option value="18K">Gold 750 / 18K</option>
                <option value="S999">Silver 999 Fine</option>
                <option value="S925">Silver 925 Sterling</option>
              </select>
            </label>
            <label class="text-[11px] text-slate-400">Target Weight (g)
              <input id="inline-ord-wt" type="number" min="0" step="0.01" placeholder="25.00" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white tabular-nums" />
            </label>
            <label class="text-[11px] text-slate-400">Locked Rate ₹/g
              <div class="flex items-center gap-1 mt-1">
                <input id="inline-ord-rate" type="number" min="0" step="1" placeholder="Optional" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white tabular-nums" />
                <button id="btn-inline-ord-lock" type="button" class="shrink-0 px-2 py-2 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[10px] font-semibold">Live</button>
              </div>
            </label>
            <label class="text-[11px] text-slate-400">Advance Paid (₹)
              <input id="inline-ord-adv" type="number" min="0" step="1" value="0" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white tabular-nums" />
            </label>
            <label class="text-[11px] text-slate-400">Promised Delivery Date
              <input id="inline-ord-due" type="date" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white font-mono" />
            </label>
            <label class="text-[11px] text-slate-400">Status
              <select id="inline-ord-status" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white">
                <option value="Booked">Booked (Advance)</option>
                <option value="Karigar">In Workshop / Karigar</option>
                <option value="Ready">Ready for Pickup</option>
              </select>
            </label>
            <label class="col-span-2 text-[11px] text-slate-400">Notes
              <input id="inline-ord-note" maxlength="180" placeholder="Size / length / karigar note" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white" />
            </label>
          </div>
          <div class="flex justify-end pt-1">
            <button type="submit" class="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs">+ Save Customer Order</button>
          </div>
        </form>
      </div>

      <div class="admin-subcard space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h4 class="text-xs font-semibold text-amber-200">Order &amp; Advance Register</h4>
            <p id="inline-ord-summary" class="text-[10px] text-slate-400">0 active orders · ₹0 advance held</p>
          </div>
        </div>
        <div id="inline-ord-list"></div>
      </div>
    </div>
  </section>

  <div id="admin-edit-item-modal" class="jewel-modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="admin-edit-item-title">
    <div class="jewel-modal-card">
  <div class="flex items-center justify-between gap-2 mb-3">
    <div>
      <div class="flex items-center gap-2 flex-wrap">
        <h3 id="admin-edit-item-title" class="text-sm sm:text-base font-semibold text-white">Edit Jewellery Item</h3>
        <span data-admin-version class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 select-none">v1.1.48 Beta</span>
      </div>
      <p id="admin-edit-item-sub" class="text-[11px] text-slate-400 mt-0.5">Update details and sync.</p>
    </div>
    <button id="btn-close-admin-edit" type="button" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300" aria-label="Close">✕</button>
  </div>
  <form id="admin-edit-item-form" class="space-y-2.5" novalidate>
    <input id="oedit-id" type="hidden" />
    <input id="oedit-source" type="hidden" />
    <div class="grid grid-cols-2 gap-2">
      <label class="col-span-2 text-[11px] text-slate-400">Jewellery Name *
        <input id="oedit-name" required maxlength="80" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white" />
      </label>
      <label class="text-[11px] text-slate-400">Category
        <select id="oedit-cat" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white"><option value="Gold">Gold</option><option value="Silver">Silver</option><option value="Other">Other</option></select>
      </label>
      <label class="text-[11px] text-slate-400">Purity
        <input id="oedit-purity" maxlength="20" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white" />
      </label>
      <label class="text-[11px] text-slate-400">Weight (g)
        <input id="oedit-wt" type="number" min="0" step="0.001" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white tabular-nums" />
      </label>
      <label class="text-[11px] text-slate-400">Making Type
        <select id="oedit-mc-type" aria-label="Making charge type" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white"><option value="pct">Percentage (%)</option><option value="per_g">₹ per gram</option></select>
      </label>
      <label class="text-[11px] text-slate-400"><span id="oedit-mc-label">Making (%)</span>
        <input id="oedit-mc" type="number" min="0" max="100" step="0.1" aria-label="Making charge percent" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white tabular-nums" />
      </label>
      <label class="text-[11px] text-slate-400">Price ₹ (0 = On request)
        <div class="flex items-center gap-1 mt-1">
          <input id="oedit-price" type="number" min="0" step="0.01" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white tabular-nums" />
          <button id="btn-oedit-autoprice" type="button" class="shrink-0 px-2 py-2 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[10px] font-semibold">Auto ₹</button>
        </div>
      </label>
      <label class="text-[11px] text-slate-400">SKU / Code
        <input id="oedit-sku" maxlength="40" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white" />
      </label>
      <label class="text-[11px] text-slate-400">Stock Status
        <select id="oedit-stock" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white">
          <option value="in_stock">In Stock</option>
          <option value="made_to_order">Made to Order</option>
          <option value="sold_out">Sold Out</option>
        </select>
      </label>
      <label class="text-[11px] text-slate-400">Short Note
        <input id="oedit-note" maxlength="160" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white" />
      </label>
      <div class="col-span-2 text-[11px] text-slate-400">Photos &amp; videos (up to 6)
        <div id="oedit-media-list" class="flex flex-wrap gap-2 my-1"></div>
        <input id="oedit-media-input" type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" class="hidden" aria-label="Add photos or videos to this item" />
        <input id="oedit-video-input" type="file" accept="video/mp4,video/webm,video/quicktime" capture="environment" class="hidden" aria-label="Record or add a video to this item" />
        <div class="flex flex-wrap items-center gap-2 mt-1">
          <button id="btn-oedit-pick-media" type="button" class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[11px] font-semibold">＋ Add Photos / Videos</button>
          <button id="btn-oedit-add-video" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold">＋ Record / Add Video</button>
        </div>
        <p class="text-[10px] text-slate-500 mt-1">MP4, WebM, MOV video up to 20 MB for website publish (50 MB local).</p>
      </div>
      <label class="col-span-2 inline-flex items-center gap-2 text-xs text-amber-200 cursor-pointer pt-1">
        <input id="oedit-featured" type="checkbox" class="accent-amber-500" />
        ★ Feature as Showroom Pick (pins first)
      </label>
    </div>
    <div class="flex justify-end gap-2 pt-2">
      <button id="btn-cancel-admin-edit" type="button" class="px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-xs text-slate-200">Cancel</button>
      <button id="btn-save-admin-edit" type="submit" class="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs">Save Changes</button>
    </div>
  </form>
    </div>
  </div>

  <div id="admin-qr-tag-modal" class="jewel-modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="admin-qr-tag-title">
    <div class="jewel-modal-card">
  <div class="flex items-center justify-between gap-2 mb-3">
    <div>
      <div class="flex items-center gap-2 flex-wrap">
        <h3 id="admin-qr-tag-title" class="text-sm font-semibold text-white">Showroom QR Price Tag</h3>
        <span data-admin-version class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 select-none">v1.1.48 Beta</span>
      </div>
      <p class="text-[11px] text-slate-400">Scan opens item on Satyanarayan Jewellers Storefront.</p>
    </div>
    <button id="btn-close-qr-tag" type="button" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300" aria-label="Close">✕</button>
  </div>
  <div id="admin-qr-tag-stage" class="flex justify-center py-2"></div>
  <div class="flex justify-end gap-2 pt-2">
    <button id="btn-qr-tag-bill" type="button" class="px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-xs text-slate-200">+ Add to Bill Slip</button>
    <button id="btn-qr-tag-print" type="button" class="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs">Print Tag</button>
  </div>
    </div>
  </div>
`;
}
let adminSuiteBound = false;

// Adds the Admin Studio and its dialogs to #view-products / #admin-print-sheet. Safe to call on
// every reveal: the markup is inserted once and its listeners are bound once.
function mountAdminSuite() {
  if (!document.getElementById('admin-studio')) {
    const template = document.createElement('template');
    template.innerHTML = adminSuiteMarkup();
    const studio = template.content.querySelector('section#admin-studio');
    if (!studio) return false;
    const gallery = document.getElementById('view-products')?.querySelector('section.shop-gallery');
    if (gallery) gallery.after(studio);
    else document.getElementById('view-products')?.appendChild(studio);
    const printSheet = document.getElementById('admin-print-sheet');
    for (const node of [...template.content.children]) {
      if (printSheet) printSheet.before(node);
      else document.body.appendChild(node);
    }
  }
  if (!adminSuiteBound) {
    adminSuiteBound = true;
    bindAdminSuiteEvents();
  }
  document.querySelectorAll('[data-admin-version]').forEach(el => { el.textContent = ADMIN_APP_VERSION; });
  return true;
}

// --- Hidden admin entry: the Admin button is invisible to customers until revealed ---
function revealAdminAccess() {
  const firstReveal = !productAdmin.accessRevealed;
  productAdmin.accessRevealed = true;
  try { sessionStorage.setItem(ADMIN_ACCESS_REVEAL_KEY, '1'); } catch { /* storage may be blocked */ }
  mountAdminSuite();
  updateAdminStudioUI();
  if (firstReveal) document.getElementById('btn-admin-access')?.focus();
}

function concealAdminAccess() {
  productAdmin.accessRevealed = false;
  try { sessionStorage.removeItem(ADMIN_ACCESS_REVEAL_KEY); } catch { /* storage may be blocked */ }
  updateAdminStudioUI();
}

function renderPendingMediaPreviews() {
  const wrap = document.getElementById('product-media-previews');
  if (!wrap) return;
  if (!productAdmin.pendingFiles.length) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = productAdmin.pendingFiles.map((entry, idx) => {
    const previewTag = entry.type === 'video'
      ? `<video src="${escapeHtml(entry.previewUrl)}" muted playsinline class="w-16 h-16 object-cover rounded-lg bg-slate-950"></video>`
      : `<img src="${escapeHtml(entry.previewUrl)}" alt="${escapeHtml(entry.file.name)}" class="w-16 h-16 object-cover rounded-lg bg-slate-950" />`;
    return `
      <div class="relative rounded-lg border border-slate-700 bg-slate-950 p-1 flex flex-col items-center gap-1">
        ${previewTag}
        <span class="text-[9px] text-slate-400 truncate w-16 text-center">${entry.type === 'video' ? 'VID' : 'IMG'} · ${escapeHtml(formatFileBytes(entry.file.size))}</span>
        <button type="button" data-remove-pending="${idx}" class="pending-remove absolute -top-0.5 -right-1 w-5 h-5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-200 text-[10px] font-bold flex items-center justify-center" aria-label="Remove file">✕</button>
      </div>
    `;
  }).join('');
}

function classifyProductMediaFile(file) {
  const rawMime = String(file?.type || '').toLowerCase().trim();
  if (rawMime === 'image/jpg' || ALLOWED_IMAGE_MIME.test(rawMime)) {
    return { type: 'image', mime: rawMime === 'image/jpg' ? 'image/jpeg' : rawMime };
  }
  if (ALLOWED_VIDEO_MIME.test(rawMime)) {
    return { type: 'video', mime: rawMime };
  }
  // Some Android/Windows pickers leave file.type blank or send octet-stream for videos/photos.
  if (!rawMime || rawMime === 'application/octet-stream') {
    const ext = String(file?.name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
    const map = {
      jpg: ['image', 'image/jpeg'],
      jpeg: ['image', 'image/jpeg'],
      png: ['image', 'image/png'],
      webp: ['image', 'image/webp'],
      gif: ['image', 'image/gif'],
      mp4: ['video', 'video/mp4'],
      m4v: ['video', 'video/mp4'],
      webm: ['video', 'video/webm'],
      mov: ['video', 'video/quicktime']
    };
    if (map[ext]) return { type: map[ext][0], mime: map[ext][1] };
  }
  return null;
}

function clearPendingMedia() {
  productAdmin.pendingFiles.forEach((f) => { try { URL.revokeObjectURL(f.previewUrl); } catch { /* ignore */ } });
  productAdmin.pendingFiles = [];
  ['product-media-input', 'product-photo-input', 'product-video-input'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  renderPendingMediaPreviews();
}

function addPendingMediaFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const file of files) {
    if (productAdmin.pendingFiles.length >= MAX_MEDIA_PER_ITEM) {
      showToast(`Maximum ${MAX_MEDIA_PER_ITEM} photos/videos per jewellery item.`, 'alert');
      break;
    }
    const info = classifyProductMediaFile(file);
    if (!info) {
      showToast(`Unsupported file "${file.name}". Use JPG, PNG, WebP, GIF, MP4, WebM, or MOV.`, 'alert');
      continue;
    }
    const isImg = info.type === 'image';
    const isVid = info.type === 'video';
    if (isImg && file.size > MAX_IMAGE_BYTES) {
      showToast(`Image "${file.name}" is larger than 12 MB.`, 'alert');
      continue;
    }
    if (isVid && file.size > MAX_VIDEO_LOCAL_BYTES) {
      showToast(`Video "${file.name}" is larger than 50 MB.`, 'alert');
      continue;
    }
    productAdmin.pendingFiles.push({
      file,
      type: info.type,
      mime: info.mime,
      previewUrl: URL.createObjectURL(file)
    });
  }
  renderPendingMediaPreviews();
}

function getVisibleCatalogItems() {
  const published = productAdmin.publishedItems.map((p) => ({ ...p, _source: 'published' }));
  if (!productAdmin.unlocked) return published;
  const drafts = productAdmin.localItems.map((p) => ({ ...p, _source: 'local' }));
  return [...drafts, ...published];
}

function getFilteredCatalogItems() {
  const allItems = getVisibleCatalogItems();
  const query = (document.getElementById('product-search')?.value || '').trim().toLowerCase();
  const cat = productAdmin.activeCategory;
  const filtered = allItems.filter((p) => {
    if (cat === 'saved') {
      if (!productAdmin.savedIds.has(p.id)) return false;
    } else if (cat !== 'all' && String(p.category || 'Other') !== cat) {
      return false;
    }
    if (!query) return true;
    return [p.name, p.category, p.purity, p.sku, p.note].some((v) => String(v || '').toLowerCase().includes(query));
  });
  return { allItems, filtered };
}

function normalizeCatalogStockStatus(val) {
  return val === 'made_to_order' || val === 'sold_out' ? val : 'in_stock';
}

function sortCatalogItems(items) {
  const mode = productAdmin.sortMode || 'new';
  const priceOf = (p) => Number(p.price) || 0;
  const out = items.slice();
  const byFeatured = (a, b) => (Boolean(b.featured) === Boolean(a.featured) ? 0 : (b.featured ? 1 : -1));
  const byPrice = (a, b, dir) => {
    const feat = byFeatured(a, b);
    if (feat) return feat;
    const pa = priceOf(a);
    const pb = priceOf(b);
    if (!pa && !pb) return 0;
    if (!pa) return 1; // "price on request" always sorts last
    if (!pb) return -1;
    return dir === 'asc' ? pa - pb : pb - pa;
  };
  if (mode === 'price-asc') {
    out.sort((a, b) => byPrice(a, b, 'asc'));
  } else if (mode === 'price-desc') {
    out.sort((a, b) => byPrice(a, b, 'desc'));
  } else if (mode === 'name') {
    out.sort((a, b) => byFeatured(a, b) || String(a.name || '').localeCompare(String(b.name || ''), 'en'));
  } else {
    out.sort((a, b) => {
      const feat = byFeatured(a, b);
      if (feat) return feat;
      const ta = Date.parse(a.createdAt || '') || 0;
      const tb = Date.parse(b.createdAt || '') || 0;
      return tb - ta;
    });
  }
  return out;
}

function renderEmptyCollection(allItems) {
  const emptyText = allItems.length
    ? 'No jewellery matches these filters. Try another category or clear the search.'
    : (productAdmin.unlocked
        ? 'No jewellery uploaded yet. Add photos or videos in the Admin Upload Studio above.'
        : 'New jewellery designs are arriving shortly. Visit our showroom in Cuttack or check back soon.');
  const title = allItems.length
    ? (productAdmin.activeCategory === 'saved' ? 'No saved pieces yet' : 'Nothing matched')
    : 'Collection coming soon';
  return `
    <div class="shop-empty">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4.3 7.5 7.7 4.4 7.7-4.4M12 21v-9.1"/></svg>
      <h4>${escapeHtml(title)}</h4>
      <p>${escapeHtml(emptyText)}</p>
      ${allItems.length ? '<button type="button" class="shop-btn-ghost" data-shop-reset>Show all jewellery</button>' : ''}
    </div>`;
}

function renderProducts() {
  updateAdminStudioUI();
  renderCatalogStructuredData();
  const list = document.getElementById('product-list');
  if (!list) return;
  revokeGalleryObjectUrls();
  if (typeof renderWeddingPlan === 'function') renderWeddingPlan();

  const { allItems, filtered } = getFilteredCatalogItems();
  const sorted = sortCatalogItems(filtered);
  productAdmin.lastRenderedIds = sorted.map((p) => p.id);

  // Filter/sort chrome state
  syncCategoryPillStyles();
  const sortSelect = document.getElementById('product-sort');
  if (sortSelect && sortSelect.value !== productAdmin.sortMode) sortSelect.value = productAdmin.sortMode;
  const savedPill = document.getElementById('saved-count-pill');
  if (savedPill) savedPill.textContent = String(productAdmin.savedIds.size);
  const shareSavedButton = document.getElementById('btn-share-saved');
  if (shareSavedButton) shareSavedButton.classList.toggle('hidden', !productAdmin.publishedItems.some((item) => productAdmin.savedIds.has(item.id)));
  const searchInput = document.getElementById('product-search');
  document.getElementById('btn-clear-search')?.classList.toggle('hidden', !(searchInput?.value || '').trim());
  const resultsEl = document.getElementById('product-results-count');
  const hasFilters = productAdmin.activeCategory !== 'all' || Boolean((searchInput?.value || '').trim());
  document.getElementById('btn-clear-filters')?.classList.toggle('hidden', !hasFilters);
  if (resultsEl) {
    if (!allItems.length) {
      resultsEl.textContent = productAdmin.catalogLoaded ? '0 pieces' : 'Collection loading…';
    } else if (!sorted.length) {
      resultsEl.innerHTML = `Showing <strong>0</strong> of ${allItems.length} pieces`;
    } else {
      resultsEl.innerHTML = `${hasFilters ? 'Showing' : 'All'} <strong>${sorted.length}</strong>${hasFilters ? ` of ${allItems.length}` : ''} piece${sorted.length > 1 ? 's' : ''} · BIS hallmarked`;
    }
  }

  if (!sorted.length) {
    if (!allItems.length && !productAdmin.catalogLoaded) {
      list.innerHTML = Array.from({ length: 4 }, () => `<div class="shop-card shop-skeleton-card" aria-hidden="true"><div class="shop-skeleton-media"></div><div class="shop-skeleton-body"><span class="shop-skeleton-line"></span><span class="shop-skeleton-line short"></span><span class="shop-skeleton-line tiny"></span></div></div>`).join('');
    } else {
      list.innerHTML = renderEmptyCollection(allItems);
    }
    attachShopResetHandler();
    return;
  }

  stopAllProductVideoPreviews();
  list.innerHTML = sorted.map((p) => {
    const mediaList = resolveItemMediaList(p);
    const activeIdx = Math.min(productAdmin.activeMediaIndex.get(p.id) || 0, Math.max(0, mediaList.length - 1));
    const activeMedia = mediaList[activeIdx] || null;
    const previewVideo = mediaList.find((m) => m.type === 'video') || null;
    const hasVideo = Boolean(previewVideo);
    const isSaved = productAdmin.savedIds.has(p.id);
    const priceNum = Number(p.price) || 0;
    const stock = normalizeCatalogStockStatus(p.stockStatus);
    const isSoldOut = stock === 'sold_out';
    const isFeatured = Boolean(p.featured);

    let mediaHtml = `<div class="flex flex-col items-center justify-center gap-1.5 text-slate-500 p-4 text-center">
      <svg viewBox="0 0 24 24" class="w-8 h-8 text-amber-500/40" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/></svg>
      <span class="text-[10px]">Photo coming soon</span>
    </div>`;
    if (activeMedia) {
      mediaHtml = (activeMedia.type === 'video'
        ? `<video class="shop-card-video shop-preview-video product-open-lightbox cursor-pointer" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" data-media-idx="${activeIdx}" src="${escapeHtml(activeMedia.src)}" muted loop playsinline preload="metadata"></video><span class="shop-badge shop-badge-video">▶ Video</span>`
        : `<img loading="lazy" decoding="async" src="${escapeHtml(activeMedia.src)}" alt="${escapeHtml(p.name)}" class="product-open-lightbox cursor-pointer" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" data-media-idx="${activeIdx}" />${previewVideo ? `<video class="shop-hover-video shop-preview-video" data-preview-src="${escapeHtml(previewVideo.src)}" muted loop playsinline preload="none" aria-hidden="true"></video>` : ''}<span class="shop-badge">${escapeHtml(p.purity || p.category || 'Gold')}</span>${previewVideo ? '<span class="shop-badge shop-badge-preview">▶ Preview</span>' : ''}`)
        + (isFeatured ? '<span class="shop-badge shop-badge-featured">★ Pick</span>' : '')
        + (mediaList.length > 1
          ? `<div class="shop-dots">${mediaList.map((m, idx) => `<button type="button" class="shop-dot product-thumb-btn ${idx === activeIdx ? 'is-active' : ''}" data-product-id="${escapeHtml(p.id)}" data-media-idx="${idx}" aria-label="Show media ${idx + 1}"></button>`).join('')}</div>`
          : '')
        + `<button type="button" class="shop-zoom product-open-lightbox" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" data-media-idx="${activeIdx}" aria-label="View ${escapeHtml(p.name)} full size">⛶ View</button>`;
    }

    const specParts = [];
    if (p.purity) specParts.push(p.purity);
    if (Number(p.weight) > 0) specParts.push(`${Number(p.weight).toLocaleString('en-IN')} g`);
    if (itemMakingValue(p) > 0) specParts.push(`MC ${itemMakingLabel(p)}`);
    if (p.sku) specParts.push(`#${p.sku}`);
    const stockBadgeHtml = stock === 'made_to_order'
      ? '<span class="shop-stock-pill shop-stock-mto">Made to Order</span>'
      : isSoldOut
        ? '<span class="shop-stock-pill shop-stock-out">Sold Out</span>'
        : '';

    // `priceBasis` is published by the Admin Desk and says what the stored ₹ covers.
    // Only a metal-only price is flagged; anything else (including legacy items with no
    // `priceBasis`) keeps the historical "incl. GST · making charges extra" wording, so a
    // shopping bag's worth of older catalogue entries reads exactly as it did before.
    const priceIncludesGst = p.priceBasis !== 'metal';
    const priceUnitLabel = priceIncludesGst ? 'incl. GST' : '+ GST';
    const priceHtml = priceNum > 0
      ? `<span class="shop-price-now">${formatShopPrice(priceNum)}<span class="shop-price-unit">${priceUnitLabel}</span></span>
         ${Number(p.weight) > 0 ? `<span class="shop-price-note">≈ ${formatShopPrice(priceNum / Number(p.weight))}/g · ${p.priceBasis === 'metal_making_gst' ? 'incl. making charges' : 'making charges extra'}</span>` : `<span class="shop-price-note">${p.priceBasis === 'metal_making_gst' ? 'incl. making charges' : 'making charges extra'}</span>`}`
      : `<span class="shop-price-request"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7A8.4 8.4 0 0 1 4 11.5 8.5 8.5 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5Z"/></svg> Price on request</span>`;

    const adminBar = productAdmin.unlocked
      ? `<div class="shop-admin-row">
          <span class="${p._source === 'published' ? 'shop-admin-live' : 'shop-admin-draft'}">${p._source === 'published' ? 'Live' : 'Draft'}</span>
          <div class="shop-admin-btns">
            <button type="button" class="product-admin-edit bg-slate-800 border border-slate-700 text-slate-200" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}">Edit</button>
            <button type="button" class="product-admin-qr bg-slate-800 border border-slate-700 text-amber-200" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" title="Printable QR Price Tag">QR</button>
            <button type="button" class="product-admin-bill bg-amber-500/15 border border-amber-400/40 text-amber-200" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" title="Add to GST Bill Slip">+Bill</button>
            ${p._source === 'local' && productAdmin.ghConnected ? `<button type="button" class="product-publish-draft bg-emerald-500/20 border border-emerald-500/40 text-emerald-200" data-product-id="${escapeHtml(p.id)}">Publish</button>` : ''}
            <button type="button" class="product-delete bg-rose-500/10 border border-rose-500/30 text-rose-300" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" aria-label="Delete ${escapeHtml(p.name)}">Delete</button>
          </div>
        </div>`
      : '';

    return `
      <article class="shop-card${isFeatured ? ' is-featured' : ''}${isSoldOut ? ' is-sold-out' : ''}" data-product-card="${escapeHtml(p.id)}"${hasVideo ? ' data-has-video="true"' : ''}>
        <div class="shop-card-media">
          ${mediaHtml}
          <button type="button" class="shop-wish product-save-btn ${isSaved ? 'is-saved' : ''}" data-product-id="${escapeHtml(p.id)}" aria-pressed="${isSaved ? 'true' : 'false'}" aria-label="${isSaved ? 'Remove from' : 'Save'} ${escapeHtml(p.name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
          </button>
        </div>
        <div class="shop-card-body">
          <span class="shop-cat-tag">${escapeHtml(p.category || 'Gold')}</span>
          <h4 class="shop-name product-open-lightbox cursor-pointer" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}">${escapeHtml(p.name)}</h4>
          ${(specParts.length || stockBadgeHtml) ? `<div class="shop-specs">${specParts.map((s) => `<span class="shop-spec">${escapeHtml(s)}</span>`).join('')}${stockBadgeHtml}</div>` : ''}
          <div class="shop-price">${priceHtml}${priceNum > 0 ? `<span class="shop-price-note">${t('catalog-price-note') || 'Indicative price · confirm today'}</span>` : ''}</div>
          <div class="shop-card-actions">
            <button type="button" class="shop-quick-btn product-wa-enquire" data-product-id="${escapeHtml(p.id)}" data-source="${p._source}" aria-label="Enquire about ${escapeHtml(p.name)} on WhatsApp" title="Enquire on WhatsApp">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2zm5.82 14.01c-.24.68-1.41 1.3-1.95 1.38-.5.08-1.13.11-1.82-.11-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.17-4.93-4.36-.14-.19-1.18-1.57-1.18-3 0-1.43.75-2.13 1.01-2.42.27-.29.58-.36.78-.36.19 0 .39 0 .56.01.18.01.42-.07.66.5.24.58.82 2.01.89 2.15.07.15.12.32.02.51-.1.19-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.6.17.29.76 1.25 1.63 2.03 1.12 1 2.06 1.31 2.35 1.46.29.15.46.12.63-.07.17-.19.73-.85.92-1.14.19-.29.39-.24.66-.15.27.1 1.7.8 1.99.95.29.14.49.22.56.34.07.12.07.7-.17 1.38z"/></svg>
              ${isSoldOut ? 'Ask to Restock' : 'Enquire on WhatsApp'}
            </button>
          </div>
          ${p.note ? `<p class="shop-price-note" style="margin:0.3rem 0 0;line-height:1.5">${escapeHtml(p.note)}</p>` : ''}
          ${adminBar}
        </div>
      </article>
    `;
  }).join('');
}

function attachShopResetHandler() {
  const list = document.getElementById('product-list');
  if (!list || list.dataset.resetBound === '1') return;
  list.dataset.resetBound = '1';
  list.addEventListener('click', (e) => {
    if (!e.target.closest('[data-shop-reset]')) return;
    productAdmin.activeCategory = 'all';
    productAdmin.sortMode = 'new';
    const input = document.getElementById('product-search');
    if (input) input.value = '';
    const sort = document.getElementById('product-sort');
    if (sort) sort.value = 'new';
    syncCategoryPillStyles();
    renderProducts();
  });
}

let activePreviewCard = null;

function stopProductVideoPreview(card) {
  if (!card) return;
  delete card.dataset.previewPending;
  card.classList.remove('is-previewing');
  const video = card.querySelector('video.shop-preview-video');
  if (video) {
    try { video.pause(); } catch { /* ignore */ }
    try { video.currentTime = 0; } catch { /* ignore */ }
  }
  if (activePreviewCard === card) activePreviewCard = null;
}

function stopAllProductVideoPreviews() {
  if (activePreviewCard) stopProductVideoPreview(activePreviewCard);
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.shop-card.is-previewing').forEach((card) => stopProductVideoPreview(card));
  }
}

function startProductVideoPreview(card) {
  if (!card || card.dataset.hasVideo !== 'true') return;
  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (activePreviewCard && activePreviewCard !== card) stopProductVideoPreview(activePreviewCard);
  const video = card.querySelector('video.shop-preview-video');
  if (!video) return;
  if (!video.getAttribute('src') && video.dataset.previewSrc) {
    video.setAttribute('src', video.dataset.previewSrc);
  }
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  activePreviewCard = card;
  card.dataset.previewPending = '1';
  const show = () => {
    if (activePreviewCard === card && card.dataset.previewPending === '1') {
      card.classList.add('is-previewing');
    }
  };
  if (video.readyState >= 2) show();
  else if (typeof video.addEventListener === 'function') video.addEventListener('playing', show, { once: true });
  try {
    const playResult = video.play();
    if (playResult && typeof playResult.then === 'function') {
      playResult.then(show).catch(() => {
        if (activePreviewCard === card) stopProductVideoPreview(card);
      });
    }
  } catch {
    stopProductVideoPreview(card);
  }
}

function attachShopVideoPreviewHandlers() {
  const list = document.getElementById('product-list');
  if (!list || list.dataset.previewBound === '1') return;
  list.dataset.previewBound = '1';
  list.addEventListener('pointerover', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    const card = e.target.closest('.shop-card[data-has-video="true"]');
    if (!card || card.contains(e.relatedTarget)) return;
    startProductVideoPreview(card);
  });
  list.addEventListener('pointerout', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    const card = e.target.closest('.shop-card[data-has-video="true"]');
    if (!card || card.contains(e.relatedTarget)) return;
    stopProductVideoPreview(card);
  });
  list.addEventListener('touchstart', (e) => {
    const card = e.target.closest('.shop-card[data-has-video="true"]');
    if (card) startProductVideoPreview(card);
  }, { passive: true });
  list.addEventListener('focusin', (e) => {
    const card = e.target.closest('.shop-card[data-has-video="true"]');
    if (card) startProductVideoPreview(card);
  });
  list.addEventListener('focusout', (e) => {
    const card = e.target.closest('.shop-card[data-has-video="true"]');
    if (!card || card.contains(e.relatedTarget)) return;
    stopProductVideoPreview(card);
  });
  document.addEventListener('touchstart', (e) => {
    if (activePreviewCard && !e.target.closest('.shop-card[data-has-video="true"]')) {
      stopAllProductVideoPreviews();
    }
  }, { passive: true });
}

function openProductLightbox(itemId, source, startIdx = 0) {
  stopAllProductVideoPreviews();
  const pool = source === 'local' ? productAdmin.localItems : productAdmin.publishedItems;
  const item = pool.find((x) => x.id === itemId);
  if (!item) return;
  revokeLightboxObjectUrls();
  const media = resolveItemMediaList(item, productAdmin.lightboxObjectUrls);
  productAdmin.lightboxItem = { item, media };
  productAdmin.lightboxIdx = Math.max(0, Math.min(startIdx, media.length - 1));
  renderLightboxStage();
  openDialog('product-lightbox');
  document.querySelector('#product-lightbox .jewel-lightbox-card')?.scrollTo(0, 0);
  // Each piece has its own address, so the phone's Back button returns to the shop.
  const hash = `#products?sku=${encodeURIComponent(item.sku || item.id)}`;
  if (location.hash !== hash) {
    try { history.pushState({ sjProduct: true }, '', hash); } catch { /* ignore */ }
  }
}

function renderLightboxStage() {
  const ctx = productAdmin.lightboxItem;
  if (!ctx) return;
  const stage = document.getElementById('lightbox-stage');
  const title = document.getElementById('lightbox-title');
  const meta = document.getElementById('lightbox-meta');
  const thumbs = document.getElementById('lightbox-thumbs');
  const m = ctx.media[productAdmin.lightboxIdx];
  if (!stage) return;

  if (title) title.textContent = ctx.item.name;
  const weightNum = Number(ctx.item.weight) || 0;
  const isSilver = String(ctx.item.category || '').toLowerCase() === 'silver';
  // Only show the hallmark guide when the gold fineness is actually recorded on the item.
  const hallmark = !isSilver && String(ctx.item.purity || '').match(/\b(22K|18K|14K)\b/i);
  const fineness = hallmark ? { '22K': '916', '18K': '750', '14K': '585' }[hallmark[1].toUpperCase()] : '';
  const eyebrow = document.getElementById('lightbox-eyebrow');
  if (eyebrow) eyebrow.textContent = [ctx.item.purity, ctx.item.category || 'Gold'].filter(Boolean).join(' · ');
  const priceNum = Number(ctx.item.price) || 0;
  const itemGstPct = statutoryRatesFor(isSilver ? 'silver' : 'gold').gstPct;
  const item = ctx.item;
  const itemIncludesGst = item.priceBasis !== 'metal';
  const isSoldOut = normalizeCatalogStockStatus(ctx.item.stockStatus) === 'sold_out';
  const tile = (label, value) => value ? `<div><span>${label}</span><b class="pdp-serif">${escapeHtml(value)}</b></div>` : '';
  const source = productAdmin.localItems.includes(item) ? 'local' : 'published';
  if (meta) meta.innerHTML = `
    ${productAdmin.unlocked && productAdmin.ghConnected ? `<button type="button" class="pdp-add-photos" data-product-id="${escapeHtml(item.id)}" data-source="${source}">＋ Add or remove photos / videos</button>` : ''}
    <div class="pdp-price">
      ${priceNum > 0 ? '<em>Listed price</em>' : ''}
      <strong class="pdp-serif">${priceNum > 0 ? formatShopPrice(priceNum) : 'Price on request'}</strong>
      ${priceNum > 0 ? `<span>${itemIncludesGst ? (item.priceBasis === 'metal_making_gst' ? `Incl. making charges &amp; ${itemGstPct}% GST` : `Incl. ${itemGstPct}% GST · making charges extra`) : `Metal value · ${itemGstPct}% GST extra`}</span><span>${escapeHtml(t('catalog-price-note') || 'Indicative price · confirm today')}</span>` : ''}
    </div>
    <div class="pdp-tiles">${tile('Purity', ctx.item.purity)}${tile('Weight', weightNum > 0 ? `${weightNum.toLocaleString('en-IN')} g` : '')}${tile('Code', ctx.item.sku)}</div>
    <section id="lightbox-breakup" class="pdp-section" hidden></section>
    ${fineness ? `<section class="pdp-section"><h4>The hallmark promise</h4><div class="pdp-hallmark"><div><b class="pdp-serif">BIS</b>Standard Mark</div><div><b class="pdp-serif">${hallmark[1].toUpperCase()}${fineness}</b>Gold purity</div><div><b class="pdp-serif">HUID</b>Six-digit unique code</div></div></section>` : ''}
    <p class="pdp-note">${isSoldOut ? '<strong>Sold Out</strong> · ' : ''}Showroom pickup in Cuttack · Insured delivery on request</p>`;
  renderProductBreakup();

  stage.innerHTML = !m
    ? '<span class="text-xs text-slate-400">Photo coming soon</span>'
    : m.type === 'video'
    ? `<video src="${escapeHtml(m.src)}" controls autoplay playsinline></video>`
    : `<img src="${escapeHtml(m.src)}" alt="${escapeHtml(ctx.item.name)}" />`;
  if (thumbs) {
    thumbs.classList.toggle('hidden', ctx.media.length <= 1);
    thumbs.innerHTML = ctx.media.map((x, i) => `<button type="button" class="pdp-thumb${i === productAdmin.lightboxIdx ? ' is-active' : ''}" data-lightbox-idx="${i}" aria-label="Show ${x.type === 'video' ? 'video' : 'photo'} ${i + 1}" aria-pressed="${i === productAdmin.lightboxIdx}">${x.type === 'video' ? '▶' : `<img src="${escapeHtml(x.src)}" alt="" />`}</button>`).join('');
  }

  const actions = document.getElementById('lightbox-actions');
  if (actions) {
    const item = ctx.item;
    const src = item._source || (productAdmin.localItems.includes(item) ? 'local' : 'published');
    const isSaved = productAdmin.savedIds.has(item.id);
    const isSoldOut = normalizeCatalogStockStatus(item.stockStatus) === 'sold_out';
    const callHref = SJ_SHOP ? SJ_SHOP.telHref() : '';
    const id = escapeHtml(item.id);
    actions.innerHTML = `
      <div class="pdp-buttons">
        <button type="button" class="pdp-btn product-wa-enquire" data-product-id="${id}" data-source="${src}">${isSoldOut ? 'Ask on WhatsApp' : 'Order on WhatsApp'}</button>
        <button type="button" class="pdp-btn pdp-save product-save-btn" data-product-id="${id}" aria-pressed="${isSaved}" aria-label="${isSaved ? 'Remove from wishlist' : 'Add to wishlist'}">${isSaved ? '♥' : '♡'}</button>
      </div>
      <div class="pdp-links">
        ${callHref ? `<a class="pdp-link" href="${escapeHtml(callHref)}">Call the showroom</a>` : ''}
        <button type="button" class="pdp-link product-share-btn" data-product-id="${id}" data-source="${src}">Share this piece</button>
      </div>`;
  }
}

// The Android APK wraps this page in a WebView, which has no Web Share API either.
// Returns window.SJNative when it exposes shareText(title, text); null in a normal browser.
function nativeShareBridge() {
  const n = typeof window !== 'undefined' ? window.SJNative : null;
  return n && typeof n.shareText === 'function' ? n : null;
}

async function copyTextWithFallback(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fall through to execCommand */ }
  }
  let ta = null;
  try {
    ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(0, text.length);
    return document.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    if (ta) ta.remove();
  }
}

async function shareSingleProduct(id, source) {
  const item = findCatalogItem(id, source);
  if (!item) return;
  const url = `https://satyanarayanjewellery.github.io/shop/#products?sku=${encodeURIComponent(item.sku || item.id)}`;
  const title = String(item.name || 'Satyanarayan Jewellers');
  const native = nativeShareBridge();
  if (native) {
    try {
      if (native.shareText(title, `${title}\n${url}`)) return;
    } catch { /* fall through to Web Share / clipboard */ }
  }
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  if (await copyTextWithFallback(url)) {
    showToast('Product link copied.', 'success');
  } else {
    showToast('Could not share this piece.', 'alert');
  }
}

// Gold/silver rate and making charges for the open piece, at the board's current rate.
function renderProductBreakup() {
  const item = productAdmin.lightboxItem?.item;
  const box = document.getElementById('lightbox-breakup');
  if (!item || !box) return;
  const isSilver = String(item.category || '').toLowerCase() === 'silver';
  const weight = Number(item.weight) || 0;
  const making = resolveItemMaking(item);
  const est = (isSilver || item.purity) && weight > 0 && itemMakingValue(item) > 0
    ? computeInlineAutoItemPrice({ category: item.category, purity: item.purity, weight, ...making }, state.prices)
    : null;
  box.hidden = !(est && est.baseValue > 0);
  if (box.hidden) return;
  const metal = isSilver ? 'Silver' : 'Gold';
  const row = (label, value) => `<div><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
  const rate = perGramExGstForMetal(est.metal, state.prices);
  box.innerHTML = `
    <h4>Price breakup</h4>
    <div class="pdp-certificate"><dl class="pdp-specs">
      ${row('Net weight', `${weight.toLocaleString('en-IN')} g`)}
      ${row(`${metal} rate per gram${item.purity ? ` (${item.purity})` : ''}`, fmtINR(rate, 2))}
      ${row(`Total ${metal.toLowerCase()} value`, formatShopPrice(est.baseValue))}
      ${row(`Making charges per gram (${itemMakingLabel(item)})`, fmtINR(est.makingCharges / weight, 2))}
      ${row('Total making charges', formatShopPrice(est.makingCharges))}
      ${row('Amount before GST', formatShopPrice(est.baseValue + est.makingCharges))}
      ${row(`GST (${est.gstPct}%)`, formatShopPrice(est.gstAmount))}
      <div class="pdp-total"><dt>Grand total</dt><dd>${formatShopPrice(est.grandTotal)}</dd></div>
    </dl></div>`;
}

function closeProductLightbox() {
  hideProductPage();
  if (!/^#products\?/.test(location.hash)) return;
  try {
    if (history.state?.sjProduct) history.back();
    else history.replaceState(null, '', VIEW_HASHES.products);
  } catch { /* ignore */ }
}

function hideProductPage() {
  const stage = document.getElementById('lightbox-stage');
  closeDialog('product-lightbox');
  if (stage) stage.innerHTML = '';
  productAdmin.lightboxItem = null;
  revokeLightboxObjectUrls();
}

function openAdminAuthModal() {
  const modal = document.getElementById('admin-auth-modal');
  const errGh = document.getElementById('admin-gh-error');
  const tokenInput = document.getElementById('admin-gh-token');
  const disconnectBtn = document.getElementById('btn-admin-gh-disconnect');
  if (errGh) { errGh.classList.add('hidden'); errGh.textContent = ''; }
  if (tokenInput) {
    tokenInput.type = 'password';
    tokenInput.value = '';
  }
  const toggleBtn = document.getElementById('btn-toggle-gh-token');
  if (toggleBtn) toggleBtn.textContent = 'Show';
  if (disconnectBtn) disconnectBtn.classList.toggle('hidden', !(productAdmin.ghConnected || getStoredGitHubToken()));
  openDialog('admin-auth-modal');
  setTimeout(() => {
    if (document.getElementById('admin-auth-modal')?.dataset.dialogOpen === 'true') tokenInput?.focus();
  }, 40);
}

function closeAdminAuthModal() {
  closeDialog('admin-auth-modal');
}

function collectProductFormData() {
  const name = (document.getElementById('product-name')?.value || '').trim();
  const rawPrice = (document.getElementById('product-price')?.value || '').trim();
  const price = rawPrice === '' ? 0 : Number(rawPrice);
  if (!name) {
    showToast('Enter a jewellery name.', 'alert');
    return null;
  }
  if (!Number.isFinite(price) || price < 0) {
    showToast('Enter a valid price or leave blank for "Price on request".', 'alert');
    return null;
  }
  if (!productAdmin.pendingFiles.length) {
    showToast('Please select at least one jewellery photo or video.', 'alert');
    return null;
  }
  const priceEl = document.getElementById('product-price');
  return {
    id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    category: document.getElementById('product-category')?.value || 'Gold',
    purity: (document.getElementById('product-purity')?.value || '').trim(),
    weight: Math.max(0, Number(document.getElementById('product-weight')?.value) || 0),
    ...readInlineMaking('product-making-type', 'product-making'),
    price,
    priceBasis: price > 0 ? (priceEl?.dataset.basis || 'metal_making_gst') : '',
    sku: (document.getElementById('product-sku')?.value || '').trim(),
    stockStatus: normalizeCatalogStockStatus(document.getElementById('product-stock')?.value),
    featured: Boolean(document.getElementById('product-featured')?.checked),
    note: (document.getElementById('product-note')?.value || '').trim(),
    createdAt: new Date().toISOString()
  };
}

// =========================================================================
// INLINE ADMIN SUITE: AUTO-PRICING, GST BILL SLIP, ORDER BOOK & QR TAGS
// =========================================================================
function getActiveAdminPrices() {
  if (state.live && Number.isFinite(state.live.spotGold) && Number.isFinite(state.live.spotSilver) && Number.isFinite(state.live.usdInr)) {
    return computeCityPrices(state.cityId || 'cuttack', state.live.spotGold, state.live.spotSilver, state.live.usdInr);
  }
  return null;
}

function inferInlineMetalCode(category = 'Gold', purity = '') {
  const cat = String(category || '').toLowerCase();
  const pur = String(purity || '').toUpperCase();
  if (cat === 'silver' || pur.includes('SILVER') || pur.includes('925') || pur.includes('S999') || pur.includes('S925')) {
    return pur.includes('925') ? 'S925' : 'S999';
  }
  if (pur.includes('24K') || pur.includes('999')) return '24K';
  if (pur.includes('995')) return '995';
  if (pur.includes('18K') || pur.includes('750')) return '18K';
  return '22K';
}

function perGramExGstForMetal(metal, prices) {
  if (!prices) return 0;
  const map = {
    '24K': prices.gold999ExGst / 10,
    '995': prices.gold995ExGst / 10,
    '22K': prices.gold916ExGst / 10,
    '18K': prices.gold18ExGst / 10,
    S999: prices.silver999ExGst / 1000,
    S925: prices.silver925ExGst / 1000
  };
  return map[metal] || (prices.gold916ExGst / 10) || 0;
}

// A product's making charges are charged one of two ways: % of the metal value (`pct`,
// the original catalogue shape) or a flat ₹ per gram (`per_g`). Records written before
// per-gram support carry only `makingPct`, so a missing `makingType` resolves to `pct`.
// The inactive field is stored as 0 so published records carry the full making shape.
function normalizeMakingType(val) {
  return val === 'per_g' ? 'per_g' : 'pct';
}

function normalizeMakingPerGram(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function resolveItemMaking(item = {}) {
  const makingType = normalizeMakingType(item && item.makingType);
  const makingPct = Math.max(0, Math.min(100, Number(item && item.makingPct) || 0));
  const makingPerGram = normalizeMakingPerGram(item && item.makingPerGram);
  return makingType === 'per_g'
    ? { makingType, makingPct: 0, makingPerGram }
    : { makingType, makingPct, makingPerGram: 0 };
}

function itemMakingValue(item = {}) {
  const m = resolveItemMaking(item);
  return m.makingType === 'per_g' ? m.makingPerGram : m.makingPct;
}

function itemMakingLabel(item = {}) {
  const m = resolveItemMaking(item);
  return m.makingType === 'per_g'
    ? `${fmtINR(m.makingPerGram, m.makingPerGram % 1 === 0 ? 0 : 2)}/g`
    : `${m.makingPct}%`;
}

// --- Inline Admin making controls (upload form + edit dialog) ---
// One numeric input whose meaning follows its type selector (% vs ₹/gram); each type
// remembers its own last-entered number so flipping never reinterprets 10% as ₹10/g.
function syncInlineMakingControls(typeId, inputId, labelId) {
  const typeEl = document.getElementById(typeId);
  const input = document.getElementById(inputId);
  const label = labelId ? document.getElementById(labelId) : null;
  if (!typeEl || !input) return;
  const type = normalizeMakingType(typeEl.value);
  const prev = input.dataset.activeType || '';
  if (prev !== type) {
    if (prev) input.dataset[prev === 'per_g' ? 'perGramVal' : 'pctVal'] = input.value;
    const stored = input.dataset[type === 'per_g' ? 'perGramVal' : 'pctVal'];
    if (stored !== undefined) input.value = stored;
    else input.value = type === 'pct' ? '10' : '';
  }
  input.dataset.activeType = type;
  if (label) label.textContent = type === 'per_g' ? 'Making (₹ per gram)' : 'Making (%)';
  input.max = type === 'per_g' ? '' : '100';
  input.step = type === 'per_g' ? '0.01' : '0.1';
  input.placeholder = type === 'per_g' ? 'e.g. 450' : '10';
  input.setAttribute('aria-label', type === 'per_g' ? 'Making charge in rupees per gram' : 'Making charge percent');
}

function setInlineMakingControls(typeId, inputId, labelId, item = {}) {
  const typeEl = document.getElementById(typeId);
  const input = document.getElementById(inputId);
  if (!typeEl || !input) return;
  const m = resolveItemMaking(item);
  input.dataset.pctVal = String(Number(item.makingPct) > 0 ? Number(item.makingPct) : 10);
  input.dataset.perGramVal = String(m.makingPerGram > 0 ? m.makingPerGram : '');
  delete input.dataset.activeType;
  typeEl.value = m.makingType;
  syncInlineMakingControls(typeId, inputId, labelId);
  if (m.makingType === 'pct' && !(Number(item.makingPct) > 0) && Number(item.makingPct) === 0) input.value = '0';
}

function resetInlineMakingControls(typeId, inputId, labelId) {
  const input = document.getElementById(inputId);
  if (input) {
    delete input.dataset.pctVal;
    delete input.dataset.perGramVal;
    delete input.dataset.activeType;
  }
  syncInlineMakingControls(typeId, inputId, labelId);
}

function readInlineMaking(typeId, inputId) {
  const type = normalizeMakingType(document.getElementById(typeId)?.value);
  const raw = Math.max(0, Number(document.getElementById(inputId)?.value) || 0);
  return resolveItemMaking(type === 'per_g'
    ? { makingType: 'per_g', makingPerGram: raw }
    : { makingType: 'pct', makingPct: raw });
}

function computeInlineAutoItemPrice({ category = 'Gold', purity = '', weight = 0, makingPct = 10, makingType, makingPerGram }, prices = getActiveAdminPrices()) {
  const w = Math.max(0, Number(weight) || 0);
  if (!prices || !(w > 0)) return null;
  const metal = inferInlineMetalCode(category, purity);
  const isSilver = metal === 'S999' || metal === 'S925';
  const rate = perGramExGstForMetal(metal, prices);
  const baseValue = Math.round(w * rate);
  const mt = normalizeMakingType(makingType);
  const makingVal = mt === 'per_g'
    ? (makingPerGram !== undefined && makingPerGram !== null && makingPerGram !== ''
      ? Math.max(0, Number(makingPerGram) || 0)
      : Math.max(0, Number(makingPct) || 0))
    : Math.max(0, Number(makingPct) || 0);
  const mc = mt === 'per_g'
    ? Math.round(w * makingVal)
    : Math.round(baseValue * (makingVal / 100));
  const gstPct = statutoryRatesFor(isSilver ? 'silver' : 'gold').gstPct;
  const gstAmount = Math.round((baseValue + mc) * (gstPct / 100));
  const makingLabel = mt === 'per_g'
    ? `${fmtINR(makingVal, makingVal % 1 === 0 ? 0 : 2)}/g`
    : `${makingVal}%`;
  return { metal, baseValue, makingCharges: mc, makingType: mt, makingVal, makingLabel, gstPct, gstAmount, grandTotal: baseValue + mc + gstAmount };
}

function updateInlineAutoPriceHint() {
  const el = document.getElementById('product-autoprice-hint');
  if (!el) return;
  const w = Math.max(0, Number(document.getElementById('product-weight')?.value) || 0);
  const est = computeInlineAutoItemPrice({
    category: document.getElementById('product-category')?.value || 'Gold',
    purity: document.getElementById('product-purity')?.value || '',
    weight: w,
    ...readInlineMaking('product-making-type', 'product-making')
  });
  if (!est) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  el.textContent = `Live ${est.metal} (${w}g): Metal ${formatShopPrice(est.baseValue)} + Making (${est.makingLabel}) ${formatShopPrice(est.makingCharges)} + ${est.gstPct}% GST = ${formatShopPrice(est.grandTotal)}`;
}

function todayIstIsoInline(now = new Date()) {
  try {
    const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch { /* fallback */ }
  return new Date(now.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
}

function nextInlineBillNo(bump = false) {
  const yr = todayIstIsoInline().slice(0, 4);
  let seq = 1;
  try { seq = Math.max(1, Number(localStorage.getItem(ADMIN_BILL_SEQ_KEY) || '1') || 1); } catch { /* ignore */ }
  if (bump) {
    seq += 1;
    try { localStorage.setItem(ADMIN_BILL_SEQ_KEY, String(seq)); } catch { /* ignore */ }
  }
  return `SJ-${yr}-${String(seq).padStart(3, '0')}`;
}

function computeInlineBillTotals(billDraft = productAdmin.bill, prices = getActiveAdminPrices()) {
  const includeGst = billDraft.includeGst !== false;
  const lines = (Array.isArray(billDraft.lines) ? billDraft.lines : []).map((ln, idx) => {
    const metal = ['24K', '995', '22K', '18K', 'S999', 'S925'].includes(ln.metal) ? ln.metal : '22K';
    const isSilver = metal === 'S999' || metal === 'S925';
    const weight = Math.max(0, Number(ln.weight) || 0);
    const ratePerGram = Number(ln.ratePerGram) > 0 ? Number(ln.ratePerGram) : Math.round(perGramExGstForMetal(metal, prices));
    const metalValue = Math.round(weight * ratePerGram);
    const mv = Math.max(0, Number(ln.makingVal) || 0);
    const mt = ln.makingType === 'per_g' || ln.makingType === 'flat' ? ln.makingType : 'pct';
    const makingCharges = mt === 'flat'
      ? Math.round(mv)
      : mt === 'per_g' ? Math.round(weight * mv) : Math.round(metalValue * (mv / 100));
    const makingLabel = mt === 'flat'
      ? `${formatShopPrice(mv)} flat`
      : mt === 'per_g' ? `${formatShopPrice(mv)}/g` : `${mv}%`;
    const taxable = metalValue + makingCharges;
    const gstPct = statutoryRatesFor(isSilver ? 'silver' : 'gold').gstPct;
    const gstAmount = includeGst ? Math.round(taxable * (gstPct / 100)) : 0;
    return {
      id: ln.id || `ibl-${idx + 1}`,
      desc: String(ln.desc || 'Jewellery Item').trim().slice(0, 80),
      metal,
      huid: String(ln.huid || '').trim().toUpperCase().slice(0, 12),
      weight,
      ratePerGram,
      metalValue,
      makingLabel,
      makingCharges,
      taxable,
      gstPct,
      gstAmount,
      lineTotal: taxable + gstAmount
    };
  });
  const totalWeight = lines.reduce((a, l) => a + l.weight, 0);
  const metalSubtotal = lines.reduce((a, l) => a + l.metalValue, 0);
  const makingSubtotal = lines.reduce((a, l) => a + l.makingCharges, 0);
  const discount = Math.min(metalSubtotal + makingSubtotal, Math.max(0, Math.round(Number(billDraft.discount) || 0)));
  const taxableValue = Math.max(0, metalSubtotal + makingSubtotal - discount);
  const rawGst = lines.reduce((a, l) => a + l.gstAmount, 0);
  const preDiscountTaxable = metalSubtotal + makingSubtotal;
  const discountRatio = preDiscountTaxable > 0 ? (taxableValue / preDiscountTaxable) : 0;
  const gstTotal = includeGst
    ? (discount > 0
      ? Math.round(lines.reduce((a, l) => a + l.taxable * (l.gstPct / 100), 0) * discountRatio)
      : rawGst)
    : 0;
  const cgst = Math.floor(gstTotal / 2);
  const sgst = gstTotal - cgst;
  const grossTotal = taxableValue + gstTotal;
  const oldExchange = Math.max(0, Math.round(Number(billDraft.oldExchange) || 0));
  const advance = Math.max(0, Math.round(Number(billDraft.advance) || 0));
  return { lines, totalWeight, metalSubtotal, makingSubtotal, discount, taxableValue, gstTotal, cgst, sgst, grossTotal, oldExchange, advance, netPayable: grossTotal - oldExchange - advance };
}

function syncInlineBillInputs() {
  const b = productAdmin.bill;
  const noInp = document.getElementById('inline-bill-no');
  if (noInp && !noInp.value.trim()) noInp.value = b.billNo || nextInlineBillNo(false);
  b.docType = document.getElementById('inline-bill-type')?.value || 'GST Estimate';
  b.billNo = (noInp?.value || nextInlineBillNo(false)).trim();
  b.customerName = (document.getElementById('inline-bill-cust')?.value || '').trim();
  b.customerPhone = (document.getElementById('inline-bill-phone')?.value || '').trim();
  b.oldExchange = Math.max(0, Number(document.getElementById('inline-bill-old')?.value) || 0);
  b.discount = Math.max(0, Number(document.getElementById('inline-bill-disc')?.value) || 0);
  b.advance = Math.max(0, Number(document.getElementById('inline-bill-adv')?.value) || 0);
  b.includeGst = Boolean(document.getElementById('inline-bill-gst')?.checked);
}

// Showroom line for a printed slip: street, locality and region from shop-config.js.
// Tolerates a missing profile (blocked/offline shop-config.js) so a slip still prints.
function shopAddressLine() {
  if (typeof SHOP_PROFILE === 'undefined' || !SHOP_PROFILE) return 'Cuttack Showroom, Odisha';
  const a = SHOP_PROFILE.address || {};
  const cityLine = [a.locality, a.region].filter(Boolean).join(', ');
  return [a.street, cityLine].filter(Boolean).join(', ') || 'Cuttack Showroom, Odisha';
}

function buildInlineBillHtml(b, t) {
  const rows = t.lines.length
    ? t.lines.map((ln, idx) => `
      <tr>
        <td>${idx + 1}. <strong>${escapeHtml(ln.desc)}</strong><br/><span style="font-size:9.5px;color:#555">${escapeHtml(ln.metal)}${ln.huid ? ` · HUID:${escapeHtml(ln.huid)}` : ''} · @${formatShopPrice(ln.ratePerGram)}/g</span></td>
        <td style="text-align:right">${ln.weight.toFixed(3)}g</td>
        <td style="text-align:right">${formatShopPrice(ln.metalValue)}</td>
        <td style="text-align:right">${formatShopPrice(ln.makingCharges)}</td>
        <td style="text-align:right;font-weight:700">${formatShopPrice(ln.taxable)}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;color:#666;padding:0.75rem">Add jewellery items to generate counter GST slip</td></tr>';
  return `
    <div style="display:flex;justify-content:space-between;gap:0.5rem;border-bottom:1.5px solid #4A0D16;padding-bottom:0.45rem;margin-bottom:0.5rem">
      <div>
        <h4>SATYANARAYAN JEWELLERS</h4>
        <div style="font-size:10px;color:#4B3E41">${escapeHtml(shopAddressLine())} · GSTIN: <strong>${SHOP_GSTIN}</strong></div>
      </div>
      <div style="text-align:right;font-size:10px;color:#4B3E41">
        <div><strong>${escapeHtml(b.docType || 'GST Estimate')}</strong></div>
        <div>#${escapeHtml(b.billNo || 'SJ-EST')} · ${escapeHtml(todayIstIsoInline())}</div>
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:0.4rem">
      <span>Customer: <strong>${escapeHtml(b.customerName || 'Walk-in Customer')}</strong>${b.customerPhone ? ` (${escapeHtml(b.customerPhone)})` : ''}</span>
      <span>Net Wt: <strong>${t.totalWeight.toFixed(3)} g</strong></span>
    </div>
    <table>
      <thead><tr><th>Item</th><th style="text-align:right">Wt</th><th style="text-align:right">Metal</th><th style="text-align:right">Making</th><th style="text-align:right">Taxable</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div>
      ${t.discount > 0 ? `<div class="admin-bill-row"><span>Metal + Making Subtotal</span><strong>${formatShopPrice(t.metalSubtotal + t.makingSubtotal)}</strong></div><div class="admin-bill-row"><span>Less Special Discount</span><strong>-${formatShopPrice(t.discount)}</strong></div>` : ''}
      <div class="admin-bill-row"><span>Taxable Value</span><strong>${formatShopPrice(t.taxableValue)}</strong></div>
      <div class="admin-bill-row"><span>GST (CGST ${formatShopPrice(t.cgst)} + SGST ${formatShopPrice(t.sgst)})</span><strong>+${formatShopPrice(t.gstTotal)}</strong></div>
      <div class="admin-bill-row"><span>Gross Total</span><strong>${formatShopPrice(t.grossTotal)}</strong></div>
      ${t.oldExchange > 0 ? `<div class="admin-bill-row"><span>Less Old Metal Exchange</span><strong>-${formatShopPrice(t.oldExchange)}</strong></div>` : ''}
      ${t.advance > 0 ? `<div class="admin-bill-row"><span>Less Advance Paid</span><strong>-${formatShopPrice(t.advance)}</strong></div>` : ''}
      <div class="admin-bill-row is-grand"><span>${t.netPayable >= 0 ? 'Net Balance Payable' : 'Net Refund Due'}</span><span>${formatShopPrice(Math.abs(t.netPayable))}</span></div>
    </div>
  `;
}

function buildInlineBillShareText(b, t) {
  const lines = [
    `*SATYANARAYAN JEWELLERS* — Cuttack`,
    `GSTIN: ${SHOP_GSTIN} · ${b.docType} #${b.billNo} (${todayIstIsoInline()})`,
    `Customer: ${b.customerName || 'Walk-in Customer'}`,
    '--------------------------------'
  ];
  t.lines.forEach((ln, i) => {
    lines.push(`${i + 1}. ${ln.desc} [${ln.metal} · ${ln.weight.toFixed(3)}g${ln.huid ? ` · HUID:${ln.huid}` : ''}] = ${formatShopPrice(ln.taxable)}`);
  });
  lines.push('--------------------------------');
  if (t.discount > 0) {
    lines.push(`Subtotal: ${formatShopPrice(t.metalSubtotal + t.makingSubtotal)} · Special Discount: -${formatShopPrice(t.discount)}`);
  }
  lines.push(`Taxable: ${formatShopPrice(t.taxableValue)} · GST: +${formatShopPrice(t.gstTotal)} · Gross: ${formatShopPrice(t.grossTotal)}`);
  if (t.oldExchange > 0) lines.push(`Less Old Exchange: -${formatShopPrice(t.oldExchange)}`);
  if (t.advance > 0) lines.push(`Less Advance: -${formatShopPrice(t.advance)}`);
  lines.push(t.netPayable >= 0 ? `*Net Payable: ${formatShopPrice(t.netPayable)}*` : `*Refund Due: ${formatShopPrice(Math.abs(t.netPayable))}*`);
  return lines.join('\n');
}

function populateInlineBillPicker() {
  const sel = document.getElementById('inline-bill-pick');
  if (!sel) return;
  const all = [...productAdmin.publishedItems, ...productAdmin.localItems];
  sel.innerHTML = '<option value="">+ Pick from Catalogue…</option>' + all.map((p) => (
    `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.purity || p.category || 'Gold')})</option>`
  )).join('');
}

function renderInlineBill() {
  syncInlineBillInputs();
  const t = computeInlineBillTotals(productAdmin.bill);
  const linesWrap = document.getElementById('inline-bill-lines');
  if (linesWrap) {
    linesWrap.innerHTML = t.lines.map((ln) => `
      <div class="admin-line-item">
        <div class="min-w-0">
          <div class="text-xs font-semibold text-white truncate">${escapeHtml(ln.desc)}</div>
          <div class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(ln.metal)} · ${ln.weight.toFixed(3)}g · Making ${escapeHtml(ln.makingLabel)}</div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-xs font-bold text-amber-200 tabular-nums">${formatShopPrice(ln.lineTotal)}</span>
          <button type="button" data-del-inline-line="${escapeHtml(ln.id)}" class="px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-rose-200 text-[10px] font-bold">✕</button>
        </div>
      </div>
    `).join('');
  }
  const prev = document.getElementById('inline-bill-preview');
  if (prev) prev.innerHTML = buildInlineBillHtml(productAdmin.bill, t);
}

function switchAdminSuiteTab(tabName) {
  const valid = ['upload', 'bill', 'orders'];
  if (!valid.includes(tabName)) return;
  productAdmin.activeTab = tabName;
  valid.forEach((t) => {
    const panel = document.getElementById(`admin-tab-${t}`);
    if (!panel) return;
    const on = t === tabName;
    panel.classList.toggle('hidden', !on);
    if (on) panel.removeAttribute('aria-hidden');
    else panel.setAttribute('aria-hidden', 'true');
  });
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    const on = btn.dataset.adminTab === tabName;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.setAttribute('tabindex', on ? '0' : '-1');
  });
  if (tabName === 'bill') {
    populateInlineBillPicker();
    renderInlineBill();
  }
  if (tabName === 'orders') renderInlineOrders();
}

const INLINE_ORDER_STATUSES = ['Booked', 'Karigar', 'Ready', 'Delivered'];
const INLINE_ORDER_METALS = ['24K', '22K', '18K', 'S999', 'S925'];

function sanitizeInlineOrderRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const customerName = String(raw.customerName || '').trim().slice(0, 80);
  const item = String(raw.item || '').trim().slice(0, 120);
  if (!customerName || !item) return null;
  const rawStatus = String(raw.status || 'Booked');
  const rawMetal = String(raw.metal || '22K');
  const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.dueDate || '')) ? String(raw.dueDate) : '';
  return {
    id: String(raw.id || `ord-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `ord-${Date.now()}`,
    customerName,
    phone: String(raw.phone || '').replace(/[^\d+]/g, '').slice(0, 15),
    item,
    metal: INLINE_ORDER_METALS.includes(rawMetal) ? rawMetal : '22K',
    weight: Math.max(0, Number(raw.weight) || 0),
    lockedRate: Math.max(0, Number(raw.lockedRate) || 0),
    advance: Math.max(0, Math.round(Number(raw.advance) || 0)),
    dueDate,
    status: INLINE_ORDER_STATUSES.includes(rawStatus) ? rawStatus : 'Booked',
    note: String(raw.note || '').trim().slice(0, 240),
    createdAt: String(raw.createdAt || new Date().toISOString()).slice(0, 40)
  };
}

function loadInlineOrders() {
  const raw = readShopStorage(ADMIN_ORDER_BOOK_KEY, []);
  productAdmin.orders = Array.isArray(raw) ? raw.map(sanitizeInlineOrderRecord).filter(Boolean) : [];
  renderInlineOrders();
}

function saveInlineOrders() {
  writeShopStorage(ADMIN_ORDER_BOOK_KEY, productAdmin.orders);
  renderInlineOrders();
}

function renderInlineOrders() {
  const active = productAdmin.orders.filter((o) => o.status !== 'Delivered');
  const advSum = active.reduce((a, o) => a + (Number(o.advance) || 0), 0);
  const badge = document.getElementById('inline-orders-badge');
  if (badge) {
    badge.textContent = String(active.length);
    badge.classList.toggle('hidden', active.length === 0);
  }
  const sumEl = document.getElementById('inline-ord-summary');
  if (sumEl) sumEl.textContent = `${active.length} active order${active.length === 1 ? '' : 's'} · ${formatShopPrice(advSum)} advance held`;
  const listEl = document.getElementById('inline-ord-list');
  if (!listEl) return;
  if (!productAdmin.orders.length) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 py-4 text-center">No custom orders recorded yet.</p>';
    return;
  }
  const today = todayIstIsoInline();
  listEl.innerHTML = productAdmin.orders.map((o) => {
    const overdue = o.status !== 'Delivered' && o.dueDate && o.dueDate < today;
    return `
      <div class="admin-order-item${overdue ? ' is-overdue' : ''}${o.status === 'Delivered' ? ' is-delivered' : ''}">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 flex-wrap">
            <strong class="text-xs text-white">${escapeHtml(o.customerName)}</strong>
            <span class="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-200 font-semibold">${escapeHtml(o.status)}</span>
            ${overdue ? '<span class="px-1.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-[10px] text-rose-200 font-semibold">Overdue</span>' : ''}
          </div>
          <div class="text-[11px] text-slate-300 font-medium">${escapeHtml(o.item)}</div>
          <div class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(o.metal)}${Number(o.weight) > 0 ? ` · ~${Number(o.weight).toFixed(2)}g` : ''}${Number(o.lockedRate) > 0 ? ` · Locked ${formatShopPrice(o.lockedRate)}/g` : ''}${Number(o.advance) > 0 ? ` · Adv ${formatShopPrice(o.advance)}` : ''}${o.dueDate ? ` · Due ${escapeHtml(o.dueDate)}` : ''}</div>
        </div>
        <div class="flex items-center gap-1.5 flex-wrap">
          <select data-inline-ord-status="${escapeHtml(o.id)}" class="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-[10px] text-white" aria-label="Order status">
            <option value="Booked"${o.status === 'Booked' ? ' selected' : ''}>Booked</option>
            <option value="Karigar"${o.status === 'Karigar' ? ' selected' : ''}>Karigar</option>
            <option value="Ready"${o.status === 'Ready' ? ' selected' : ''}>Ready</option>
            <option value="Delivered"${o.status === 'Delivered' ? ' selected' : ''}>Delivered</option>
          </select>
          <button type="button" data-inline-ord-wa="${escapeHtml(o.id)}" class="px-2 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-[10px] font-semibold">WA</button>
          <button type="button" data-inline-ord-bill="${escapeHtml(o.id)}" class="px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 text-amber-200 text-[10px] font-semibold">→Bill</button>
          <button type="button" data-inline-ord-del="${escapeHtml(o.id)}" class="px-2 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-200 text-[10px] font-bold">✕</button>
        </div>
      </div>
    `;
  }).join('');
}

// Compact ISO/IEC 18004 QR SVG generator (Versions 1-6, ECC Level L, Byte mode, zero network calls)
function generateInlineQrSvg(text, sizePx = 86) {
  const gfExp = new Uint8Array(512);
  const gfLog = new Uint8Array(256);
  let v = 1;
  for (let i = 0; i < 255; i++) { gfExp[i] = v; gfLog[v] = i; v <<= 1; if (v & 0x100) v ^= 0x11d; }
  for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];
  const rs = (data, ecLen) => {
    let g = [1];
    for (let i = 0; i < ecLen; i++) {
      const nx = new Array(g.length + 1).fill(0);
      const rt = gfExp[i];
      for (let j = 0; j < g.length; j++) { nx[j] ^= g[j]; nx[j + 1] ^= g[j] ? gfExp[gfLog[g[j]] + gfLog[rt]] : 0; }
      g = nx;
    }
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const f = data[i] ^ rem[0];
      rem.copyWithin(0, 1); rem[ecLen - 1] = 0;
      if (f) { const lf = gfLog[f]; for (let j = 0; j < ecLen; j++) if (g[j + 1]) rem[j] ^= gfExp[gfLog[g[j + 1]] + lf]; }
    }
    return rem;
  };
  const bytes = new TextEncoder().encode(String(text || '').slice(0, 120));
  const VERS = [[1, 19, 7, 1, []], [2, 34, 10, 1, [6, 18]], [3, 55, 15, 1, [6, 22]], [4, 80, 20, 1, [6, 26]], [5, 108, 26, 1, [6, 30]], [6, 136, 18, 2, [6, 34]]];
  const [ver, totalCw, ecLen, blocks, align] = VERS.find((s) => bytes.length + 2 <= s[1]) || VERS[VERS.length - 1];
  const payload = bytes.slice(0, totalCw - 2);
  const bits = [];
  const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(4, 4); push(payload.length, 8);
  for (const b of payload) push(b, 8);
  for (let i = 0; i < 4 && bits.length < totalCw * 8; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const cw = new Uint8Array(totalCw);
  for (let i = 0; i < bits.length / 8; i++) { let c = 0; for (let b = 0; b < 8; b++) c = (c << 1) | bits[i * 8 + b]; cw[i] = c; }
  for (let i = bits.length / 8, p = 0; i < totalCw; i++, p ^= 1) cw[i] = p ? 0x11 : 0xec;
  const bLen = Math.floor(totalCw / blocks);
  const db = []; const eb = [];
  for (let b = 0; b < blocks; b++) { const sl = cw.subarray(b * bLen, (b + 1) * bLen); db.push(sl); eb.push(rs(sl, ecLen)); }
  const finalCw = [];
  for (let i = 0; i < bLen; i++) for (let b = 0; b < blocks; b++) finalCw.push(db[b][i]);
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < blocks; b++) finalCw.push(eb[b][i]);
  const dim = ver * 4 + 17;
  const grid = Array.from({ length: dim }, () => new Uint8Array(dim));
  const used = Array.from({ length: dim }, () => new Uint8Array(dim));
  const setM = (r, c, d) => { if (r >= 0 && c >= 0 && r < dim && c < dim) { grid[r][c] = d ? 1 : 0; used[r][c] = 1; } };
  const finder = (tr, tc) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const inO = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      setM(tr + r, tc + c, inO && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)));
    }
  };
  finder(0, 0); finder(0, dim - 7); finder(dim - 7, 0);
  for (let i = 8; i < dim - 8; i++) { if (!used[6][i]) setM(6, i, i % 2 === 0); if (!used[i][6]) setM(i, 6, i % 2 === 0); }
  for (const r of align) for (const c of align) if (!used[r][c]) {
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setM(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  for (let i = 0; i < 9; i++) { used[8][i] = 1; used[i][8] = 1; }
  for (let i = 0; i < 8; i++) { used[8][dim - 1 - i] = 1; used[dim - 1 - i][8] = 1; }
  setM(dim - 8, 8, true);
  let bi = 0;
  for (let right = dim - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((dim - 1 - right) >> 1) % 2 === 0;
    for (let s = 0; s < dim; s++) {
      const r = up ? dim - 1 - s : s;
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc;
        if (used[r][c]) continue;
        const d = bi < finalCw.length * 8 ? ((finalCw[bi >> 3] >> (7 - (bi & 7))) & 1) : 0;
        bi++;
        grid[r][c] = d ^ ((r + c) % 2 === 0 ? 1 : 0);
      }
    }
  }
  const fmt = 0x77c4;
  const fA = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const fB = [[dim - 1, 8], [dim - 2, 8], [dim - 3, 8], [dim - 4, 8], [dim - 5, 8], [dim - 6, 8], [dim - 7, 8], [8, dim - 8], [8, dim - 7], [8, dim - 6], [8, dim - 5], [8, dim - 4], [8, dim - 3], [8, dim - 2], [8, dim - 1]];
  for (let i = 0; i < 15; i++) { const b = (fmt >> (14 - i)) & 1; grid[fA[i][0]][fA[i][1]] = b; grid[fB[i][0]][fB[i][1]] = b; }
  const q = 2; const vb = dim + q * 2; let path = '';
  for (let r = 0; r < dim; r++) for (let c = 0; c < dim; c++) if (grid[r][c]) path += `M${c + q},${r + q}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#fff"/><path d="${path}" fill="#111"/></svg>`;
}

function buildInlineTagHtml(item) {
  const url = `https://satyanarayanjewellery.github.io/shop/#products?sku=${encodeURIComponent(item.sku || item.id)}`;
  return `
    <div class="admin-tag-card">
      <div class="admin-tag-qr">${generateInlineQrSvg(url, 84)}</div>
      <div style="min-width:0;flex:1">
        <div style="font-size:9px;font-weight:800;letter-spacing:0.08em;color:#4A0D16">SATYANARAYAN JEWELLERS</div>
        <div style="font-size:12px;font-weight:800;color:#181214;margin:0.12rem 0">${escapeHtml(item.name)}</div>
        <div style="font-size:10px;color:#4B3E41">${escapeHtml(item.category || 'Gold')}${item.purity ? ` · ${escapeHtml(item.purity)}` : ''}${Number(item.weight) > 0 ? `<br/>Net Wt: <strong>${Number(item.weight).toFixed(3)} g</strong>` : ''}${item.sku ? `<br/>SKU: <strong>${escapeHtml(item.sku)}</strong>` : ''}</div>
        <div style="font-size:13px;font-weight:800;color:#4A0D16;margin-top:0.2rem">${Number(item.price) > 0 ? formatShopPrice(item.price) : 'Price on Request'}</div>
      </div>
    </div>
  `;
}

function printInlineAdminSheet(htmlContent) {
  const sheet = document.getElementById('admin-print-sheet');
  if (!sheet) { window.print(); return; }
  sheet.innerHTML = htmlContent;
  document.body.classList.add('printing-admin-slip');
  const done = () => {
    document.body.classList.remove('printing-admin-slip');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1200);
}

// --- Photos & videos of an existing item (edit dialog) ---
function resetEditMedia(item) {
  (productAdmin.editMedia?.added || []).forEach((f) => URL.revokeObjectURL(f.previewUrl));
  productAdmin.editMedia = { existing: Array.isArray(item?.media) ? item.media.slice() : [], removed: new Set(), added: [] };
  renderEditMedia();
}

function renderEditMedia() {
  const box = document.getElementById('oedit-media-list');
  const edit = productAdmin.editMedia;
  if (!box || !edit) return;
  const thumb = (type, src, attr) => `<div style="position:relative;width:4.5rem;height:4.5rem;border-radius:0.5rem;overflow:hidden;background:#070506">${type === 'video' ? `<video src="${escapeHtml(src)}" muted playsinline preload="metadata" style="width:100%;height:100%;object-fit:cover"></video><span style="position:absolute;left:3px;bottom:3px;padding:1px 4px;border-radius:4px;background:rgba(7,5,6,.82);color:#F2DC88;font-size:9px;font-weight:700">▶</span>` : `<img src="${escapeHtml(src)}" alt="" style="width:100%;height:100%;object-fit:cover" />`}<button type="button" class="rounded-full bg-slate-900 border border-slate-700 text-xs text-white" ${attr} aria-label="Remove this ${type === 'video' ? 'video' : 'photo'}" style="position:absolute;top:2px;right:2px;min-width:1.75rem;min-height:1.75rem">✕</button></div>`;
  const kept = edit.existing.map((m, i) => {
    if (edit.removed.has(i)) return '';
    const shown = resolveItemMediaList({ media: [m] })[0];
    return shown ? thumb(shown.type, shown.src, `data-remove-existing="${i}"`) : '';
  });
  box.innerHTML = kept.concat(edit.added.map((f, i) => thumb(f.type, f.previewUrl, `data-remove-added="${i}"`))).join('');
}

function addEditMediaFiles(fileList) {
  const edit = productAdmin.editMedia;
  if (!edit) return;
  for (const file of Array.from(fileList || [])) {
    if (edit.existing.length - edit.removed.size + edit.added.length >= MAX_MEDIA_PER_ITEM) {
      showToast(`Maximum ${MAX_MEDIA_PER_ITEM} photos/videos per jewellery item.`, 'alert');
      break;
    }
    const info = classifyProductMediaFile(file);
    if (!info) { showToast(`Unsupported file "${file.name}". Use JPG, PNG, WebP, GIF, MP4, WebM, or MOV.`, 'alert'); continue; }
    if (file.size > (info.type === 'image' ? MAX_IMAGE_BYTES : MAX_VIDEO_LOCAL_BYTES)) { showToast(`"${file.name}" is too large.`, 'alert'); continue; }
    edit.added.push({ file, type: info.type, mime: info.mime, previewUrl: URL.createObjectURL(file) });
  }
  renderEditMedia();
}

function removeEditMedia(event) {
  const btn = event.target.closest('[data-remove-existing],[data-remove-added]');
  const edit = productAdmin.editMedia;
  if (!btn || !edit) return;
  if (btn.dataset.removeExisting !== undefined) edit.removed.add(Number(btn.dataset.removeExisting));
  else URL.revokeObjectURL(edit.added.splice(Number(btn.dataset.removeAdded), 1)[0].previewUrl);
  renderEditMedia();
}

function collectEditMedia() {
  const edit = productAdmin.editMedia || { existing: [], removed: new Set(), added: [] };
  return {
    kept: edit.existing.filter((m, i) => !edit.removed.has(i)),
    mediaRemove: edit.existing.filter((m, i) => edit.removed.has(i)).map((m) => m.src).filter(Boolean),
    mediaAdd: edit.added.map((f) => ({ type: f.type, mime: f.mime, name: f.file.name, blob: f.file }))
  };
}

async function uploadExtraMedia(id, name, entries) {
  const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').replace(/^[^a-zA-Z0-9]+/, '') || 'prod';
  const stamp = Date.now();
  const uploaded = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isVideo = entry.type === 'video';
    if (isVideo && entry.blob.size > MAX_VIDEO_PUBLISH_BYTES) throw new Error(`Video "${entry.name}" exceeds the 20 MB website publish limit.`);
    let blob = entry.blob;
    let mime = entry.mime || blob.type;
    let ext = mediaExtFromFile({ type: mime });
    if (!isVideo) ({ blob, mime, ext } = await optimizeImageForPublish(blob, mime));
    const src = `${CATALOG_MEDIA_PREFIX}${safeId}-${stamp}-${i}.${ext}`;
    await ghContentsRequest('PUT', src, { message: `Add jewellery media for ${name}`, content: await blobToBase64(blob), branch: CATALOG_REPO_BRANCH });
    uploaded.push({ type: isVideo ? 'video' : 'image', src, mime, _previewBlob: entry.blob });
  }
  return uploaded;
}

function openInlineEditModal(itemId, source) {
  const item = findCatalogItem(itemId, source);
  if (!item) return;
  document.getElementById('oedit-id').value = item.id;
  document.getElementById('oedit-source').value = source;
  document.getElementById('oedit-name').value = item.name || '';
  document.getElementById('oedit-cat').value = item.category || 'Gold';
  document.getElementById('oedit-purity').value = item.purity || '';
  document.getElementById('oedit-wt').value = item.weight || '';
  setInlineMakingControls('oedit-mc-type', 'oedit-mc', 'oedit-mc-label', item);
  const oeditPriceEl = document.getElementById('oedit-price');
  if (oeditPriceEl) {
    oeditPriceEl.value = item.price || '';
    oeditPriceEl.dataset.basis = item.priceBasis || '';
  }
  document.getElementById('oedit-sku').value = item.sku || '';
  document.getElementById('oedit-stock').value = normalizeCatalogStockStatus(item.stockStatus);
  document.getElementById('oedit-featured').checked = Boolean(item.featured);
  document.getElementById('oedit-note').value = item.note || '';
  resetEditMedia(item);
  openDialog('admin-edit-item-modal');
}

function closeInlineEditModal() {
  closeDialog('admin-edit-item-modal');
}

function openInlineQrModal(itemId, source) {
  const item = findCatalogItem(itemId, source);
  if (!item) return;
  productAdmin.qrTagItem = item;
  const stage = document.getElementById('admin-qr-tag-stage');
  if (stage) stage.innerHTML = buildInlineTagHtml(item);
  openDialog('admin-qr-tag-modal');
}

function closeInlineQrModal() {
  closeDialog('admin-qr-tag-modal');
  productAdmin.qrTagItem = null;
}

function addCatalogItemToInlineBill(item) {
  if (!item) return;
  const w = Math.max(0, Number(item.weight) || 0);
  const useFlat = !(w > 0) && Number(item.price) > 0;
  const metal = inferInlineMetalCode(item.category, item.purity);
  const isSilver = metal === 'S999' || metal === 'S925';
  const gstMult = 1 + (statutoryRatesFor(isSilver ? 'silver' : 'gold').gstPct / 100);
  const flatTaxable = item.priceBasis === 'metal'
    ? Math.round(Number(item.price))
    : Math.round(Number(item.price) / gstMult);
  const mk = resolveItemMaking(item);
  productAdmin.bill.lines.push({
    id: `ibl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    desc: item.name || 'Jewellery Item',
    metal,
    huid: item.sku || '',
    weight: w,
    ratePerGram: 0,
    makingVal: useFlat ? flatTaxable : (mk.makingType === 'per_g' ? mk.makingPerGram : (mk.makingPct > 0 ? mk.makingPct : 10)),
    makingType: useFlat ? 'flat' : mk.makingType
  });
  switchAdminSuiteTab('bill');
  document.getElementById('admin-studio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  showToast(`Added "${item.name}" to GST Bill Slip.`, 'success');
}

function downloadInlineExport(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleSaveLocalProduct() {
  if (!productAdmin.unlocked || !productAdmin.ghConnected || productAdmin.busy) return;
  const item = collectProductFormData();
  if (!item) return;
  productAdmin.busy = true;
  try {
    item.media = productAdmin.pendingFiles.map((f) => ({
      type: f.type,
      mime: f.mime,
      name: f.file.name,
      blob: f.file
    }));
    await saveLocalProductToDB(item);
    productAdmin.localItems.unshift(item);
    document.getElementById('product-form')?.reset();
    resetInlineMakingControls('product-making-type', 'product-making', 'product-making-label');
    const priceInp = document.getElementById('product-price');
    if (priceInp) delete priceInp.dataset.basis;
    clearPendingMedia();
    renderProducts();
    showToast('Jewellery saved locally on this device.', 'success');
  } catch (err) {
    showToast(err?.message || 'Could not save jewellery locally.', 'alert');
  } finally {
    productAdmin.busy = false;
  }
}

async function handlePublishNewProduct() {
  if (!productAdmin.unlocked || !productAdmin.ghConnected || productAdmin.busy) return;
  const item = collectProductFormData();
  if (!item) return;
  productAdmin.busy = true;
  const mediaBlobs = productAdmin.pendingFiles.map((f) => ({ type: f.type, mime: f.mime, name: f.file.name, blob: f.file }));
  try {
    await publishItemToGitHub(item, mediaBlobs);
    document.getElementById('product-form')?.reset();
    resetInlineMakingControls('product-making-type', 'product-making', 'product-making-label');
    const priceInp = document.getElementById('product-price');
    if (priceInp) delete priceInp.dataset.basis;
    clearPendingMedia();
    renderProducts();
    showToast('Published! All customers will see this jewellery once GitHub Pages refreshes (~1 min).', 'success');
  } catch (err) {
    showToast(err?.message || 'Could not publish jewellery to website.', 'alert');
  } finally {
    productAdmin.busy = false;
    setTimeout(() => setUploadProgress(false), 1200);
  }
}

async function handlePublishSingleDraft(draftId, { manageBatch = false } = {}) {
  if (!productAdmin.ghConnected || (!manageBatch && productAdmin.busy)) return false;
  const draft = productAdmin.localItems.find((x) => x.id === draftId);
  if (!draft) return false;
  if (!manageBatch) productAdmin.busy = true;
  try {
    const mediaBlobs = (draft.media || [])
      .filter((m) => m && m.blob instanceof Blob)
      .map((m) => ({ type: m.type === 'video' ? 'video' : 'image', mime: m.mime || m.blob.type, name: m.name || '', blob: m.blob }));
    await publishItemToGitHub(draft, mediaBlobs);
    await deleteLocalProductFromDB(draft.id);
    productAdmin.localItems = productAdmin.localItems.filter((x) => x.id !== draft.id);
    renderProducts();
    if (!manageBatch) showToast(`Published "${draft.name}" to the live website!`, 'success');
    return true;
  } catch (err) {
    showToast(err?.message || 'Publish failed.', 'alert');
    return false;
  } finally {
    if (!manageBatch) {
      productAdmin.busy = false;
      setTimeout(() => setUploadProgress(false), 1200);
    }
  }
}

async function initProductsCatalog() {
  await ensureProductsLoaded();
  // Silently restore verified GitHub Admin session if the admin previously chose to remember their token
  const savedToken = getStoredGitHubToken();
  if (savedToken) {
    try {
      const verified = await verifyGitHubToken(savedToken);
      productAdmin.ghToken = verified.token;
      productAdmin.ghLogin = verified.login;
      productAdmin.ghConnected = true;
      productAdmin.unlocked = true;
      mountAdminSuite();
      loadInlineOrders();
      renderProducts();
    } catch (err) {
      // Only clear saved token on explicit auth rejection, not temporary offline states
      if (err && err.authError) storeGitHubToken('', false);
    }
  }
}

// Listeners for the Admin Studio and its two dialogs. The markup is added to the page on first
// reveal (mountAdminSuite), so the listeners are bound then, not at boot: a visitor's page never
// carries the studio or its handlers.
function bindAdminSuiteEvents() {
  const dropzone = document.getElementById('product-dropzone');
  const mediaInput = document.getElementById('product-media-input');
  const photoInput = document.getElementById('product-photo-input');
  const videoInput = document.getElementById('product-video-input');
  document.getElementById('btn-product-pick-files')?.addEventListener('click', (e) => { e.stopPropagation(); mediaInput?.click(); });
  document.getElementById('btn-product-take-photo')?.addEventListener('click', (e) => { e.stopPropagation(); photoInput?.click(); });
  document.getElementById('btn-product-add-video')?.addEventListener('click', (e) => { e.stopPropagation(); videoInput?.click(); });
  dropzone?.addEventListener('click', () => mediaInput && mediaInput.click());
  dropzone?.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('is-dragover'); });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    addPendingMediaFiles(e.dataTransfer?.files);
  });
  mediaInput?.addEventListener('change', (e) => {
    addPendingMediaFiles(e.target.files);
    e.target.value = '';
  });
  photoInput?.addEventListener('change', (e) => {
    addPendingMediaFiles(e.target.files);
    e.target.value = '';
  });
  videoInput?.addEventListener('change', (e) => {
    addPendingMediaFiles(e.target.files);
    e.target.value = '';
  });

  document.getElementById('product-media-previews')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pending-remove');
    if (!btn) return;
    const idx = Number(btn.dataset.removePending);
    if (Number.isInteger(idx) && productAdmin.pendingFiles[idx]) {
      try { URL.revokeObjectURL(productAdmin.pendingFiles[idx].previewUrl); } catch { /* ignore */ }
      productAdmin.pendingFiles.splice(idx, 1);
      renderPendingMediaPreviews();
    }
  });

  document.getElementById('product-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    handlePublishNewProduct();
  });
  document.getElementById('btn-save-local-product')?.addEventListener('click', handleSaveLocalProduct);
  document.getElementById('btn-publish-all-drafts')?.addEventListener('click', async () => {
    if (!productAdmin.ghConnected || productAdmin.busy) return;
    const ids = productAdmin.localItems.map((x) => x.id);
    if (!ids.length) return;
    productAdmin.busy = true;
    let published = 0;
    try {
      for (const id of ids) {
        const ok = await handlePublishSingleDraft(id, { manageBatch: true });
        if (!ok) break;
        published += 1;
      }
      if (published === ids.length) {
        showToast(`Published all ${published} draft(s) to the live website!`, 'success');
      } else if (published > 0) {
        showToast(`Published ${published} of ${ids.length} draft(s) before stopping.`, 'info');
      }
    } finally {
      productAdmin.busy = false;
      setTimeout(() => setUploadProgress(false), 1200);
    }
  });

  // Inline Admin Suite: Tabs, Auto-Pricing, Batch Reprice, CSV/JSON Backup, GST Bill Slip & Order Book
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchAdminSuiteTab(btn.dataset.adminTab));
  });

  ['product-category', 'product-purity', 'product-weight', 'product-making'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', updateInlineAutoPriceHint);
    document.getElementById(id)?.addEventListener('change', updateInlineAutoPriceHint);
  });
  // Making % ⇄ ₹/gram selectors (upload form + edit dialog).
  syncInlineMakingControls('product-making-type', 'product-making', 'product-making-label');
  syncInlineMakingControls('oedit-mc-type', 'oedit-mc', 'oedit-mc-label');
  document.getElementById('product-making-type')?.addEventListener('change', () => {
    syncInlineMakingControls('product-making-type', 'product-making', 'product-making-label');
    updateInlineAutoPriceHint();
  });
  document.getElementById('oedit-mc-type')?.addEventListener('change', () => {
    syncInlineMakingControls('oedit-mc-type', 'oedit-mc', 'oedit-mc-label');
  });
  document.getElementById('product-price')?.addEventListener('input', (e) => {
    e.currentTarget.dataset.basis = 'metal_making_gst';
  });

  document.getElementById('btn-product-autoprice')?.addEventListener('click', () => {
    const prices = getActiveAdminPrices();
    if (!prices) return showToast('Waiting for live bullion rates…', 'alert');
    const w = Math.max(0, Number(document.getElementById('product-weight')?.value) || 0);
    if (!(w > 0)) return showToast('Enter item weight (g) first.', 'alert');
    const est = computeInlineAutoItemPrice({
      category: document.getElementById('product-category')?.value || 'Gold',
      purity: document.getElementById('product-purity')?.value || '',
      weight: w,
      ...readInlineMaking('product-making-type', 'product-making')
    }, prices);
    if (!est) return;
    const pInp = document.getElementById('product-price');
    if (pInp) {
      pInp.value = String(est.grandTotal);
      pInp.dataset.basis = 'metal_making_gst';
    }
    updateInlineAutoPriceHint();
    showToast(`Filled live ${est.metal} price: ${formatShopPrice(est.grandTotal)}`, 'success');
  });

  document.getElementById('btn-inline-reprice')?.addEventListener('click', async () => {
    if (!productAdmin.unlocked || !productAdmin.ghConnected || productAdmin.busy) return;
    productAdmin.busy = true;
    try {
      const count = await repriceAllInlinePublishedOnGitHub();
      renderProducts();
      showToast(`Repriced ${count} weighted item(s) live on GitHub!`, 'success');
    } catch (err) {
      showToast(err?.message || 'Batch reprice failed.', 'alert');
    } finally {
      productAdmin.busy = false;
    }
  });

  document.getElementById('btn-inline-export-csv')?.addEventListener('click', () => {
    const all = [...productAdmin.publishedItems, ...productAdmin.localItems];
    if (!all.length) return showToast('No inventory items to export.', 'alert');
    const cols = ['id', 'name', 'category', 'purity', 'weight_g', 'making_pct', 'making_type', 'making_per_gram_inr', 'price_inr', 'stock_status', 'featured', 'sku', 'note'];
    const esc = (v) => {
      let s = String(v == null ? '' : v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[\r\n]+/g, ' ');
      if (/^[\s\t]*[=+\-@]/.test(s) || /^[\s\t]*\|/.test(s) || /^\t/.test(s)) s = `'${s}`;
      return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = all.map((p) => [
      p.id || '', p.name || '', p.category || 'Gold', p.purity || '',
      Number(p.weight) || 0, resolveItemMaking(p).makingPct, resolveItemMaking(p).makingType, resolveItemMaking(p).makingPerGram, Number(p.price) || 0,
      normalizeCatalogStockStatus(p.stockStatus), p.featured ? 'yes' : 'no',
      p.sku || '', p.note || ''
    ].map(esc).join(','));
    downloadInlineExport(`sj-inventory-${todayIstIsoInline()}.csv`, [cols.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
    showToast(`Exported ${all.length} item(s) to CSV.`, 'success');
  });

  document.getElementById('btn-inline-export-json')?.addEventListener('click', () => {
    const drafts = productAdmin.localItems.map((draft) => {
      const copy = { ...draft };
      delete copy.media;
      return { ...copy, media: [] };
    });
    const payload = {
      exportedAt: new Date().toISOString(),
      gstin: SHOP_GSTIN,
      published: productAdmin.publishedItems,
      drafts,
      orders: productAdmin.orders
    };
    downloadInlineExport(`sj-admin-backup-${todayIstIsoInline()}.json`, `${JSON.stringify(payload, null, 2)}\n`, 'application/json;charset=utf-8');
    showToast('Downloaded JSON backup (Inventory + Drafts + Orders).', 'success');
  });

  // Inline Bill Slip Events
  ['inline-bill-type', 'inline-bill-no', 'inline-bill-cust', 'inline-bill-phone', 'inline-bill-old', 'inline-bill-disc', 'inline-bill-adv', 'inline-bill-gst']
    .forEach((id) => {
      document.getElementById(id)?.addEventListener('input', renderInlineBill);
      document.getElementById(id)?.addEventListener('change', renderInlineBill);
    });

  document.getElementById('inline-bill-pick')?.addEventListener('change', (e) => {
    const id = e.target.value;
    e.target.value = '';
    if (!id) return;
    const item = findCatalogItem(id, 'published') || findCatalogItem(id, 'local');
    if (!item) return;
    document.getElementById('inline-bill-desc').value = item.name || '';
    document.getElementById('inline-bill-metal').value = inferInlineMetalCode(item.category, item.purity);
    document.getElementById('inline-bill-huid').value = item.sku || '';
    if (Number(item.weight) > 0) document.getElementById('inline-bill-wt').value = String(item.weight);
    const mk = resolveItemMaking(item);
    document.getElementById('inline-bill-mc').value = String(mk.makingType === 'per_g' ? mk.makingPerGram : (mk.makingPct > 0 ? mk.makingPct : 10));
    const mcTypeEl = document.getElementById('inline-bill-mc-type');
    if (mcTypeEl) mcTypeEl.value = mk.makingType;
  });

  document.getElementById('btn-inline-bill-add')?.addEventListener('click', () => {
    const desc = (document.getElementById('inline-bill-desc')?.value || '').trim();
    const wt = Math.max(0, Number(document.getElementById('inline-bill-wt')?.value) || 0);
    if (!desc) return showToast('Enter item description.', 'alert');
    if (!(wt > 0)) return showToast('Enter net weight in grams.', 'alert');
    productAdmin.bill.lines.push({
      id: `ibl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      desc,
      metal: document.getElementById('inline-bill-metal')?.value || '22K',
      huid: (document.getElementById('inline-bill-huid')?.value || '').trim().toUpperCase(),
      weight: wt,
      ratePerGram: 0,
      makingVal: Math.max(0, Number(document.getElementById('inline-bill-mc')?.value) || 0),
      makingType: normalizeMakingType(document.getElementById('inline-bill-mc-type')?.value)
    });
    document.getElementById('inline-bill-desc').value = '';
    document.getElementById('inline-bill-huid').value = '';
    renderInlineBill();
  });

  document.getElementById('inline-bill-lines')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del-inline-line]');
    if (!btn) return;
    productAdmin.bill.lines = productAdmin.bill.lines.filter((l) => l.id !== btn.dataset.delInlineLine);
    renderInlineBill();
  });

  document.getElementById('btn-inline-bill-reset')?.addEventListener('click', () => {
    productAdmin.bill.lines = [];
    productAdmin.bill.billNo = nextInlineBillNo(true);
    document.getElementById('inline-bill-no').value = productAdmin.bill.billNo;
    document.getElementById('inline-bill-cust').value = '';
    document.getElementById('inline-bill-phone').value = '';
    document.getElementById('inline-bill-old').value = '0';
    document.getElementById('inline-bill-disc').value = '0';
    document.getElementById('inline-bill-adv').value = '0';
    renderInlineBill();
    showToast(`Started new slip ${productAdmin.bill.billNo}.`, 'info');
  });

  document.getElementById('btn-inline-bill-print')?.addEventListener('click', () => {
    syncInlineBillInputs();
    const t = computeInlineBillTotals(productAdmin.bill);
    printInlineAdminSheet(`<div class="admin-bill-paper" style="max-width:42rem;margin:0 auto">${buildInlineBillHtml(productAdmin.bill, t)}</div>`);
  });

  document.getElementById('btn-inline-bill-wa')?.addEventListener('click', () => {
    syncInlineBillInputs();
    const t = computeInlineBillTotals(productAdmin.bill);
    const text = buildInlineBillShareText(productAdmin.bill, t);
    const digits = (productAdmin.bill.customerPhone || '').replace(/\D/g, '');
    const ph = digits.length === 10 ? `91${digits}` : digits;
    const base = ph.length >= 10 ? `https://wa.me/${ph}` : 'https://wa.me/';
    window.open(`${base}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  });

  document.getElementById('btn-inline-bill-copy')?.addEventListener('click', async () => {
    syncInlineBillInputs();
    const t = computeInlineBillTotals(productAdmin.bill);
    try {
      await navigator.clipboard.writeText(buildInlineBillShareText(productAdmin.bill, t));
      showToast('Bill slip copied to clipboard.', 'success');
    } catch {
      showToast('Clipboard unavailable.', 'alert');
    }
  });

  // Inline Order Book Events
  document.getElementById('btn-inline-ord-lock')?.addEventListener('click', () => {
    const prices = getActiveAdminPrices();
    if (!prices) return showToast('Waiting for live bullion rates…', 'alert');
    const metal = document.getElementById('inline-ord-metal')?.value || '22K';
    const rate = Math.round(perGramExGstForMetal(metal, prices));
    document.getElementById('inline-ord-rate').value = String(rate);
    showToast(`Locked ${metal} rate at ${formatShopPrice(rate)}/g.`, 'success');
  });

  document.getElementById('inline-order-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const customerName = (document.getElementById('inline-ord-name')?.value || '').trim();
    const item = (document.getElementById('inline-ord-item')?.value || '').trim();
    if (!customerName || !item) return showToast('Enter customer name and jewellery item.', 'alert');
    const safeOrder = sanitizeInlineOrderRecord({
      id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      customerName,
      phone: document.getElementById('inline-ord-phone')?.value || '',
      item,
      metal: document.getElementById('inline-ord-metal')?.value || '22K',
      weight: document.getElementById('inline-ord-wt')?.value || 0,
      lockedRate: document.getElementById('inline-ord-rate')?.value || 0,
      advance: document.getElementById('inline-ord-adv')?.value || 0,
      dueDate: document.getElementById('inline-ord-due')?.value || '',
      status: document.getElementById('inline-ord-status')?.value || 'Booked',
      note: document.getElementById('inline-ord-note')?.value || '',
      createdAt: new Date().toISOString()
    });
    if (!safeOrder) return;
    productAdmin.orders.unshift(safeOrder);
    document.getElementById('inline-order-form')?.reset();
    saveInlineOrders();
    showToast(`Saved custom order for ${safeOrder.customerName}.`, 'success');
  });

  document.getElementById('inline-ord-list')?.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-inline-ord-status]');
    if (!sel) return;
    const ord = productAdmin.orders.find((o) => o.id === sel.dataset.inlineOrdStatus);
    if (!ord) return;
    ord.status = sel.value;
    saveInlineOrders();
    showToast(`Order marked "${ord.status}".`, 'success');
  });

  document.getElementById('inline-ord-list')?.addEventListener('click', (e) => {
    const wa = e.target.closest('[data-inline-ord-wa]');
    if (wa) {
      const ord = productAdmin.orders.find((o) => o.id === wa.dataset.inlineOrdWa);
      if (!ord) return;
      const msg = [
        `Namaskar ${ord.customerName}, Greetings from *Satyanarayan Jewellers (Cuttack)*!`,
        ord.status === 'Ready' ? 'Your custom jewellery order is *READY FOR PICKUP*.' : `Order status: *${ord.status}*`,
        `• Item: ${ord.item} (${ord.metal}${ord.weight > 0 ? ` · ~${Number(ord.weight).toFixed(2)}g` : ''})`,
        ord.lockedRate > 0 ? `• Locked Rate: ${formatShopPrice(ord.lockedRate)}/g` : '',
        ord.advance > 0 ? `• Advance Paid: ${formatShopPrice(ord.advance)}` : '',
        ord.dueDate ? `• Promised Date: ${ord.dueDate}` : '',
        `GSTIN: ${SHOP_GSTIN}`
      ].filter(Boolean).join('\n');
      const digits = (ord.phone || '').replace(/\D/g, '');
      const ph = digits.length === 10 ? `91${digits}` : digits;
      window.open(`${ph.length >= 10 ? `https://wa.me/${ph}` : 'https://wa.me/'}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
      return;
    }
    const toBill = e.target.closest('[data-inline-ord-bill]');
    if (toBill) {
      const ord = productAdmin.orders.find((o) => o.id === toBill.dataset.inlineOrdBill);
      if (!ord) return;
      document.getElementById('inline-bill-cust').value = ord.customerName;
      document.getElementById('inline-bill-phone').value = ord.phone || '';
      document.getElementById('inline-bill-adv').value = String(ord.advance || 0);
      const ordWeight = Number(ord.weight) || 0;
      if (ordWeight > 0) {
        productAdmin.bill.lines.push({
          id: `ibl-${Date.now()}`,
          desc: ord.item,
          metal: ord.metal || '22K',
          huid: '',
          weight: ordWeight,
          ratePerGram: Number(ord.lockedRate) || 0,
          makingVal: 10,
          makingType: 'pct'
        });
        switchAdminSuiteTab('bill');
        showToast(`Loaded ${ord.customerName}'s order into GST Bill Slip.`, 'success');
      } else {
        const descInp = document.getElementById('inline-bill-desc');
        const metalInp = document.getElementById('inline-bill-metal');
        const wtInp = document.getElementById('inline-bill-wt');
        if (descInp) descInp.value = ord.item;
        if (metalInp) metalInp.value = ord.metal || '22K';
        if (wtInp) wtInp.value = '';
        switchAdminSuiteTab('bill');
        wtInp?.focus();
        showToast(`Loaded ${ord.customerName}'s details — enter finished net weight (g) and click Add.`, 'info');
      }
      return;
    }
    const del = e.target.closest('[data-inline-ord-del]');
    if (del) {
      productAdmin.orders = productAdmin.orders.filter((o) => o.id !== del.dataset.inlineOrdDel);
      saveInlineOrders();
      showToast('Order entry removed.', 'info');
    }
  });

  // Inline Admin Edit & QR Modals
  document.getElementById('btn-close-admin-edit')?.addEventListener('click', closeInlineEditModal);
  document.getElementById('btn-cancel-admin-edit')?.addEventListener('click', closeInlineEditModal);
  document.getElementById('admin-edit-item-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'admin-edit-item-modal') closeInlineEditModal();
  });
  document.getElementById('oedit-price')?.addEventListener('input', (e) => {
    e.currentTarget.dataset.basis = 'metal_making_gst';
  });
  document.getElementById('btn-oedit-autoprice')?.addEventListener('click', () => {
    const prices = getActiveAdminPrices();
    if (!prices) return showToast('Waiting for live bullion rates…', 'alert');
    const w = Math.max(0, Number(document.getElementById('oedit-wt')?.value) || 0);
    if (!(w > 0)) return showToast('Enter item weight (g) first.', 'alert');
    const est = computeInlineAutoItemPrice({
      category: document.getElementById('oedit-cat')?.value || 'Gold',
      purity: document.getElementById('oedit-purity')?.value || '',
      weight: w,
      ...readInlineMaking('oedit-mc-type', 'oedit-mc')
    }, prices);
    if (!est) return;
    const oeditPriceEl = document.getElementById('oedit-price');
    if (oeditPriceEl) {
      oeditPriceEl.value = String(est.grandTotal);
      oeditPriceEl.dataset.basis = 'metal_making_gst';
    }
    showToast(`Filled live ${est.metal} price: ${formatShopPrice(est.grandTotal)}`, 'success');
  });
  document.getElementById('admin-edit-item-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!productAdmin.unlocked || !productAdmin.ghConnected || productAdmin.busy) return;
    const id = document.getElementById('oedit-id').value;
    const src = document.getElementById('oedit-source').value;
    const name = document.getElementById('oedit-name').value.trim();
    if (!name) return showToast('Name cannot be empty.', 'alert');
    const oeditPriceEl = document.getElementById('oedit-price');
    const price = Math.max(0, Number(oeditPriceEl?.value) || 0);
    const updated = {
      id,
      name,
      category: document.getElementById('oedit-cat').value || 'Gold',
      purity: document.getElementById('oedit-purity').value.trim(),
      weight: Math.max(0, Number(document.getElementById('oedit-wt').value) || 0),
      ...readInlineMaking('oedit-mc-type', 'oedit-mc'),
      price,
      priceBasis: price > 0 ? (oeditPriceEl?.dataset.basis === 'metal' ? 'metal' : 'metal_making_gst') : '',
      sku: document.getElementById('oedit-sku').value.trim(),
      stockStatus: normalizeCatalogStockStatus(document.getElementById('oedit-stock').value),
      featured: Boolean(document.getElementById('oedit-featured').checked),
      note: document.getElementById('oedit-note').value.trim()
    };
    const btn = document.getElementById('btn-save-admin-edit');
    productAdmin.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
      if (src === 'local') {
        const existing = findCatalogItem(id, 'local');
        if (!existing) throw new Error('Draft not found.');
        const { kept, mediaAdd } = collectEditMedia();
        const merged = { ...existing, ...updated, media: [...kept, ...mediaAdd] };
        await saveLocalProductToDB(merged);
        productAdmin.localItems = productAdmin.localItems.map((x) => (x.id === id ? merged : x));
        showToast('Local draft updated.', 'success');
      } else {
        const { mediaAdd, mediaRemove } = collectEditMedia();
        await updatePublishedItemOnGitHub({ ...updated, mediaAdd, mediaRemove });
        showToast(`Updated "${name}" live on GitHub!`, 'success');
      }
      closeInlineEditModal();
      renderProducts();
      if (productAdmin.lightboxItem?.item.id === id) openProductLightbox(id, src);
    } catch (err) {
      showToast(err?.message || 'Could not save changes.', 'alert');
    } finally {
      productAdmin.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Save Changes'; }
    }
  });

  document.getElementById('btn-oedit-pick-media')?.addEventListener('click', () => document.getElementById('oedit-media-input')?.click());
  document.getElementById('btn-oedit-add-video')?.addEventListener('click', () => document.getElementById('oedit-video-input')?.click());
  document.getElementById('oedit-media-input')?.addEventListener('change', (e) => { addEditMediaFiles(e.target.files); e.target.value = ''; });
  document.getElementById('oedit-video-input')?.addEventListener('change', (e) => { addEditMediaFiles(e.target.files); e.target.value = ''; });
  document.getElementById('oedit-media-list')?.addEventListener('click', removeEditMedia);
  document.getElementById('lightbox-meta')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pdp-add-photos');
    if (btn && productAdmin.unlocked) openInlineEditModal(btn.dataset.productId, btn.dataset.source);
  });

  document.getElementById('btn-close-qr-tag')?.addEventListener('click', closeInlineQrModal);
  document.getElementById('admin-qr-tag-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'admin-qr-tag-modal') closeInlineQrModal();
  });
  document.getElementById('btn-qr-tag-bill')?.addEventListener('click', () => {
    const it = productAdmin.qrTagItem;
    closeInlineQrModal();
    if (it) addCatalogItemToInlineBill(it);
  });
  document.getElementById('btn-qr-tag-print')?.addEventListener('click', () => {
    if (!productAdmin.qrTagItem) return;
    printInlineAdminSheet(`<div style="display:flex;justify-content:center;padding:1rem">${buildInlineTagHtml(productAdmin.qrTagItem)}</div>`);
  });
}

function bindEvents() {
  // --- Jewellery Collection & Admin Upload Studio Events (GitHub Token Only) ---
  document.getElementById('btn-admin-access')?.addEventListener('click', openAdminAuthModal);
  document.getElementById('btn-admin-settings')?.addEventListener('click', openAdminAuthModal);
  document.getElementById('btn-close-admin-modal')?.addEventListener('click', closeAdminAuthModal);
  document.getElementById('admin-auth-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'admin-auth-modal') closeAdminAuthModal();
  });

  // --- Hidden admin entry: reveal only via the #admin URL hash or typing "admin" ---
  const checkAdminAccessHash = () => {
    const rawHash = location.hash || '';
    if (rawHash.toLowerCase() === '#admin') {
      revealAdminAccess();
      try { history.replaceState(null, '', `${location.pathname}${location.search}`); } catch { /* ignore */ }
      return;
    }
    // QR Price Tag deep-link support: #products?sku=SJ-... or ?sku=SJ-...
    const hashQueryIdx = rawHash.indexOf('?');
    const hashParams = hashQueryIdx >= 0 ? new URLSearchParams(rawHash.slice(hashQueryIdx + 1)) : null;
    const searchParams = new URLSearchParams(location.search || '');
    const targetSku = (hashParams?.get('sku') || searchParams.get('sku') || '').trim();
    if (targetSku) {
      switchAppView('products', { skipHash: true });
      ensureProductsLoaded().then(() => {
        renderProducts();
        const match = [...productAdmin.publishedItems, ...productAdmin.localItems].find(
          (x) => String(x.sku || '').toLowerCase() === targetSku.toLowerCase() || String(x.id || '') === targetSku
        );
        if (match) {
          openProductLightbox(match.id, productAdmin.localItems.includes(match) ? 'local' : 'published', 0);
          return;
        }
        const searchInp = document.getElementById('product-search');
        if (searchInp) searchInp.value = targetSku;
        productAdmin.activeCategory = 'all';
        syncCategoryPillStyles();
        renderProducts();
      });
    }
  };
  checkAdminAccessHash();
  window.addEventListener('hashchange', checkAdminAccessHash);
  window.addEventListener('popstate', () => {
    if (!/^#products\?/.test(location.hash) && productAdmin.lightboxItem) hideProductPage();
  });

  // View deep links: #shop, #charts, #news, #tools and #rates (PWA shortcuts, shared links).
  const initialHashView = viewFromHash();
  if (initialHashView && initialHashView !== state.activeView) switchAppView(initialHashView, { skipHash: true });
  window.addEventListener('hashchange', () => {
    const hashView = viewFromHash();
    if (hashView && hashView !== state.activeView) switchAppView(hashView, { skipHash: true });
  });

  let adminSecretBuf = '';
  let adminSecretAt = 0;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const el = e.target;
    if (el && ((typeof el.closest === 'function' && el.closest('input, textarea, select, [contenteditable="true"]')) || el.isContentEditable)) return;
    if (typeof e.key !== 'string' || e.key.length !== 1) return;
    const now = Date.now();
    if (now - adminSecretAt > 1500) adminSecretBuf = '';
    adminSecretAt = now;
    adminSecretBuf = (adminSecretBuf + e.key.toLowerCase()).slice(-ADMIN_ACCESS_SECRET.length);
    if (adminSecretBuf !== ADMIN_ACCESS_SECRET) return;
    adminSecretBuf = '';
    revealAdminAccess();
  });

  document.getElementById('btn-toggle-gh-token')?.addEventListener('click', () => {
    const input = document.getElementById('admin-gh-token');
    const btn = document.getElementById('btn-toggle-gh-token');
    if (!input || !btn) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Hide' : 'Show';
  });

  document.getElementById('admin-panel-github')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tokenInput = document.getElementById('admin-gh-token');
    const errEl = document.getElementById('admin-gh-error');
    const btn = document.getElementById('btn-admin-gh-verify');
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    if (btn) { btn.disabled = true; btn.textContent = 'Verifying...'; }
    try {
      const verified = await verifyGitHubToken(tokenInput?.value || '');
      productAdmin.ghToken = verified.token;
      productAdmin.ghLogin = verified.login;
      productAdmin.ghConnected = true;
      productAdmin.unlocked = true;
      storeGitHubToken(verified.token);
      mountAdminSuite();
      closeAdminAuthModal();
      await loadLocalProductsFromDB();
      loadInlineOrders();
      renderProducts();
      showToast(`Admin verified (@${verified.login}). You can now publish jewellery live!`, 'success');
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || 'Verification failed.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Verify & Unlock'; }
    }
  });

  document.getElementById('btn-admin-gh-disconnect')?.addEventListener('click', () => {
    storeGitHubToken('', false);
    productAdmin.ghToken = '';
    productAdmin.ghLogin = '';
    productAdmin.ghConnected = false;
    productAdmin.unlocked = false;
    concealAdminAccess();
    closeAdminAuthModal();
    renderProducts();
    showToast('GitHub token removed and Admin Mode locked.', 'info');
  });

  document.getElementById('btn-admin-lock')?.addEventListener('click', () => {
    productAdmin.unlocked = false;
    productAdmin.ghConnected = false;
    productAdmin.ghToken = '';
    concealAdminAccess();
    const tokenInput = document.getElementById('admin-gh-token');
    if (tokenInput) {
      tokenInput.value = '';
      tokenInput.type = 'password';
    }
    const toggleBtn = document.getElementById('btn-toggle-gh-token');
    if (toggleBtn) toggleBtn.textContent = 'Show';
    clearPendingMedia();
    revokeLightboxObjectUrls();
    renderProducts();
    showToast('Admin Mode locked. Showing customer gallery view.', 'info');
  });


  document.getElementById('btn-share-saved')?.addEventListener('click', shareSavedProducts);

  document.getElementById('product-category-pills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.prod-cat-btn');
    if (!btn) return;
    productAdmin.activeCategory = btn.dataset.prodCat || 'all';
    renderProducts();
  });

  document.getElementById('product-list')?.addEventListener('click', async (event) => {
    const thumbBtn = event.target.closest('.product-thumb-btn');
    if (thumbBtn) {
      productAdmin.activeMediaIndex.set(thumbBtn.dataset.productId, Number(thumbBtn.dataset.mediaIdx) || 0);
      renderProducts();
      return;
    }
    const lightboxTrigger = event.target.closest('.product-open-lightbox');
    if (lightboxTrigger) {
      openProductLightbox(lightboxTrigger.dataset.productId, lightboxTrigger.dataset.source, Number(lightboxTrigger.dataset.mediaIdx) || 0);
      return;
    }
    const saveBtn = event.target.closest('.product-save-btn');
    if (saveBtn) {
      toggleProductSaved(saveBtn.dataset.productId);
      return;
    }
    const waBtn = event.target.closest('.product-wa-enquire');
    if (waBtn) {
      enquireSingleProduct(waBtn.dataset.productId, waBtn.dataset.source || 'published');
      return;
    }
    const editBtn = event.target.closest('.product-admin-edit');
    if (editBtn && productAdmin.unlocked) {
      openInlineEditModal(editBtn.dataset.productId, editBtn.dataset.source || 'published');
      return;
    }
    const qrBtn = event.target.closest('.product-admin-qr');
    if (qrBtn && productAdmin.unlocked) {
      openInlineQrModal(qrBtn.dataset.productId, qrBtn.dataset.source || 'published');
      return;
    }
    const addBillBtn = event.target.closest('.product-admin-bill');
    if (addBillBtn && productAdmin.unlocked) {
      const item = findCatalogItem(addBillBtn.dataset.productId, addBillBtn.dataset.source || 'published');
      if (item) addCatalogItemToInlineBill(item);
      return;
    }
    const publishBtn = event.target.closest('.product-publish-draft');
    if (publishBtn) {
      await handlePublishSingleDraft(publishBtn.dataset.productId);
      return;
    }
    const card = !event.target.closest('button, a, video, input, select') && event.target.closest('[data-product-card]');
    if (card) {
      const cardId = card.dataset.productCard;
      openProductLightbox(cardId, findCatalogItem(cardId, 'local') ? 'local' : 'published', 0);
      return;
    }
    const deleteBtn = event.target.closest('.product-delete');
    if (deleteBtn && productAdmin.unlocked && productAdmin.ghConnected && !productAdmin.busy) {
      const id = deleteBtn.dataset.productId;
      const source = deleteBtn.dataset.source;
      if (source === 'local') {
        await deleteLocalProductFromDB(id).catch(() => {});
        productAdmin.localItems = productAdmin.localItems.filter((p) => p.id !== id);
        renderProducts();
        showToast('Local draft removed.', 'success');
      } else if (source === 'published') {
        const target = productAdmin.publishedItems.find((p) => p.id === id);
        if (!target) return;
        productAdmin.busy = true;
        try {
          setUploadProgress(true, `Removing "${target.name}" from live website...`, 55);
          await deletePublishedItemFromGitHub(target);
          setUploadProgress(true, 'Removed!', 100);
          renderProducts();
          showToast('Item removed from live website catalogue.', 'success');
        } catch (err) {
          showToast(err?.message || 'Could not remove published item.', 'alert');
        } finally {
          productAdmin.busy = false;
          setTimeout(() => setUploadProgress(false), 1000);
        }
      }
    }
  });

  document.getElementById('lightbox-actions')?.addEventListener('click', (e) => {
    const saveBtn = e.target.closest('.product-save-btn');
    if (saveBtn) {
      toggleProductSaved(saveBtn.dataset.productId);
      const ctx = productAdmin.lightboxItem;
      if (ctx) renderLightboxStage();
      return;
    }
    const waBtn = e.target.closest('.product-wa-enquire');
    if (waBtn) enquireSingleProduct(waBtn.dataset.productId, waBtn.dataset.source || 'published');
    const shareBtn = e.target.closest('.product-share-btn');
    if (shareBtn) shareSingleProduct(shareBtn.dataset.productId, shareBtn.dataset.source || 'published');
  });
  document.getElementById('btn-close-lightbox')?.addEventListener('click', closeProductLightbox);
  document.getElementById('product-lightbox')?.addEventListener('click', (e) => {
    if (e.target.id === 'product-lightbox') closeProductLightbox();
  });
  document.getElementById('lightbox-thumbs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lightbox-idx]');
    if (!btn || !productAdmin.lightboxItem) return;
    productAdmin.lightboxIdx = Number(btn.dataset.lightboxIdx) || 0;
    renderLightboxStage();
    document.querySelector(`[data-lightbox-idx="${productAdmin.lightboxIdx}"]`)?.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // Close only the top-most dialog, so nested dialogs unwind one at a time.
      const stack = openDialogStack();
      const top = stack[stack.length - 1];
      if (top?.id === 'product-lightbox') closeProductLightbox();
      else if (top?.id === 'goto-sheet') closeGotoSheet();
      else if (top) closeDialog(top.id);
      return;
    }
    if (e.key === 'Tab') trapDialogFocus(e);
  });
  bindShopEvents();
  attachShopVideoPreviewHandlers();
  loadShopState();
  attachShopResetHandler();
  renderProducts();
  document.getElementById('btn-retry-connection').addEventListener('click', () => { syncLiveAPIs(true, true); connectLiveWebSocket(); });
  document.getElementById('location-select').addEventListener('change', (e) => setLocation(e.target.value));
  const inrModeButton = document.getElementById('btn-mode-inr');
  if (inrModeButton) inrModeButton.addEventListener('click', () => setMarketMode('INR'));

  // --- Chart Metric, Style & Range Tabs ---
  document.querySelectorAll('.chart-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartView = btn.dataset.chartView;
      // Auto-switch style nicely if jumping from radial to time-series
      const isRadial = state.chartStyle === 'doughnut' || state.chartStyle === 'polarArea';
      if (state.chartView !== 'purityMix' && isRadial) {
        state.chartStyle = state.chartView === 'yoy' ? 'bar' : 'area';
      } else if (state.chartView === 'yoy' && state.chartStyle === 'area') {
        state.chartStyle = 'bar';
      }
      paintChartButtons();
      renderChart();
    });
  });

  document.querySelectorAll('.chart-style-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartStyle = btn.dataset.chartStyle;
      paintChartButtons();
      renderChart();
    });
  });

  document.querySelectorAll('[data-candle-metal], [data-candle-bar]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.candleMetal) candleState.metal = btn.dataset.candleMetal;
      if (btn.dataset.candleBar) candleState.bar = btn.dataset.candleBar;
      paintChartButtons();
      renderChart();
    });
  });

  document.querySelectorAll('.chart-range-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartRange = btn.dataset.chartRange;
      document.querySelectorAll('.chart-range-btn').forEach((b) => {
        const on = b.dataset.chartRange === state.chartRange;
        b.className = `chart-range-btn px-2.5 py-1 rounded-md text-[11px] transition-colors duration-150 ${on ? 'font-semibold bg-amber-500 text-slate-950' : 'font-medium text-slate-300 hover:text-white'}`;
      });
      renderChart();
    });
  });

  document.querySelectorAll('[data-app-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      // "Tools" in the nav opens the AIB-style Go to sheet, where every tool
      // and share screen is one tap away.
      if (btn.dataset.appView === 'tools' && document.getElementById('goto-sheet')) {
        openGotoSheet();
        return;
      }
      switchAppView(btn.dataset.appView);
    });
  });

  document.querySelectorAll('.news-cat-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.news.category = btn.dataset.newsCat;
      document.querySelectorAll('.news-cat-btn').forEach((b) => {
        const on = b.dataset.newsCat === state.news.category;
        b.className = `news-cat-btn px-3 py-1.5 rounded-md text-xs transition-colors duration-150 ${on ? 'font-semibold bg-amber-500 text-slate-950' : 'font-medium text-slate-300 hover:text-white'}`;
      });
      renderNewsList();
    });
  });

  
  document.querySelectorAll('.tool-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchToolTab(btn.dataset.toolTab));
  });

  document.querySelectorAll('.og-hm-btn').forEach((btn) => {
    btn.addEventListener('click', () => setOldGoldHallmark(btn.dataset.ogHallmark === 'yes'));
  });

  document.querySelectorAll('.os-hm-btn').forEach((btn) => {
    btn.addEventListener('click', () => setOldSilverHallmark(btn.dataset.osHallmark === 'yes'));
  });

  ['calc-metal', 'calc-weight', 'calc-unit', 'calc-making', 'calc-making-type', 'calc-gst-toggle'].forEach((id) => {
    document.getElementById(id).addEventListener('input', computeQuote);
    document.getElementById(id).addEventListener('change', computeQuote);
  });

  ['og-purity', 'og-custom-touch', 'og-weight', 'og-unit', 'og-stone', 'og-new-bill'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', computeOldGoldExchange);
    el.addEventListener('change', computeOldGoldExchange);
  });

  ['os-purity', 'os-custom-touch', 'os-weight', 'os-unit', 'os-stone'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', computeOldSilverExchange);
    el.addEventListener('change', computeOldSilverExchange);
  });

  document.getElementById('btn-og-load-calc')?.addEventListener('click', () => {
    const q = computeQuote();
    if (!q) return;
    const inp = document.getElementById('og-new-bill');
    if (inp) {
      inp.value = Math.round(q.grandTotal);
      computeOldGoldExchange();
      showToast(`Loaded new bill total (${fmtINR(Math.round(q.grandTotal))}) from Calculator.`, 'info');
    }
  });

  document.getElementById('btn-ask-ai-quote').addEventListener('click', () => {
    const q = computeQuote();
    if (!q) return;
    const metalLabel = q.metal === '999' ? '999 silver' : q.metal === '925' ? '925 silver' : q.metal === '750S' ? '750 silver' : `${q.metal} gold`;
    // 'agent' is only an alias handled inside switchAppView; the Mintu panel needs the raw intent.
    switchAppView('tools');
    switchToolTab('mintu');
    sendUserPrompt(`Review quote for ${q.weight}${q.unit} ${metalLabel} with ${q.makingLabel} making charges`);
  });

  document.getElementById('btn-ask-ai-old-gold')?.addEventListener('click', () => {
    const og = computeOldGoldExchange();
    if (!og) return;
    const hmTxt = og.isHallmark ? 'Hallmark Gold' : 'Non-Hallmark Gold';
    switchAppView('tools');
    switchToolTab('mintu');
    sendUserPrompt(`Review my old gold exchange (${hmTxt}): ${og.netGrams.toFixed(2)}g net weight at ${og.purityPct}% purity with ${og.deductPct}% deduction (estimated ${fmtINR(Math.round(og.netValue))}).`);
  });

  document.getElementById('btn-ask-ai-old-silver')?.addEventListener('click', () => {
    const os = computeOldSilverExchange();
    if (!os) return;
    const hmTxt = os.isHallmark ? 'Hallmark Silver' : 'Non-Hallmark Silver';
    switchAppView('tools');
    switchToolTab('mintu');
    sendUserPrompt(`Review my old silver exchange (${hmTxt}): ${os.netGrams.toFixed(2)}g net weight at ${os.purityPct}% purity using ${os.basis === 'mcx' ? 'MCX spot' : 'retail 999'} rate with ${os.deductPct}% deduction (estimated ${fmtINR(Math.round(os.netValue))}).`);
  });

  document.getElementById('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    sendUserPrompt(input.value);
    input.value = '';
  });

  document.querySelectorAll('.ai-chip').forEach((chip) => {
    chip.addEventListener('click', () => sendUserPrompt(chip.dataset.prompt));
  });

  document.getElementById('btn-toggle-gemini-key')?.addEventListener('click', () => {
    const drawer = document.getElementById('ai-key-drawer');
    if (drawer) drawer.classList.toggle('hidden');
  });

  document.getElementById('btn-clear-chat').addEventListener('click', () => {
    initChat();
    showToast('Started a new jewellery chat.', 'info');
  });

  const avatarInput = document.getElementById('input-mintu-avatar');
  const openAvatarPicker = () => avatarInput && avatarInput.click();
  document.getElementById('btn-avatar-quick')?.addEventListener('click', openAvatarPicker);
  
  avatarInput?.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!/^image\/(png|jpe?g|gif|webp)$/i.test(file.type || '')) {
      showToast('Please choose a PNG, JPG, GIF, or WebP image.', 'alert');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      showToast('Avatar image must be 2 MB or smaller.', 'alert');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = safeAvatarSrc(reader.result);
      applyMintuAvatar(dataUrl);
      await saveMintuAvatarToDB(dataUrl);
      showToast('Mintu avatar / GIF updated!', 'success');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  // Pause WebSocket & background polling when tab/app is hidden; reconnect immediately on return
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopAllProductVideoPreviews();
      clearTimeout(newsRefreshTimer);
      newsRefreshTimer = null;
      if (state.live.timerId) {
        clearTimeout(state.live.timerId);
        state.live.timerId = null;
      }
      if (state.live.fxTimerId) {
        clearTimeout(state.live.fxTimerId);
        state.live.fxTimerId = null;
      }
      disconnectLiveWebSocket();
    } else {
      // The live USD/INR heartbeat resumes even if the metal feeds never connected.
      if (state.activeView === 'news') ensureNewsLoaded();
      if (isCandleOnScreen()) renderChart(); // live candles paused in the background
      scheduleFxSync();
      if (state.live.connected) {
        connectLiveWebSocket();
        syncLiveAPIs(false, false);
      } else {
        // First attempt may have failed while hidden/unfocused — try again immediately
        // instead of leaving the desk on skeletons until a manual reload.
        state.live.retryAttempt = 0;
        syncLiveAPIs(false, !state.prices);
        connectLiveWebSocket();
      }
    }
  });

  // A key from an older build may still sit in storage; drop it and keep this page's key in memory.
  scrubStoredGeminiKey();
  const keyDrawer = document.getElementById('ai-key-drawer');
  const keyInput = document.getElementById('input-gemini-key');
  if (keyInput && state.ai.apiKey) keyInput.value = state.ai.apiKey;


  document.getElementById('btn-save-gemini-key').addEventListener('click', () => {
    const val = keyInput ? keyInput.value.trim() : '';
    state.ai.apiKey = val;
    scrubStoredGeminiKey();
    renderAgentStatusUI();
    if (keyDrawer) keyDrawer.classList.add('hidden');
    showToast(val ? 'Gemini API key saved.' : 'Using default keyless AI.', 'success');
  });

  document.getElementById('btn-clear-gemini-key').addEventListener('click', () => {
    state.ai.apiKey = '';
    scrubStoredGeminiKey();
    if (keyInput) keyInput.value = '';
    renderAgentStatusUI();
    if (keyDrawer) keyDrawer.classList.add('hidden');
    showToast('Cleared Gemini API key.', 'info');
  });
}



// =========================================================================
// TOOLS EXTRAS: SHARE/COPY/PRINT, FRESHNESS, KEYBOARD NAV
// =========================================================================
let lastAnnouncedRatesMs = 0;

function formatRelativeAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const s = Math.floor(ms / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m ago`;
}

function updateRatesUpdatedLabel() {
  const label = document.getElementById('rates-updated-label');
  const badge = document.getElementById('rates-stale-badge');
  const printMeta = document.getElementById('print-board-meta');
  const city = getCurrentCity();
  // The label must describe the age of the DATA, not the age of the page. Until a live tick
  // has actually been accepted, a restored snapshot is labelled by its own saved timestamp —
  // the old code printed "updated just now" for a snapshot that could be hours old.
  const liveTs = state.live && state.live.lastSync ? new Date(state.live.lastSync).getTime() : 0;
  const cacheTs = Number(state.live && state.live.cachedTs) || 0;
  const last = liveTs || cacheTs;
  if (!last) {
    if (label) label.textContent = state.prices ? 'Showing cached rates · connecting…' : 'Waiting for live rates…';
    if (badge) badge.classList.add('hidden');
    return;
  }
  const ageMs = Date.now() - last;
  const when = new Date(last).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const fromCache = !liveTs;
  if (label) {
    label.textContent = fromCache
      ? `Saved ${formatRelativeAge(ageMs)} · ${when} IST · ${city.name} · not live`
      : `Updated ${formatRelativeAge(ageMs)} · ${when} IST · ${city.name}`;
  }
  const stale = fromCache || ageMs > LIVE_TICK_FRESH_MS;
  if (badge) {
    badge.classList.toggle('hidden', !stale);
    badge.textContent = fromCache ? 'Not live — last saved rates' : 'Delayed — showing last known rates';
  }
  if (printMeta) {
    printMeta.textContent = `${city.name}, ${city.state} · ${fromCache ? 'saved' : 'live'} ${when} IST · Indicative estimates, not firm quotes. Excludes making charges. GSTIN: ${SHOP_GSTIN}`;
  }
}

function buildRatesShareText() {
  const pr = state.prices;
  if (!pr) return '';
  const city = getCurrentCity();
  // Never stamp "now" on a saved snapshot: a shared rate card must say when its numbers were
  // actually true, and whether they were live or restored offline.
  const liveSync = state.live && state.live.lastSync ? new Date(state.live.lastSync).getTime() : 0;
  const savedTs = Number(state.live && state.live.cachedTs) || 0;
  const stampTs = liveSync || savedTs;
  const when = stampTs
    ? new Date(stampTs).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ` IST${liveSync ? '' : ' (saved rates)'}`
    : new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';
  const gstPctLabel = statutoryRatesFor('gold').gstPct;
  return [
    `Satyanarayan Jewellers — Daily rates (${city.name})`,
    when,
    '',
    `Gold (per 10g, ex-GST / incl. ${gstPctLabel}% GST):`,
    `999: ${fmtINR(pr.gold999ExGst)} / ${fmtINR(pr.gold999)}`,
    `995: ${fmtINR(pr.gold995ExGst)} / ${fmtINR(pr.gold995)}`,
    `916 (22K): ${fmtINR(pr.gold916ExGst)} / ${fmtINR(pr.gold916)}`,
    `750 (18K): ${fmtINR(pr.gold18ExGst)} / ${fmtINR(pr.gold18)}`,
    '',
    `Silver (per kg, ex-GST / incl. ${gstPctLabel}% GST):`,
    `999: ${fmtINR(pr.silver999ExGst)} / ${fmtINR(pr.silver999)}`,
    `925: ${fmtINR(pr.silver925ExGst)} / ${fmtINR(pr.silver925)}`,
    `750: ${fmtINR(pr.silver750ExGst)} / ${fmtINR(pr.silver750)}`,
    `MCX estimate: ${fmtINR(pr.silverMCX)} / ${fmtINR(pr.silverMCXGst)}`,
    '',
    `Spot: Gold ${fmtUSD(pr.spotGold)}/oz · Silver ${fmtUSD(pr.spotSilver)}/oz · USD/INR ₹${Number(pr.usdInr).toFixed(2)}`,
    `Priced with ${statutoryLabel('gold')} (${statutoryRatesFor('gold').retailPremiumPct ? 'Cuttack retail board' : 'landed cost'}).`,
    'Indicative estimates, not firm quotes. Excludes making charges.'
  ].join('\n');
}

function announceRates() {
  const now = Date.now();
  if (now - lastAnnouncedRatesMs < 30000 || !state.prices) return;
  lastAnnouncedRatesMs = now;
  const region = document.getElementById('rates-live-region');
  if (!region) return;
  const pr = state.prices;
  const live = !state.live.cachedTs && state.live.lastSync;
  region.textContent = `${live ? 'Live' : 'Saved'} rates: Gold 999 ${fmtINR(pr.gold999ExGstGram, 2)} per gram ex-GST (${fmtINR(pr.gold999ExGst)} per 10 grams). Silver 999 ${fmtINR(pr.silver999ExGstGram, 2)} per gram ex-GST (${fmtINR(pr.silver999ExGst)} per kilogram). Priced with ${statutoryLabel('gold')}.`;
}

async function copyRatesText() {
  const text = buildRatesShareText();
  if (!text) { showToast('Rates are still loading — try again in a moment.', 'alert'); return; }
  if (await copyTextWithFallback(text)) {
    showToast('Rates copied to clipboard.', 'success');
  } else {
    showToast('Copy failed — long-press the rates to copy manually.', 'alert');
  }
}

async function shareRates() {
  const text = buildRatesShareText();
  if (!text) { showToast('Rates are still loading — try again in a moment.', 'alert'); return; }
  const title = 'Satyanarayan Jewellers — Daily rates';
  const native = nativeShareBridge();
  if (native) {
    try {
      if (native.shareText(title, text)) return;
    } catch { /* fall through to Web Share / clipboard */ }
  }
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; }
    catch (err) { if (err && err.name === 'AbortError') return; }
  }
  await copyRatesText();
}

function shareRatesWhatsApp() {
  const text = buildRatesShareText();
  if (!text) { showToast('Rates are still loading — try again in a moment.', 'alert'); return; }
  // Draft to the showroom number when published; WhatsApp's own picker otherwise.
  const url = SJ_SHOP ? SJ_SHOP.whatsappHref(text) : 'https://wa.me/?text=' + encodeURIComponent(text);
  window.open(url, '_blank', 'noopener,noreferrer');
}

// Shareable rate-card IMAGE (WhatsApp Status / Instagram friendly). It carries the same
// honest stamp as the text share: a restored snapshot says "(saved rates)" with its real
// time, never a fresh "now" printed on old numbers.
async function shareRatesImage() {
  const pr = state.prices;
  if (!pr) { showToast('Rates are still loading — try again in a moment.', 'alert'); return; }
  const city = getCurrentCity();
  const liveSync = state.live && state.live.lastSync ? new Date(state.live.lastSync).getTime() : 0;
  const savedTs = Number(state.live && state.live.cachedTs) || 0;
  const stampTs = liveSync || savedTs;
  const when = stampTs
    ? new Date(stampTs).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ` IST${liveSync ? '' : ' (saved rates)'}`
    : new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';
  const gstPctLabel = statutoryRatesFor('gold').gstPct;
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d');
  if (!ctx) { showToast('Image sharing is not supported on this device.', 'alert'); return; }
  ctx.fillStyle = '#0B0705';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#D4AF37';
  ctx.lineWidth = 10;
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#F2DC88';
  ctx.font = 'bold 56px Arial, sans-serif';
  ctx.fillText('Satyanarayan Jewellers', canvas.width / 2, 118);
  ctx.fillStyle = '#E8E0D0';
  ctx.font = '34px Arial, sans-serif';
  ctx.fillText(`${city.name} — Daily Rates`, canvas.width / 2, 168);
  ctx.fillStyle = '#B8A888';
  ctx.font = '27px Arial, sans-serif';
  ctx.fillText(when, canvas.width / 2, 210);
  const row = (label, ex, incl, y, strong) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = strong ? '#F7F3F4' : '#D8CFBC';
    ctx.font = `${strong ? 'bold ' : ''}34px Arial, sans-serif`;
    ctx.fillText(label, 84, y);
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtINR(ex)} / ${fmtINR(incl)}`, canvas.width - 84, y);
    ctx.textAlign = 'left';
  };
  let y = 292;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#E5C55B';
  ctx.font = 'bold 32px Arial, sans-serif';
  ctx.fillText(`GOLD · per 10g (ex-GST / incl. ${gstPctLabel}% GST)`, 84, y);
  y += 54;
  row('999 (24K)', pr.gold999ExGst, pr.gold999, y, true); y += 54;
  row('995', pr.gold995ExGst, pr.gold995, y, false); y += 54;
  row('916 (22K)', pr.gold916ExGst, pr.gold916, y, true); y += 54;
  row('750 (18K)', pr.gold18ExGst, pr.gold18, y, false); y += 64;
  ctx.fillStyle = '#E5C55B';
  ctx.font = 'bold 32px Arial, sans-serif';
  ctx.fillText('SILVER · per kg (ex-GST / incl. GST)', 84, y);
  y += 54;
  row('999', pr.silver999ExGst, pr.silver999, y, true); y += 54;
  row('925', pr.silver925ExGst, pr.silver925, y, false); y += 54;
  row('750', pr.silver750ExGst, pr.silver750, y, false); y += 68;
  ctx.fillStyle = '#F2DC88';
  ctx.font = 'bold 34px Arial, sans-serif';
  ctx.fillText(`Gold 916 per tola (incl. GST): ${fmtINR(pr.gold916Gram * TOLA_TO_GRAMS)}`, 84, y);
  y += 52;
  ctx.fillStyle = '#9C8F8A';
  ctx.font = '26px Arial, sans-serif';
  ctx.fillText(`Spot Gold ${fmtUSD(pr.spotGold)}/oz · Silver ${fmtUSD(pr.spotSilver)}/oz · USD/INR ₹${Number(pr.usdInr).toFixed(2)}`, 84, y);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#8A7B7E';
  ctx.font = '25px Arial, sans-serif';
  ctx.fillText('Indicative estimates, not firm quotes. Excludes making charges.', canvas.width / 2, canvas.height - 96);
  ctx.fillText(`GSTIN ${SHOP_GSTIN} · satyanarayanjewellery.github.io/shop`, canvas.width / 2, canvas.height - 60);
  canvas.toBlob(async (blob) => {
    if (!blob) { showToast('Could not create the rate image.', 'alert'); return; }
    const file = new File([blob], 'satyanarayan-daily-rates.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (err) { if (err && err.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `satyanarayan-rates-${istDateKeyOf(new Date())}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('Rate image downloaded — share it anywhere.', 'success');
  }, 'image/png');
}

// Book-a-visit: validates against the published IST hours + holiday closures in
// shop-config.js, then hands ONE prefilled WhatsApp message to the shop number.
// No form data is stored or sent anywhere by this app.
function visitDateParts() {
  const el = document.getElementById('visit-date');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((el && el.value) || '');
  if (!m) return null;
  const year = Number(m[1]); const month = Number(m[2]); const day = Number(m[3]);
  return { key: `${m[1]}-${m[2]}-${m[3]}`, weekday: new Date(year, month - 1, day).getDay(), date: new Date(year, month - 1, day) };
}

function visitDayState(parts) {
  const holidays = (SHOP_PROFILE && Array.isArray(SHOP_PROFILE.holidayClosures)) ? SHOP_PROFILE.holidayClosures : [];
  if (parts && holidays.indexOf(parts.key) !== -1) return { closed: true, reason: 'holiday' };
  const hours = SJ_SHOP && typeof SJ_SHOP.hoursFor === 'function'
    ? SJ_SHOP.hoursFor(parts ? parts.weekday : (typeof SJ_SHOP.istNow === 'function' ? SJ_SHOP.istNow().day : new Date().getDay()))
    : null;
  return { closed: !hours, hours };
}

function refreshVisitHint() {
  const hint = document.getElementById('visit-hours-hint');
  if (!hint) return;
  const parts = visitDateParts();
  const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const stateForDay = visitDayState(parts);
  if (!parts) {
    const todayHours = SJ_SHOP && typeof SJ_SHOP.hoursFor === 'function' && typeof SJ_SHOP.istNow === 'function' ? SJ_SHOP.hoursFor(SJ_SHOP.istNow().day) : null;
    hint.textContent = stateForDay.closed
      ? 'The showroom is closed today — pick another date, or choose a video call for today.'
      : `Today we are open ${todayHours.open}–${todayHours.close} IST. Pick a date to check its hours.`;
    return;
  }
  const dayName = weekdayNames[parts.weekday];
  hint.textContent = stateForDay.closed
    ? (stateForDay.reason === 'holiday' ? `We are closed on ${dayName} ${parts.key} (holiday). Please pick another day.` : `We are closed on ${dayName}s — please pick another day.`)
    : `Open on ${dayName} ${parts.key}, ${stateForDay.hours.open}–${stateForDay.hours.close} IST.`;
}

function bookVisit() {
  const parts = visitDateParts();
  if (!parts) { showToast('Please pick a visit date first.', 'alert'); return; }
  const stateForDay = visitDayState(parts);
  if (stateForDay.closed) {
    showToast(stateForDay.reason === 'holiday' ? 'The shop is closed that day (holiday) — please pick another date.' : 'The shop is closed on that weekday — please pick another date.', 'alert');
    refreshVisitHint();
    return;
  }
  const timeEl = document.getElementById('visit-time');
  const timeVal = (timeEl && timeEl.value) || '';
  if (timeVal && stateForDay.hours) {
    const toMins = (s) => { const p = String(s || '').split(':'); const v = Number(p[0]) * 60 + Number(p[1]); return Number.isFinite(v) ? v : null; };
    const t = toMins(timeVal); const open = toMins(stateForDay.hours.open); const close = toMins(stateForDay.hours.close);
    if (t == null || open == null || close == null || t < open || t >= close) {
      showToast(`Please pick a time between ${stateForDay.hours.open} and ${stateForDay.hours.close} IST.`, 'alert');
      return;
    }
  }
  const nameVal = ((document.getElementById('visit-name') || {}).value || '').trim();
  const purpose = (document.getElementById('visit-purpose') || {}).value || 'General enquiry';
  const mode = (document.getElementById('visit-mode') || {}).value || 'At the showroom';
  const noteVal = ((document.getElementById('visit-note') || {}).value || '').trim();
  const dateLabel = parts.date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const lines = [
    'Hello Satyanarayan Jewellers, I would like to book a visit.',
    nameVal ? `Name: ${nameVal}` : null,
    `Purpose: ${purpose}`,
    `Date: ${dateLabel}`,
    timeVal ? `Time: ${timeVal} IST` : 'Time: whenever suits the shop',
    `Visit type: ${mode}`,
    noteVal ? `Note: ${noteVal}` : null
  ].filter(Boolean);
  const url = SJ_SHOP ? SJ_SHOP.whatsappHref(lines.join('\n')) : 'https://wa.me/?text=' + encodeURIComponent(lines.join('\n'));
  window.open(url, '_blank', 'noopener,noreferrer');
  showToast('Opening WhatsApp — press send to confirm your visit.', 'success');
}

function initVisitBooking() {
  const dateEl = document.getElementById('visit-date');
  if (dateEl) {
    dateEl.min = istDateKeyOf(new Date());
    dateEl.addEventListener?.('change', refreshVisitHint);
    dateEl.addEventListener?.('input', refreshVisitHint);
  }
  document.getElementById('btn-book-visit')?.addEventListener('click', bookVisit);
  document.getElementById('showroom-strip-book')?.addEventListener('click', () => {
    switchAppView('tools');
    switchToolTab('visit');
  });
  refreshVisitHint();
}

function initToolsExtras() {
  const histDateEl = document.getElementById('hist-date');
  if (histDateEl && !histDateEl.value && typeof istDateKeyOf === 'function') histDateEl.value = istDateKeyOf(new Date());
  const histStartEl = document.getElementById('hist-start');
  if (histStartEl && !histStartEl.value && typeof istDateKeyOf === 'function') {
    const parts = istDateKeyOf(new Date()).split('-');
    if (parts.length === 3) histStartEl.value = `${Number(parts[0]) - 5}-${parts[1]}-01`;
  }
  ['hist-metal', 'hist-date', 'hist-weight', 'hist-monthly', 'hist-start'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', computeHistoryTool);
    el.addEventListener('change', computeHistoryTool);
  });
  document.getElementById('btn-share-history')?.addEventListener('click', shareHistoryOnWhatsApp);
  initWeddingPlanner();
  loadRateArchive();
  document.getElementById('btn-share-rates')?.addEventListener('click', shareRates);
  document.getElementById('btn-share-whatsapp')?.addEventListener('click', shareRatesWhatsApp);
  document.getElementById('btn-copy-rates')?.addEventListener('click', copyRatesText);
  document.getElementById('btn-print-rates')?.addEventListener('click', () => window.print());
  document.getElementById('btn-share-rate-card')?.addEventListener('click', shareRatesImage);
  initVisitBooking();
  // Popular-weight presets in the calculator (coins, bars, sovereign, one tola).
  document.querySelectorAll('[data-calc-preset-weight]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const weightEl = document.getElementById('calc-weight');
      const unitEl = document.getElementById('calc-unit');
      if (!weightEl || !unitEl) return;
      weightEl.value = btn.dataset.calcPresetWeight;
      unitEl.value = btn.dataset.calcPresetUnit;
      weightEl.dispatchEvent(new Event('input', { bubbles: true }));
      unitEl.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });

  // Give every tablist roving-tabindex + Arrow/Home/End semantics (tools, admin suite tabs).
  initAllTablists(document);

  // Announce rates to screen readers at most every 30s (REST syncs, not WS ticks)
  setInterval(() => { if (state.live && state.live.lastSync && Date.now() - new Date(state.live.lastSync).getTime() < 20000) announceRates(); }, 30000);

  updateRatesUpdatedLabel();
  // Statutory rates are cheap static data: revalidate on the same slow cadence as FX so a
  // published duty/GST change reaches an already-open desk without a reload.
  if (!initToolsExtras._statutoryTimer) {
    initToolsExtras._statutoryTimer = setInterval(() => {
      loadStatutoryRates(false).catch(() => {});
    }, STATUTORY_MIN_REFRESH_MS);
  }
}

// Expose pure helpers for automated unit tests without affecting browser behavior — the same
// pattern as the Admin Desk's __ADMIN_PWA_API__.
if (typeof globalThis !== 'undefined') {
  globalThis.__CUSTOMER_APP_API__ = {
    APP_VERSION,
    ADMIN_APP_VERSION,
    adminSuiteMarkup,
    normalizeMakingType,
    normalizeMakingPerGram,
    resolveItemMaking,
    itemMakingValue,
    itemMakingLabel,
    computeInlineAutoItemPrice,
    computeInlineBillTotals,
    annualRateForYear,
    priceOnDate,
    simulateMonthlyBuy,
    fullHistoricalSeries
  };
}

// Each boot step runs on its own: one failing step must not stop the rest of the page
// (the header clock, the showroom strip and the menu all depend on later steps).
function bootStep(label, fn) {
  try { return fn(); } catch (err) { console.error('[boot] ' + label + ' failed', err); return undefined; }
}

(function bootApp() {
  // Remove obsolete browser-local credentials, retail override and alert settings from earlier versions.
  try {
    ['satyanarayan_admin_pass_v1', 'satyanarayan_admin_offset_v1', 'sj_admin_totp_secret_v1', 'satyanarayan_price_alerts_v1'].forEach(key => localStorage.removeItem(key));
    sessionStorage.removeItem('sj_totp_pending');
  } catch { /* Storage may be unavailable. */ }
  document.querySelectorAll('[data-customer-version]').forEach(el => { el.textContent = APP_VERSION; });
  document.querySelectorAll('[data-admin-version]').forEach(el => { el.textContent = ADMIN_APP_VERSION; });
  // 1. Paint cached rates & start 3-exchange WebSocket race + parallel REST sync FIRST
  bootStep('renderMarketHoursUI', () => { renderMarketHoursUI(); });
  // Statutory duty/GST first: it is a data source (catalog/statutory-rates.json) and every
  // ₹ price below depends on it. The cached copy paints instantly; the fetch revalidates.
  bootStep('loadStatutoryRates', () => { loadStatutoryRates(); });
  bootStep('hydrateCachedRates', () => { hydrateCachedRates(); });
  bootStep('connectLiveWebSocket', () => { connectLiveWebSocket(); });
  bootStep('syncLiveAPIs', () => { syncLiveAPIs(false, true); });
  bootStep('scheduleFxSync', () => { scheduleFxSync(); });

  // 2. Bind UI events immediately so taps work at T=0ms
  bootStep('bindEvents', () => { bindEvents(); });
  bootStep('initGotoSheet', () => { initGotoSheet(); });
  bootStep('initToolsExtras', () => { initToolsExtras(); });
  bootStep('initPriceAlerts', () => { initPriceAlerts(); });
  // Paint the IST date/time in the header immediately and keep it ticking.
  bootStep('renderHeaderDateTime', () => { renderHeaderDateTime(); });
  setInterval(renderHeaderDateTime, 1000);
  setInterval(renderMarketHoursUI, 30000);
  setInterval(updateRatesUpdatedLabel, 10000);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline shell optional */ });
  }
  // In-app PWA install prompt (enables side-by-side install alongside SJ Admin on Android Chrome)
  const installBtn = document.getElementById('btn-install-customer-pwa');
  if (installBtn) {
    let deferredInstallPrompt = null;
    const isStandalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (!isStandalone()) installBtn.classList.remove('hidden');
    });
    installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    });
  }
  window.addEventListener('resize', () => {
    if (priceChart && state.activeView === 'charts') priceChart.resize();
  }, { passive: true });

  // Shop profile: language, structured data and local diagnostics (crash log,
  // usage counters, web vitals) are painted before the first rate frame.
  bootStep('initClientDiagnostics', () => { initClientDiagnostics(); });
  bootStep('initLanguage', () => { initLanguage(); });
  bootStep('renderStoreStructuredData', () => { renderStoreStructuredData(); });
  bootStep('renderShowroomStrip', () => { renderShowroomStrip(); });

  // 3. Defer non-visible Mintu chat + IndexedDB avatar load until after first live frame;
  //    live news fetches lazily when the user opens the News tab via ensureNewsLoaded().
  const deferNonCritical = () => {
    renderAgentStatusUI();
    initChat();
    loadMintuAvatar();
    hydrateCachedNews();
    initProductsCatalog();
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(deferNonCritical, { timeout: 250 });
  } else {
    setTimeout(deferNonCritical, 60);
  }
})();
