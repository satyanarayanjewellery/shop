# Feature ideas for the SJ Price Desk — roadmap (30 Dec 2026)

**Status:** Top-5 #2 (price-on-a-date + monthly-buy simulator), #4 (daily rate
archive bot: `.github/scripts/daily-rate-archive.mjs` + scheduled workflow +
History-tab archive list) and #5 (wedding budget planner) are built, covered by
`test/features-245.test.mjs`. Per the owner (30 Dec 2026): build 2, 4, 5 — not
#3 (the EMI estimator briefly shipped in this branch was removed again).
#1 (saved-items price watcher) remains open.

Grounded in what already ships, so nothing here duplicates a built feature.

**Already shipped (don't rebuild):** live gold/silver board (999/995/916/750, ex-GST
& incl. 3% GST, USD/INR, freshness labels), charts + candlesticks + history files,
jewellery calculator (% / ₹-per-gram / flat making, coin & tola presets), old
gold/silver exchange estimator, GST bill estimates, catalogue with search/filters/
sort and WhatsApp enquiry per card, on-device Saved list, Mintu assistant, news
feed with labelled local ad slots, on-device price alerts, shareable WhatsApp
rate-card image, visit/video booking against IST hours, EN/ଓଡ଼ିଆ/हिन्दी, PWA +
Android/F-Droid, showroom strip (address, open pill, call/WhatsApp/directions).
Admin: counter billing & slips, inventory with auto-pricing, order book with
advance rate-locks, upload studio, exchange comparison, accuracy calibration,
statutory duty/GST editor, QR price tags, daily broadcast, low-stock alerts,
audit log, backup/restore, diagnostics.

**Constraints every idea below respects unless marked ⚠ backend:** zero-build
static site on GitHub Pages, no new npm deps, CSP `script-src 'self'`, contact
details only in `shop-config.js`, new shipped assets must join the matching
service-worker `SHELL`, tests in `test/` are the spec, shipped changes need the
mandatory `+1` version bump. Current privacy promise: no accounts, no cookies,
no third-party analytics — anything marked ⚠ changes that promise and needs a
`legal.html` + README update first.

Effort: **S** = one small PR · **M** = one focused feature PR (+tests) ·
**L** = multi-PR or backend decision.

---

## Top 5 recommended next

| # | Idea | Why it wins | Effort | Backend? |
|---|---|---|---|---|
| 1 | **Saved-items price watcher** — on the Saved tab show *"Saved at ₹1,04,658 · today ₹98,240 · ₹6,418 less"* per piece, using the same live reprice the catalogue already does | Turns the existing wishlist into a reason to reopen daily; green "cheaper today" badge is the single best footfall trigger a jeweller has, and it costs no new data — weight/purity/making are already in `catalog/products.json`, save-time price just gets stored beside the save | S–M | No |
| 2 | **Price-on-a-date + monthly-buy simulator** — "Gold on your wedding/birth date" and "₹5,000/month in gold since 2021 would be worth ₹X today" from `data/chart-history-*.json` through the existing city/gold-rate math | The most shareable artefact the app can make: people forward their own wedding-date number into family WhatsApp groups, advertising the shop for free. Pure read-only math over data already in the repo | M | No |
| 3 | **EMI / installment estimator** on product cards and in the calculator ("≈ ₹8,720/mo × 12") with a clear *"indicative, at counter finance partner's rates"* line | The most-asked counter question after "today's rate?" — removes price shock before the visit; zero risk if labelled indicative and no lender is promised | S | No |
| 4 | **Daily closing-rate archive bot** — a scheduled GitHub Action (same pattern as the existing bots in `.github/scripts/`) appends today's closing 999/916/silver rates to a JSON archive + a simple "Today's gold rate in Cuttack — 30 Dec 2026" page | Search engines reward dated rate pages enormously; this is the growth engine. The JSON archive also becomes the stable feed an Android widget/background alert can read without scraping live feeds | M | No (Actions only) |
| 5 | **Wedding budget planner** in Tools — occasion date + countdown, budget, pieces picked from catalogue/Saved, live total vs budget ("₹38,000 over budget at today's rate"), WhatsApp-shareable checklist | Odisha wedding season is the shop's year; a planner makes the app the family's planning tool for months, and every rate rise reopens it. Natural phase 2 once #1 exists, since it reuses saved + live pricing | M | No |

