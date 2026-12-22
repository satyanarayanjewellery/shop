# Price Desk Check

## name
price-desk-check

## description
Verify the live gold/silver price desk: source health, API/WebSocket failure handling, fmtINR ₹-- fallback, positive-price checks for published items, timeout/retry/stale behavior, and contact/settings only in shop-config.js.

## When to use
- Checking gold/silver/FX conversion rates are showing correctly or showing `₹--` when unavailable
- Verifying API and WebSocket source health and provider failover
- Ensuring published jewellery items have valid positive prices with correct priceBasis
- Checking timeout, retry, and stale rate behavior in the price desk
- Confirming contact and settings only live in `shop-config.js`
- Ensuring no secrets or API keys in client files
- Verifying CSP allows only required domains

## Scope of Verification

### 1. Price Source Health & API Failure
- **Live WebSocket**: WS race between OKX and Bybit — each provider tracks success/failure streaks. A provider gets cooldown after 2 consecutive failures.
- **REST providers**: FX and metal tiers (tier 0 live, tiers 1–3 daily reference). Each provider has a `parse` function and optional `parseAsOf` timestamp.
- **Provider coordination**: `firstFulfilled` races tiered REST calls; WebSocket race with REST fallback. One blocked host cannot freeze the board.
- **Expected**: When all APIs fail, price desk must display `₹--` (fmtINR fallback), never a stale or wrong value.

### 2. fmtINR ₹-- Fallback Rule
- `fmtINR(val, decimals = 0)` in `index.html:3174`:
  - Returns `'₹--'` if `!Number.isFinite(val)` (zero, NaN, Infinity).
  - Formats Indian integer format with optional 1/2/3 decimal places.
- **Never-blank rule**: Published items must always show a valid price, never `₹--` unless data is genuinely unavailable.
- **Test**: `test/price-parity.test.mjs` and `test/refresh-cadence.test.mjs` enforce this.

### 3. Positive-Price Checks for Published Items
- Every product in `catalog/products.json` must have `price > 0` (test: `test/shop-profile-and-ops.test.mjs:320`).
- `priceBasis` must be `"metal_making_gst"` for customer-facing products (test: `test/shop-profile-and-ops.test.mjs:321`).
- If `price` is 0, NaN, or negative → shows `₹--` via `fmtINR` fallback.

### 4. Timeout / Retry / Stale Behavior
- **FX refresh**: `FX_REFRESH_MS = 15 * 60 * 1000` (15 min), `FX_LIVE_REFRESH_MS = 1` (target 1 ms)
- **WebSocket reconnect**: Exponential backoff: `backoff = min(12000, 800 * 2^reconnectAttempt)`, max 4 attempts
- **Staleness**: `statutoryIsStale()` checks if verifiedOn date is > `STATUTORY_REVIEW_DAYS * 86400000` (6h) old
- **Cached rates**: `CACHED_TRUST_MS` window — outside this, rates are presented as "last saved, NOT live"
- **Provider cooldown**: After 2 consecutive failures, provider enters cooldown (`PROVIDER_COOLDOWN_MS`)

### 5. Contacts and Settings Only in shop-config.js
- **Only file** that may contain phone/WhatsApp/email/address/geo is `shop-config.js`
- Never hardcode in `index.html`, `admin/app.js`, or other client files
- All helpers read from `SJ_SHOP` / `SJShop` exposed global
- **Test**: `test/shop-profile-and-ops.test.mjs` pins contact card IDs, language dictionary coverage, sample-media integrity, security.txt shape and admin restore/audit helpers
- **Admin**: `test/admin-redesign.test.mjs` enforces WCAG AA 4.5:1 in both themes; no raw hex in components

### 6. No Secrets or API Keys in Client Files
- **CSP whitelist**: Only required domains are allowed (see CSP meta in `index.html` and `admin/index.html`)
- No API keys, credentials, or secrets in any JavaScript served to browsers
- All external resources from approved CDNs only

### 7. CSP Allowing Only Required Domains
- **Customer desk**: `index.html` CSP `connect-src` lists all allowed WS/REST endpoints
- **Admin desk**: `admin/index.html` CSP `connect-src` lists admin-specific endpoints
- Every new asset/page → add to matching `SHELL` precache in `sw.js` or `admin/sw.js`

## How to Verify Each Live Price Source from the Code

### OKX WebSocket (`wss://ws.okx.com:8443/ws/v5/public`)
- Primary live feed for both gold and silver
- Listen for `ticks` messages with `bidPx`/`askPx`
- Calibrated against REST fallback via `calibrateWsBasis()`
- If WS fails, REST tiers race to fill

### Bybit WebSocket (`wss://stream.bybit.com/v5/public/linear`)
- Secondary live feed (gold only, no silver both)
- `parseBybitMid()` extracts bid1Price/ask1Price mid

### Coinbase Spot (`https://api.coinbase.com/v2/prices/XAU-USD/spot`)
- REST tier 1 fallback for gold
- `parseCoinbaseMid()` extracts `data.amount`

### OKX REST (`https://www.okx.com/api/v5/market/ticker?instId=XAU-USDT-SWAP`)
- REST tier 1 fallback for gold