Runner-up if revenue is the priority this quarter: **presenting sponsor on the
rate-card image** (already scoped and priced in `docs/ADVERTISE.md` §1 — one
config entry drawn at the foot of the canvas in `shareRatesImage`; empty = today's
image unchanged). That is an S effort with money attached, unlike the Top 5 which
are growth/retention.

---

## Customer desk — sticky daily tools

| Idea | Sketch | Effort |
|---|---|---|
| **My Gold Diary / "my jewellery is worth today"** | Enter own pieces (weight, purity) once, stored on-device; home card shows today's total value and its change since added. The exchange estimator already does the per-piece math | M |
| **Gold:silver ratio card** | One extra strip on the board + chart line: spot gold ÷ spot silver. Investors check it daily; data is already on the desk | S |
| **Per-tola view toggle** | Show every rate per tola/bhori alongside per-gram (presets exist in the calculator; make it a board-wide display choice, remembered on device) | S |
| **Odisha cities in the location picker** | Bhubaneswar, Berhampur, Sambalpur, Rourkela next to Cuttack — ⚠ needs *verified* local spreads first; do not invent numbers. Data-driven via `statutory-rates.json`-style config when the owner confirms rival-board spreads | S (once data confirmed) |
| **Festival countdowns + muhurat strip** | Dhanteras, Akshaya Tritiya, Raja, Nuakhai + generic wedding-muhurat dates in one editable JSON; countdown card on Rates, and a "gold was ₹X on last Akshaya Tritiya" line (from history files). Pair with populating `holidayClosures` in `shop-config.js` — currently `[]`, so the open/closed pill never knows a festival closure | S–M |
| **Voice rate readout / senior mode** | One tap reads today's rates + Saved total aloud via built-in `speechSynthesis` in the selected language, plus an optional large-text/extra-contrast display mode. No deps, works offline, genuinely useful for older customers | S–M |
| **Recently viewed + compare two pieces** | Side-by-side card (weight, purity, making, price today). Small, but catalogue browsing currently resets context between cards | M |

## Trust & education (Mintu-adjacent, all static)

| Idea | Sketch | Effort |
|---|---|---|
| **Rate waterfall explainer** | Interactive breakdown: $/oz spot → ₹/g → +import duty → +Cuttack spread → +3% GST, live numbers from the desk. "Why our rate is what it is" is the trust page competitors don't show | M |
| **Hallmark / HUID helper** | Explain BIS mark + 6-digit HUID, what each number means, link to BIS Care verification. Pure content + Mintu deep-links; high-trust topic in Odisha | S |
| **Check a bill** | Enter any jeweller's bill total/weight/purity → shows the implied gold rate and GST math, so customers can verify *any* bill, including ours. Confidence-building rather than salesy if the wording stays neutral | S |
| **Old-gold deduction transparency** | In the exchange estimator, itemise deductions (purity touching, making loss) as visible lines instead of one net number — the #1 suspicion at exchange counters | S |
| **Short trilingual Learn guides** | 5–6 one-screen guides (making charges, 916 vs 750, 3% GST, old-gold exchange, silver articles) in EN/Odia/Hindi, linked from Mintu replies and product cards. SEO + trust together | M |
| **Testimonials wall** | Static consented quotes (name, locality, occasion) rendered from one JSON the owner edits; never fake a review — empty state shows a WhatsApp "share your experience" action instead | S |

## Growth & sharing

| Idea | Sketch | Effort |
|---|---|---|
| **Rate-archive pages** (Top-5 #4) | Dated, indexable pages + a month view ("December 2026 Cuttack rates") so the app ranks for the searches people already make | M |
| **Personalised rate card** | The share image gains *"Rates shared by Prinima — for our family"* style line (name typed on-device only). Every forward then carries a person's name, not just the shop's | S |
| **Commentary for the daily broadcast** | Admin broadcast gains a one-line *"why"* (e.g. "gold firm as rupee weakens") next to the numbers — turns a rate forward into a reason to forward | S |
| **Referral forward** | Saved-list WhatsApp share appends one honest line: *"Check today's rate at Satyanarayan Jewellers: link"*. Zero mechanics, no fake codes | S |

## Admin desk — owner time saved

| Idea | Sketch | Effort |
|---|---|---|
| **Stock valuation at live rate** | Dashboard card: total gold/silver weight in inventory × live board = stock value today, plus dead-stock ageing (oldest `createdAt` first). Inventory data already carries weight/purity/qty — pure aggregation, high owner value | S–M |
| **Day-end counter report** | Needs one prerequisite: a lightweight bill register (store each slip locally as it's printed — the order book already persists the same way). Then: today's billing total, making earned, exchange intake, printable one-pager | M |
| **Rate-lock / advance due nudges** | Order book gains due-date + "sitting since N days" flags and a one-tap WhatsApp reminder draft (owner presses send; nothing auto-sends) | S |
| **SKU scan search** | `BarcodeDetector` (built into Android Chrome, no library) to jump to a piece by scanning its tag in Inventory and in the customer catalogue | S |
| **Photo stamp on upload** | Canvas stamp (shop name + SKU) burned into uploaded catalogue photos — prevents reuse of photos by competitors and brands every forward | M |
| **Counter-status toggle** | Owner publishes a tiny status JSON through the same publish flow as the catalogue ("Counter busy · ~15 min", "Rate locked for today"): customer desk shows it in the showroom strip. Human-maintained honesty beats fake live data | M |
| **Customer enquiry register (device-local)** | When staff prepare a WhatsApp enquiry from a product card, log date + piece on the admin device so follow-ups ("did that necklace customer come in?") have a memory. Explicitly device-local; ⚠ cross-device needs backend | S |

## Revenue (from `docs/ADVERTISE.md`, sequenced there)

1. Rate-card presenting sponsor — S, sellable now (see Top 5 runner-up).
2. Gold-loan referral partner — zero build, one partner conversation.
3. White-label the desk to another Odisha jeweller — setup + monthly support;
   the one-file shop profile was built for this.

## Android wrapper

| Idea | Sketch | Effort |
|---|---|---|
| **Background price alerts** | Alerts today only check while the desk is open. The wrapper already bridges notifications (`SJNative`); a small native periodic check (WorkManager) against the same public feeds — or the Top-5 #4 archive JSON — closes that gap with no server | M |
| **Home-screen rate widget** | 22K gold + 999 silver on the home screen, refreshed by the same native check. Only sensible after the archive JSON exists as a stable feed | M |

## ⚠ Bigger bets — backend decision required (not in the current privacy promise)

Each of these needs a hosted backend (Supabase is connected to this workspace),
a `legal.html`/README rewrite, and a security review. Deliberately not faked in
the static app today, per the README's out-of-scope note:

- Accounts with cross-device sync of Saved, alerts, Gold Diary, planner.
- Real Web Push so alerts fire with the app closed (all platforms, not just Android).
- Online advance/order flow with payment (PCI-compliant provider only — never
  card handling in-house) and live order tracking.
- Shared multi-device admin (billing at two counters, staff logins, roles).
- Customer CRM: enquiry history, purchase history, scheme (monthly savings)
  balances with reminders.

If any of these is chosen, treat it as its own project with its own privacy
update — not as a feature PR.

## Suggested sequence

1. **#1 Saved-items price watcher** (S–M) — smallest loop to daily reopen habit.
2. **Rate-card presenting sponsor** (S) — pays for the work above; sell while building.
3. **#4 Daily archive bot** (M) — compounding search growth; unlocks widget/background work.
4. **#2 Price-on-a-date + monthly-buy simulator** (M) — the shareable artefact.
5. **#5 Wedding budget planner** (M) — wedding-season retention on top of #1.
6. Admin stock valuation (S–M) whenever the owner wants it — independent, safe.

*Pick any one and say "build #N" — it will be planned against the pinned tests
and shipped as one version-bumped PR.*