### Swissquote BBO (`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD`)
- REST tier 0 fallback (live mid-market quotes)
- `parseSwissquoteMid()` extracts bid/ask average

### Gold API (`https://api.gold-api.com/price/XAU`)
- REST tier 0 fallback for gold

### Coinbase Spot (`https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAGUSDT`)
- REST tier 1 fallback for silver

### OKX REST (`https://www.okx.com/api/v5/market/ticker?instId=XAG-USDT-SWAP`)
- REST tier 1 fallback for silver

### Swissquote BBO (`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAG/USD`)
- REST tier 0 fallback for silver

### FX: USD/INR Providers
- **Tier 0 live**: `currency-converter.live`, `fxapi.app`
- **Tier 1 daily**: `open.er-api.com`, `exchangerate-api.com`, `floatrates.com`
- **Tier 2 daily**: `cdn.jsdelivr.net/@fawazahmed0/currency-api`, `latest.currency-api.pages.dev`
- **Tier 3 daily**: `api.frankfurter.dev`

## Verification Checklist

### API / WebSocket Failure
- [ ] When all live API/WS sources fail, price desk shows `₹--` (fmtINR fallback)
- [ ] WS reconnect with exponential backoff works correctly
- [ ] Provider cooldown after 2 consecutive failures
- [ ] REST fallback tiers race correctly when WS is blocked
- [ ] No stale rate presented as live beyond trust window

### Gold/Silver FX Conversion
- [ ] `fmtINR()` formats gold/silver rates correctly with `₹--` fallback
- [ ] priceBasis `"metal_making_gst"` includes GST + making for published items
- [ ] Published items always have `price > 0`
- [ ] `statutory-rates.json` rates are not stale (> 6h without re-verification)

### Never-Blank Rule Using fmtINR ₹-- Fallback
- [ ] `fmtINR(val)` returns `'₹--'` when val is non-finite (NaN, Infinity, -Infinity)
- [ ] `fmtINR(val)` formats Indian integer format with correct decimal places
- [ ] Zero, negative, or missing prices show `₹--` not a broken number

### Positive-Price Checks for Published Items
- [ ] Every product in `catalog/products.json` has `price > 0`
- [ ] Every product has `priceBasis === "metal_making_gst"` for customer-facing items
- [ ] No product has `sample: true` with a real price (samples must have `sample: true` explicitly)

### Contacts and Settings Only in shop-config.js
- [ ] Phone only in `shop-config.js` — verify it flows to storefront strip, JSON-LD, legal page
- [ ] WhatsApp only in `shop-config.js` — verify wa.me link works correctly
- [ ] Email only in `shop-config.js` — verify mailto link works
- [ ] Address/geo only in `shop-config.js` — verify maps link and addressLines()
- [ ] Run `test/shop-profile-and-ops.test.mjs` — all must pass
- [ ] Run `test/admin-redesign.test.mjs` — all WCAG AA checks must pass in both themes

### No Secrets or API Keys in Client Files
- [ ] No API keys, credentials, or secrets in any JS served to browsers
- [ ] CSP whitelist only required domains (verify in both `index.html` and `admin/index.html`)
- [ ] No hardcoded phone/WhatsApp/email/address in `index.html`, `admin/app.js`, or legal.html

### CSP Allowing Only Required Domains
- [ ] Customer CSP `connect-src` includes all required WS/REST endpoints
- [ ] Admin CSP `connect-src` includes all required admin endpoints
- [ ] No unnecessary domains in CSP
- [ ] Every new asset → add to `SHELL` precache in `sw.js` or `admin/sw.js`

## How to Run the Tests

```bash
npm test
```

This runs the full 17-file test suite including:
- Price parity and refresh cadence tests
- Shop profile and ops tests
- Admin redesign WCAG AA tests
- Service worker and security tests
- Version sync and bump gate tests

## Running Individual Test Groups

```bash
# Run all tests
npm test

# Run specific test file (if test runner supports it)
npx node test/<file>.test.mjs
```

## Common Issues & Fixes

**Q: Price showing as `₹--` even when APIs are up?**
- Check WebSocket connection state
- Verify REST fallback providers are reachable
- Ensure `fmtINR` is called with correct value (not NaN/Infinity)

**Q: WebSocket connection fails persistently?**
- Exponential backoff is working (max 4 reconnect attempts)
- Provider enters cooldown after 2 consecutive failures
- REST tiers should race to fill the gap

**Q: `fmtINR` not formatting correctly?**
- Ensure value is a valid number (use `Number.isFinite()` check)
- Check decimal places parameter is correct (0 for whole INR, 2 for gram rates)

**Q: Contact details not appearing on storefront?**
- Edit only `shop-config.js` — never hardcode elsewhere
- Verify `SJ_SHOP` / `SJShop` global is exposed correctly

**Q: WCAG AA failure in admin redesign test?**
- Use design tokens from `admin/styles.css` only (no raw hex)
- Ensure text tokens clear WCAG AA 4.5:1 in both `:root` and `[data-theme='light']`
- Check `test/admin-redesign.test.mjs` for the exact enforcement

## Skill-Creator Reference

This skill follows the pattern of existing satyanarayan-shop and add-product skills. It was created using the `skill-creator` tool to ensure consistency with the repository's skill system.